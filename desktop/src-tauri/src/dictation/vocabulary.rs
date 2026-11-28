use regex::{Regex, RegexBuilder};
use transcribe_cpp::{Feature, Model, RunOptions};

/// How a model takes the vocabulary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    /// As a term list (`Feature::Vocabulary`).
    Native,
    /// As context text (`Feature::ContextPrompt`).
    Prompt,
    /// Not at all; only alias replacement applies.
    None,
}

impl Delivery {
    /// Pick the richest path the model supports.
    /// @param vocabulary whether the model formats a term list itself
    /// @param prompt whether the model takes context text
    /// @returns the delivery to use
    pub fn select(vocabulary: bool, prompt: bool) -> Self {
        match (vocabulary, prompt) {
            (true, _) => Self::Native,
            (false, true) => Self::Prompt,
            (false, false) => Self::None,
        }
    }

    /// The delivery a loaded model supports.
    /// @param model the speech model
    /// @returns the delivery to use
    pub fn for_model(model: &Model) -> Self {
        Self::select(
            model.supports(Feature::Vocabulary),
            model.supports(Feature::ContextPrompt),
        )
    }
}

pub struct Vocabulary {
    pub prompt: String,
    pub terms: Vec<String>,
    pub warning: Option<String>,
    aliases: Vec<String>,
    pattern: Option<Regex>,
}

impl Vocabulary {
    pub fn new(personal: &str, project: &str, hints: &[String]) -> Self {
        let mut terms: Vec<_> = hints
            .iter()
            .map(String::as_str)
            .filter(|hint| !hint.is_empty())
            .collect();
        let mut aliases = Vec::new();
        let lines = personal
            .lines()
            .map(|line| (line, false))
            .chain(project.lines().map(|line| (line, true)));
        for (line, project_term) in lines {
            if let Some((term, variants)) = line.split_once('=') {
                let term = term.trim();
                if !term.is_empty() {
                    terms.push(term);
                    aliases.extend(words(variants).map(|alias| (alias, term, project_term)));
                }
            } else {
                terms.extend(words(line));
            }
        }
        let terms: Vec<String> = terms.into_iter().map(str::to_owned).collect();
        let prompt = if terms.is_empty() {
            String::new()
        } else {
            format!("{}.", terms.join(", "))
        };
        aliases.sort_by_key(|(alias, _, project)| (std::cmp::Reverse(alias.len()), !project));
        let mut warning = None;
        let pattern = if aliases.is_empty() {
            None
        } else {
            let alternatives: Vec<_> = aliases
                .iter()
                .map(|(alias, _, _)| {
                    let spelling = alias
                        .split(['\'', '’', 'ʼ'])
                        .map(regex::escape)
                        .collect::<Vec<_>>()
                        .join("['’ʼ]");
                    format!(r"(\b{{start-half}}{spelling}\b{{end-half}})")
                })
                .collect();
            match RegexBuilder::new(&alternatives.join("|"))
                .case_insensitive(true)
                .build()
            {
                Ok(pattern) => Some(pattern),
                Err(error) => {
                    eprintln!("warpforge: could not compile dictation aliases: {error}");
                    warning = Some("Vocabulary aliases could not be loaded. Dictation continued without alias replacements. Check Vocabulary in Voice settings.".into());
                    None
                }
            }
        };
        Self {
            prompt,
            terms,
            warning,
            aliases: aliases
                .into_iter()
                .map(|(_, term, _)| term.to_owned())
                .collect(),
            pattern,
        }
    }

    /// Put the vocabulary into the run options the way the model takes it.
    /// @param delivery how the model takes it
    /// @param options run options to fill
    pub fn apply(&self, delivery: Delivery, options: &mut RunOptions) {
        match delivery {
            Delivery::Native => options.vocabulary = self.terms.clone(),
            Delivery::Prompt if !self.prompt.is_empty() => options.prompt = Some(self.prompt.clone()),
            Delivery::Prompt | Delivery::None => {}
        }
    }

    /// Whether `text` is the vocabulary read back instead of speech. A model
    /// given the terms can answer silence by repeating them in order.
    /// @param delivery how the terms reached the model
    /// @param text the transcript
    /// @returns true when the transcript should be dropped
    pub fn echoed(&self, delivery: Delivery, text: &str) -> bool {
        delivery != Delivery::None && echoes(text, &self.terms)
    }

