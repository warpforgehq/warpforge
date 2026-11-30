---
"warpforge": patch
---

Keepers now send fixes only to the session that actually made a commit. When several sessions share a project folder, the one that ran the commit or wrote the changed files gets the findings — an orchestrator you are just talking to on the same branch no longer receives another session's fix requests. A commit no session made, such as one from your own terminal, is still checked and its findings stay on the task, but nothing is sent to an agent until you choose **Send to agent**.
