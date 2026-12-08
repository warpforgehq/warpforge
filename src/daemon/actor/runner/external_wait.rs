//! Why a queued external task has not started, without host details.

use serde_json::{json, Value};
use warpforge_protocol as wire;

pub(super) fn blocked_reason(wait: &wire::RunnerWait) -> Value {
    match wait {
        wire::RunnerWait::Disk { free_gb, min_gb } => json!({
            "kind": "disk",
            "free_gb": free_gb,
            "min_free_gb": min_gb,
        }),
        wire::RunnerWait::Slots { in_use, limit } => json!({
            "kind": "slots",
            "in_use": in_use,
            "limit": limit,
        }),
        wire::RunnerWait::OpenPrs { open, limit } => json!({
            "kind": "open_prs",
            "open": open,
            "limit": limit,
        }),
        wire::RunnerWait::Daily { started, limit, .. } => json!({
            "kind": "daily",
            "started": started,
            "limit": limit,
        }),
        wire::RunnerWait::Quota { agent, .. } => json!({
            "kind": "quota",
            "agent": agent,
        }),
        wire::RunnerWait::CheckoutBusy { .. } => json!({"kind": "checkout_busy"}),
        wire::RunnerWait::CheckoutHeld { .. } => json!({"kind": "checkout_held"}),
        wire::RunnerWait::WorkflowInvalid { workflow, .. } => json!({
            "kind": "workflow_invalid",
            "workflow": workflow,
        }),
        wire::RunnerWait::Other { .. } => json!({"kind": "other"}),
    }
}
