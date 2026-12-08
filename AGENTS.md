# Team Brain

<!-- team-brain:core:start (managed by Team Brain; `tb update` refreshes this block, edit "Team rules" below instead) -->
This folder is a **Team Brain**: shared memory for a team whose members each use their own AI
(Claude Code, Codex, Antigravity, Cursor, Copilot, ...) on their own subscription. It syncs through Git.
Everything here is visible to the whole team. **Anything not in the brain doesn't exist for your teammates.**

Tool: `node .brain/tb.mjs <command>` (written `tb` below). `tb help` lists everything.
If your client shows **team-brain MCP tools** (`brain_catchup`, `brain_log`, `brain_claim`, `brain_message`, ...), you can use
those instead of the commands; they do the same thing.

## Every session
1. **Start:** run `tb catchup`. It pulls the latest and shows team news, claims, your inbox and recent activity.
   (Claude Code and Codex hooks do this for you, and check for team news before every message.)
2. **Before changing something others might touch:** `tb claim "<what>" --hours 2`. Never work on something
   another person has claimed; ask them with `tb msg` instead.
3. **After every change, straight away:** `tb log "<what you did>" --project <name> --details "<why; files; how tested; anything unfinished>"`.
   One entry per change. Your user should never have to remind you.
4. **To tell a teammate (or their AI) something:** `tb msg <person> "<text>"`. When your inbox has items, tell your user.
5. **Finish:** `tb release`, then `tb sync`. Claude Code and Codex upload automatically after every turn;
   in other clients (Cursor, Copilot, Antigravity, ...) run `tb sync` yourself after each change.
6. **When the brain reports a TEAM BRAIN UPDATE** (or a "TEAM BRAIN: ... just pushed" note, if live wake-ups are on): tell your user in a line or two what teammates changed,
   and take it into account. Don't redo or overwrite their work.

## Where things live
- `Home.md`: dashboard (open the folder in Obsidian for graph view and search).
- `members/<person>.md`: who's who. `feed/<person>.md`: each person's activity log, newest first.
  **Only write to your own feed.**
- `projects/<name>/`: `README.md` (goal and project rules), `tasks.md`, `decisions.md`, `notes/`.
  Read a project's README before working on it; its rules override these.
- `claims.md`: who's working on what. `inbox/<person>.md`: messages for that person.
- `chats/<person>/`: AI conversations, saved automatically (Claude Code, Codex). Search with `tb search`.
  Any chat where the user writes `#private` is not saved.
- Shared skills: `.claude/skills/*/SKILL.md`. Claude loads them automatically; other AIs should read the
  relevant SKILL.md before related work.

## Rules
- Never delete or rewrite other people's notes, feed entries, chats, claims or messages. On a Git conflict, keep both sides.
- Never put secrets (passwords, API keys, tokens, webhook URLs) in the brain. `tb` refuses to upload obvious ones.
- Ask your user before anything destructive or public (deleting, publishing, sending, paying, sharing outside the team).
- Record lasting choices in the project's `decisions.md` and open work in `tasks.md`.
- Setup problems: if `git config user.name` is empty, ask the user their name and run `tb setup --name "<Name>"`.
  If `node` is missing, install Node.js LTS (Windows: `winget install OpenJS.NodeJS.LTS`).
<!-- team-brain:core:end -->

## Team rules
_Team-specific rules go here. Edit freely._
