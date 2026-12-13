# Security

This plugin runs inside Claude Code and reads the session transcript. What it does and does not do:

- It makes no network calls of its own and runs only `git status --porcelain` (fixed arguments).
- It writes a scrubbed copy of the transcript (keys, tokens and passwords replaced) and a ledger under the plugin's own data folder, and deletes only files older than 30 days inside that folder.
- Nothing is sent anywhere except the model calls Claude Code itself makes for the recall check.

Report a vulnerability privately: GitHub > Security > Report a vulnerability. Please do not open a public issue for it.

Changes reach `main` only through a pull request that the owner approves, after the `check` workflow passes.
