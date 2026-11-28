/// Strip whisper's non-speech annotations (`[BLANK_AUDIO]`, `(music)`) and
/// normalise whitespace.
/// @param raw concatenated segment text
/// @returns the text to insert
pub fn clean(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut depth = 0usize;
    for ch in raw.chars() {
        match ch {
            '[' | '(' | '*' if depth == 0 => depth = 1,
            ']' | ')' | '*' if depth == 1 => depth = 0,
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn speech_text(raw: &str) -> Option<String> {
    let text = clean(raw);
    let normalized = text
        .trim_matches(|ch: char| !ch.is_alphanumeric())
        .to_lowercase();
    const BLOCKLIST: &[&str] = &[
        "дякую за перегляд",
        "спасибі за перегляд",
        "спасибо за просмотр",
        "благодарю за просмотр",
        "продолжение следует",
        "далі буде",
        "thank you for watching",
        "thanks for watching",
        "to be continued",
    ];
    let credit = ["субтитры сделал", "субтитри зробив", "subtitles by"]
        .iter()
        .any(|prefix| {
            normalized == *prefix
                || normalized.strip_prefix(prefix).is_some_and(|rest| {
                    rest.starts_with(' ')
                        && rest.split_whitespace().count() <= 3
                        && rest
                            .chars()
                            .all(|ch| ch.is_alphanumeric() || ch.is_whitespace() || ch == '_')
                })
        });
    (!text.is_empty() && !BLOCKLIST.contains(&normalized.as_str()) && !credit).then_some(text)
}

pub fn append(text: &mut String, segment: &str) {
    if !text.is_empty()
        && !segment.starts_with(['.', ',', '!', '?', ';', ':', ')', ']', '»'])
        && !text.ends_with(['(', '[', '«'])
    {
        text.push(' ');
    }
    text.push_str(segment);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_whole_segments_only() {
        for noise in [
            " [BLANK_AUDIO] ",
            "ДЯКУЮ за перегляд!",
            "Субтитры сделал DimaTorzok",
            "Продолжение следует…",
            "Thank you for watching.",
        ] {
            assert_eq!(speech_text(noise), None, "{noise}");
        }
        let text = "Say thank you for watching at the end.";
        assert_eq!(speech_text(text).as_deref(), Some(text));
        assert_eq!(
            clean(" Зроби commit (music)  і push "),
            "Зроби commit і push"
        );
    }

    #[test]
    fn joins_segments_at_punctuation() {
        let mut text = String::new();
        for part in ["Привіт", ", world", "!", "Далі"] {
            append(&mut text, part);
        }
        assert_eq!(text, "Привіт, world! Далі");
    }
}
