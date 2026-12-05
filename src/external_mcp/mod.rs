mod auth;
pub(crate) mod config;
mod http;
pub(crate) mod tasks;
pub(crate) mod verify;

use std::path::Path;

use crate::workflow_config::{parse_workflow, LoadedWorkflow, OnLimit, WorkflowSource};

pub use config::Config;
pub use http::serve;

/// Keep project-local workflow overrides out of the external owner surface.
pub fn workflow() -> LoadedWorkflow {
    let (spec, warnings) = parse_workflow(
        config::WORKFLOW,
        include_str!("../workflows/review-loop.yaml"),
    );
    let spec = spec.map(|mut spec| {
        spec.implement.agent = Some(config::IMPLEMENTER.into());
        spec.fix.agent = Some(config::IMPLEMENTER.into());
        spec.review.reviewers[0].agent = Some(config::REVIEWER.into());
        spec.review.max_rounds = 2;
        spec.review.on_limit = OnLimit::Finish;
        spec
    });
    LoadedWorkflow {
        id: config::WORKFLOW.into(),
        source: WorkflowSource::Builtin,
        spec,
        warnings,
    }
}

pub fn load_workflow(path: &Path, id: &str, external: bool) -> Option<LoadedWorkflow> {
    if external {
        (id == config::WORKFLOW).then(workflow)
    } else {
        crate::workflow_config::load_workflow(path, id)
    }
}
