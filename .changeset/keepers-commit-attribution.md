---
"warpforge": patch
---

**Keeper fixes go to the agent that actually made the commit.** When several agents work in the same project folder, Warpforge now looks at what each one did in that turn: it ran the commit itself, or it wrote the files the commit changes. Before, whichever agent happened to be busy got the findings, so an orchestrator you were just chatting with on the same branch could receive a worker's fix requests.

- Amending or rebasing keeps the fixes with the agent that did it.
- An agent committing in another repository, or switching branches, no longer takes over this folder's branch.
- A commit no agent made, such as one from your own terminal, is still checked and its findings stay on the task. Nothing is sent to an agent until you choose **Send to agent**.
