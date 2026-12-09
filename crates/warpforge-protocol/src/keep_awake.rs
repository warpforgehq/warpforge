//! Keeping the host Mac awake while agents work (ADR 0038, decision 7).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct KeepAwakeSettings {
    /// Prevent idle sleep while any agent is running a turn.
    pub enabled: bool,
}
