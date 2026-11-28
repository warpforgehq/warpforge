use super::*;

#[test]
fn selects_highest_probability_in_allowed_set() {
    let mut probabilities = vec![0.0; whisper_rs::get_lang_max_id() as usize + 1];
    for (code, probability) in [("en", 0.2), ("uk", 0.3), ("fr", 0.5)] {
        probabilities[whisper_rs::get_lang_id(code).unwrap() as usize] = probability;
    }
    assert_eq!(
        best_language(["en", "ru", "uk"].into_iter(), &probabilities),
        Some(("uk", 0.3))
    );
    assert_eq!(
        best_language(["en", "ru"].into_iter(), &probabilities),
        Some(("en", 0.2))
    );
    assert_eq!(best_language(["invalid"].into_iter(), &probabilities), None);
}

#[test]
fn language_switch_needs_duration_and_margin_and_ties_follow_selection() {
    let mut scores = vec![0.0; whisper_rs::get_lang_max_id() as usize + 1];
    let uk = language_id("uk").unwrap() as usize;
    let ru = language_id("ru").unwrap() as usize;
    scores[uk] = 0.4;
    scores[ru] = 0.4;
    let allowed = ["uk", "ru"];
    let duration = MIN_SWITCH_SAMPLES;
    assert_eq!(
        select_language(allowed.into_iter(), &scores, None, duration),
        "uk"
    );
    assert_eq!(
        select_language(allowed.into_iter().rev(), &scores, None, duration),
        "ru"
    );
    scores[ru] = 0.55;
    assert_eq!(
        select_language(allowed.into_iter(), &scores, Some("uk"), duration),
        "uk"
    );
    scores[ru] = 0.7;
    assert_eq!(
        select_language(allowed.into_iter(), &scores, Some("uk"), duration - 1),
        "uk"
    );
    assert_eq!(
        select_language(allowed.into_iter(), &scores, Some("uk"), duration),
        "ru"
    );
}

fn scores(pairs: &[(&str, f32)]) -> Vec<f32> {
    let mut scores = vec![0.0; whisper_rs::get_lang_max_id() as usize + 1];
    for (code, probability) in pairs {
        scores[language_id(code).unwrap() as usize] = *probability;
    }
    scores
}

fn codes(list: &[&str]) -> Vec<String> {
    list.iter().map(|code| code.to_string()).collect()
}

#[test]
fn probe_is_first_long_window_or_longest() {
    let long = CYRILLIC_PROBE_SAMPLES;
    assert_eq!(cyrillic_probe([10, long, long + 5].into_iter()), Some(1));
    assert_eq!(cyrillic_probe([10, 30, 20].into_iter()), Some(1));
    assert_eq!(cyrillic_probe(std::iter::empty()), None);
}

#[test]
fn cyrillic_choice_is_made_once_and_never_flips_to_the_other() {
    let selected = codes(&["uk", "ru", "en"]);
    let chosen = cyrillic_choice(&selected, &scores(&[("uk", 0.5), ("ru", 0.3)]));
    assert_eq!(chosen, Some("uk"));
    let allowed = without_other_cyrillic(&selected, chosen.unwrap());
    assert_eq!(allowed, codes(&["uk", "en"]));
    let later = scores(&[("uk", 0.05), ("ru", 0.9), ("en", 0.05)]);
    let duration = MIN_SWITCH_SAMPLES;
    let names = || allowed.iter().map(String::as_str);
    assert_eq!(
        select_language(names(), &later, Some("uk"), duration),
        "uk"
    );
    assert_eq!(select_language(names(), &later, None, duration), "uk");
}

#[test]
fn locked_cyrillic_still_switches_with_english() {
    let allowed = without_other_cyrillic(&codes(&["uk", "ru", "en"]), "uk");
    let names = || allowed.iter().map(String::as_str);
    let duration = MIN_SWITCH_SAMPLES;
    let english = scores(&[("uk", 0.1), ("ru", 0.2), ("en", 0.7)]);
    assert_eq!(
        select_language(names(), &english, Some("uk"), duration),
        "en"
    );
    let ukrainian = scores(&[("uk", 0.6), ("ru", 0.3), ("en", 0.1)]);
    assert_eq!(
        select_language(names(), &ukrainian, Some("en"), duration),
        "uk"
    );
}

#[test]
fn single_cyrillic_selection_is_untouched() {
    let selected = codes(&["ru", "en"]);
    assert_eq!(
        cyrillic_choice(&selected, &scores(&[("uk", 0.9), ("ru", 0.1)])),
        None
    );
}

#[test]
fn failed_prompt_tokenization_leaves_decoding_unprompted() {
    let prompt = optional_prompt(Err(WhisperError::InvalidText));
    assert!(prompt_tail(&prompt, 448).is_empty());
    assert_eq!(optional_prompt(Ok(vec![1, 2, 3])), [1, 2, 3]);
}

#[test]
fn prompt_token_budget_keeps_the_project_tail() {
    let tokens: Vec<_> = (0..300).collect();
    let capped = prompt_tail(&tokens, 448);
    assert_eq!(capped, &tokens[77..]);
    assert_eq!(prompt_tail(&tokens[..3], 448), &tokens[..3]);
}

#[test]
fn abort_callback_reads_live_flag() {
    let flag = AtomicBool::new(false);
    let data = std::ptr::from_ref(&flag).cast_mut().cast();
    assert!(!unsafe { abort(data) });
    flag.store(true, Ordering::Relaxed);
    assert!(unsafe { abort(data) });
}
