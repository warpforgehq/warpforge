//! A second agent a task's executor consults through the `ask_advisor` MCP
//! tool (docs/adr/0022, 0042).

use serde::{Deserialize, Serialize};

use crate::SessionUsageCost;

/// A question sent from the conversation to its read-only advisor.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AdvisorQuestion {
    pub task_id: String,
    pub question: String,
    /// Extra context beyond the task digest.
    #[serde(default)]
    pub context: Option<String>,
    /// Defaults to the current advisor or, initially, the conversation's agent.
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

/// The advisor picked for a new task in `task.create`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AdvisorPick {
    /// Agent id, as for the task's own `agent`.
    pub agent: String,
    /// Model id; `None` keeps the agent's own default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// A task's advisor, as the task carries it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskAdvisor {
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The advisor's hidden session task. `None` until the first question
    /// starts it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    /// Questions the advisor has answered or failed to answer.
    #[serde(default)]
    pub consultations: u32,
    /// What the advisor's answers cost, when its harness reports cost.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<SessionUsageCost>,
    /// The first `ask_advisor` call created it, not `task.create`. Only a task
    /// created with an advisor is told to consult on its own initiative.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub on_request: bool,
}

/// How a consultation ended.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AdvisorOutcome {
    Answered,
    Failed,
}

/// The reply to `advisor.ask` and `advisor.wait`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum AdvisorReply {
    Answered {
        answer: String,
        agent: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
    },
    /// The advisor is still working; `advisor.wait` keeps waiting.
    Pending { waited_secs: u64 },
    /// Nothing was asked: the session may not ask, the agent or model is
    /// unknown, a question is pending, or a limit or quota is reached.
    Refused { reason: String },
    /// The advisor was asked and did not answer.
    Failed { reason: String },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn advisor_questions_keep_the_original_request_shape() {
        let mut frame = serde_json::json!({
            "method": "advisor.ask",
            "params": {"task_id": "t_lead", "question": "Keep the cache?"}
        });
        for model in [None, Some("small")] {
            if let Some(model) = model {
                frame["params"]["agent"] = "mock".into();
                frame["params"]["model"] = model.into();
            }
            let crate::Method::AdvisorAsk(request) = serde_json::from_value(frame.clone()).unwrap()
            else {
                panic!("expected an advisor question");
            };
            assert_eq!(request.task_id, "t_lead");
            assert_eq!(request.agent.as_deref(), model.map(|_| "mock"));
            assert_eq!(request.model.as_deref(), model);
        }
    }

    #[test]
    fn a_reply_is_tagged_by_status() {
        let pending = serde_json::to_value(AdvisorReply::Pending { waited_secs: 50 }).unwrap();
        assert_eq!(pending["status"], "pending");
        assert_eq!(pending["waited_secs"], 50);
        let answered = serde_json::to_value(AdvisorReply::Answered {
            answer: "use a lock".into(),
            agent: "codex".into(),
            model: None,
        })
        .unwrap();
        assert_eq!(answered["status"], "answered");
        assert!(answered.get("model").is_none());
    }

    #[test]
    fn a_task_advisor_reads_back_without_its_optional_fields() {
        let advisor: TaskAdvisor = serde_json::from_str(r#"{"agent":"codex"}"#).unwrap();
        assert_eq!(advisor.consultations, 0);
        assert_eq!(advisor.task_id, None);
        assert!(!advisor.on_request);
    }
}
