import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Scrum } from '../scrum.mjs';
import { Reviews, branchFor } from '../review.mjs';
import { QA, TEST_FILE, nonTestFiles, readReport, runTests } from '../qa.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();
const node = script => `"${process.execPath}" -e "${script}"`;
async function repository() {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'mrmak-qa-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(path.join(repo, 'app.js'), 'module.exports = 1;\n'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'start');
  return repo;
}

test('test files are recognised across stacks; application files are not', () => {
  for (const file of ['tests/export.test.js', 'src/__tests__/a.tsx', 'e2e/login.spec.ts', 'pkg/api_test.go', 'tests/test_api.py', 'app/test_views.py', 'src/ExportTest.java', 'playwright.config.ts', 'conftest.py', 'cypress/e2e/a.cy.js', 'src\\utils.test.ts'.replace(/\\/g, '/')])
    assert.ok(TEST_FILE.test(file), file);
  assert.deepEqual(nonTestFiles(['src/export.js', 'package.json', 'tests/a.test.js', 'README.md', 'src/latest.js']), ['src/export.js', 'package.json', 'README.md', 'src/latest.js']);
});

test('the test command runs on an isolated worktree of the branch, reports its exit code and times out', async () => {
  const repo = await repository();
  git(repo, 'checkout', '-q', '-b', 'story/x');
  await writeFile(path.join(repo, 'marker.txt'), 'on the branch\n'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'marker');
  git(repo, 'checkout', '-q', 'main');
  await writeFile(path.join(repo, 'dirty.txt'), 'uncommitted work in the developer folder\n');
  const ok = await runTests({ project: repo, ref: 'story/x', command: node("const fs=require('fs');fs.writeFileSync('ran.txt','x');console.log('3 passing');process.exit(fs.existsSync('marker.txt')&&!fs.existsSync('dirty.txt')?0:3)") });
  assert.equal(ok.exitCode, 0); assert.match(ok.output, /3 passing/); assert.equal(ok.commit, git(repo, 'rev-parse', 'story/x').trim());
  assert.equal(existsSync(path.join(repo, 'ran.txt')), false, 'the developer folder is untouched');
  assert.equal(git(repo, 'worktree', 'list').trim().split('\n').length, 1, 'the worktree is removed');
  const failed = await runTests({ project: repo, ref: 'story/x', command: node("console.error('1 failing');process.exit(2)") });
  assert.equal(failed.exitCode, 2); assert.match(failed.output, /1 failing/);
  const slow = await runTests({ project: repo, ref: 'story/x', command: node('setTimeout(()=>{},60000)'), timeoutMs: 600 });
  assert.equal(slow.timedOut, true); assert.equal(slow.exitCode, -1);
  await assert.rejects(runTests({ project: repo, ref: 'story/x', command: '' }), /Set the test command/);
});

test('a report covers every criterion; a missing one is not covered', () => {
  const report = readReport({ verdict: 'pass', criteria: [{ criterion: 'A CSV downloads', tests: ['tests/export.test.js::downloads'], passed: true }] }, ['A CSV downloads', 'Header row']);
  assert.deepEqual(report.criteria[1], { criterion: 'Header row', tests: [], passed: false });
  assert.throws(() => readReport({ verdict: 'ok' }, []), /pass" or "fail/);
});

async function flow({ command }) {
  const repo = await repository();
  const sessions = new EventEmitter(), chats = new Map(), created = [], inputs = [], announced = [];
  sessions.get = id => { const chat = chats.get(id); if (!chat) throw new Error('Chat not found'); return chat; };
  sessions.create = async options => { created.push(options); const chat = { id: `chat-${created.length}`, name: options.name, agent: options.agent, status: 'running', completionVersion: 0, process: {} }; chats.set(chat.id, chat); return chat; };
  sessions.input = (id, text) => inputs.push({ id, text });
  const scrum = await new Scrum({ repo, sessions, now: () => new Date('2026-12-17T10:00:00Z') }).init(); scrum.close();
  await scrum.setSettings({ testCommand: command });
  scrum.reviews = new Reviews({ scrum, sessions, repo, available: () => true, announce: async value => announced.push(value) });
  scrum.qa = new QA({ scrum, sessions, repo, available: () => true, announce: async value => announced.push(value) });
  const sprint = await scrum.saveSprint({ status: 'active' });
  const story = await scrum.saveStory({ title: 'Export CSV', acceptance: ['A CSV downloads'], sprintId: sprint.id });
  await scrum.start(story.id, { agent: 'claude' });
  git(repo, 'checkout', '-q', '-b', branchFor(story));
  await writeFile(path.join(repo, 'export.js'), 'module.exports = () => "a,b";\n'); git(repo, 'add', 'export.js'); git(repo, 'commit', '-q', '-m', 'export');
  const finish = async id => { const chat = chats.get(id); chat.completionVersion++; sessions.emit('session', chat); for (let i = 0; i < 40 && (scrum.story(story.id).qa?.status === 'verifying' || i < 2); i++) await new Promise(resolve => setTimeout(resolve, 50)); await scrum.saves; };
  await finish(scrum.story(story.id).chatId);
  const review = scrum.story(story.id).review;
  await writeFile(path.join(repo, review.files.verdict), JSON.stringify({ verdict: 'approve', criteria: [{ criterion: 'A CSV downloads', met: true, evidence: 'export.js:1' }] }));
  await finish(review.chatId);
  return { repo, scrum, story, created, inputs, announced, finish };
}

