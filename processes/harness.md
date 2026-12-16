# Project harness

One set of rules, commands and memory that **every agent** working on a
project shares: Claude, Codex, the reviewer and the tester read the same files.

## Start or equip a project

On the Scrum board, press **Project**:

- **New project**: name, parent folder (defaults to the folder next to this
  workspace), stack (Node, Python or generic) and a description. Mr. Mak
  creates the folder, the harness, a README, a starter test, a Git repository
  and a first commit on `main`, then pins the project.
- **Equip an existing project**: adds only what is missing. Existing files are
  never overwritten; `.gitignore` gets the missing lines appended.

## What the harness contains

| File | Role |
| --- | --- |
| `AGENTS.md` | The rulebook: before you start, commands, branches, roles, never, after the task. Codex reads it natively. |
| `CLAUDE.md` | `@AGENTS.md`: Claude imports the same rules. |
| `harness.json` | Machine-readable: `commands.install/dev/test/lint/build`, `branches.base/production`, `protected` paths, `definitionOfDone`. |
| `memory/` | Shared memory: `conventions.md`, `pitfalls.md`, `decisions/` (ADR), `delivered.md`. |
| `.agents/skills`, `.claude/skills` | `mr-review`, `qa-testing`, `project-memory` for both agents. |
| `.env.example` | Variable names only. Real secrets stay in `.env`, ignored by Git. |

## How Mr. Mak uses it

- **Developer brief**: names `AGENTS.md`, the commands and the harness
  Definition of Done; the story branch starts from `branches.base`.
- **Review**: before the reviewer reads the diff, Mr. Mak scans it itself.
  A possible secret in an added line is a **blocker** (the review cannot
  approve); a change to a protected path is **major**. `.env.example` is
  skipped.
- **Tests**: the command is the story's, else `harness.json`'s `commands.test`,
  else the board's.
- **Merged**: the story is appended to `memory/delivered.md` (date, title,
  criteria, branch, review and test rounds).
- Agents record conventions, pitfalls and decisions with the
  `project-memory` skill, in the same change as the code.
