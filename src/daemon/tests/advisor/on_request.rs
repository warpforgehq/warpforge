//! A conversation asks for advice without having been created with an advisor.

use super::*;

async fn lead(limits: Vec<wire::AgentAccountLimits>) -> Setup {
    executor(limits, None, &["lead"]).await
}

fn prompts(setup: &Setup, agent: &str) -> Vec<serde_json::Value> {
    logged(&setup.dir.path().join(format!("{agent}.log")))
        .into_iter()
        .filter(|entry| entry["prompt"].is_string())
        .collect()
}

async fn advisor_of(setup: &Setup) -> Option<wire::TaskAdvisor> {
    task(&setup.daemon, &setup.executor).await.unwrap().advisor
}

/// An ordinary turn costs nothing extra, and a refused question starts and
/// records nothing either.
#[tokio::test]
async fn nothing_is_asked_until_a_valid_question_comes() {
    let setup = lead(vec![crate::daemon::limits::gate::exhausted_row("other")]).await;
    let (daemon, id) = (&setup.daemon, setup.executor.as_str());
    assert_eq!(daemon.tasks().await.len(), 1);

    for (agent, model, reason) in [
        ("nobody", None, "Available: mockadv, other"),
        ("off", None, "not an agent that is set up here"),
        ("mockadv", Some("huge"), "Available: small, large"),
        ("other", None, "out of quota"),
    ] {
        let refused = ask_agent(daemon, id, "q?", Some(agent), model).await;
        let refused = refused.unwrap_err();
        assert!(refused.contains(reason), "{refused}");
    }
    let refused = ask_agent(daemon, id, "q?", None, Some("large")).await;
    assert!(refused.unwrap_err().contains("not known yet"));
    assert_eq!(advisor_of(&setup).await, None);
    assert_eq!(daemon.tasks().await.len(), 1);
    setup.daemon.shutdown().await;
}

/// Naming a model keeps the advisor and its session; naming another agent
/// starts one that is told everything. Later questions stay with it.
#[tokio::test]
async fn the_user_picks_the_agent_and_the_model() {
    let setup = lead(Vec::new()).await;
    let (daemon, id) = (&setup.daemon, setup.executor.as_str());
    let first = ask_agent(daemon, id, "one?", Some("Mock mockadv"), None).await;
    assert_eq!(first.unwrap().agent, "mockadv");
    let started = advisor_of(&setup).await.unwrap();
    assert!(started.on_request);

    let larger = ask_agent(daemon, id, "two?", None, Some("large")).await;
    assert_eq!(larger.unwrap().model.as_deref(), Some("large"));
    let resumed = advisor_of(&setup).await.unwrap();
    assert_eq!(resumed.task_id, started.task_id, "the same conversation");
    let log = logged(&setup.log);
    assert!(log.iter().any(|entry| entry["load"].is_string()), "{log:?}");
    let asked = prompts(&setup, "mockadv");
    assert_eq!(asked[1]["model"], "large");
    assert_eq!(asked[1]["mode"], "read-only", "read-only after the resume");

    let other = ask_agent(daemon, id, "three?", Some("other"), None).await;
    assert_eq!(other.unwrap().agent, "other");
    let replaced = advisor_of(&setup).await.unwrap();
    assert_ne!(replaced.task_id, started.task_id);
    assert_eq!(replaced.consultations, 3);
    let spent = replaced.cost.unwrap().amount - resumed.cost.unwrap().amount;
    assert_eq!(spent, 0.25, "the new session's cost counts from zero");
    let told = prompts(&setup, "other")[0]["prompt"].to_string();
    assert!(told.contains("You only advise"), "{told}");
    assert!(told.contains("> blocks:text"), "the whole story: {told}");
    assert!(ask(daemon, id, "four?")
        .await
        .unwrap_err()
        .contains("3 questions"));
    setup.daemon.shutdown().await;
}

/// A saved advised task has no `onRequest` in its record. After a restart it
/// keeps its advisor, its tools and its advisor's conversation.
#[tokio::test]
async fn a_task_created_with_an_advisor_resumes_with_it() {
    let mut setup = advised_task(Vec::new()).await;
    let id = setup.executor.clone();
    ask(&setup.daemon, &id, "before?").await.unwrap();
    let before = advisor_of(&setup).await.unwrap();
    let saved = serde_json::to_value(&before).unwrap();
    assert!(saved.get("onRequest").is_none(), "{saved}");

    setup.restart().await;
    let answer = ask(&setup.daemon, &id, "after?").await.unwrap();
    assert_eq!(answer.agent, "mockadv");
    let after = advisor_of(&setup).await.unwrap();
    assert_eq!(after.task_id, before.task_id);
    assert_eq!(after.consultations, 2);
    let resumed = prompts(&setup, "mockadv")[1].clone();
    assert_eq!(resumed["mode"], "read-only");
    let text = resumed["prompt"].to_string();
    assert!(text.contains("since the last question"), "{text}");
    setup.daemon.shutdown().await;
}
