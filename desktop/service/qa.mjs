import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { translator } from './language.mjs';
import { branchFor, otherAgent } from './review.mjs';
import { terminateProcessTree } from './platform.mjs';
import { readHarness } from './harness.mjs';

// Acceptance testing between an approved review and production. A tester chat
// turns each acceptance criterion into tests and may change test files only;
// then Mr. Mak runs the project's test command itself, on an isolated Git
// worktree of the story branch, and only a passing run with every criterion
// covered lets the story reach the production branch.
const run = promisify(execFile);
const git = (cwd, args) => run('git', ['--no-optional-locks', '-c', 'core.quotepath=off', '-C', cwd, ...args], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).then(result => result.stdout);
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const text = (value, max) => String(value ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]+/g, ' ').trim().slice(0, max);
export const MAX_OUTPUT = 20 * 1024;

// Test files across common stacks: test folders, *.test.* / *.spec.*, Python and Go conventions, Java/C# test classes.
export const TEST_FILE = /(^|\/)(tests?|__tests__|specs?|e2e|cypress|playwright|testdata|fixtures)\/|\.(test|spec|e2e)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$|(Tests?|Spec)\.(cs|java|kt|swift)$|(^|\/)(conftest\.py|pytest\.ini|vitest\.config\.[cm]?[jt]s|jest\.config\.[cm]?[jt]s|playwright\.config\.[cm]?[jt]s)$/i;
export const nonTestFiles = files => files.filter(file => !TEST_FILE.test(file.replace(/\\/g, '/')));

// The project's own test command on a throwaway worktree of the branch at one
// commit, so the developer's folder and running chats are never touched.
export async function runTests({ project, ref, command, timeoutMs = 20 * 60 * 1000, spawnProcess = spawn }) {
  if (!command || typeof command !== 'string') fail('Set the test command of this project so Mr. Mak can run the tests itself.');
  const commit = (await git(project, ['rev-parse', '--verify', `${ref}^{commit}`])).trim();
  const folder = await mkdtemp(path.join(os.tmpdir(), 'mrmak-qa-'));
  await git(project, ['worktree', 'add', '--detach', '--force', folder, commit]);
  const started = Date.now();
  try {
    return await new Promise(resolve => {
      const child = spawnProcess(command, { cwd: folder, shell: true, windowsHide: true, env: { ...process.env, CI: '1', FORCE_COLOR: '0' } });
      let output = '', timedOut = false;
      const keep = chunk => { output = (output + chunk.toString()).slice(-MAX_OUTPUT); };
      child.stdout?.on('data', keep); child.stderr?.on('data', keep);
      const timer = setTimeout(() => { timedOut = true; void terminateProcessTree(child.pid, { force: true }); }, timeoutMs);
      child.on('error', error => { clearTimeout(timer); resolve({ command, commit, exitCode: -1, output: `${output}\n${error.message}`, durationMs: Date.now() - started, timedOut }); });
      child.on('close', code => { clearTimeout(timer); resolve({ command, commit, exitCode: timedOut ? -1 : code ?? -1, output, durationMs: Date.now() - started, timedOut }); });
    });
  } finally {
    await git(project, ['worktree', 'remove', '--force', folder]).catch(() => rm(folder, { recursive: true, force: true }));
  }
}

export function readReport(value, criteria) {
  if (!value || typeof value !== 'object') fail('The test report is not a JSON object.');
  const verdict = value.verdict === 'pass' ? 'pass' : value.verdict === 'fail' ? 'fail' : fail('The report verdict must be "pass" or "fail".');
  const covered = Array.isArray(value.criteria) ? value.criteria.slice(0, 40).map(item => ({ criterion: text(item?.criterion, 300), tests: Array.isArray(item?.tests) ? item.tests.slice(0, 20).map(test => text(test, 200)).filter(Boolean) : [], passed: item?.passed === true })) : [];
  for (const criterion of criteria) if (!covered.some(item => item.criterion.toLowerCase() === criterion.toLowerCase())) covered.push({ criterion, tests: [], passed: false });
  return { verdict, summary: text(value.summary, 600), criteria: covered, notes: text(value.notes, 1200), tools: Array.isArray(value.tools) ? value.tools.slice(0, 20).map(item => text(item, 80)).filter(Boolean) : [] };
}

