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
| `.agents/skills`, `.claude/skills` | `mr-review`, `qa-testing`, `project-memory` and `methode-prompting-poteto` for both agents. |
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

## Language

With Mr. Mak set to French, everything it writes for the agents and the
project is French: `AGENTS.md`, `CLAUDE.md`, `memory/`, the Definition of Done
in `harness.json` (which also records `"language": "fr"`), the developer,
reviewer and tester briefs, their first prompt, the corrections sent back, the
harness check findings and `memory/delivered.md`. JSON keys and verdict values
stay as they are (`approve`, `changes`, `pass`, `fail`).

## Working method

Every agent follows the `methode-prompting-poteto` skill (in French). Mr. Mak
applies it in its own messages:

- **Developer brief**: restate the goal and criteria first, smallest usable
  version end to end, details settled with defaults, nothing "done" without
  proof.
- **Later list**: each story gets a `….later.md` file next to its brief. The
  developer writes ideas beyond the criteria there, one per line starting with
  `- `. When the turn ends, Mr. Mak adds each new idea to the backlog (same
  project, linked to the story) and empties the list.
- **Review corrections**: "change only what this review names, keep everything
  else identical", with the proof for each point.
- **Verdicts and test reports**: criteria are met only with evidence (file and
  line, test name), as before.
