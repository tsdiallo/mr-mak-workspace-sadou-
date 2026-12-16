import { execFile, spawn } from 'node:child_process';
import os from 'node:os';
import { createInterface } from 'node:readline';

// Game Mode keeps Mr. Mak out of the way while a game runs: agents drop to a
// lower CPU priority (and back afterwards), Mr. Mak stops bringing its windows to
// the front, and questions reach the phone only. Off, Auto (a full-screen game
// is detected on Windows) or On.
export const MODES = ['off', 'auto', 'on'];
// Full-screen apps that are not games: browsers, players and the like.
export const DEFAULT_IGNORED = ['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vlc', 'mpc-hc64', 'potplayermini64', 'powerpnt', 'teams', 'ms-teams', 'zoom', 'explorer', 'mr. mak workspace', 'mr-mak-workspace'];
const name = value => String(value || '').toLowerCase().replace(/\.exe$/, '').trim();

// Windows reports what Focus Assist sees (SHQueryUserNotificationState):
// 2 = a full-screen app, 3 = a full-screen Direct3D game; plus the foreground
// process name. One long-lived PowerShell prints a JSON line every few seconds,
// rather than a new process per check while the game runs.
const WINDOWS_PROBE = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -Namespace MrMak -Name Native -MemberDefinition @'
[DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint pid);
'@
while ($true) {
  $state = 0; [void][MrMak.Native]::SHQueryUserNotificationState([ref]$state)
  $id = 0; [void][MrMak.Native]::GetWindowThreadProcessId([MrMak.Native]::GetForegroundWindow(), [ref]$id)
  $process = if ($id) { (Get-Process -Id $id -ErrorAction SilentlyContinue).ProcessName } else { '' }
  [Console]::Out.WriteLine((@{ state = $state; foreground = "$process" } | ConvertTo-Json -Compress))
  Start-Sleep -Seconds 5
}`;

export function windowsDetector({ spawnProcess = spawn } = {}) {
  let child = null, latest = null;
  return {
    start(onSample) {
      child = spawnProcess('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_PROBE], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      createInterface({ input: child.stdout }).on('line', line => { try { latest = JSON.parse(line); onSample(latest); } catch { /* A partial line. */ } });
      child.on('exit', () => { child = null; });
    },
    stop() { child?.kill(); child = null; },
    latest: () => latest,
  };
}

// Is this sample a game? A Direct3D full screen always is; a plain full-screen
// app is when its process is not on the ignore list; a listed game is whenever
// it has the foreground.
export function isGame(sample, { games = [], ignored = DEFAULT_IGNORED } = {}) {
  if (!sample) return null;
  const foreground = name(sample.foreground);
  if (foreground && games.map(name).includes(foreground)) return { reason: 'listed', app: foreground };
  if (sample.state === 3) return { reason: 'fullscreen-3d', app: foreground || null };
  if (sample.state === 2 && foreground && !ignored.map(name).includes(foreground)) return { reason: 'fullscreen', app: foreground };
  return null;
}

// Every process under a chat's terminal, so the agent and its tools all slow down.
export async function processTree(pid, { platform = process.platform, run = execFile } = {}) {
  const pairs = await new Promise((resolve, reject) => {
    if (platform === 'win32') run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout));
    else run('ps', ['-A', '-o', 'pid=,ppid='], { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
  const children = new Map();
  for (const line of pairs.split(/\r?\n/)) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (child > 0 && parent > 0 && child !== parent) children.set(parent, [...children.get(parent) || [], child]);
  }
  const result = [pid];
  for (let index = 0; index < result.length && result.length < 500; index++) for (const child of children.get(result[index]) || []) if (!result.includes(child) && child !== process.pid) result.push(child);
  return result;
}

export class GameMode {
  constructor({ sessions, settings, changed = () => {}, onActive = () => {}, detector = process.platform === 'win32' ? windowsDetector() : null, setPriority = os.setPriority, tree = processTree, now = () => new Date() }) {
    Object.assign(this, { sessions, settings, changed, onActive, detector, setPriority, tree, now });
    this.state = { active: false, reason: null, app: null, since: null, slowed: 0 };
    this.lowered = new Set();
  }
  mode() { const value = this.settings().gameMode; return MODES.includes(value) ? value : 'auto'; }
  start() {
    this.detector?.start(sample => { void this.sample(sample).catch(() => {}); });
    // A chat opened during a game starts slowed too.
    this.sessions.on?.('session', session => { if (this.state.active && session.status === 'running' && !this.lowered.has(session.id)) void this.lower().catch(() => {}); });
    void this.update().catch(() => {});
    return this;
  }
  close() { this.detector?.stop(); void this.restore().catch(() => {}); }
  status() { return { mode: this.mode(), detection: !!this.detector, ...this.state }; }
  async sample(sample) { this.lastSample = sample; await this.update(); }
  async update() {
    const mode = this.mode();
    const settings = this.settings();
    const game = mode === 'on' ? { reason: 'manual', app: null } : mode === 'auto' ? isGame(this.lastSample, { games: settings.gameApps || [], ignored: [...DEFAULT_IGNORED, ...(settings.gameIgnored || [])] }) : null;
    if (!!game === this.state.active && (!game || (game.reason === this.state.reason && game.app === this.state.app))) return this.status();
    if (game) {
      const starting = !this.state.active;
      this.state = { ...this.state, active: true, reason: game.reason, app: game.app, since: starting ? this.now().toISOString() : this.state.since };
      if (starting) { await this.lower(); this.onActive(true); }
    } else {
      this.state = { active: false, reason: null, app: null, since: null, slowed: 0 };
      await this.restore(); this.onActive(false);
    }
    this.changed(this.status());
    return this.status();
  }
  // Below normal on Windows, nice 10 elsewhere; failures (a process that ended) are skipped.
  async lower() {
    let count = 0;
    for (const session of this.sessions.list()) {
      const pid = this.sessions.get(session.id)?.process?.pid;
      if (!pid || session.agent === 'shell') continue;
      for (const target of await this.tree(pid).catch(() => [pid])) { try { this.setPriority(target, os.constants.priority.PRIORITY_BELOW_NORMAL); count++; } catch { /* gone */ } }
      this.lowered.add(session.id);
    }
    this.state.slowed = count;
  }
  async restore() {
    for (const id of this.lowered) {
      let pid; try { pid = this.sessions.get(id)?.process?.pid; } catch { continue; }
      if (!pid) continue;
      for (const target of await this.tree(pid).catch(() => [pid])) { try { this.setPriority(target, os.constants.priority.PRIORITY_NORMAL); } catch { /* gone */ } }
    }
    this.lowered.clear();
  }
}
