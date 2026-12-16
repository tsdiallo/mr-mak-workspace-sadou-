import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { translator } from './language.mjs';
import { readHarness, scanDiff } from './harness.mjs';

// Merge request review for Scrum stories. Mr. Mak computes the diff itself, so
// the reviewer reads exactly what would merge, then opens an independent
// reviewer chat (by default the other agent) that writes a structured verdict.
// The verdict sends the story back to its developer chat or marks it approved;
// merging stays the person's decision.
const run = promisify(execFile);
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
const git = (cwd, args, maxBuffer = 16 * 1024 * 1024) => run('git', ['--no-optional-locks', '-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', '-c', 'diff.external=', '-C', cwd, ...args], { windowsHide: true, maxBuffer, env: GIT_ENV }).then(result => result.stdout);
export const MAX_ROUNDS = 3;
const MAX_PATCH = 400 * 1024;
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const SAFE_REF = /^[A-Za-z0-9._/-]{1,200}$/;

export const branchFor = story => `story/${story.title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'story'}-${story.id.slice(0, 8)}`;
export const otherAgent = agent => agent === 'claude' ? 'codex' : 'claude';

// What would merge: the story branch against its base when the branch exists,
// otherwise the working tree against HEAD (uncommitted and untracked files).
export async function collectDiff(repo, base, branch, { exclude = [] } = {}) {
  const spec = exclude.length ? ['--', '.', ...exclude.map(item => `:(exclude)${item}`)] : [];
  if (!SAFE_REF.test(base) || !SAFE_REF.test(branch) || base.startsWith('-') || branch.startsWith('-')) fail('Branch names use letters, digits, . _ / and -.');
  const exists = async ref => !!(await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => ''));
  if (await exists(branch)) {
    if (!(await exists(base))) fail(`The base branch ${base} does not exist in this repository.`);
    const range = `${base}...${branch}`;
    const [stat, patch, commits, names] = await Promise.all([
      git(repo, ['diff', '--stat', '--no-color', range, ...spec]), git(repo, ['diff', '--no-color', '--no-ext-diff', range, ...spec]),
      git(repo, ['log', '--no-color', '--format=%h %s', `${base}..${branch}`]), git(repo, ['diff', '--name-only', range, ...spec]),
    ]);
    return { mode: 'branch', base, branch, stat, patch, commits: commits.trim().split('\n').filter(Boolean), files: names.trim().split('\n').filter(Boolean) };
  }
  const [stat, patch, untracked, names] = await Promise.all([
    git(repo, ['diff', '--stat', '--no-color', 'HEAD', ...spec]).catch(() => ''), git(repo, ['diff', '--no-color', '--no-ext-diff', 'HEAD', ...spec]).catch(() => ''),
    git(repo, ['ls-files', '--others', '--exclude-standard', ...spec]).catch(() => ''), git(repo, ['diff', '--name-only', 'HEAD', ...spec]).catch(() => ''),
  ]);
  const added = untracked.trim().split('\n').filter(Boolean);
  return { mode: 'worktree', base: 'HEAD', branch: null, stat, patch, commits: [], files: [...names.trim().split('\n').filter(Boolean), ...added], untracked: added };
}

// A verdict the board can trust: unmet criteria or a blocker always mean changes.
export function readVerdict(value, criteria) {
  if (!value || typeof value !== 'object') fail('The verdict is not a JSON object.');
  const verdict = value.verdict === 'approve' ? 'approve' : value.verdict === 'changes' ? 'changes' : fail('The verdict must be "approve" or "changes".');
  const text = (item, max) => String(item ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);
  const checked = Array.isArray(value.criteria) ? value.criteria.slice(0, 40).map(item => ({ criterion: text(item?.criterion, 300), met: item?.met === true, evidence: text(item?.evidence, 600) })) : [];
  // Every acceptance criterion of the story must be answered; a missing one counts as unmet.
  for (const criterion of criteria) if (!checked.some(item => item.criterion.toLowerCase() === criterion.toLowerCase())) checked.push({ criterion, met: false, evidence: 'Not assessed by the reviewer.' });
  const findings = Array.isArray(value.findings) ? value.findings.slice(0, 60).map(item => ({ severity: ['blocker', 'major', 'minor'].includes(item?.severity) ? item.severity : 'minor', file: text(item?.file, 200), line: Number.isInteger(item?.line) ? item.line : null, message: text(item?.message, 800) })).filter(item => item.message) : [];
  const outOfScope = Array.isArray(value.outOfScope) ? value.outOfScope.slice(0, 60).map(item => text(item, 200)).filter(Boolean) : [];
  const forced = verdict === 'approve' && (checked.some(item => !item.met) || findings.some(item => item.severity === 'blocker'));
  return { verdict: forced ? 'changes' : verdict, forced, summary: text(value.summary, 600), criteria: checked, findings, outOfScope };
}

