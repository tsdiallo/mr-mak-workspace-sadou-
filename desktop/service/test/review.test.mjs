import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Scrum } from '../scrum.mjs';
import { Reviews, branchFor, collectDiff, readVerdict } from '../review.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();
async function repository() {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'mrmak-review-'));
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(path.join(repo, 'app.js'), 'export const a = 1;\n'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'start');
  return repo;
}
async function fixture() {
  const repo = await repository();
  const sessions = new EventEmitter(), chats = new Map(), created = [], inputs = [], announced = [];
  sessions.get = id => { const chat = chats.get(id); if (!chat) throw new Error('Chat not found'); return chat; };
  sessions.create = async options => { created.push(options); const chat = { id: `chat-${created.length}`, name: options.name, agent: options.agent, status: 'running', activity: 'working', completionVersion: 0, process: {} }; chats.set(chat.id, chat); return chat; };
  sessions.input = (id, text, options) => inputs.push({ id, text, options });
  const scrum = await new Scrum({ repo, sessions, now: () => new Date('2026-12-17T09:00:00Z') }).init(); scrum.close();
  scrum.reviews = new Reviews({ scrum, sessions, repo, available: () => true, announce: async value => announced.push(value) });
  const sprint = await scrum.saveSprint({ status: 'active' });
  const story = await scrum.saveStory({ title: 'Export CSV', acceptance: ['A CSV downloads', 'Columns match the table'], sprintId: sprint.id });
  return { repo, sessions, chats, created, inputs, announced, scrum, story };
}
const finish = async (fx, id) => { const chat = fx.chats.get(id); chat.completionVersion++; chat.activity = 'idle'; fx.sessions.emit('session', chat); await new Promise(resolve => setTimeout(resolve, 80)); await fx.scrum.saves; };
const verdictOf = async (fx, story, value) => writeFile(path.join(fx.repo, story.review.files.verdict), JSON.stringify(value));

test('the diff is the story branch against its base, or the working tree when there is no branch', async () => {
  const repo = await repository();
  await writeFile(path.join(repo, 'loose.js'), 'x\n');
  const worktree = await collectDiff(repo, 'main', 'story/missing');
  assert.equal(worktree.mode, 'worktree'); assert.deepEqual(worktree.untracked, ['loose.js']);
  git(repo, 'checkout', '-q', '-b', 'story/export');
  await writeFile(path.join(repo, 'app.js'), 'export const a = 2;\n'); git(repo, 'commit', '-q', '-am', 'change a');
  const branch = await collectDiff(repo, 'main', 'story/export');
  assert.equal(branch.mode, 'branch'); assert.deepEqual(branch.files, ['app.js']); assert.equal(branch.commits.length, 1);
  assert.match(branch.patch, /-export const a = 1;\n\+export const a = 2;/);
  await assert.rejects(collectDiff(repo, '--output=/tmp/x', 'story/export'), /Branch names/);
  await assert.rejects(collectDiff(repo, 'nope', 'story/export'), /base branch nope does not exist/);
});

test('a verdict cannot approve with an unmet or unassessed criterion or a blocker', () => {
  const criteria = ['A CSV downloads', 'Columns match the table'];
  const lazy = readVerdict({ verdict: 'approve', criteria: [{ criterion: 'A CSV downloads', met: true, evidence: 'export.test.js:12' }] }, criteria);
  assert.equal(lazy.verdict, 'changes'); assert.equal(lazy.forced, true);
  assert.deepEqual(lazy.criteria[1], { criterion: 'Columns match the table', met: false, evidence: 'Not assessed by the reviewer.' });
  const blocked = readVerdict({ verdict: 'approve', criteria: criteria.map(criterion => ({ criterion, met: true })), findings: [{ severity: 'blocker', file: 'a.js', message: 'Secret in code' }] }, criteria);
  assert.equal(blocked.verdict, 'changes');
  assert.equal(readVerdict({ verdict: 'approve', criteria: criteria.map(criterion => ({ criterion, met: true })), findings: [{ severity: 'minor', message: 'Naming' }] }, criteria).verdict, 'approve');
  assert.throws(() => readVerdict({ verdict: 'lgtm' }, criteria), /approve" or "changes/);
});

