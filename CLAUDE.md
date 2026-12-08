@AGENTS.md

## Claude Code notes
- Hooks in `.claude/settings.json` do the syncing: catch-up at session start, a check for team news before
  every message (shown to you as "TEAM BRAIN UPDATE"), and upload + chat save after every turn.
- Skills in `.claude/skills/` load automatically; `team-brain` explains the `tb` commands.
- If a hook reports `node: command not found`, Node.js isn't installed: install the LTS version, then start a new session.