export function qaBrief({ story, branch, command, report, round, language = 'en' }) {
  if (language === 'fr') return [
    `# Recette · ${story.title} · tour ${round}`, '',
    'Vous êtes le testeur. La revue de code est approuvée ; votre rôle est de prouver chaque critère d\'acceptation par des tests. Suivez la skill `qa-testing`. Rédigez le résumé et les notes en français ; gardez les clés et les valeurs JSON telles qu\'indiquées.', '',
    '## Règles', '',
    `- Travaillez sur la branche \`${branch}\`. Ajoutez ou modifiez **uniquement des fichiers de test** (dossiers de tests, *.test.*, *.spec.*, test_*.py, *_test.go, configurations de test). Mr. Mak rejette le tour si un autre fichier change.`,
    '- Committez vos tests sur la branche. Ne fusionnez pas, ne poussez pas en production et ne modifiez pas le code de l\'application. Un test qui échoue est un résultat, pas quelque chose à corriger dans le code.',
    `- Mr. Mak lance lui-même cette commande sur une copie propre de la branche quand vous avez fini : \`${command || '(non définie : demandez à la personne de la régler sur le tableau)'}\`. Vérifiez que vos tests tournent avec elle.`,
    '- Utilisez les skills et connecteurs dont vous disposez quand ils aident : navigateur ou Playwright pour les parcours de bout en bout, connecteurs d\'API pour l\'intégration. Citez-les dans le rapport.', '',
    '## User story', '', story.description || '_Pas de description._', '',
    '## Critères d\'acceptation', '', ...(story.acceptance.length ? story.acceptance.map(item => `- ${item}`) : ['- _Aucun critère écrit : signalez-le et concluez en échec._']), '',
    '## Rapport', '', `Écrivez ce JSON dans \`${report}\` (ou, si vous ne pouvez pas y écrire, terminez votre réponse par ce JSON dans un bloc de code json), puis répondez en une ligne : pass ou fail.`, '',
    '```json', JSON.stringify({ verdict: 'pass | fail', summary: 'Une ou deux phrases.', criteria: story.acceptance.map(criterion => ({ criterion, tests: ['fichier::nom du test'], passed: true })), tools: ['playwright'], notes: 'Ce que vous n\'avez pas pu tester, et pourquoi.' }, null, 2), '```', '',
  ].join('\n');
  return [
    `# Acceptance tests · ${story.title} · round ${round}`, '',
    'You are the tester. The code review is approved; your job is to prove each acceptance criterion with tests. Follow the `qa-testing` skill.', '',
    '## Rules', '',
    `- Work on the branch \`${branch}\`. Add or change **test files only** (test folders, *.test.*, *.spec.*, test_*.py, *_test.go, test configs). Mr. Mak rejects the round if any other file changes.`,
    '- Commit your tests on the branch. Do not merge, push to production or change the application code. A failing test is a result, not something to fix in the code.',
    `- Mr. Mak runs this command itself on a clean copy of the branch after you finish: \`${command || '(not set: ask the person to set it on the board)'}\`. Make sure your tests run under it.`,
    '- Use the skills and connectors you have when they help: browser or Playwright for end-to-end checks, API connectors for integration checks. Name them in the report.', '',
    '## User story', '', story.description || '_No description._', '',
    '## Acceptance criteria', '', ...(story.acceptance.length ? story.acceptance.map(item => `- ${item}`) : ['- _None written: report this and fail._']), '',
    '## Report', '', `Write this JSON to \`${report}\` (or, if you cannot write there, end your reply with it in a json code block), then reply with one line: pass or fail.`, '',
    '```json', JSON.stringify({ verdict: 'pass | fail', summary: 'One or two sentences.', criteria: story.acceptance.map(criterion => ({ criterion, tests: ['file::test name'], passed: true })), tools: ['playwright'], notes: 'What you could not test, and why.' }, null, 2), '```', '',
  ].join('\n');
}

