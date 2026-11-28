use regex::{Regex, RegexBuilder};

pub struct Vocabulary {
    pub prompt: String,
    aliases: Vec<String>,
    pattern: Option<Regex>,
}

impl Vocabulary {
    pub fn new(personal: &str, project: &str, hints: &[String]) -> Self {
        let mut terms = Vec::new();
        let mut aliases = Vec::new();
        for line in project.lines().chain(personal.lines()) {
            if let Some((term, variants)) = line.split_once('=') {
                let term = term.trim();
                if !term.is_empty() {
                    terms.push(term);
                    aliases.extend(words(variants).map(|alias| (alias, term)));
                }
            } else {
                terms.extend(words(line));
            }
        }
        terms.extend(
            hints
                .iter()
                .map(String::as_str)
                .filter(|hint| !hint.is_empty()),
        );
        let prompt = if terms.is_empty() {
            String::new()
        } else {
            format!("{}.", terms.join(", "))
        };
        aliases.sort_by_key(|(alias, _)| std::cmp::Reverse(alias.len()));
        let alternatives: Vec<_> = aliases
            .iter()
            .map(|(alias, _)| format!(r"(\b{{start-half}}{}\b{{end-half}})", regex::escape(alias)))
            .collect();
        let pattern = (!alternatives.is_empty())
            .then(|| {
                RegexBuilder::new(&alternatives.join("|"))
                    .case_insensitive(true)
                    .build()
                    .ok()
            })
            .flatten();
        Self {
            prompt,
            aliases: aliases
                .into_iter()
                .map(|(_, term)| term.to_owned())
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
    fn prompts_with_terms_legacy_words_and_hints() {
        let vocab = Vocabulary::new(
            "PR, worktree\ncommit = коміт",
            "Tauri",
            &["Warpforge".into(), "feat/voice".into()],
        );
        assert_eq!(
            vocab.prompt,
            "Tauri, PR, worktree, commit, Warpforge, feat/voice."
        );
        assert!(Vocabulary::new("", "", &[]).prompt.is_empty());
    }
}