export function reviewBrief({ story, definitionOfDone, diff, files, verdictFile, round, harness = null, harnessFindings = [], language = 'en' }) {
  const finding = item => `- ${item.severity.toUpperCase()} \`${item.file}\`${item.line ? `:${item.line}` : ''}: ${item.message}`;
  if (language === 'fr') return [
    `# Revue de merge request · ${story.title} · tour ${round}`, '',
    'Vous êtes le relecteur, pas l\'auteur : vous partez de ce brief et du diff, pas de la conversation du développeur. Suivez la skill `mr-review`. Ne modifiez aucun fichier à part le fichier de verdict. Rédigez le résumé et les remarques en français ; gardez les clés et les valeurs JSON telles qu\'indiquées.', '',
    ...(harness ? ['## Harness du projet', '', 'Lisez `AGENTS.md` (les règles de chaque agent ici) et les parties utiles de `memory/` (conventions, pièges, décisions) avant de juger. Un changement qui enfreint une convention ou une décision acceptée est une remarque.', ''] : []),
    ...(harnessFindings.length ? ['## Contrôle du harness par Mr. Mak', '', 'Mr. Mak a trouvé ceci lui-même dans le diff. Gardez-le dans vos remarques sauf si vous pouvez montrer que c\'est faux :', '', ...harnessFindings.map(finding), ''] : []),
    '## User story', '', story.description || '_Pas de description._', '',
    '## Critères d\'acceptation', '', ...(story.acceptance.length ? story.acceptance.map(item => `- ${item}`) : ['- _Aucun critère écrit : jugez d\'après la description et signalez l\'absence de critères en remarque majeure._']), '',
    '## Definition of Done', '', ...definitionOfDone.map(item => `- ${item}`), '',
    '## Ce qui serait fusionné', '',
    diff.mode === 'branch' ? `Branche \`${diff.branch}\` contre \`${diff.base}\` (${diff.commits.length} commit${diff.commits.length === 1 ? '' : 's'}).` : 'Aucune branche de story trouvée : ce sont les modifications non committées du dossier contre `HEAD` qui sont relues. Signalez-le en remarque majeure : le travail devrait être sur sa branche de story.', '',
    `Diff complet : \`${files.diff}\``, '', '```', diff.stat.trim() || '(aucune modification)', '```', '',
    ...(diff.untracked?.length ? ['Fichiers non suivis, absents du diff (lisez-les directement) :', '', ...diff.untracked.map(item => `- ${item}`), ''] : []),
    ...(diff.truncated ? ['Le fichier de diff a été coupé à 400 Ko : lisez le reste directement sur la branche.', ''] : []),
    '## Votre verdict', '',
    `Écrivez ce JSON dans \`${verdictFile}\`, puis répondez en une ligne : approuvé, ou le nombre de corrections demandées.`, '',
    '```json',
    JSON.stringify({ verdict: 'approve | changes', summary: 'Une ou deux phrases.', criteria: story.acceptance.map(criterion => ({ criterion, met: true, evidence: 'fichier:ligne ou test qui le montre' })), findings: [{ severity: 'blocker | major | minor', file: 'chemin', line: 12, message: 'Ce qui ne va pas et quoi faire.' }], outOfScope: ['fichiers modifiés dont la story n\'a pas besoin'] }, null, 2),
    '```', '',
    'N\'approuvez que si chaque critère est rempli avec une preuve, que rien dans le diff n\'est sans rapport avec la story, et que la Definition of Done tient.', '',
  ].join('\n');
  return [
    `# Merge request review · ${story.title} · round ${round}`, '',
    'You are the reviewer, not the author: you start from this brief and the diff, not from the developer\'s conversation. Follow the `mr-review` skill. Do not change any file except the verdict file.', '',
    ...(harness ? ['## Project harness', '', 'Read `AGENTS.md` (the rules every agent follows here) and the relevant parts of `memory/` (conventions, pitfalls, decisions) before judging. A change that breaks a convention or an accepted decision is a finding.', ''] : []),
    ...(harnessFindings.length ? ["## Mr. Mak's harness check", '', 'Mr. Mak found these in the diff itself. Keep them in your findings unless you can show they are wrong:', '', ...harnessFindings.map(finding), ''] : []),
    '## User story', '', story.description || '_No description._', '',
    '## Acceptance criteria', '', ...(story.acceptance.length ? story.acceptance.map(item => `- ${item}`) : ['- _None written: judge against the description and flag the missing criteria as a major finding._']), '',
    '## Definition of Done', '', ...definitionOfDone.map(item => `- ${item}`), '',
    '## What would merge', '',
    diff.mode === 'branch' ? `Branch \`${diff.branch}\` against \`${diff.base}\` (${diff.commits.length} commit${diff.commits.length === 1 ? '' : 's'}).` : 'No story branch was found: the uncommitted changes of the working tree against `HEAD` are reviewed instead. Flag this as a major finding: the work should be on its story branch.', '',
    `Full diff: \`${files.diff}\``, '', '```', diff.stat.trim() || '(no changes)', '```', '',
    ...(diff.untracked?.length ? ['Untracked files, not in the diff (read them directly):', '', ...diff.untracked.map(item => `- ${item}`), ''] : []),
    ...(diff.truncated ? ['The diff file was cut at 400 KB: read the rest of the change from the branch itself.', ''] : []),
    '## Your verdict', '',
    `Write this JSON to \`${verdictFile}\`, then reply with one line: approved, or the number of changes requested.`, '',
    '```json',
    JSON.stringify({ verdict: 'approve | changes', summary: 'One or two sentences.', criteria: story.acceptance.map(criterion => ({ criterion, met: true, evidence: 'file:line or test that shows it' })), findings: [{ severity: 'blocker | major | minor', file: 'path', line: 12, message: 'What is wrong and what to do.' }], outOfScope: ['files changed that the story does not need'] }, null, 2),
    '```', '',
    'Approve only when every criterion is met with evidence, nothing in the diff is unrelated to the story, and the Definition of Done holds.', '',
  ].join('\n');
}

