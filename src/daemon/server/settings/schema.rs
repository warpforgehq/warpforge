use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

type Fields = Map<String, Value>;

/// The shared allowlist mirrors desktop/src/store/preferences/fields.ts.
/// Check each nested value too, so hand edits cannot put invalid shapes into stores.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Desktop {
    #[serde(skip_serializing_if = "Map::is_empty")]
    ui: Fields,
    #[serde(skip_serializing_if = "Map::is_empty")]
    voice: Fields,
    #[serde(skip_serializing_if = "Map::is_empty")]
    panels: Fields,
    #[serde(skip_serializing_if = "Option::is_none")]
    pins: Option<Vec<Value>>,
}

impl Desktop {
    pub(super) fn sanitized(mut self) -> Self {
        self.ui.retain(|key, value| match key.as_str() {
            "theme" => value.is_string(),
            "fontSize" | "monoFontSize" | "sidebarOpacity" | "blurRadius" | "sidebarWidth" => {
                value.is_number()
            }
            "prAssistantAgentId" | "textGenAgentId" | "textGenModel" => nullable_string(value),
            "prAssistantModelByAgent" => filter_map(value, |_, value| value.is_string()),
            "autoNameTasks"
            | "newTaskWorktree"
            | "branchWorktree"
            | "newWorkItemExpanded"
            | "theoMod"
            | "transparentWindow"
            | "bodyGlass"
            | "lspEnabled"
            | "sidebarCollapsed"
            | "filesPanelCollapsed"
            | "explorerShowIgnored"
            | "runtimeSidebarCollapsed"
            | "diffPanelCollapsed" => value.is_boolean(),
            "projectSections" => filter_map(value, |key, value| {
                matches!(key, "order" | "hidden") && strings(value)
            }),
            "notifications" => filter_map(value, |key, value| {
                matches!(
                    key,
                    "taskFinishedToast"
                        | "attentionToast"
                        | "permissionToast"
                        | "nativeTaskFinished"
                ) && value.is_boolean()
            }),
            "confirmations" => filter_map(value, |key, value| {
                matches!(key, "deleteTask" | "archiveTask" | "closeTerminal") && value.is_boolean()
            }),
            "pickers" => filter_map(value, |key, value| match key {
                "defaultAgent" | "defaultModel" => nullable_string(value),
                "hiddenModels" | "customModels" => filter_map(value, |_, value| strings(value)),
                _ => false,
            }),
            _ => false,
        });
        self.voice.retain(|key, value| match key.as_str() {
            "model" | "language" | "customWords" => value.is_string(),
            "languages" => strings(value),
            "projectWords" => filter_map(value, |_, value| value.is_string()),
            "keepRecording" => value.is_boolean(),
            _ => false,
        });
        self.panels.retain(|key, value| match key.as_str() {
            "chatOnRight" => value.is_boolean(),
            "panelSizes" => filter_map(value, |key, value| {
                matches!(
                    key,
                    "files"
                        | "diff"
                        | "runtime"
                        | "pipeline"
                        | "inboxList"
                        | "pullFiles"
                        | "pullMeta"
                ) && value.is_number()
            }),
            _ => false,
        });
        if let Some(pins) = &mut self.pins {
            let explicit_clear = pins.is_empty();
            pins.retain_mut(|pin| {
                let Some(fields) = pin.as_object_mut() else {
                    return false;
                };
                let kind = fields.get("kind").and_then(Value::as_str);
                let channel = kind == Some("channel");
                let Some(id) = fields.get("id").and_then(Value::as_str) else {
                    return false;
                };
                let shared = (kind == Some("project") && !id.is_empty())
                    || (channel
                        && id.ends_with("::team")
                        && fields.get("name").is_some_and(Value::is_string));
                if !shared {
                    return false;
                }
                fields.retain(|key, _| {
                    matches!(key.as_str(), "kind" | "id") || (channel && key == "name")
                });
                true
            });
            if pins.is_empty() && !explicit_clear {
                self.pins = None;
            }
        }
        self
    }

    pub(super) fn apply(&mut self, patch: Self, seed_only: bool) {
        for (current, incoming) in [
            (&mut self.ui, patch.ui),
            (&mut self.voice, patch.voice),
            (&mut self.panels, patch.panels),
        ] {
            if seed_only {
                for (key, value) in incoming {
                    current.entry(key).or_insert(value);
                }
            } else {
                current.extend(incoming);
            }
        }
        if patch.pins.is_some() && (!seed_only || self.pins.is_none()) {
            self.pins = patch.pins;
        }
    }
}

fn nullable_string(value: &Value) -> bool {
    value.is_null() || value.is_string()
}

fn strings(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|values| values.iter().all(Value::is_string))
}

fn filter_map(value: &mut Value, mut keep: impl FnMut(&str, &mut Value) -> bool) -> bool {
    let Some(fields) = value.as_object_mut() else {
        return false;
    };
    // serde_json::Map::retain exposes mutable values, so nested maps can be
    // validated without rebuilding the entire settings document.
    fields.retain(|key, value| keep(key, value));
    true
}