test('a finished story is reviewed by the other agent; changes go back to its chat; approval waits for the person', async () => {
  const fx = await fixture(), { scrum, story, created, inputs, announced } = fx;
  await scrum.start(story.id, { agent: 'claude' });
  const developer = scrum.story(story.id).chatId;
  assert.match(await readFile(path.join(fx.repo, scrum.story(story.id).brief), 'utf8'), new RegExp(`Work on the branch \`${branchFor(story).replace('/', '\\/')}\`, created from \`main\``));
  // The developer worked on the story branch.
  git(fx.repo, 'checkout', '-q', '-b', branchFor(story));
  await writeFile(path.join(fx.repo, 'export.js'), 'export const csv = true;\n'); git(fx.repo, 'add', 'export.js'); git(fx.repo, 'commit', '-q', '-m', 'export');
  await finish(fx, developer);
  let current = scrum.story(story.id);
  assert.equal(current.status, 'review'); assert.equal(current.review.status, 'reviewing'); assert.equal(current.review.round, 1);
  assert.equal(created[1].agent, 'codex', 'Claude wrote it, Codex reviews it'); assert.equal(created[1].bypass, false);
  assert.match(created[1].initialPrompt, /round-1\.md/); assert.doesNotMatch(created[1].initialPrompt, /["\n]/);
  assert.match(await readFile(path.join(fx.repo, current.review.files.diff), 'utf8'), /\+export const csv = true;/);
  const brief = await readFile(path.join(fx.repo, current.review.files.brief), 'utf8');
  assert.match(brief, /Branch `story\/export-csv-[a-f0-9]{8}` against `main` \(1 commit\)/); assert.match(brief, /- A CSV downloads/);

  await verdictOf(fx, current, { verdict: 'changes', summary: 'Columns are missing.', criteria: [{ criterion: 'A CSV downloads', met: true, evidence: 'export.js:1' }, { criterion: 'Columns match the table', met: false, evidence: 'no header row' }], findings: [{ severity: 'major', file: 'export.js', line: 1, message: 'Add the header row.' }], outOfScope: ['notes.txt'] });
  await finish(fx, current.review.chatId);
  current = scrum.story(story.id);
  assert.equal(current.status, 'doing'); assert.equal(current.review.status, 'changes'); assert.equal(current.reworks, 1);
  assert.equal(inputs[0].id, developer); assert.deepEqual(inputs[0].options, { coordinator: true, submit: true });
  assert.match(inputs[0].text, /Unmet criterion: Columns match the table \(no header row\)/);
  assert.match(inputs[0].text, /MAJOR export\.js:1: Add the header row\./); assert.match(inputs[0].text, /Out of scope, remove from the branch: notes\.txt/);

  // The developer fixes it: round 2 starts by itself and approves.
  await writeFile(path.join(fx.repo, 'export.js'), 'export const csv = "id,name";\n'); git(fx.repo, 'commit', '-q', '-am', 'header');
  await finish(fx, developer);
  current = scrum.story(story.id);
  assert.equal(current.review.round, 2); assert.equal(current.review.status, 'reviewing');
  await verdictOf(fx, current, { verdict: 'approve', summary: 'Good.', criteria: story.acceptance.map(criterion => ({ criterion, met: true, evidence: 'export.js:1' })) });
  await finish(fx, current.review.chatId);
  current = scrum.story(story.id);
  assert.equal(current.status, 'review', 'approved work still waits for the person to merge');
  assert.equal(current.review.status, 'approved');
  assert.deepEqual(current.review.history.map(item => item.verdict), ['changes', 'approve']);
  assert.deepEqual(announced.at(-1), { title: 'Export CSV', body: 'Review approved · ready to merge', view: 'scrum' });
});

test('a reviewer without a verdict file is reported, and the third round of changes in a row goes to the person', async () => {
  const fx = await fixture(), { scrum, story } = fx;
  await writeFile(path.join(fx.repo, 'work.js'), 'y\n');
  await scrum.reviews.start(story.id);
  let current = scrum.story(story.id);
  assert.equal(current.review.mode, 'worktree');
  await finish(fx, current.review.chatId);
  assert.match(scrum.story(story.id).review.error, /without writing its verdict file/);
  for (let round = 2; round <= 4; round++) {
    await scrum.reviews.start(story.id); current = scrum.story(story.id);
    await verdictOf(fx, current, { verdict: 'changes', criteria: [] });
    await finish(fx, current.review.chatId);
  }
  current = scrum.story(story.id);
  assert.equal(current.review.round, 4); assert.equal(current.review.status, 'escalated'); assert.equal(current.status, 'review');
  await writeFile(path.join(fx.repo, 'work.js'), ''); git(fx.repo, 'add', '-A'); git(fx.repo, 'commit', '-q', '-m', 'clean');
  await assert.rejects(scrum.reviews.start(story.id), /nothing to review/);
});

test('code in another project folder: chats run there, review files stay in the workspace, a reply can carry the verdict', async () => {
  const fx = await fixture(), { scrum, created } = fx;
  const project = await repository();
  const story = await scrum.saveStory({ title: 'API route', acceptance: ['Returns 200'], sprintId: scrum.state().activeSprintId, cwd: project });
  await assert.rejects(scrum.saveStory({ title: 'x', cwd: 'relative/path' }), /project folder/);
  await scrum.start(story.id, { agent: 'codex' });
  assert.equal(created[0].cwd, project); assert.equal(created[0].readDir, fx.repo);
  assert.ok(created[0].initialPrompt.includes(path.join(fx.repo, 'scrum/stories')), 'the brief is named by its full path');
  git(project, 'checkout', '-q', '-b', branchFor(story));
  await writeFile(path.join(project, 'route.js'), 'export default 200;\n'); git(project, 'add', '.'); git(project, 'commit', '-q', '-m', 'route');
  scrum.reviews.transcripts = { read: async () => ({ messages: [{ role: 'assistant', text: 'Done.\n```json\n{"verdict":"approve","criteria":[{"criterion":"Returns 200","met":true,"evidence":"route.js:1"}]}\n```' }] }) };
  await finish(fx, scrum.story(story.id).chatId);
  const current = scrum.story(story.id);
  assert.equal(created[1].agent, 'claude'); assert.equal(created[1].cwd, project); assert.equal(created[1].readDir, fx.repo);
  assert.match(await readFile(path.join(fx.repo, current.review.files.diff), 'utf8'), /\+export default 200;/);
  await finish(fx, current.review.chatId);
  assert.equal(scrum.story(story.id).review.status, 'approved');
  assert.match(await readFile(path.join(fx.repo, current.review.files.verdict), 'utf8'), /"verdict":"approve"/);
});

test('without Codex, or when chosen, Claude reviews Claude in a fresh chat', async () => {
  const fx = await fixture(), { scrum, story, created } = fx;
  scrum.reviews.available = agent => agent === 'claude';
  await scrum.start(story.id, { agent: 'claude' });
  await writeFile(path.join(fx.repo, 'work.js'), 'z\n');
  await scrum.reviews.start(story.id);
  assert.equal(created[1].agent, 'claude'); assert.notEqual(scrum.story(story.id).review.chatId, scrum.story(story.id).chatId);
  assert.match(await readFile(path.join(fx.repo, scrum.story(story.id).review.files.brief), 'utf8'), /not from the developer's conversation/);
  scrum.reviews.available = () => true;
  await scrum.setSettings({ reviewer: 'claude' });
  await scrum.reviews.start(story.id).catch(() => {});
  scrum.story(story.id).review.status = 'error';
  await scrum.reviews.start(story.id);
  assert.equal(created.at(-1).agent, 'claude', 'a fixed choice wins over the other agent');
  await assert.rejects(scrum.setSettings({ reviewer: 'gpt' }), /auto, claude or codex/);
});
