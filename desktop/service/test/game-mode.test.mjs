import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import os from 'node:os';
import { GameMode, isGame, processTree, windowsDetector } from '../game-mode.mjs';

const { PRIORITY_BELOW_NORMAL: LOW, PRIORITY_NORMAL: NORMAL } = os.constants.priority;

test('a full-screen game counts, a full-screen browser does not, a listed game always does', () => {
  assert.deepEqual(isGame({ state: 3, foreground: 'EldenRing' }), { reason: 'fullscreen-3d', app: 'eldenring' });
  assert.deepEqual(isGame({ state: 2, foreground: 'RocketLeague.exe' }), { reason: 'fullscreen', app: 'rocketleague' });
  assert.equal(isGame({ state: 2, foreground: 'chrome' }), null, 'F11 in a browser is not a game');
  assert.equal(isGame({ state: 2, foreground: 'obs64' }, { ignored: ['OBS64.exe'] }), null);
  assert.equal(isGame({ state: 5, foreground: 'Code' }), null);
  assert.deepEqual(isGame({ state: 5, foreground: 'Factorio' }, { games: ['factorio.exe'] }), { reason: 'listed', app: 'factorio' }, 'a windowed game on the list');
  assert.equal(isGame(null), null);
});

test('the Windows probe reads one JSON line per sample from a single PowerShell', () => {
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = () => { child.killed = true; };
  const calls = [], samples = [];
  const detector = windowsDetector({ spawnProcess: (file, args, options) => { calls.push({ file, args, options }); return child; } });
  detector.start(sample => samples.push(sample));
  child.stdout.write('{"state":3,"foreground":"game"}\nnot json\n{"state":5,"foreground":"Code"}\n');
  return new Promise(resolve => setImmediate(() => {
    assert.equal(calls.length, 1); assert.equal(calls[0].file, 'powershell.exe'); assert.equal(calls[0].options.windowsHide, true);
    assert.match(calls[0].args.at(-1), /SHQueryUserNotificationState/);
    assert.deepEqual(samples, [{ state: 3, foreground: 'game' }, { state: 5, foreground: 'Code' }]);
    detector.stop(); assert.equal(child.killed, true); resolve();
  }));
});

test('the process tree follows children from a terminal, on Windows and elsewhere', async () => {
  const listing = '10 1\n11 10\n12 11\n13 10\n20 1\n';
  assert.deepEqual(await processTree(10, { platform: 'linux', run: (file, args, options, done) => { assert.equal(file, 'ps'); done(null, listing); } }), [10, 11, 13, 12]);
  assert.deepEqual(await processTree(10, { platform: 'win32', run: (file, args, options, done) => { assert.equal(file, 'powershell.exe'); done(null, listing.replace(/\n/g, '\r\n')); } }), [10, 11, 13, 12]);
});

function fixture(settings, setPriority) {
  const sessions = new EventEmitter(), chats = new Map([['a', { id: 'a', agent: 'claude', status: 'running', process: { pid: 100 } }], ['b', { id: 'b', agent: 'codex', status: 'running', process: { pid: 200 } }], ['s', { id: 's', agent: 'shell', status: 'running', process: { pid: 300 } }]]);
  sessions.list = () => [...chats.values()]; sessions.get = id => chats.get(id);
  const priorities = [], changes = [], active = [];
  const game = new GameMode({ sessions, settings: () => settings, detector: null, changed: state => changes.push(state), onActive: value => active.push(value),
    setPriority: setPriority || ((pid, value) => priorities.push([pid, value])), tree: async pid => [pid, pid + 1], now: () => new Date('2026-12-17T21:00:00Z') }).start();
  return { game, sessions, chats, priorities, changes, active };
}

test('a detected game slows agent chats and their children; leaving the game restores them', async () => {
  const settings = { gameMode: 'auto' }, fx = fixture(settings);
  await fx.game.sample({ state: 5, foreground: 'Code' });
  assert.equal(fx.game.state.active, false); assert.equal(fx.priorities.length, 0);
  await fx.game.sample({ state: 3, foreground: 'Cyberpunk2077' });
  assert.deepEqual(fx.game.status(), { mode: 'auto', detection: false, active: true, reason: 'fullscreen-3d', app: 'cyberpunk2077', since: '2026-12-17T21:00:00.000Z', slowed: 4 });
  assert.deepEqual(fx.priorities, [[100, LOW], [101, LOW], [200, LOW], [201, LOW]], 'the local shell is left alone');
  assert.deepEqual(fx.active, [true]);
  await fx.game.sample({ state: 3, foreground: 'Cyberpunk2077' });
  assert.equal(fx.priorities.length, 4, 'the same game does not slow again');
  // A chat opened during the game is slowed too.
  fx.chats.set('c', { id: 'c', agent: 'claude', status: 'running', process: { pid: 400 } });
  fx.sessions.emit('session', fx.chats.get('c')); await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.ok(fx.priorities.some(([pid, value]) => pid === 400 && value === LOW));
  fx.priorities.length = 0;
  await fx.game.sample({ state: 5, foreground: 'explorer' });
  assert.equal(fx.game.state.active, false); assert.deepEqual(fx.active, [true, false]);
  assert.deepEqual(fx.priorities.filter(([, value]) => value === NORMAL).map(([pid]) => pid).sort(), [100, 101, 200, 201, 400, 401]);
});

test('On forces Game Mode without detection, Off ignores games, and a vanished process is skipped', async () => {
  const settings = { gameMode: 'on' }, set = [];
  const fx = fixture(settings, (pid, value) => { if (pid === 201) throw new Error('ESRCH'); set.push([pid, value]); });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(fx.game.state.reason, 'manual'); assert.equal(fx.game.state.slowed, 3);
  settings.gameMode = 'off';
  await fx.game.sample({ state: 3, foreground: 'game' });
  assert.equal(fx.game.state.active, false);
  settings.gameMode = 'auto'; settings.gameApps = ['factorio'];
  await fx.game.sample({ state: 5, foreground: 'factorio' });
  assert.equal(fx.game.state.reason, 'listed');
});