    pub fn replace(&self, text: &str) -> String {
        let Some(pattern) = &self.pattern else {
            return text.to_owned();
        };
        pattern
            .replace_all(text, |matched: &regex::Captures<'_>| {
                matched
                    .iter()
                    .skip(1)
                    .position(|group| group.is_some())
                    .map_or("", |i| self.aliases[i].as_str())
            })
            .into_owned()
    }
}

fn echoes(text: &str, terms: &[String]) -> bool {
    let words = |s: &str| -> Vec<String> {
        s.split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(str::to_lowercase)
            .collect()
    };
    let said = words(text);
    let (mut at, mut found, mut covered) = (0, 0, 0);
    for term in terms.iter().map(|term| words(term)) {
        if term.is_empty() || term.len() > said.len() - at {
            continue;
        }
        if let Some(offset) = said[at..].windows(term.len()).position(|w| w == term) {
            at += offset + term.len();
            found += 1;
            covered += term.len();
        }
    }
    // Three or more terms in list order with next to nothing else is the list.
    found >= 3 && covered * 4 >= said.len() * 3
}

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(',')
        .map(str::trim)
        .filter(|word| !word.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delivery_prefers_native_terms_then_prompt() {
        assert_eq!(Delivery::select(true, true), Delivery::Native);
        assert_eq!(Delivery::select(false, true), Delivery::Prompt);
        assert_eq!(Delivery::select(false, false), Delivery::None);
        let vocab = Vocabulary::new("PR, worktree", "", &["Warpforge".into()]);
        let mut options = RunOptions::default();
        vocab.apply(Delivery::Native, &mut options);
        assert_eq!(options.vocabulary, ["Warpforge", "PR", "worktree"]);
        assert_eq!(options.prompt, None);
        let mut options = RunOptions::default();
        vocab.apply(Delivery::Prompt, &mut options);
        assert_eq!(options.prompt.as_deref(), Some("Warpforge, PR, worktree."));
        assert!(options.vocabulary.is_empty());
    }

    #[test]
    fn drops_a_vocabulary_read_back_but_keeps_speech_using_it() {
        let vocab = Vocabulary::new("Warpforge, Tauri, worktree, PR", "", &[]);
        for echo in ["Warpforge, Tauri, worktree, PR.", "Tauri worktree PR"] {
            assert!(vocab.echoed(Delivery::Native, echo), "{echo}");
        }
        assert!(!vocab.echoed(Delivery::None, "Warpforge, Tauri, worktree, PR."));
        let speech = "Open the Warpforge worktree and send a PR for the Tauri fix today";
        assert!(!vocab.echoed(Delivery::Native, speech));
        assert!(!vocab.echoed(Delivery::Native, ""));
    }

    #[test]
    fn replaces_cyrillic_aliases_at_word_boundaries_without_cascading() {
        let vocab = Vocabulary::new(
            "commit = коміт, комміт\nrevision = commit",
            "git commit = гіт коміт",
            &[],
        );
        assert_eq!(
            vocab.replace("Коміт, КОММІТ і ГІТ КОМІТ. комітити xкоміт_2 commit."),
            "commit, commit і git commit. комітити xкоміт_2 revision."
        );
    }

    #[test]
    fn matches_apostrophe_variants_and_prefers_project_aliases() {
        let vocab = Vocabulary::new("personal = про’єкт", "repo = про’єкт", &[]);
        assert_eq!(
            vocab.replace("про’єкт ПРО'ЄКТ проʼєкт супрепро'єкт"),
            "repo repo repo супрепро'єкт"
        );
    }

    #[test]
    fn oversized_aliases_keep_the_prompt_and_transcript() {
        let words = format!("commit = {}", "a".repeat(1_000_000));
        let vocab = Vocabulary::new(&words, "", &[]);
        assert!(vocab.warning.is_some());
        assert_eq!(vocab.prompt, "commit.");
        assert_eq!(vocab.replace("Зроби коміт"), "Зроби коміт");
    }

    #[test]
    fn prompts_with_terms_legacy_words_and_hints() {
        let vocab = Vocabulary::new(
            "PR, worktree\ncommit = коміт",
            "Tauri",
            &["Warpforge".into(), "feat/voice".into()],
        );
        assert_eq!(
            vocab.prompt,
            "Warpforge, feat/voice, PR, worktree, commit, Tauri."
        );
        assert!(Vocabulary::new("", "", &[]).prompt.is_empty());
    }
}
