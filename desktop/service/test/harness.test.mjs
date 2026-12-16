import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProject, installHarness, readHarness, recordDelivered, scanDiff, SHARED_SKILLS } from '../harness.mjs';
import { Scrum } from '../scrum.mjs';
import { Reviews, branchFor } from '../review.mjs';
import { QA, qaBrief } from '../qa.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();

test('a new project has one rulebook for every agent, its commands, shared memory, skills and a first commit', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'mrmak-harness-'));
  const created = await createProject({ parent, name: 'Shop API', stack: 'node', description: 'Orders and payments.' });
  const dir = path.join(parent, 'Shop API');
  assert.equal(created.dir, dir);
  const harness = await readHarness(dir);
  assert.equal(harness.commands.test, 'npm ci && npm test'); assert.equal(harness.branches.production, 'main');
  const agents = await readFile(path.join(dir, 'AGENTS.md'), 'utf8');
  assert.match(agents, /# Shop API\n\nOrders and payments\./); assert.match(agents, /Test: `npm ci && npm test`/); assert.match(agents, /project-memory/); assert.match(agents, /methode-prompting-poteto/); assert.match(agents, /without proof/);
  assert.equal(await readFile(path.join(dir, 'CLAUDE.md'), 'utf8').then(text => text.split('\n')[0]), '@AGENTS.md', 'Claude imports the same rules');
  for (const file of ['memory/conventions.md', 'memory/pitfalls.md', 'memory/decisions/0001-record-decisions.md', 'memory/delivered.md', '.env.example', 'package.json'])
    assert.ok(existsSync(path.join(dir, file)), file);
  for (const skill of SHARED_SKILLS) for (const root of ['.agents/skills', '.claude/skills']) assert.ok(existsSync(path.join(dir, root, skill, 'SKILL.md')), `${root}/${skill}`);
  assert.match(await readFile(path.join(dir, '.gitignore'), 'utf8'), /node_modules\/\n[\s\S]*\.env\n/);
  assert.match(git(dir, 'log', '--oneline'), /Project harness/); assert.equal(git(dir, 'status', '--porcelain'), '');
  await assert.rejects(createProject({ parent, name: 'Shop API' }), /not empty: equip it instead/);
  await assert.rejects(createProject({ parent, name: '../escape' }), /project name/);
  await assert.rejects(createProject({ parent: 'relative', name: 'x' }), /parent folder/);
});

test('equipping an existing project adds what is missing and never overwrites', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mrmak-equip-'));
  await writeFile(path.join(dir, 'AGENTS.md'), '# My own rules\n');
  await writeFile(path.join(dir, '.gitignore'), 'dist/\n');
  const result = await installHarness(dir, { stack: 'python' });
  assert.equal(await readFile(path.join(dir, 'AGENTS.md'), 'utf8'), '# My own rules\n');
  assert.ok(result.kept.includes('AGENTS.md')); assert.ok(result.added.includes('harness.json')); assert.ok(result.added.includes('memory/pitfalls.md'));
  assert.match(await readFile(path.join(dir, '.gitignore'), 'utf8'), /^dist\/\n\n# Mr\. Mak harness\n__pycache__\//);
  assert.equal((await readHarness(dir)).commands.test, 'python -m pytest -q');
  const again = await installHarness(dir);
  assert.deepEqual(again.added, [], 'a second run changes nothing');
  await assert.rejects(installHarness(path.join(dir, 'missing')), /does not exist/);
});

