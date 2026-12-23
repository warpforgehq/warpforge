//! Which agent and model answer a question: the conversation's own by
//! default, another only when the call names it.

use warpforge_protocol::TaskAdvisor;

use crate::daemon::accounts::SpawnAccount;
use crate::daemon::acp::is_model_selector;
use crate::daemon::actor::{Daemon, Event};
use crate::daemon::task::Task;

const LISTED_MODELS: usize = 30;

impl Daemon {
    /// The advisor a question goes to. Changes nothing: a refused question
    /// must leave the current advisor in place.
    /// @param task_id the task that asks
    /// @param agent the agent the call names, if any
    /// @param model the model the call names, if any
    /// @returns the advisor to use, or why the choice is not possible
    pub(super) fn pick_advisor(
        &self,
        task_id: &str,
        agent: Option<&str>,
        model: Option<&str>,
    ) -> Result<TaskAdvisor, String> {
        let task = self
            .tasks
            .get(task_id)
            .ok_or_else(|| format!("unknown task {task_id}"))?;
        let named = agent.map(|name| self.enabled_agent(name)).transpose()?;
        let mut advisor = match (named, task.advisor.as_ref()) {
            (None, Some(current)) => current.clone(),
            (Some(id), Some(current)) if self.agent_id_of(&current.agent) == id => current.clone(),
            (named, current) => {
                let agent = named.unwrap_or_else(|| task.agent.clone());
                let own = self.agent_id_of(&task.agent) == self.agent_id_of(&agent);
                TaskAdvisor {
                    model: own.then(|| own_model(task)).flatten(),
                    agent,
                    task_id: None,
                    consultations: current.map_or(0, |c| c.consultations),
                    cost: current.and_then(|c| c.cost.clone()),
                    on_request: current.is_none_or(|c| c.on_request),
                }
            }
        };
        if let Some(model) = model {
            self.check_advisor_model(&advisor.agent, model)?;
            advisor.model = Some(model.to_string());
        }
        Ok(advisor)
    }

    /// Record the picked advisor. A new agent starts a new session; a new
    /// model resumes the current one, so the advisor keeps its memory.
    /// @param task_id the task that asks
    /// @param next the advisor from `pick_advisor`
    pub(super) fn set_advisor(&mut self, task_id: &str, next: TaskAdvisor) {
        let previous = self.tasks.get(task_id).and_then(|t| t.advisor.clone());
        if previous.as_ref() == Some(&next) {
            return;
        }
        if let Some(child) = previous.and_then(|advisor| advisor.task_id) {
            if let Some(handle) = self.drop_session(&child) {
                handle.cancel();
            }
            if next.task_id.is_none() {
                if let Some(state) = self.advisors.states.get_mut(task_id) {
                    state.running_cost = None;
                }
            } else if let Some(task) = self.tasks.get_mut(&child) {
                task.model = next.model.clone();
                let updated = task.clone();
                self.persist(&updated);
                self.emit(Event::TaskUpdated(updated));
            }
        }
        if let Some(task) = self.tasks.get_mut(task_id) {
            task.advisor = Some(next);
            let updated = task.clone();
            self.persist(&updated);
            self.emit(Event::TaskUpdated(updated));
        }
    }

    /// The account the advisor's session runs on: its own once it has one,
    /// the asking task's when both run the same agent.
    /// @param task_id the task that asks
    /// @param advisor the advisor about to be asked
    /// @returns the account the quota gate checks
    pub(super) fn advisor_account(&self, task_id: &str, advisor: &TaskAdvisor) -> SpawnAccount<'_> {
        if let Some(child) = advisor
            .task_id
            .as_deref()
            .filter(|child| self.tasks.contains_key(*child))
        {
            return self.spawn_account(child);
        }
        if self
            .tasks
            .get(task_id)
            .is_some_and(|task| self.agent_id_of(&task.agent) == self.agent_id_of(&advisor.agent))
        {
            return self.spawn_account(task_id);
        }
        SpawnAccount::Active
    }

    fn enabled_agent(&self, name: &str) -> Result<String, String> {
        let id = self.agent_id_of(name);
        let enabled = self.available_agent_ids();
        if enabled.iter().any(|candidate| candidate == id) {
            return Ok(id.to_string());
        }
        Err(format!(
            "`{name}` is not an agent that is set up here. Available: {}.",
            enabled.join(", ")
        ))
    }

    fn check_advisor_model(&self, agent: &str, model: &str) -> Result<(), String> {
        let id = self.agent_id_of(agent);
        let models: Vec<&str> = self
            .configured_agents
            .iter()
            .find(|candidate| candidate.id == id)
            .and_then(|candidate| candidate.models.iter().find(|o| is_model_selector(o)))
            .map(|option| option.options.iter().map(|c| c.value.as_str()).collect())
            .unwrap_or_default();
        if models.contains(&model) {
            return Ok(());
        }
        if models.is_empty() {
            return Err(format!(
                "the models of `{id}` are not known yet, so `{model}` cannot be checked. Ask \
                 without `model` to use its default"
            ));
        }
        let more = match models.len().saturating_sub(LISTED_MODELS) {
            0 => String::new(),
            more => format!(" and {more} more"),
        };
        Err(format!(
            "`{model}` is not a model of `{id}`. Available: {}{more}",
            models[..models.len().min(LISTED_MODELS)].join(", ")
        ))
    }
}

fn own_model(task: &Task) -> Option<String> {
    task.model.clone().or_else(|| {
        task.config_options
            .iter()
            .find(|option| is_model_selector(option))
            .map(|option| option.current_value.clone())
            .filter(|value| !value.is_empty())
    })
}
