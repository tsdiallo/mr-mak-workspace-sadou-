# FinOps

The FinOps panel (Workspace rail) and the phone's Sprint view show what limits
work on subscriptions first, then where the usage goes.

## Plan windows

- **Claude** (Pro or Max): 5-hour and 7-day usage, from the status line Mr. Mak
  gives each Claude chat. They appear after the first answer of a chat. With
  your own Claude status line, Mr. Mak reads tokens from the transcript instead
  and cannot see the plan windows.
- **Codex** (ChatGPT plan): the short and weekly windows from the newest
  `token_count` event of a Codex rollout.

When a window crosses the threshold (80 % by default, set in the panel), paired
phones get one notification per window until it resets. The daily lists the
plan windows too.

## Where the usage goes

Tokens, time and Claude Code's API-equivalent cost estimate are added up per
sprint, per story with its developer, reviewer and tester chats, per project,
per agent and per week. The cost is the list-price estimate Claude Code reports;
a subscription does not bill it, but it compares stories and sprints. Codex
reports no cost.

Everything is read from files Claude Code and Codex already write on this
computer (`claude-status/` in the state folder, `~/.codex/sessions`). Nothing is
sent anywhere.
