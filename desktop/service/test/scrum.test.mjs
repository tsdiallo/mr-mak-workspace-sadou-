import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Scrum } from '../scrum.mjs';

async function fixture() {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'mrmak-scrum-'));
  const sessions = new EventEmitter(), chats = new Map(), created = [];
  sessions.get = id => { const chat = chats.get(id); if (!chat) throw new Error('Chat not found'); return chat; };
  sessions.create = async options => { created.push(options); const chat = { id: `chat-${created.length}`, name: options.name, agent: options.agent, status: 'running', activity: 'working', completionVersion: 0 }; chats.set(chat.id, chat); return chat; };
  let clock = new Date('2026-12-17T09:00:00Z');
  const scrum = await new Scrum({ repo, sessions, now: () => clock }).init(); scrum.close();
  return { repo, sessions, chats, created, scrum, tick: ms => { clock = new Date(clock.getTime() + ms); } };
}

test('a story lives in the backlog until a sprint takes it, and the board is a plain file', async () => {
  const { repo, scrum } = await fixture();
  const story = await scrum.saveStory({ title: 'Login page', acceptance: ['Shows an error on a wrong password', ''], points: 3, status: 'doing' });
  assert.equal(story.status, 'backlog', 'no sprint: always backlog');
  assert.deepEqual(story.acceptance, ['Shows an error on a wrong password']);
  const sprint = await scrum.saveSprint({ name: 'Sprint 1', goal: 'Sign-in works', start: '2026-12-17', end: '2026-12-31', status: 'active' });
  const planned = await scrum.saveStory({ id: story.id, sprintId: sprint.id });
  assert.equal(planned.status, 'todo');
  assert.equal((await scrum.move(story.id, 'done')).doneAt, '2026-12-17T09:00:00.000Z');
  const saved = JSON.parse(await readFile(path.join(repo, 'scrum/board.json'), 'utf8'));
  assert.equal(saved.stories[0].status, 'done'); assert.equal(saved.sprints[0].goal, 'Sign-in works');
  assert.equal((await scrum.saveStory({ title: 'No status given', status: null })).status, 'backlog');
  await assert.rejects(scrum.saveStory({ title: '' }), /title/);
  await assert.rejects(scrum.saveStory({ title: 'X', points: 2.5 }), /whole number/);
  await assert.rejects(scrum.move(story.id, 'lost'), /Unknown status/);
  await assert.rejects(scrum.saveSprint({ start: '2026-12-31', end: '2026-12-01' }), /ends after/);
});

