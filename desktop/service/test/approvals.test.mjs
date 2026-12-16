import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Approvals } from '../approvals.mjs';
import { readPrompt } from '../terminal-prompt.mjs';

// A chat whose screen shows a permission menu until it receives Enter or Esc.
function chat() {
  const state = { selected: 0, visible: true, keys: [] };
  const screen = () => state.visible ? ['Bash command', '  npm install three', 'Do you want to proceed?', ...['Yes', 'No, and tell Claude what to do'].map((label, i) => `${i === state.selected ? '❯' : ' '} ${i + 1}. ${label}`)].join('\n') : 'Working…';
  const sessions = {
    get: () => ({ name: 'Export CSV', agent: 'claude', process: state }),
    read: async () => ({ screen: screen() }),
    keys: (_id, key) => { state.keys.push(key); if (key === '\x1b[B') state.selected++; if (key === '\x1b[A') state.selected--; if (key === '\r' || key === '\x1b') state.visible = false; },
  };
  return { state, sessions };
}

test('an answer is logged with its source, question, command and chosen option; nothing when it fails', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'mrmak-approvals-'));
  const { sessions } = chat(), changed = [];
  const approvals = await new Approvals({ stateDir, sessions, changed: entry => changed.push(entry), now: () => new Date('2026-12-17T10:00:00Z') }).init();
  await assert.rejects(approvals.answer({ source: 'phone', id: 'c1', promptId: 'stale', choice: 0 }), /changed or was already answered/);
  assert.equal(approvals.list().length, 0);
  const prompt = await readPrompt(sessions, 'c1');
  await approvals.answer({ source: 'phone', device: 'iPhone\nof Sadou', id: 'c1', promptId: prompt.id, choice: 0 });
  const [entry] = approvals.list();
  assert.deepEqual({ ...entry, id: undefined }, { id: undefined, at: '2026-12-17T10:00:00.000Z', source: 'phone', device: 'iPhone of Sadou', chatId: 'c1', chat: 'Export CSV', agent: 'claude', question: 'Do you want to proceed?', detail: 'Bash command — npm install three', answer: 'Yes' });
  assert.equal(changed.length, 1);
  assert.deepEqual(JSON.parse(await readFile(path.join(stateDir, 'approvals.json'), 'utf8')).items[0].answer, 'Yes');
  assert.deepEqual(approvals.summary('2026-12-17T00:00:00Z'), { total: 1, phone: 1, refused: 0 });
  assert.deepEqual(approvals.summary('2026-12-18T00:00:00Z'), { total: 0, phone: 0, refused: 0 });
});

test('a refusal and a cancel are logged with their option', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'mrmak-approvals-'));
  const approvals = await new Approvals({ stateDir, sessions: chat().sessions }).init();
  for (const choice of [1, 'cancel']) {
    const { sessions } = chat(); approvals.sessions = sessions;
    const prompt = await readPrompt(sessions, 'c2');
    await approvals.answer({ source: 'desktop', id: 'c2', promptId: prompt.id, choice });
  }
  assert.deepEqual(approvals.list().map(item => item.answer), ['Cancelled', 'No, and tell Claude what to do']);
  assert.equal(approvals.summary('2000-01-01').refused, 2);
  assert.equal(approvals.list({ chatId: 'other' }).length, 0);
});
