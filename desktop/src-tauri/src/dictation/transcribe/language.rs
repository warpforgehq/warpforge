use std::time::Instant;

use transcribe_cpp::{LangIdOptions, Model};

use crate::dictation::audio::WHISPER_RATE;

/// Speech scored by language ID: the first five seconds.
pub const PROBE_SAMPLES: usize = 5 * WHISPER_RATE as usize;

/// What the settings ask for before any audio is heard.
#[derive(Debug, PartialEq, Eq)]
pub enum Request {
    /// One language, no detection needed.
    Fixed(String),
    /// Detect among these languages; empty means any.
    Detect(Vec<String>),
}

impl Request {
    /// Resolve the Language and "Languages I speak" settings.
    /// @param language a language code, or `auto`
    /// @param languages the languages the user speaks
    /// @returns a fixed language, or the set to detect among
    pub fn new(language: &str, languages: &[String]) -> Self {
        match (language, languages) {
            ("auto" | "", [only]) => Self::Fixed(only.clone()),
            ("auto" | "", _) => Self::Detect(languages.to_vec()),
            (code, _) => Self::Fixed(code.to_owned()),
        }
    }
}

/// The languages language ID may choose from. The detector labels Hebrew `iw`.
/// @param languages the user's languages
/// @param known whether the detector has a label for a code
/// @returns the known codes, or `None` (every label) when none is known
pub fn allowed(languages: &[String], known: impl Fn(&str) -> bool) -> Option<Vec<String>> {
    let allowed: Vec<String> = languages
        .iter()
        .map(|code| match code.as_str() {
            "he" if !known("he") => "iw",
            code => code,
        })
        .filter(|code| known(code))
        .map(str::to_owned)
        .collect();
    (!allowed.is_empty()).then_some(allowed)
}

/// The language hint the speech model accepts. A code the model does not list
/// would fail the run, so it becomes auto-detect.
/// @param code detected or chosen language
/// @param model_languages languages the model lists
/// @returns the hint, or `None` for the model's own detection
pub fn for_model(code: Option<&str>, model_languages: &[String]) -> Option<String> {
    let code = match code? {
        "iw" => "he",
        code => code,
    };
    model_languages
        .iter()
        .any(|listed| listed == code)
        .then(|| code.to_owned())
}

#[derive(Debug)]
pub struct Detection {
    pub code: String,
    pub probability: f32,
    pub allowed_mass: f32,
    pub elapsed_ms: u128,
}

/// Identify the spoken language among the user's languages.
/// @param model the loaded language ID model
/// @param head the first seconds of speech
/// @param languages the user's languages; empty allows every label
/// @returns the detection, or `None` when there is too little speech
pub fn detect(model: &Model, head: &[f32], languages: &[String]) -> Result<Option<Detection>, String> {
    let info = model.langid_info().map_err(|e| e.to_string())?;
    if head.len() * 1000 < info.min_audio_ms.max(0) as usize * WHISPER_RATE as usize {
        return Ok(None);
    }
    let options = LangIdOptions {
        allowed: allowed(languages, |code| model.langid_label_index(code).is_some()),
    };
    let started = Instant::now();
    let result = model
        .langid_session()
        .and_then(|mut session| session.run(head, &options))
        .map_err(|e| e.to_string())?;
    Ok(result.candidates.first().map(|top| Detection {
        code: top.code.clone(),
        probability: top.p,
        allowed_mass: result.allowed_mass,
        elapsed_ms: started.elapsed().as_millis(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn codes(list: &[&str]) -> Vec<String> {
        list.iter().map(|code| code.to_string()).collect()
    }

    #[test]
    fn auto_with_one_spoken_language_needs_no_detection() {
        assert_eq!(Request::new("auto", &codes(&["uk"])), Request::Fixed("uk".into()));
        assert_eq!(
            Request::new("auto", &codes(&["uk", "ru", "en"])),
            Request::Detect(codes(&["uk", "ru", "en"]))
        );
        assert_eq!(Request::new("ru", &codes(&["uk", "en"])), Request::Fixed("ru".into()));
        assert_eq!(Request::new("auto", &[]), Request::Detect(Vec::new()));
    }

    #[test]
    fn detection_is_restricted_to_known_spoken_languages() {
        let known = |code: &str| matches!(code, "uk" | "ru" | "en");
        assert_eq!(
            allowed(&codes(&["uk", "xx", "en"]), known),
            Some(codes(&["uk", "en"]))
        );
        assert_eq!(allowed(&codes(&["xx"]), known), None);
        assert_eq!(allowed(&codes(&["he"]), |code| code == "iw"), Some(codes(&["iw"])));
        assert_eq!(allowed(&[], known), None);
    }

    #[test]
    fn a_language_the_model_does_not_list_becomes_auto() {
        let model = codes(&["uk", "ru", "en", "he"]);
        assert_eq!(for_model(Some("uk"), &model).as_deref(), Some("uk"));
        assert_eq!(for_model(Some("ka"), &model), None);
        assert_eq!(for_model(Some("iw"), &model).as_deref(), Some("he"));
        assert_eq!(for_model(None, &model), None);
    }
}
