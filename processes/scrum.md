# Scrum board

The Scrum panel (first button of the Workspace rail) plans agent work in sprints.
Everything is a plain file, so people and agents read the same state.

| File | Content |
| --- | --- |
| `scrum/board.json` | Sprints, stories, statuses and the Definition of Done |
| `scrum/stories/<date>-<title>-<id>.md` | The brief a story chat starts from |
| `scrum/daily/<date>.md` | One daily summary per day |
| `scrum/retro/<date>-<sprint>.md` | The retro written when a sprint closes |
| `scrum/reviews/<story>/round-<n>.{diff,md,json}` | The diff, brief and verdict of each review round |
| `scrum/qa/<story>/round-<n>.{md,json,log}` | The tester's brief and report, and the log of Mr. Mak's own test run |

## Flow

1. Write stories in the backlog with acceptance criteria and points.
2. Create a sprint with a goal and dates, start it, and plan stories into it.
3. **Start with Claude / Codex** writes the story brief and opens a chat that
   reads it. The story moves to *In progress* and the card shows the chat state.
4. When the chat finishes a turn, the story moves to *Review*. Check the
   result against the acceptance criteria, then move it to *Done*.
5. **Daily** writes what finished in the last 24 hours, what is in progress,
   what waits for review and which chats wait for the person. It also writes
   itself once a day at the chosen time (09:00 by default) while Mr. Mak runs,
   and paired phones get a notification that opens the Sprint view.
6. **Close sprint** writes the retro (delivered and unfinished work, cycle
   time, stories sent back from review, velocity across sprints, and the three
   retro questions), then returns unfinished stories to the backlog.
   **Retro** shows a preview before closing.

## On the phone

The Sprint button shows the active sprint: move cards after review, start a
story (with the phone's own bypass setting), open its chat and read the daily.
Planning, editing stories and closing sprints stay on the computer.

## For agents working on a story

- Read the brief named in the first message before changing anything.
- Meet every acceptance criterion and the Definition of Done in the brief.
- Finish with a short summary: what changed, how each criterion is met, and
  anything left open. Do not edit `scrum/board.json` yourself; the person moves
  the card after review.

## Approvals

Every answer given to an agent's question through Mr. Mak's buttons, on the
computer or the phone, is recorded with the time, the device, the chat, the
question, the command and the option chosen (state folder, `approvals.json`,
outside Git). **Approvals** in the Scrum panel and on the phone's Sprint view
lists them; the daily counts the last 24 hours. Keys typed straight into a
terminal are not seen, and a free-text answer is logged without its text.
On the phone, a story whose chat waits for you shows **Answer**: the question
and its options open on the card, without opening the chat.

## Language

Settings → Appearance → Language: Automatic (system), Français or English. The
choice also sets the language of the daily, the retro and phone notifications.

## Merge request review

1. A story chat works on its own branch, `story/<title>-<id>`, created from the
   base branch (Settings at the bottom of the board, `main` by default). It
   commits there and never merges. A story can name another project folder;
   its chats run there and the review files stay in this workspace.
2. When the story reaches Review, Mr. Mak computes the diff of the branch
   against its base itself (or, without a branch, the uncommitted changes) and
   opens an independent reviewer chat: the other agent by default (Codex
   reviews Claude, and the reverse). The reviewer follows the `mr-review`
   skill and writes a JSON verdict: each acceptance criterion with evidence,
   findings graded blocker / major / minor, and out-of-scope files.
3. An approval with an unmet or unassessed criterion or a blocker becomes
   "changes". Changes send the story back to In progress and paste the
   findings into the developer chat; its next finished turn starts the next
   round. After 3 rounds of changes the story waits for the person.
4. An approved review starts the acceptance tests (below). The story stays in
   Review until they pass. Reviewers may comment on a GitHub or GitLab merge
   request through a connector, never approve or merge it.

Turn automatic reviews off at the bottom of the board to start them by hand
with **Review** on a card.

## Acceptance tests and the production gate

1. After an approved review, a tester chat (the other agent by default, else
   Claude) follows the `qa-testing` skill: one or more tests per acceptance
   criterion, test files only, committed on the story branch, and a JSON report
   mapping each criterion to its tests. It may use Playwright, a browser or API
   connectors for end-to-end checks.
2. Mr. Mak then checks the round itself:
   - the report covers every criterion with a passing test;
   - the tester changed test files only (`git diff` since the round started);
   - the **test command** (bottom of the board, or per story, for example
     `npm ci && npm test`) passes on a throwaway Git worktree of the branch,
     never in the developer's folder. Output goes to `round-<n>.log`.
3. A pass shows "Tests passed · ready for production". A fail sends the story
   back to its developer chat with the reasons and the log; the review and the
   tests run again on the next finished turn. Without a test command the round
   cannot be verified and waits for the person.
4. **Production gate**: with the gate on, **Merged** appears only when the
   review is approved and the tests passed; the API refuses Done otherwise. The
   person merges into the production branch (`main` by default) and presses
   Merged. "Merge anyway" records `forcedMerge` on the story and in the retro.

The test command runs as typed, in a shell, on the person's computer: set it
like any script you would run yourself.

Projects equipped with the [harness](harness.md) give every agent the same
rules, commands and memory; the review adds Mr. Mak's own secret and
protected-path check.