test('the harness check finds secrets in added lines and protected paths, and ignores removed lines and .env.example', () => {
  const patch = [
    'diff --git a/src/pay.js b/src/pay.js', '--- a/src/pay.js', '+++ b/src/pay.js', '@@ -1,2 +1,4 @@', ' const a = 1;',
    '+const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz";', '-const old = "AKIAABCDEFGHIJKLMNOP";', '+const ok = process.env.KEY;', "+const password = 'hunter2hunter2';",
    'diff --git a/.env.example b/.env.example', '+++ b/.env.example', '@@ -0,0 +1 @@', '+API_KEY="sk-proj-exampleexampleexampleexample"',
  ].join('\n');
  const findings = scanDiff(patch, ['src/pay.js', '.env.example', '.env.production', '.github/workflows/ci.yml', 'src/app.js'], { protected: ['.env', '.env.*', '.github/workflows/**'] });
  assert.deepEqual(findings.map(item => [item.severity, item.file, item.line]), [['blocker', 'src/pay.js', 2], ['blocker', 'src/pay.js', 4], ['major', '.env.production', null], ['major', '.github/workflows/ci.yml', null]]);
  assert.match(findings[0].message, /OpenAI or Anthropic key/); assert.match(findings[1].message, /password or secret/);
});

test('in a harnessed project: briefs name the rules, the review blocks a secret, tests use harness.json, and merged work lands in memory', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'mrmak-flow-'));
  const { dir } = await createProject({ parent, name: 'api', stack: 'node' });
  const harness = JSON.parse(await readFile(path.join(dir, 'harness.json'), 'utf8'));
  harness.commands.test = `"${process.execPath}" -e "process.exit(0)"`;
  await writeFile(path.join(dir, 'harness.json'), JSON.stringify(harness)); git(dir, 'commit', '-qam', 'test command');
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'mrmak-ws-'));
  const sessions = new EventEmitter(), chats = new Map(), created = [];
  sessions.get = id => chats.get(id) || (() => { throw new Error('none'); })();
  sessions.create = async options => { created.push(options); const chat = { id: `c${created.length}`, agent: options.agent, name: options.name, completionVersion: 0, process: {} }; chats.set(chat.id, chat); return chat; };
  sessions.input = () => {};
  const scrum = await new Scrum({ repo: workspace, sessions, now: () => new Date('2026-12-18T10:00:00Z') }).init(); scrum.close();
  scrum.reviews = new Reviews({ scrum, sessions, repo: workspace }); scrum.qa = new QA({ scrum, sessions, repo: workspace });
  const sprint = await scrum.saveSprint({ status: 'active' });
  const story = await scrum.saveStory({ title: 'Payments', acceptance: ['Charges a card'], sprintId: sprint.id, cwd: dir });
  await scrum.start(story.id, { agent: 'claude' });
  const devBrief = await readFile(path.join(workspace, scrum.story(story.id).brief), 'utf8');
  assert.match(devBrief, /## Project harness\n\nFollow `AGENTS\.md`/); assert.ok(devBrief.includes(harness.commands.test)); assert.match(devBrief, /memory\/ updated when a decision/);
  assert.match(devBrief, /## How to work\n\n- Start your first reply by restating the goal[\s\S]*smallest usable version end to end first[\s\S]*Never write "done" without proof/);
  git(dir, 'checkout', '-q', '-b', branchFor(story));
  await writeFile(path.join(dir, 'pay.js'), 'export const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz";\n'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'pay');
  const finish = async id => { const chat = chats.get(id); chat.completionVersion++; sessions.emit('session', chat); for (let i = 0; i < 40; i++) { await new Promise(resolve => setTimeout(resolve, 40)); if (scrum.story(story.id).qa?.status !== 'verifying') break; } await scrum.saves; };
  await finish(scrum.story(story.id).chatId);
  let current = scrum.story(story.id);
  assert.match(await readFile(path.join(workspace, current.review.files.brief), 'utf8'), /## Mr\. Mak's harness check[\s\S]*BLOCKER `pay\.js`:1: Possible OpenAI or Anthropic key/);
  await writeFile(path.join(workspace, current.review.files.verdict), JSON.stringify({ verdict: 'approve', criteria: [{ criterion: 'Charges a card', met: true, evidence: 'pay.js' }] }));
  await finish(current.review.chatId);
  current = scrum.story(story.id);
  assert.equal(current.review.status, 'changes', 'a secret blocks the approval'); assert.equal(current.review.forced, true);
  assert.equal(current.review.findings[0].severity, 'blocker');
  // The developer removes the secret; the review approves; tests use harness.json's command.
  await writeFile(path.join(dir, 'pay.js'), 'export const key = process.env.PAY_KEY;\n'); git(dir, 'commit', '-qam', 'env');
  await finish(current.chatId);
  current = scrum.story(story.id);
  assert.deepEqual(current.review.harnessFindings, []);
  await writeFile(path.join(workspace, current.review.files.verdict), JSON.stringify({ verdict: 'approve', criteria: [{ criterion: 'Charges a card', met: true, evidence: 'pay.js' }] }));
  await finish(current.review.chatId);
  current = scrum.story(story.id);
  assert.equal(current.qa.command, harness.commands.test);
  await mkdir(path.join(dir, 'test'), { recursive: true }); await writeFile(path.join(dir, 'test/pay.test.js'), '\n'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'tests');
  await writeFile(path.join(workspace, current.qa.files.report), JSON.stringify({ verdict: 'pass', criteria: [{ criterion: 'Charges a card', tests: ['test/pay.test.js::charges'], passed: true }] }));
  await finish(current.qa.chatId);
  assert.equal(scrum.story(story.id).qa.status, 'passed', JSON.stringify(scrum.story(story.id).qa.reasons));
  await scrum.move(story.id, 'done');
  assert.match(await readFile(path.join(dir, 'memory/delivered.md'), 'utf8'), /## 2026-12-18 · Payments\n\n- Charges a card\n\nBranch `story\/payments-[a-f0-9]{8}` · review rounds 2 · test rounds 1/);
});

test('in French: the harness, the briefs and the corrections are French, and Later ideas become backlog stories', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'mrmak-fr-'));
  const { dir } = await createProject({ parent, name: 'boutique', stack: 'python', description: 'API de commandes.', language: 'fr' });
  const harness = await readHarness(dir);
  assert.equal(harness.language, 'fr'); assert.match(harness.definitionOfDone[0], /^Chaque critère d'acceptation/);
  const agents = await readFile(path.join(dir, 'AGENTS.md'), 'utf8');
  for (const heading of ['## Avant de commencer', '## Commandes', '## Branches', '## Rôles', '## Jamais', '## Après la tâche']) assert.ok(agents.includes(heading), heading);
  assert.match(agents, /methode-prompting-poteto/); assert.match(agents, /Tests : `python -m pytest -q`/); assert.doesNotMatch(agents, /Before you start|Never commit/);
  assert.match(await readFile(path.join(dir, 'CLAUDE.md'), 'utf8'), /^@AGENTS\.md\n\nLes notes propres à Claude/);
  assert.match(await readFile(path.join(dir, 'memory/pitfalls.md'), 'utf8'), /^# Pièges/);
  assert.match(await readFile(path.join(dir, '.agents/skills/methode-prompting-poteto/SKILL.md'), 'utf8'), /## 5\. Dans Mr\. Mak/);
  assert.match(git(dir, 'log', '--format=%s'), /^Harness du projet/);
  const [secret, guarded] = scanDiff('+++ b/a.js\n@@ -0,0 +1 @@\n+const t = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";', ['a.js', '.github/workflows/ci.yml'], harness);
  assert.match(secret.message, /^Jeton GitHub probable ajouté/); assert.match(guarded.message, /^Chemin protégé modifié/);

  const workspace = await mkdtemp(path.join(os.tmpdir(), 'mrmak-fr-ws-'));
  const sessions = new EventEmitter(), chats = new Map(), created = [];
  sessions.get = id => chats.get(id);
  sessions.create = async options => { created.push(options); const chat = { id: `c${created.length}`, agent: options.agent, completionVersion: 0, process: {} }; chats.set(chat.id, chat); return chat; };
  const inputs = []; sessions.input = (id, text) => inputs.push(text);
  const scrum = await new Scrum({ repo: workspace, sessions, language: () => 'fr', now: () => new Date('2026-12-18T10:00:00Z') }).init(); scrum.close();
  scrum.reviews = new Reviews({ scrum, sessions, repo: workspace });
  const sprint = await scrum.saveSprint({ status: 'active' });
  const story = await scrum.saveStory({ title: 'Paiement', acceptance: ['Un paiement aboutit'], sprintId: sprint.id, cwd: dir });
  await scrum.start(story.id, { agent: 'codex' });
  let current = scrum.story(story.id);
  assert.match(created[0].initialPrompt, /^Travaillez sur la user story décrite dans/);
  const brief = await readFile(path.join(workspace, current.brief), 'utf8');
  assert.match(brief, /## Critères d'acceptation\n\n- \[ \] Un paiement aboutit/); assert.match(brief, /## Harness du projet/); assert.match(brief, /## Comment travailler/);
  assert.ok(brief.includes(path.join(workspace, current.later)), 'the brief names the Later file by full path when the project is elsewhere');
  assert.match(await readFile(path.join(workspace, current.later), 'utf8'), /^# Plus tard/);
  // The developer notes two ideas for later, one of them twice, and finishes.
  git(dir, 'checkout', '-q', '-b', branchFor(story)); await writeFile(path.join(dir, 'pay.py'), 'def pay():\n    return True\n'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'pay');
  await writeFile(path.join(workspace, current.later), '# Plus tard\n\n- Paiement en plusieurs fois\n- Reçu par mail\n* Reçu par mail\n');
  chats.get(current.chatId).completionVersion++; sessions.emit('session', chats.get(current.chatId));
  for (let i = 0; i < 30 && !scrum.story(story.id).review?.chatId; i++) await new Promise(resolve => setTimeout(resolve, 30));
  await scrum.saves;
  const backlog = scrum.board.stories.filter(item => item.from === story.id);
  assert.deepEqual(backlog.map(item => [item.title, item.status, item.cwd]), [['Paiement en plusieurs fois', 'backlog', dir], ['Reçu par mail', 'backlog', dir]]);
  assert.match(backlog[0].description, /^Idée notée pendant « Paiement »/);
  assert.match(await readFile(path.join(workspace, current.later), 'utf8'), /^# Plus tard\n\n<!--/, 'the list is emptied once moved');
  current = scrum.story(story.id);
  assert.match(created[1].initialPrompt, /^Relisez la merge request/);
  assert.match(await readFile(path.join(workspace, current.review.files.brief), 'utf8'), /^# Revue de merge request · Paiement · tour 1[\s\S]*## Votre verdict/);
  await writeFile(path.join(workspace, current.review.files.verdict), JSON.stringify({ verdict: 'changes', summary: 'Pas de test.', criteria: [{ criterion: 'Un paiement aboutit', met: false, evidence: 'aucun test' }] }));
  chats.get(current.review.chatId).completionVersion++; sessions.emit('session', chats.get(current.review.chatId));
  for (let i = 0; i < 30 && !inputs.length; i++) await new Promise(resolve => setTimeout(resolve, 30));
  assert.match(inputs[0], /^Le tour de revue 1 de « Paiement » demande des corrections\. Pas de test\.\nCritère non rempli : Un paiement aboutit \(aucun test\)\nChangez seulement ce que cette revue cite/);
});

test('in French: the tester brief and the delivered log', async () => {
  const story = { title: 'Paiement', description: '', acceptance: ['Un paiement aboutit'] };
  const brief = qaBrief({ story, branch: 'story/x', command: 'pytest', report: 'r.json', round: 2, language: 'fr' });
  assert.match(brief, /^# Recette · Paiement · tour 2\n[\s\S]*uniquement des fichiers de test[\s\S]*`pytest`[\s\S]*## Rapport/);
  const parent = await mkdtemp(path.join(os.tmpdir(), 'mrmak-fr-done-'));
  const { dir } = await createProject({ parent, name: 'app', language: 'fr' });
  await recordDelivered(dir, { ...story, branch: 'story/x', review: { round: 1 }, qa: { round: 2 } }, new Date('2026-12-18T10:00:00Z'));
  assert.match(await readFile(path.join(dir, 'memory/delivered.md'), 'utf8'), /^# Livré[\s\S]*## 2026-12-18 · Paiement\n\n- Un paiement aboutit\n\nBranche `story\/x` · tours de revue 1 · tours de recette 2/);
});
