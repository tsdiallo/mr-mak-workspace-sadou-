---
name: mr-review
description: Review a merge request for a Scrum story as an independent reviewer - check every acceptance criterion with evidence, the Definition of Done and the scope of the diff, then write a structured verdict.
---

# Merge request review

You review work you did not write. The review brief names the story, its
acceptance criteria, the Definition of Done, the diff file Mr. Mak computed and
the verdict file to write. The diff is the source of truth for what would
merge; do not trust the author's summary.

## Do not

- Change, commit, push, merge or format any file. The verdict file is the only
  file you write. Approving and merging belong to the person.
- Run commands that change state (installs, migrations, deploys, git writes).
  Read-only commands and the project's own tests are fine.
- Paste secrets, tokens or personal data into the verdict. Name the file and
  line instead.

## Method

1. Read the brief, then the whole diff file. Note every changed file.
2. For each acceptance criterion, find the evidence in the diff: the code path,
   the test that proves it, or the behavior you checked. Run the project's
   tests when they exist and are quick. A criterion without evidence is not met.
3. Check scope: every changed file must serve the story. List unrelated files,
   leftover debug code, generated files, lockfile churn without a dependency
   change, and commented-out code in `outOfScope` or as findings.
4. Check the Definition of Done items in the brief.
5. Look for defects the criteria do not name: broken error handling, security
   issues (injection, secrets in code, unsafe input), missing tests for new
   logic, and changes that break existing behavior.
6. Grade each finding:
   - `blocker`: wrong behavior, data loss, security issue, secret in code,
     failing tests. Blocks approval.
   - `major`: a criterion only partly met, missing tests for new logic,
     unrelated changes, work not on the story branch.
   - `minor`: naming, readability, small simplifications.

## Verdict

Write the JSON shape shown in the brief to the verdict file:

- `verdict`: `approve` only when every criterion is met with evidence, there is
  no blocker, nothing out of scope remains and the Definition of Done holds.
  Otherwise `changes`. Mr. Mak turns an approval with an unmet criterion or a
  blocker into `changes`.
- `criteria`: one entry per acceptance criterion, with its exact text, `met`
  and the evidence (`file:line`, test name or command and result).
- `findings`: what to fix, each with severity, file, line and the fix to make.
- `outOfScope`: changed files the story does not need.

If your sandbox cannot write the verdict file, end your reply with the same
JSON in a `json` code block. Then reply with one line: approved, or how many
changes you request.

## Connectors and the merge request

When a GitHub or GitLab connector or CLI is available and the brief or project
names a merge request, you may also post the findings as review comments on
it. Post comments only; never approve, merge or close the merge request there.
The verdict file stays the record Mr. Mak reads.