export class Reviews {
  constructor({ scrum, sessions, repo, transcripts = null, available = () => true, announce = async () => {} }) {
    Object.assign(this, { scrum, sessions, repo, transcripts, available, announce });
  }
  settings() { return { autoReview: true, baseBranch: 'main', reviewer: 'auto', ...(this.scrum.board.settings || {}) }; }
  async start(id, { agent } = {}) {
    const story = this.scrum.story(id);
    if (story.review?.status === 'reviewing' && this.scrum.chat(story.review.chatId) && !this.scrum.chat(story.review.chatId).missing) fail('A review is already running for this story.', 409);
    const round = (story.review?.round || 0) + 1;
    const author = this.scrum.chat(story.chatId)?.agent;
    // Auto: the other agent when it is installed, else Claude in a fresh chat that
    // never saw the developer's conversation. A fixed choice wins when installed.
    const chosen = this.settings().reviewer;
    const reviewer = agent || (['claude', 'codex'].includes(chosen) && this.available(chosen) ? chosen
      : [otherAgent(author || 'claude'), 'claude', author].find(item => ['claude', 'codex'].includes(item) && this.available(item)) || 'claude');
    const base = story.base || this.settings().baseBranch, branch = story.branch || branchFor(story);
    // Code can live in another project folder; the review files always stay in the workspace.
    const project = story.cwd || this.repo, elsewhere = path.resolve(project) !== path.resolve(this.repo);
    const diff = await collectDiff(project, base, branch, { exclude: elsewhere ? [] : ['scrum'] });
    const harness = await readHarness(project), harnessFindings = scanDiff(diff.patch, diff.files, harness, this.scrum.language());
    if (!diff.patch.trim() && !diff.untracked?.length) fail('There is nothing to review: no change on the story branch or in the working tree.');
    if (diff.patch.length > MAX_PATCH) { diff.patch = `${diff.patch.slice(0, MAX_PATCH)}\n… diff cut at 400 KB …\n`; diff.truncated = true; }
    const folder = `scrum/reviews/${story.id.slice(0, 8)}`;
    const files = { diff: `${folder}/round-${round}.diff`, brief: `${folder}/round-${round}.md`, verdict: `${folder}/round-${round}.json` };
    await mkdir(path.join(this.repo, folder), { recursive: true });
    await writeFile(path.join(this.repo, files.diff), diff.patch);
    const shown = relative => elsewhere ? path.join(this.repo, relative) : relative;
    await writeFile(path.join(this.repo, files.brief), reviewBrief({ story, definitionOfDone: harness?.definitionOfDone?.length ? harness.definitionOfDone : this.scrum.board.definitionOfDone, diff, files: { ...files, diff: shown(files.diff) }, verdictFile: shown(files.verdict), round, harness, harnessFindings, language: this.scrum.language() }));
    const session = await this.sessions.create({ agent: reviewer, name: `Review · ${story.title}`.slice(0, 60), bypass: false, cwd: project, readDir: elsewhere ? this.repo : undefined,
      initialPrompt: this.scrum.language() === 'fr'
        ? `Relisez la merge request décrite dans \`${shown(files.brief)}\`. Suivez la skill mr-review et ne modifiez aucun fichier. Écrivez le verdict JSON dans \`${shown(files.verdict)}\`, ou si vous ne pouvez pas y écrire, terminez votre réponse par le verdict dans un bloc de code json.`
        : `Review the merge request described in \`${shown(files.brief)}\`. Follow the mr-review skill and change no file. Write the verdict JSON to \`${shown(files.verdict)}\`, or if you cannot write there, end your reply with the verdict in a json code block.` });
    story.chats = [...(story.chats || []), { id: session.id, role: 'reviewer', agent: reviewer, round }].slice(-30);
    story.review = { round, status: 'reviewing', harnessFindings, chatId: session.id, agent: reviewer, mode: diff.mode, base, branch: diff.branch, files, startedTurns: session.completionVersion || 0, startedAt: this.scrum.now().toISOString(), history: story.review?.history || [] };
    if (story.status !== 'review') story.status = 'review';
    await this.scrum.save();
    return { story: this.scrum.state().stories.find(item => item.id === id), session };
  }
  // The reviewer chat finished a turn: read and apply its verdict.
  async finished(session) {
    const story = this.scrum.board.stories.find(item => item.review?.chatId === session.id && item.review.status === 'reviewing');
    if (!story || (session.completionVersion || 0) <= (story.review.startedTurns || 0)) return null;
    let verdict;
    try { verdict = readVerdict(JSON.parse(await readFile(path.join(this.repo, story.review.files.verdict), 'utf8').catch(async error => {
      // A sandboxed reviewer may not write outside its project: its last reply carries the verdict instead.
      const reply = this.transcripts ? (await this.transcripts.read(session).catch(() => ({ messages: [] }))).messages.filter(item => item.role === 'assistant').pop()?.text : null;
      const block = reply && /```json\s*([\s\S]*?)```/.exec(reply)?.[1];
      if (!block) throw error;
      await writeFile(path.join(this.repo, story.review.files.verdict), block);
      return block;
    })), story.acceptance); }
    catch (error) {
      Object.assign(story.review, { status: 'error', error: error.code === 'ENOENT' ? 'The reviewer finished without writing its verdict file.' : `The verdict could not be read: ${error.message}` });
      await this.scrum.save(); return null;
    }
    // Mr. Mak's own findings always count; a secret blocks approval whatever the reviewer said.
    const own = story.review.harnessFindings || [];
    if (own.length) {
      verdict.findings = [...own.filter(item => !verdict.findings.some(found => found.file === item.file && found.line === item.line && found.severity === item.severity)), ...verdict.findings];
      if (verdict.verdict === 'approve' && own.some(item => item.severity === 'blocker')) Object.assign(verdict, { verdict: 'changes', forced: true });
    }
    return this.apply(story, verdict);
  }
  async apply(story, verdict) {
    const review = story.review, at = this.scrum.now().toISOString();
    review.history = [...(review.history || []), { round: review.round, verdict: verdict.verdict, at, unmet: verdict.criteria.filter(item => !item.met).length, findings: verdict.findings.length }].slice(-10);
    Object.assign(review, { ...verdict, finishedAt: at, error: null });
    if (verdict.verdict === 'approve') {
      review.status = 'approved';
      await this.scrum.save();
      // The approved branch goes straight to acceptance tests when they are on.
      if (this.scrum.qa && this.scrum.board.settings?.qaAuto !== false) {
        try { await this.scrum.qa.start(story.id); }
        catch (error) { story.qa = { ...(story.qa || {}), status: 'error', error: error.message }; await this.scrum.save(); }
        return story;
      }
      await this.announce({ title: story.title, body: translator(this.scrum.language())('Review approved · ready to merge'), view: 'scrum' });
      return story;
    }
    // Consecutive rounds of changes, so a failed acceptance test does not use up the review budget.
    let streak = 0; for (const item of [...review.history].reverse()) { if (item.verdict !== 'changes') break; streak++; }
    if (streak >= MAX_ROUNDS) {
      review.status = 'escalated';
      await this.scrum.save();
      await this.announce({ title: story.title, body: translator(this.scrum.language())('Review: still changes after {round} rounds · needs you', { round: review.round }), view: 'scrum' });
      return story;
    }
    review.status = 'changes';
    story.status = 'doing'; story.reworks = (story.reworks || 0) + 1; story.updatedAt = at;
    const developer = this.scrum.chat(story.chatId);
    if (developer && !developer.missing) {
      story.startedTurns = this.sessions.get(story.chatId).completionVersion || 0;
      try { this.sessions.input(story.chatId, this.feedback(story, verdict), { coordinator: true, submit: true }); review.sent = true; }
      catch { review.sent = false; }
    }
    await this.scrum.save();
    return story;
  }
  feedback(story, verdict) {
    const unmet = verdict.criteria.filter(item => !item.met), fr = this.scrum.language() === 'fr';
    const branch = story.review.branch || branchFor(story);
    const finding = item => `${item.severity.toUpperCase()} ${item.file}${item.line ? `:${item.line}` : ''}: ${item.message}`;
    return (fr ? [`Le tour de revue ${story.review.round} de « ${story.title} » demande des corrections. ${verdict.summary}`,
      ...unmet.map(item => `Critère non rempli : ${item.criterion} (${item.evidence})`),
      ...verdict.findings.map(finding),
      ...(verdict.outOfScope.length ? [`Hors périmètre, à retirer de la branche : ${verdict.outOfScope.join(', ')}`] : []),
      `Changez seulement ce que cette revue cite et gardez tout le reste identique. Corrigez sur la branche ${branch}, committez, puis répondez point par point avec la correction et sa preuve (sortie de commande, fichier et ligne). Verdict complet : ${story.review.files.verdict}`]
      : [`Review round ${story.review.round} of "${story.title}" asks for changes. ${verdict.summary}`,
      ...unmet.map(item => `Unmet criterion: ${item.criterion} (${item.evidence})`),
      ...verdict.findings.map(finding),
      ...(verdict.outOfScope.length ? [`Out of scope, remove from the branch: ${verdict.outOfScope.join(', ')}`] : []),
      `Change only what this review names and keep everything else identical. Fix these on branch ${branch}, commit, and reply with each point, its fix and the proof (command output, file and line). Full verdict: ${story.review.files.verdict}`]).join('\n');
  }

}
