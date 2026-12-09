use warpforge_protocol as wire;

use crate::daemon::actor::prompt::build_textgen_prompt;
use crate::daemon::actor::prompt_repos::build_commit_prompt_for_repos;
use crate::daemon::actor::{Command, Daemon};

impl Daemon {
    pub(crate) async fn handle_textgen_command(&mut self, cmd: Command) {
        match cmd {
            Command::GenerateText {
                task_id,
                agent_id,
                kind,
                model,
                account_id,
                input,
                repos,
                reply,
            } => {
                // Resolve everything that needs actor state up front, then run
                // the (slow) git + agent work off the actor loop.
                let account = match account_id.as_deref() {
                    Some(id) => crate::daemon::accounts::SpawnAccount::Pinned(id),
                    None => crate::daemon::accounts::SpawnAccount::Active,
                };
                let resolved = self.tasks.get(&task_id).map(|task| {
                    let own_root = repos.iter().all(Option::is_none);
                    let base = if own_root {
                        task.base_branch.clone()
                    } else {
                        None
                    };
                    let own_path = self
                        .task_repo_path(&task_id)
                        .ok_or_else(|| format!("project `{}` is not registered", task.project));
                    let repos = if repos.is_empty() { vec![None] } else { repos };
                    let mut named = Vec::new();
                    for repo in repos {
                        named.push(match repo {
                            Some(path) => (repo_name(&path), path),
                            None => (task.project.clone(), own_path.clone()?),
                        });
                    }
                    let command = self.resolve_agent_command(&agent_id);
                    let env = self.resolve_agent_env(&agent_id, account);
                    let prompt = task.prompt.clone();
                    Ok((named, command, prompt, env, base))
                });
                match resolved {
                    Some(Err(error)) => {
                        let _ = reply.send(Err(error));
                    }
                    Some(Ok((named, command, prompt, env, base))) => {
                        let repo = named[0].1.clone();
                        tokio::spawn(async move {
                            let message = match kind {
                                wire::TextGenKind::TaskTitle => Some(prompt.as_str()),
                                // A handoff summarises the conversation, and
                                // the client is what knows where to cut it.
                                wire::TextGenKind::Handoff => input.as_deref(),
                                // A shelf name describes the shelved paths, and
                                // the client is what knows the selection.
                                wire::TextGenKind::ShelfName => input.as_deref(),
                                _ => None,
                            };
                            let combined =
                                named.len() > 1 && kind == wire::TextGenKind::CommitMessage;
                            let built = if combined {
                                build_commit_prompt_for_repos(&named).await
                            } else {
                                build_textgen_prompt(&repo, kind, message, base.as_deref()).await
                            };
                            let result = match built {
                                Ok(prompt) => {
                                    crate::daemon::acp::generate_text(
                                        command, repo, prompt, model, env,
                                    )
                                    .await
                                }
                                Err(e) => Err(e),
                            };
                            let _ = reply.send(result);
                        });
                    }
                    None => {
                        let _ = reply.send(Err(format!("no task {task_id}")));
                    }
                }
            }
            Command::EnhanceText {
                project,
                agent_id,
                prompt,
                model,
                reply,
            } => {
                let resolved = self.project_path(&project).map(|repo| {
                    let command = self.resolve_agent_command(&agent_id);
                    let env = self.resolve_agent_env(
                        &agent_id,
                        crate::daemon::accounts::SpawnAccount::Active,
                    );
                    (repo, command, env)
                });
                match resolved {
                    Some((repo, command, env)) => {
                        let prompt = prompt.clone();
                        tokio::spawn(async move {
                            let result = match build_textgen_prompt(
                                &repo,
                                wire::TextGenKind::EnhancePrompt,
                                Some(&prompt),
                                None,
                            )
                            .await
                            {
                                Ok(prompt) => {
                                    crate::daemon::acp::generate_text(
                                        command, repo, prompt, model, env,
                                    )
                                    .await
                                }
                                Err(e) => Err(e),
                            };
                            let _ = reply.send(result);
                        });
                    }
                    None => {
                        let _ = reply.send(Err(format!("no project {project}")));
                    }
                }
            }

            other => self.handle_tracker_command(other).await,
        }
    }
}

fn repo_name(path: &str) -> String {
    std::path::Path::new(path).file_name().map_or_else(
        || path.to_owned(),
        |name| name.to_string_lossy().into_owned(),
    )
}
