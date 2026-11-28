use regex::{Regex, RegexBuilder};

pub struct Vocabulary {
    pub prompt: String,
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
            warning,
            aliases: aliases
                .into_iter()
                .map(|(_, term, _)| term.to_owned())
                .collect(),
            pattern,
        }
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

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(',')
        .map(str::trim)
        .filter(|word| !word.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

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
