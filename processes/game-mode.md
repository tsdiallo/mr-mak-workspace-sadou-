# Game Mode

Settings → Game Mode: Automatic (default), On or Off.

- **Automatic** (Windows): one background PowerShell checks every 5 seconds what
  Windows Focus Assist sees. A full-screen Direct3D game, a full-screen app that
  is not a browser or video player, or a game named in *Games to always detect*
  that has the foreground turns Game Mode on. It turns off within seconds of
  leaving the game.
- **On**: Game Mode stays on until turned off (the only way on macOS and Linux).

While it is on:

- Agent chats and every process under them run at below-normal priority
  (`nice 10` on macOS and Linux); new chats too. Normal priority comes back
  when the game ends. The local shell is left alone.
- During a detected game Mr. Mak does not bring its windows to the front; the
  view still changes for when you return.
- Local read-aloud is unloaded.
- The phone shows a banner, and questions keep reaching it as notifications;
  answer them from the Sprint view or the chat.