test('activating a sprint closes the previous active one', async () => {
  const { scrum } = await fixture();
  const first = await scrum.saveSprint({ status: 'active' }), second = await scrum.saveSprint({ status: 'active' });
  const state = scrum.state();
  assert.equal(state.activeSprintId, second.id);
  assert.equal(state.sprints.find(item => item.id === first.id).status, 'closed');
  assert.match(state.sprints.find(item => item.id === first.id).retro, /^scrum\/retro\//);
});

test('starting a story writes its brief, opens a linked chat, and a finished turn moves it to review', async () => {
  const { repo, scrum, sessions, chats, created } = await fixture();
  const sprint = await scrum.saveSprint({ status: 'active' });
  const story = await scrum.saveStory({ title: 'Export to CSV', description: 'Users export the table.', acceptance: ['A CSV downloads'], sprintId: sprint.id });
  await assert.rejects(scrum.start(story.id, { agent: 'shell' }), /Claude or Codex/);
  const { story: started } = await scrum.start(story.id, { agent: 'claude', bypass: true });
  assert.equal(started.status, 'doing'); assert.equal(started.chat.name, 'Export to CSV');
  assert.equal(created[0].bypass, true);
  assert.match(created[0].initialPrompt, /^Work on the user story in `scrum\/stories\/2026-12-17-export-to-csv-[a-f0-9]{8}\.md`/);
  assert.doesNotMatch(created[0].initialPrompt, /["\n]/, 'a CLI argument: one line, no double quotes');
  const brief = await readFile(path.join(repo, started.brief), 'utf8');
  assert.match(brief, /# Export to CSV/); assert.match(brief, /- \[ \] A CSV downloads/); assert.match(brief, /## Definition of Done/);
  await assert.rejects(scrum.start(story.id, { agent: 'claude' }), /already has a chat/);
  const chat = chats.get(started.chatId);
  sessions.emit('session', chat); await scrum.saves;
  assert.equal(scrum.story(story.id).status, 'doing', 'no finished turn yet');
  chat.completionVersion = 1; chat.activity = 'idle'; sessions.emit('session', chat);
  await new Promise(resolve => setImmediate(resolve)); await scrum.saves;
  assert.equal(scrum.story(story.id).status, 'review');
});

test('the daily lists done, in progress, review and chats waiting for the person', async () => {
  const { repo, scrum, chats, tick } = await fixture();
  const sprint = await scrum.saveSprint({ name: 'Sprint 2', goal: 'Ship export', status: 'active' });
  const a = await scrum.saveStory({ title: 'Old work', sprintId: sprint.id, points: 2 });
  await scrum.move(a.id, 'done'); tick(30 * 60 * 60 * 1000);
  const b = await scrum.saveStory({ title: 'Fresh work', sprintId: sprint.id, points: 5 });
  await scrum.move(b.id, 'done');
  const c = await scrum.saveStory({ title: 'Needs approval', sprintId: sprint.id, points: 3 });
  await scrum.start(c.id, { agent: 'codex' }); chats.get('chat-1').activity = 'waiting';
  await scrum.saveStory({ title: 'Elsewhere' });
  const daily = scrum.daily();
  assert.deepEqual(daily.counts, { done: 1, doing: 1, review: 0, blocked: 1 });
  assert.deepEqual(daily.points, { total: 10, done: 7 });
  assert.match(daily.markdown, /\*\*Sprint 2\*\* — Ship export/);
  assert.match(daily.markdown, /## Done since yesterday\n\n- Fresh work \(5 pts\)\n/);
  assert.doesNotMatch(daily.markdown, /Old work|Elsewhere/);
  assert.match(daily.markdown, /## Blocked · waiting for you\n\n- Needs approval \(3 pts\) — chat: Needs approval/);
  const saved = await scrum.saveDaily();
  assert.equal(await readFile(path.join(repo, saved.path), 'utf8'), daily.markdown);
});

test('closing a sprint writes its retro, records velocity and returns unfinished stories to the backlog', async () => {
  const { repo, scrum, tick } = await fixture();
  const previous = await scrum.saveSprint({ name: 'Sprint 0', status: 'active' });
  const early = await scrum.saveStory({ title: 'Warm-up', sprintId: previous.id, points: 2 });
  await scrum.move(early.id, 'done'); await scrum.saveSprint({ id: previous.id, status: 'closed' });
  const sprint = await scrum.saveSprint({ name: 'Sprint 1', goal: 'Ship export', status: 'active' });
  const a = await scrum.saveStory({ title: 'Export', sprintId: sprint.id, points: 5 });
  await scrum.move(a.id, 'doing'); tick(6 * 3600000); await scrum.move(a.id, 'review');
  await scrum.move(a.id, 'doing'); tick(4 * 3600000); await scrum.move(a.id, 'done');
  const b = await scrum.saveStory({ title: 'Import', sprintId: sprint.id, points: 3 });
  const preview = scrum.retro(sprint.id);
  assert.deepEqual(preview.points, { total: 8, done: 5 });
  assert.equal(preview.cycleHours, 10); assert.equal(preview.reworked, 1);
  assert.match(preview.markdown, /- Velocity: 5 points · previous sprints: Sprint 0 2/);
  assert.match(preview.markdown, /## Not finished · back to the backlog\n\n- Import \(3 pts\)/);
  const closed = await scrum.saveSprint({ id: sprint.id, status: 'closed' });
  assert.equal(closed.velocity, 5); assert.equal(closed.committed, 8);
  assert.match(await readFile(path.join(repo, closed.retro), 'utf8'), /# Retro · Sprint 1/);
  const carried = scrum.story(b.id);
  assert.equal(carried.status, 'backlog'); assert.equal(carried.sprintId, null); assert.equal(carried.carriedFrom, sprint.id);
  assert.equal(scrum.story(a.id).sprintId, sprint.id, 'delivered work stays with its sprint');
});

test('the daily writes itself once a day after the chosen time and tells the phones', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'mrmak-scrum-tick-'));
  const sessions = new EventEmitter(); sessions.get = () => { throw new Error('none'); };
  const local = (h, m) => { const d = new Date(2026, 11, 17, h, m); return d; };
  let clock = local(8, 59); const announced = [];
  const scrum = await new Scrum({ repo, sessions, now: () => clock, announce: async value => announced.push(value) }).init();
  scrum.close();
  assert.equal(await scrum.tick(), null, 'an empty board sends nothing');
  await scrum.saveStory({ title: 'Something' });
  assert.equal(await scrum.tick(), null, 'before 09:00');
  clock = local(9, 0);
  const daily = await scrum.tick();
  assert.equal(daily.path, 'scrum/daily/2026-12-17.md');
  assert.deepEqual(announced, [{ title: 'Daily', body: '0 done · 0 in progress', view: 'scrum' }]);
  clock = local(15, 0); assert.equal(await scrum.tick(), null, 'once a day');
  await scrum.setSettings({ dailyTime: null }); clock = local(33, 0); assert.equal(await scrum.tick(), null, 'turned off');
  await assert.rejects(scrum.setSettings({ dailyTime: '25:00' }), /HH:MM/);
});

test('the daily and the retro are written in French when French is chosen', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'mrmak-scrum-fr-'));
  const sessions = new EventEmitter(); sessions.get = () => { throw new Error('none'); };
  const approvals = { summary: () => ({ total: 2, phone: 1, refused: 0 }) };
  const scrum = await new Scrum({ repo, sessions, approvals, language: () => 'fr', now: () => new Date('2026-12-17T09:00:00Z') }).init(); scrum.close();
  const sprint = await scrum.saveSprint({ name: 'Sprint 4', goal: 'Piloter', status: 'active' });
  await scrum.saveStory({ title: 'Traduire', sprintId: sprint.id, points: 3 });
  const daily = scrum.daily().markdown;
  assert.match(daily, /Avancement : 0 \/ 3 points terminés\./);
  assert.match(daily, /## Terminé depuis hier\n\n_Rien de terminé ces dernières 24 heures\._/);
  assert.match(daily, /Réponses : 2 · depuis le téléphone : 1 · refusées ou annulées : 0/);
  assert.match(scrum.retro(sprint.id).markdown, /# Rétro · Sprint 4\n\n\*\*Objectif :\*\* Piloter/);
});