export class QA {
  constructor({ scrum, sessions, repo, transcripts = null, available = () => true, announce = async () => {}, runner = runTests }) {
    Object.assign(this, { scrum, sessions, repo, transcripts, available, announce, runner });
  }
  settings() { return { qaAuto: true, testCommand: null, prodBranch: 'main', tester: 'auto', ...(this.scrum.board.settings || {}) }; }
  project(story) { return story.cwd || this.repo; }
  async start(id, { agent, force = false } = {}) {
    const story = this.scrum.story(id);
    if (!force && story.review?.status !== 'approved') fail('Acceptance tests start after the code review is approved.', 409);
    if (story.qa?.status === 'testing' && !this.scrum.chat(story.qa.chatId)?.missing) fail('Acceptance tests are already running for this story.', 409);
    const branch = story.branch || branchFor(story), project = this.project(story);
    const head = (await git(project, ['rev-parse', '--verify', `${branch}^{commit}`]).catch(() => '')).trim();
    if (!head) fail(`The story branch ${branch} does not exist: acceptance tests run on a committed branch.`);
    const round = (story.qa?.round || 0) + 1;
    const command = story.testCommand || (await readHarness(project))?.commands?.test || this.settings().testCommand;
    const elsewhere = path.resolve(project) !== path.resolve(this.repo);
    const folder = `scrum/qa/${story.id.slice(0, 8)}`;
    const files = { brief: `${folder}/round-${round}.md`, report: `${folder}/round-${round}.json`, run: `${folder}/round-${round}.log` };
    const shown = relative => elsewhere ? path.join(this.repo, relative) : relative;
    await mkdir(path.join(this.repo, folder), { recursive: true });
    await writeFile(path.join(this.repo, files.brief), qaBrief({ story, branch, command, report: shown(files.report), round, language: this.scrum.language() }));
    const chosen = this.settings().tester, author = this.scrum.chat(story.chatId)?.agent;
    const tester = agent || (['claude', 'codex'].includes(chosen) && this.available(chosen) ? chosen : [otherAgent(author || 'claude'), 'claude', author].find(item => ['claude', 'codex'].includes(item) && this.available(item)) || 'claude');
    const session = await this.sessions.create({ agent: tester, name: `Tests · ${story.title}`.slice(0, 60), bypass: false, cwd: project, readDir: elsewhere ? this.repo : undefined,
      initialPrompt: this.scrum.language() === 'fr'
        ? `Écrivez et lancez les tests de recette décrits dans \`${shown(files.brief)}\`. Suivez la skill qa-testing, ne modifiez que des fichiers de test, committez-les sur la branche de la story, écrivez le rapport, puis répondez en une ligne.`
        : `Write and run the acceptance tests described in \`${shown(files.brief)}\`. Follow the qa-testing skill, change test files only, commit them on the story branch, write the report, then reply with one line.` });
    story.chats = [...(story.chats || []), { id: session.id, role: 'tester', agent: tester, round }].slice(-30);
    story.qa = { round, status: 'testing', chatId: session.id, agent: tester, branch, head, command: command || null, files, startedTurns: session.completionVersion || 0, startedAt: this.scrum.now().toISOString(), history: story.qa?.history || [] };
    await this.scrum.save();
    return { story: this.scrum.state().stories.find(item => item.id === id), session };
  }
  async finished(session) {
    const story = this.scrum.board.stories.find(item => item.qa?.chatId === session.id && item.qa.status === 'testing');
    if (!story || (session.completionVersion || 0) <= (story.qa.startedTurns || 0)) return null;
    story.qa.status = 'verifying'; await this.scrum.save();
    const outcome = await this.verify(story, session).catch(error => ({ passed: false, error: error.message }));
    return this.apply(story, outcome);
  }
  // Mr. Mak's own checks: the report, the files the tester changed, and a real test run.
  async verify(story, session) {
    const qa = story.qa, project = this.project(story);
    const raw = await readFile(path.join(this.repo, qa.files.report), 'utf8').catch(async error => {
      const reply = this.transcripts ? (await this.transcripts.read(session).catch(() => ({ messages: [] }))).messages.filter(item => item.role === 'assistant').pop()?.text : null;
      const block = reply && /```json\s*([\s\S]*?)```/.exec(reply)?.[1];
      if (!block) throw Object.assign(error, { message: 'The tester finished without writing its report.' });
      await writeFile(path.join(this.repo, qa.files.report), block); return block;
    });
    const report = readReport(JSON.parse(raw), story.acceptance);
    const changed = (await git(project, ['diff', '--name-only', `${qa.head}..${qa.branch}`]).catch(() => '')).trim().split('\n').filter(Boolean);
    const outside = nonTestFiles(changed);
    const result = await this.runner({ project, ref: qa.branch, command: qa.command });
    await writeFile(path.join(this.repo, qa.files.run), `$ ${result.command}\n# commit ${result.commit} · exit ${result.exitCode}${result.timedOut ? ' (timed out)' : ''} · ${Math.round(result.durationMs / 1000)} s\n\n${result.output}`);
    const uncovered = report.criteria.filter(item => !item.tests.length || !item.passed), T = translator(this.scrum.language());
    const reasons = [
      ...(report.verdict !== 'pass' ? [T('The tester reported failures.')] : []),
      ...(result.exitCode !== 0 ? [T(result.timedOut ? 'The test command failed (exit {code}, timed out).' : 'The test command failed (exit {code}).', { code: result.exitCode })] : []),
      ...(uncovered.length ? [T('Criteria without a passing test: {list}.', { list: uncovered.map(item => item.criterion).join('; ') })] : []),
      ...(outside.length ? [T('The tester changed files that are not tests: {list}.', { list: outside.join(', ') })] : []),
    ];
    return { passed: !reasons.length, reasons, report, run: { command: result.command, commit: result.commit, exitCode: result.exitCode, timedOut: result.timedOut, durationMs: result.durationMs, tail: result.output.slice(-1500) }, testFiles: changed.filter(file => !outside.includes(file)), outside };
  }
  async apply(story, outcome) {
    const qa = story.qa, at = this.scrum.now().toISOString(), T = translator(this.scrum.language());
    Object.assign(qa, { ...outcome, finishedAt: at });
    qa.history = [...(qa.history || []), { round: qa.round, passed: outcome.passed, at, exitCode: outcome.run?.exitCode ?? null }].slice(-10);
    if (outcome.error) {
      // Mr. Mak could not verify: the person decides (set the command, rerun).
      qa.status = 'error'; await this.scrum.save();
      await this.announce({ title: story.title, body: T('Acceptance tests could not be verified · needs you'), view: 'scrum' });
      return story;
    }
    if (outcome.passed) {
      qa.status = 'passed'; await this.scrum.save();
      await this.announce({ title: story.title, body: T('Acceptance tests passed · ready for production'), view: 'scrum' });
      return story;
    }
    qa.status = 'failed';
    // Failing tests mean the code is wrong: back to the developer with the evidence.
    story.status = 'doing'; story.updatedAt = at;
    const developer = this.scrum.chat(story.chatId);
    if (developer && !developer.missing) {
      story.startedTurns = this.sessions.get(story.chatId).completionVersion || 0;
      const lines = [T('Acceptance tests round {round} of "{title}" failed.', { round: qa.round, title: story.title }) + ` ${outcome.report?.summary || ''}`, ...outcome.reasons,
        ...(outcome.run ? [T('Mr. Mak ran `{command}` on {branch} (exit {code}). Log: {log}', { command: outcome.run.command, branch: qa.branch, code: outcome.run.exitCode, log: qa.files.run })] : []),
        T('Fix only what makes these tests fail, on the story branch (keep the tester\'s tests and everything else identical), commit, and reply with each fix and the passing command output. The review and the tests run again.')];
      try { this.sessions.input(story.chatId, lines.join('\n'), { coordinator: true, submit: true }); qa.sent = true; } catch { qa.sent = false; }
    }
    await this.scrum.save();
    return story;
  }
}
