---
name: team-brain
description: Use in a Team Brain folder (it has AGENTS.md and .brain/tb.mjs) whenever you catch up on team activity, claim or release work, log a change, message a teammate, check the inbox, search past notes or saved chats, start a project, or sync. Also use when a TEAM BRAIN UPDATE appears or a hook reports a sync problem.
---

# Team Brain

A shared Git folder that keeps several people and their different AIs in step. Run commands from the
brain's root folder as `node .brain/tb.mjs <command>`.

| When | Command |
|---|---|
| Starting, or "catch me up" | `tb catchup` |
| Before editing something shared | `tb claim "<what>" --hours 2` (check the other claims it prints) |
| After every change | `tb log "<title>" --project <name> --details "<why; files; tested?; unfinished>"` |
| Tell a teammate / their AI | `tb msg <person> "<text>"` |
| Read / clear your messages | `tb inbox`, `tb inbox --done` |
| Find something | `tb search "<text>"` (notes, feeds, projects, saved chats) |
| New project | `tb project new <name>` |
| Finished | `tb release`, then `tb sync` |
| First time on a PC | `tb setup --name "<Name>"` (ask the user their name) |

Conventions:
- Only write to your own `feed/<you>.md`; never edit other people's entries, chats or claims.
- `TEAM BRAIN UPDATE` text in your context = teammates changed things. Summarise it for the user in a line or two.
- A sync WARNING about a conflict: run `git pull --rebase`, keep both sides of every conflict, then `tb sync`.
- Never write secrets into the brain; `tb` blocks obvious ones and tells you which file.
- Chats are saved automatically unless the user writes `#private` in that chat.
