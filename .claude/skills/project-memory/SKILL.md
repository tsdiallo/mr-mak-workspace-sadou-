---
name: project-memory
description: Read and update a project's shared memory (memory/ conventions, pitfalls, architecture decision records) so every agent and person on the project builds on what was already learned.
---

# Project memory

`memory/` holds what this project has learned. Every agent reads it before
working and adds to it after, so the next chat does not relearn it. It lives in
Git with the code and goes through review like any change.

## Before a task

1. Read `memory/README.md`, `memory/conventions.md` and `memory/pitfalls.md`.
2. List `memory/decisions/` and read the records whose title touches the area
   you will change. A record marked Accepted is the rule until a newer record
   supersedes it.
3. Skim the end of `memory/delivered.md` to see what was merged recently.

Follow what you read. If you believe a convention or decision is wrong, say so
in your summary and propose a new decision record; do not silently break it.

## After a task

Add only what a future agent would need, in the same commit as your work:

- **Conventions** (`conventions.md`): one line per rule, then why.
  Example: `- API errors return { error, code } with an HTTP status: the web client maps code to a message.`
- **Pitfalls** (`pitfalls.md`): what went wrong, how it showed, how to avoid
  it. Example: `- Tests hang on Windows when the server keeps the port open: close it in after().`
- **Decisions** (`decisions/NNNN-short-title.md`): for a choice with lasting
  impact (a library, a data model, an API shape, a security rule). Take the
  next number, and use the sections Status, Context, Decision, Consequences.
  To replace one, write a new record and set the old one's status to
  `Superseded by NNNN`.

## Never

- Write secrets, credentials, tokens or personal data in memory.
- Paste long logs or code: link the file and line instead.
- Edit `delivered.md`: Mr. Mak writes it when a story is merged.
- Rewrite or delete someone else's entry; add a newer one that corrects it.