test('an approved review starts the tester; Mr. Mak runs the tests itself; only then can the story reach production', async () => {
  const fx = await flow({ command: node("const ok=require('./export.js')()==='a,b';console.log(ok?'1 passing':'1 failing');process.exit(ok?0:1)") });
  let current = fx.scrum.story(fx.story.id);
  assert.equal(current.qa.status, 'testing'); assert.equal(fx.created[2].name, 'Tests · Export CSV');
  assert.match(await readFile(path.join(fx.repo, current.qa.files.brief), 'utf8'), /test files only/);
  await assert.rejects(fx.scrum.move(fx.story.id, 'done'), /approved review and passing acceptance tests/);
  // The tester adds a test on the branch and reports.
  await mkdir(path.join(fx.repo, 'tests'), { recursive: true });
  await writeFile(path.join(fx.repo, 'tests/export.test.js'), 'require("../export.js");\n'); git(fx.repo, 'add', 'tests'); git(fx.repo, 'commit', '-q', '-m', 'tests');
  await writeFile(path.join(fx.repo, current.qa.files.report), JSON.stringify({ verdict: 'pass', summary: 'Covered.', criteria: [{ criterion: 'A CSV downloads', tests: ['tests/export.test.js::downloads'], passed: true }], tools: ['node'] }));
  await fx.finish(current.qa.chatId);
  current = fx.scrum.story(fx.story.id);
  assert.equal(current.qa.status, 'passed', JSON.stringify(current.qa.reasons));
  assert.equal(current.qa.run.exitCode, 0); assert.deepEqual(current.qa.testFiles, ['tests/export.test.js']);
  assert.match(await readFile(path.join(fx.repo, current.qa.files.run), 'utf8'), /exit 0[\s\S]*1 passing/);
  assert.deepEqual(fx.announced.at(-1), { title: 'Export CSV', body: 'Acceptance tests passed · ready for production', view: 'scrum' });
  assert.equal((await fx.scrum.move(fx.story.id, 'done')).status, 'done');
});

test('a failing run, an uncovered criterion or a changed application file send the story back with the evidence', async () => {
  const fx = await flow({ command: node("console.log('1 failing');process.exit(1)") });
  let current = fx.scrum.story(fx.story.id);
  await writeFile(path.join(fx.repo, 'export.js'), 'module.exports = () => "fixed by the tester";\n'); git(fx.repo, 'commit', '-q', '-am', 'tester touched the code');
  await writeFile(path.join(fx.repo, current.qa.files.report), JSON.stringify({ verdict: 'pass', criteria: [] }));
  await fx.finish(current.qa.chatId);
  current = fx.scrum.story(fx.story.id);
  assert.equal(current.qa.status, 'failed'); assert.equal(current.status, 'doing');
  assert.deepEqual(current.qa.outside, ['export.js']);
  assert.ok(current.qa.reasons.some(reason => /test command failed \(exit 1\)/.test(reason)));
  assert.ok(current.qa.reasons.some(reason => /Criteria without a passing test: A CSV downloads/.test(reason)));
  assert.match(fx.inputs.at(-1).text, /Acceptance tests round 1 of "Export CSV" failed/);
  assert.match(fx.inputs.at(-1).text, /files that are not tests: export\.js/);
  // The person can still force a merge after a decision of their own.
  const forced = await fx.scrum.move(fx.story.id, 'done', { force: true });
  assert.equal(forced.status, 'done'); assert.equal(forced.forcedMerge, '2026-12-17T10:00:00.000Z');
});

test('without a test command the round cannot be verified and waits for the person', async () => {
  const fx = await flow({ command: null });
  const current = fx.scrum.story(fx.story.id);
  await writeFile(path.join(fx.repo, current.qa.files.report), JSON.stringify({ verdict: 'pass', criteria: [{ criterion: 'A CSV downloads', tests: ['manual'], passed: true }] }));
  await fx.finish(current.qa.chatId);
  const after = fx.scrum.story(fx.story.id);
  assert.equal(after.qa.status, 'error'); assert.match(after.qa.error, /Set the test command/);
  assert.equal(after.status, 'review', 'nothing is sent back: the person sets the command and reruns');
});
