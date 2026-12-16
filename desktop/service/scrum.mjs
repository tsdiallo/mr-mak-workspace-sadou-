import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJson, saveJson } from './util.mjs';
import { translator } from './language.mjs';
import { branchFor } from './review.mjs';
import { readHarness, recordDelivered } from './harness.mjs';

// A Scrum board for agent work, kept as plain files in the workspace so agents
// and people read the same thing: scrum/board.json, one Markdown brief per
// story started in a chat, and one Markdown file per daily summary.
export const STATUSES = ['backlog', 'todo', 'doing', 'review', 'done'];
const SPRINT_STATUSES = ['planned', 'active', 'closed'];
const DEFAULT_DONE = [
  'Every acceptance criterion is met and shown',
  'Tests cover the change and pass',
  'No credentials, personal data or unrelated changes in the diff',
  'A short summary explains what changed and how to check it',
];
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const text = (value, max, name) => {
  if (value == null) return '';
  if (typeof value !== 'string') fail(`${name} must be text.`);
  const clean = value.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
  if (clean.length > max) fail(`${name} must be ${max} characters or fewer.`);
  return clean;
};
const list = (value, name) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 20) fail(`${name} must be a list of 20 items or fewer.`);
  return value.map(item => text(item, 300, name)).filter(Boolean);
};
const day = value => {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) fail('Dates use YYYY-MM-DD.');
  return value;
};
const slug = value => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'story';
const local = date => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

export class Scrum {
  constructor({ repo, sessions, approvals = null, changed = () => {}, announce = async () => {}, now = () => new Date(), language = () => 'en' }) {
    Object.assign(this, { repo, sessions, approvals, changed, announce, now, language });
    this.file = path.join(repo, 'scrum/board.json');
    this.saves = Promise.resolve();
  }
  async init() {
    const saved = await readJson(this.file, null);
    this.board = { version: 1, sprints: [], stories: [], definitionOfDone: DEFAULT_DONE, settings: { dailyTime: '09:00', autoReview: true, baseBranch: 'main', qaAuto: true, requireGate: true, testCommand: null, prodBranch: 'main' }, lastDaily: null, ...(saved || {}) };
    this.board.settings = { dailyTime: '09:00', autoReview: true, baseBranch: 'main', qaAuto: true, requireGate: true, testCommand: null, prodBranch: 'main', ...this.board.settings };
    // A finished turn in a story's chat hands the story to review.
    this.sessions.on?.('session', session => { void this.finished(session).catch(() => {}); void this.reviews?.finished(session).catch(() => {}); void this.qa?.finished(session).catch(() => {}); });
    // The daily writes itself once a day at the chosen time, while the app runs.
    this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 60000); this.timer.unref?.();
    return this;
  }
  close() { clearInterval(this.timer);
  }
  save() {
    this.saves = this.saves.catch(() => {}).then(() => saveJson(this.file, this.board));
    return this.saves.then(() => this.changed(this.state()));
  }
  chat(id) {
    if (!id) return null;
    try {
      const session = this.sessions.get(id);
      return { id: session.id, name: session.name, agent: session.agent, status: session.status, activity: session.activity || null, attention: !!session.attention };
    } catch { return { id, missing: true }; }
  }
  state() {
    const active = this.board.sprints.find(sprint => sprint.status === 'active') || null;
    return { ...this.board, root: this.repo, activeSprintId: active?.id || null, stories: this.board.stories.map(story => ({ ...story, chat: this.chat(story.chatId) })) };
  }
  story(id) { return this.board.stories.find(item => item.id === id) || fail('Story not found.', 404); }

  async saveStory(data) {
    const at = this.now().toISOString();
    const existing = data.id ? this.story(data.id) : null;
    const title = data.title === undefined && existing ? existing.title : text(data.title, 140, 'Title');
    if (!title) fail('Give the story a title.');
    const sprintId = data.sprintId === undefined ? existing?.sprintId ?? null : data.sprintId || null;
    if (sprintId && !this.board.sprints.some(sprint => sprint.id === sprintId)) fail('Sprint not found.', 404);
    let status = data.status == null ? existing?.status || (sprintId ? 'todo' : 'backlog') : data.status;
    if (!STATUSES.includes(status)) fail('Unknown status.');
    // Production gate: agent work reaches Done only with an approved review and passing acceptance tests.
    if (status === 'done' && existing && existing.status !== 'done' && existing.chatId && this.board.settings.requireGate !== false && data.force !== true
      && !(existing.review?.status === 'approved' && existing.qa?.status === 'passed')) fail('Merging needs an approved review and passing acceptance tests.', 409);
    // A story in a sprint is never in the backlog column; one outside a sprint always is.
    if (!sprintId) status = 'backlog'; else if (status === 'backlog') status = 'todo';
    const testCommand = data.testCommand === undefined ? existing?.testCommand ?? null : text(data.testCommand, 500, 'Test command') || null;
    const cwd = data.cwd === undefined ? existing?.cwd ?? null : data.cwd || null;
    if (cwd !== null && (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.length > 500)) fail('Choose a project folder.');
    const points = data.points === undefined ? existing?.points ?? null : data.points === null || data.points === '' ? null : Number(data.points);
    if (points !== null && (!Number.isInteger(points) || points < 0 || points > 100)) fail('Points are a whole number from 0 to 100.');
    const story = {
      ...(existing || { id: randomUUID(), createdAt: at, chatId: null, brief: null }),
      title,
      description: data.description === undefined ? existing?.description || '' : text(data.description, 4000, 'Description'),
      acceptance: data.acceptance === undefined ? existing?.acceptance || [] : list(data.acceptance, 'Acceptance criteria'),
      points, sprintId, status, cwd, testCommand, updatedAt: at,
      ...(!existing && typeof data.from === 'string' && this.board.stories.some(item => item.id === data.from) ? { from: data.from } : {}),
    };
    story.doneAt = status === 'done' ? existing?.doneAt || at : null;
    // A merge that skipped the gate stays visible on the story and in the retro.
    if (status === 'done' && data.force === true && existing?.status !== 'done' && !(existing?.review?.status === 'approved' && existing?.qa?.status === 'passed')) story.forcedMerge = at;
    if (status === 'doing' && !story.startedAt) story.startedAt = at;
    // A story sent back from review counts as rework in the retro.
    if (existing?.status === 'review' && ['todo', 'doing'].includes(status)) story.reworks = (existing.reworks || 0) + 1;
    const delivered = status === 'done' && existing && existing.status !== 'done' && existing.chatId;
    if (existing) Object.assign(existing, story); else this.board.stories.push(story);
    await this.save();
    // The project's shared memory keeps what was merged.
    if (delivered) await recordDelivered(existing.cwd || this.repo, existing, this.now()).catch(() => false);
    return this.state().stories.find(item => item.id === story.id);
  }
  async move(id, status, { force = false } = {}) { return this.saveStory({ id, status, force }); }
  async removeStory(id) {
    this.story(id);
    this.board.stories = this.board.stories.filter(item => item.id !== id);
    await this.save(); return { removed: id };
  }

  async saveSprint(data) {
    const existing = data.id ? this.board.sprints.find(item => item.id === data.id) || fail('Sprint not found.', 404) : null;
    const name = data.name === undefined && existing ? existing.name : text(data.name, 80, 'Name') || `Sprint ${this.board.sprints.length + 1}`;
    const status = data.status === undefined ? existing?.status || 'planned' : data.status;
    if (!SPRINT_STATUSES.includes(status)) fail('Unknown sprint status.');
    const sprint = {
      ...(existing || { id: randomUUID(), createdAt: this.now().toISOString() }), name,
      goal: data.goal === undefined ? existing?.goal || '' : text(data.goal, 500, 'Goal'),
      start: data.start === undefined ? existing?.start || null : day(data.start),
      end: data.end === undefined ? existing?.end || null : day(data.end), status,
    };
    if (sprint.start && sprint.end && sprint.end < sprint.start) fail('A sprint ends after it starts.');
    // One active sprint at a time: starting one closes the previous.
    // It goes through the full close, so the previous sprint gets its retro too.
    if (status === 'active') for (const other of this.board.sprints) if (other.id !== sprint.id && other.status === 'active') await this.saveSprint({ id: other.id, status: 'closed' });
    const closing = status === 'closed' && existing?.status !== 'closed';
    if (existing) Object.assign(existing, sprint); else this.board.sprints.push(sprint);
    const saved = existing || sprint;
    if (closing) {
      // The retro reads the sprint as it ended; unfinished stories then return to the backlog.
      const retro = await this.saveRetro(saved.id);
      saved.retro = retro.path; saved.closedAt = this.now().toISOString();
      saved.velocity = retro.points.done; saved.committed = retro.points.total;
      for (const story of this.board.stories) if (story.sprintId === saved.id && story.status !== 'done') Object.assign(story, { sprintId: null, status: 'backlog', carriedFrom: saved.id, updatedAt: this.now().toISOString() });
    }
    await this.save(); return saved;
  }
  async setSettings(data) {
    if (data.dailyTime !== undefined) {
      if (data.dailyTime !== null && (typeof data.dailyTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(data.dailyTime))) fail('The daily time uses HH:MM, or null to turn it off.');
      this.board.settings.dailyTime = data.dailyTime;
    }
    if (data.autoReview !== undefined) this.board.settings.autoReview = data.autoReview === true;
    if (data.qaAuto !== undefined) this.board.settings.qaAuto = data.qaAuto === true;
    if (data.requireGate !== undefined) this.board.settings.requireGate = data.requireGate === true;
    if (data.testCommand !== undefined) this.board.settings.testCommand = text(data.testCommand, 500, 'Test command') || null;
    if (data.tester !== undefined) { if (!['auto', 'claude', 'codex'].includes(data.tester)) fail('Choose auto, claude or codex as tester.'); this.board.settings.tester = data.tester; }
    if (data.prodBranch !== undefined) {
      if (typeof data.prodBranch !== 'string' || !/^[A-Za-z0-9._/-]{1,100}$/.test(data.prodBranch) || data.prodBranch.startsWith('-')) fail('The production branch uses letters, digits, . _ / and -.');
      this.board.settings.prodBranch = data.prodBranch;
    }
    if (data.reviewer !== undefined) { if (!['auto', 'claude', 'codex'].includes(data.reviewer)) fail('Choose auto, claude or codex as reviewer.'); this.board.settings.reviewer = data.reviewer; }
    if (data.baseBranch !== undefined) {
      if (typeof data.baseBranch !== 'string' || !/^[A-Za-z0-9._/-]{1,100}$/.test(data.baseBranch) || data.baseBranch.startsWith('-')) fail('The base branch uses letters, digits, . _ / and -.');
      this.board.settings.baseBranch = data.baseBranch;
    }
    await this.save(); return this.board.settings;
  }
  async setDone(items) { this.board.definitionOfDone = list(items, 'Definition of Done'); await this.save(); return this.board.definitionOfDone; }

  brief(story, harness = null, later = null) {
    const fr = this.language() === 'fr';
    const dod = (harness?.definitionOfDone?.length ? harness.definitionOfDone : this.board.definitionOfDone).map(item => `- ${item}`);
    const branch = story.branch || branchFor(story), base = story.base || this.board.settings.baseBranch || 'main';
    const test = harness?.commands?.test;
    const lines = fr ? [`# ${story.title}`, '', story.description || '_Pas de description._', '', '## Critères d\'acceptation', '',
      ...(story.acceptance.length ? story.acceptance.map(item => `- [ ] ${item}`) : ['- _Aucun critère écrit : proposez-en avant de commencer._']),
      '', '## Definition of Done', '', ...dod,
      ...(harness ? ['', '## Harness du projet', '', `Suivez \`AGENTS.md\` (les règles de chaque agent ici) et lisez d'abord \`memory/\` avec la skill project-memory. Lancez ${test ? `\`${test}\`` : 'la commande de tests'} avant de finir, et ajoutez à memory/ ce que vous avez appris.`] : []),
      '', '## Branche', '', `Travaillez sur la branche \`${branch}\`, créée depuis \`${base}\` si elle n'existe pas. Committez-y votre travail sans le fusionner : un relecteur indépendant lit le diff de la branche au regard des critères, puis la personne fusionne. Si un connecteur GitHub ou GitLab est disponible, vous pouvez ouvrir une merge request en brouillon.`,
      '', '## Comment travailler', '',
      '- Commencez votre première réponse en reformulant le but et les critères en deux lignes, sans ajouter d\'idées.',
      '- Livrez d\'abord la plus petite version utilisable de bout en bout, puis complétez-la.',
      ...(later ? [`- Les idées hors des critères ne vont pas dans la branche : ajoutez-les, une par ligne commençant par « - », dans \`${later}\`. Mr. Mak les verse au backlog.`] : ['- Les idées hors des critères ne vont pas dans la branche : listez-les sous « Plus tard ».']),
      '- Tranchez les détails vous-même avec des valeurs par défaut sensées. Ne posez à la personne que les questions de fond, après avoir cherché vous-même.',
      '- Prouvez ce que vous affirmez : les commandes lancées et leur sortie, les fichiers, les tests. N\'écrivez jamais « fait » sans preuve.',
      '- Méthode complète : skill `methode-prompting-poteto`.',
      '', '## Quand vous avez fini', '', 'Répondez avec : ce qui a changé, la preuve de chaque critère, ce qui reste ouvert, et les idées notées pour plus tard.', '']
      : [`# ${story.title}`, '', story.description || '_No description._', '', '## Acceptance criteria', '',
      ...(story.acceptance.length ? story.acceptance.map(item => `- [ ] ${item}`) : ['- _None written yet: propose some before starting._']),
      '', '## Definition of Done', '', ...dod,
      ...(harness ? ['', '## Project harness', '', `Follow \`AGENTS.md\` (the rules every agent follows here) and read \`memory/\` first with the project-memory skill. Run ${test ? `\`${test}\`` : 'the test command'} before you finish, and add what you learned to memory/.`] : []),
      '', '## Branch', '', `Work on the branch \`${branch}\`, created from \`${base}\` if it does not exist. Commit your work there and do not merge it: an independent reviewer reads the branch diff against its acceptance criteria, then the person merges. If a GitHub or GitLab connector is available, you may open a draft merge request.`,
      '', '## How to work', '',
      '- Start your first reply by restating the goal and the criteria in two lines, without adding ideas.',
      '- Build the smallest usable version end to end first, then complete it.',
      ...(later ? [`- Ideas beyond the criteria stay out of the branch: add them, one per line starting with "- ", to \`${later}\`. Mr. Mak moves them to the backlog.`] : ['- Ideas beyond the criteria stay out of the branch: list them under "Later".']),
      '- Settle details yourself with sensible defaults. Ask the person only questions of substance, after you have looked yourself.',
      '- Prove what you claim: the commands you ran and their output, the files, the tests. Never write "done" without proof.',
      '- Full method: the `methode-prompting-poteto` skill.',
      '', '## When you finish', '', 'Reply with: what changed, the proof for each criterion, what is left open, and the ideas noted for later.', ''];
    return lines.join('\n');
  }
  laterTemplate() {
    return this.language() === 'fr'
      ? '# Plus tard\n\n<!-- Une idée par ligne, commençant par « - ». Mr. Mak les verse au backlog à la fin de chaque tour. -->\n'
      : '# Later\n\n<!-- One idea per line, starting with "- ". Mr. Mak moves them to the backlog at the end of each turn. -->\n';
  }
  // Ideas the developer kept out of the branch become backlog stories.
  async harvestLater(story) {
    if (!story.later) return [];
    const file = path.join(this.repo, story.later);
    const text = await readFile(file, 'utf8').catch(() => '');
    const ideas = [...new Set(text.split(/\r?\n/).map(line => /^\s*(?:[-*]|\d+[.)])\s+(.+)$/.exec(line)?.[1]?.trim()).filter(Boolean))].slice(0, 10);
    const created = [];
    for (const idea of ideas) {
      const title = idea.replace(/\s+/g, ' ').slice(0, 120);
      if (this.board.stories.some(item => item.title.toLowerCase() === title.toLowerCase())) continue;
      const fr = this.language() === 'fr';
      created.push(await this.saveStory({ title, description: fr ? `Idée notée pendant « ${story.title} ».` : `Idea noted while working on "${story.title}".`, status: 'backlog', cwd: story.cwd || null, from: story.id }));
    }
    if (ideas.length) await writeFile(file, this.laterTemplate());
    if (created.length) { story.laterStories = [...(story.laterStories || []), ...created.map(item => item.id)].slice(-50); await this.save(); }
    return created;
  }
  // Opens a chat that starts by reading the story's brief, and links it to the story.
  async start(id, { agent, effort, bypass = false } = {}) {
    const story = this.story(id);
    if (story.chatId && !this.chat(story.chatId)?.missing) fail('This story already has a chat. Open it from the card.', 409);
    if (!['claude', 'codex'].includes(agent)) fail('Start a story with Claude or Codex.');
    const harness = await readHarness(story.cwd || this.repo);
    story.branch ||= branchFor(story); story.base ||= harness?.branches?.base || this.board.settings.baseBranch || 'main';
    const file = `scrum/stories/${local(this.now())}-${slug(story.title)}-${story.id.slice(0, 8)}.md`;
    const elsewhere = story.cwd && path.resolve(story.cwd) !== path.resolve(this.repo);
    const elsewhereFile = relative => elsewhere ? path.join(this.repo, relative) : relative;
    await mkdir(path.join(this.repo, 'scrum/stories'), { recursive: true });
    const later = file.replace(/\.md$/, '.later.md');
    await writeFile(path.join(this.repo, later), this.laterTemplate());
    await writeFile(path.join(this.repo, file), this.brief(story, harness, elsewhereFile(later)));
    const brief = elsewhereFile(file);
    const session = await this.sessions.create({
      agent, effort, bypass: bypass === true, name: story.title.slice(0, 60), cwd: story.cwd || undefined, readDir: elsewhere ? this.repo : undefined,
      initialPrompt: this.language() === 'fr'
        ? `Travaillez sur la user story décrite dans \`${brief}\`. Lisez-la d'abord, remplissez ses critères d'acceptation et sa Definition of Done, puis répondez avec le résumé qu'elle demande.`
        : `Work on the user story in \`${brief}\`. Read it first, meet its acceptance criteria and Definition of Done, then reply with the summary it asks for.`,
    });
    story.chats = [...(story.chats || []), { id: session.id, role: 'developer', agent }].slice(-30);
    Object.assign(story, { branch: story.branch || branchFor(story), base: story.base || this.board.settings.baseBranch || 'main', chatId: session.id, brief: file, later, status: story.sprintId ? 'doing' : 'backlog', startedAt: story.startedAt || this.now().toISOString(), startedTurns: session.completionVersion || 0, updatedAt: this.now().toISOString() });
    await this.save();
    return { story: this.state().stories.find(item => item.id === id), session };
  }
  async finished(session) {
    const story = this.board.stories.find(item => item.chatId === session.id);
    if (!story || story.status !== 'doing') return;
    if ((session.completionVersion || 0) <= (story.startedTurns || 0)) return;
    story.status = 'review'; story.updatedAt = this.now().toISOString();
    await this.save();
    await this.harvestLater(story).catch(() => []);
    // An independent reviewer reads the branch as soon as the developer hands it over.
    if (this.reviews && this.board.settings.autoReview !== false) {
      try { await this.reviews.start(story.id); }
      catch (error) { story.review = { ...(story.review || {}), status: 'error', error: error.message }; await this.save(); }
    }
  }

  // The daily: what moved since yesterday, what is in progress, what waits for the person.
  daily() {
    const now = this.now(), since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const sprint = this.board.sprints.find(item => item.status === 'active');
    const stories = this.state().stories.filter(item => !sprint || item.sprintId === sprint.id);
    const T = translator(this.language());
    const line = item => `- ${item.title}${item.points != null ? ` (${item.points} pts)` : ''}${item.chat && !item.chat.missing ? T(' — chat: {name}', { name: item.chat.name }) : ''}`;
    const done = stories.filter(item => item.status === 'done' && item.doneAt >= since);
    const doing = stories.filter(item => item.status === 'doing');
    const review = stories.filter(item => item.status === 'review');
    const blocked = stories.filter(item => item.chat?.activity === 'waiting' || item.chat?.attention);
    const points = stories.reduce((sum, item) => sum + (item.points || 0), 0);
    const burned = stories.filter(item => item.status === 'done').reduce((sum, item) => sum + (item.points || 0), 0);
    const approvals = this.approvals?.summary(since) || null;
    const section = (title, items, empty) => [`## ${T(title)}`, '', ...(items.length ? items.map(line) : [`_${T(empty)}_`]), ''];
    const markdown = [
      `# ${T('Daily · {date}', { date: local(now) })}`, '',
      sprint ? `**${sprint.name}**${sprint.goal ? ` — ${sprint.goal}` : ''}${sprint.end ? T(' · ends {date}', { date: sprint.end }) : ''}` : T('_No active sprint: showing every story._'), '',
      T('Progress: {done} / {total} points done.', { done: burned, total: points }), '',
      ...section('Done since yesterday', done, 'Nothing finished in the last 24 hours.'),
      ...section('In progress', doing, 'Nothing in progress.'),
      ...section('Ready for review', review, 'Nothing waiting for review.'),
      ...section('Blocked · waiting for you', blocked, 'No chat is waiting for you.'),
      ...(this.finops?.planLine(T) ? [`## ${T('Plan usage')}`, '', this.finops.planLine(T), ''] : []),
      ...(approvals ? [`## ${T('Approvals in the last 24 hours')}`, '', approvals.total ? T('{total} answered · {phone} from the phone · {refused} refused or cancelled', approvals) : T('_No question answered through Mr. Mak._'), ''] : []),
    ].join('\n');
    return { date: local(now), markdown, counts: { done: done.length, doing: doing.length, review: review.length, blocked: blocked.length }, points: { total: points, done: burned }, approvals };
  }
  async saveDaily() {
    const daily = this.daily(), file = `scrum/daily/${daily.date}.md`;
    await mkdir(path.join(this.repo, 'scrum/daily'), { recursive: true });
    await writeFile(path.join(this.repo, file), daily.markdown);
    return { ...daily, path: file };
  }

  // The retro: what the sprint committed and delivered, rework, cycle time,
  // velocity across sprints, and the three questions the team answers.
  retro(sprintId) {
    const sprint = this.board.sprints.find(item => item.id === sprintId) || fail('Sprint not found.', 404);
    const stories = this.board.stories.filter(item => item.sprintId === sprint.id);
    const done = stories.filter(item => item.status === 'done'), open = stories.filter(item => item.status !== 'done');
    const sum = items => items.reduce((total, item) => total + (item.points || 0), 0);
    const points = { total: sum(stories), done: sum(done) };
    const cycles = done.filter(item => item.startedAt && item.doneAt).map(item => (Date.parse(item.doneAt) - Date.parse(item.startedAt)) / 3600000);
    const cycle = cycles.length ? cycles.reduce((a, b) => a + b, 0) / cycles.length : null;
    const reworked = stories.filter(item => item.reworks);
    const T = translator(this.language());
    const hours = value => value < 48 ? T('{value} h', { value: Math.round(value) }) : T('{value} days', { value: (value / 24).toFixed(1) });
    const history = this.board.sprints.filter(item => item.status === 'closed' && item.id !== sprint.id && item.velocity != null).slice(-5);
    const line = item => `- ${item.title}${item.points != null ? ` (${item.points} pts)` : ''}`;
    const markdown = [
      `# ${T('Retro · {name}', { name: sprint.name })}`, '',
      sprint.goal ? T('**Goal:** {goal}', { goal: sprint.goal }) : T('_No sprint goal was set._'), '',
      `${sprint.start || '…'} → ${sprint.end || '…'} · ${T('{done} / {total} points delivered', points)}${points.total ? ` (${Math.round(points.done / points.total * 100)} %)` : ''}`, '',
      `## ${T('Delivered')}`, '', ...(done.length ? done.map(line) : [T('_Nothing reached Done._')]), '',
      `## ${T('Not finished · back to the backlog')}`, '', ...(open.length ? open.map(line) : [T('_Everything planned was delivered._')]), '',
      `## ${T('Signals')}`, '',
      T('- Average cycle time: {value}', { value: cycle == null ? T('not measured') : hours(cycle) }),
      `${T('- Stories sent back from review: {count}', { count: reworked.length })}${reworked.length ? ` (${reworked.map(item => item.title).join(', ')})` : ''}`,
      ...(done.some(item => item.forcedMerge) ? [T('- Merged without passing acceptance tests: {list}', { list: done.filter(item => item.forcedMerge).map(item => item.title).join(', ') })] : []),
      `${T('- Velocity: {points} points', { points: points.done })}${history.length ? T(' · previous sprints: {list}', { list: history.map(item => `${item.name} ${item.velocity}`).join(', ') }) : ''}`, '',
      `## ${T('What went well')}`, '', '- ', '',
      `## ${T('What to improve')}`, '', '- ', '',
      `## ${T('One action for the next sprint')}`, '', '- ', '',
    ].join('\n');
    return { sprint: sprint.id, markdown, points, cycleHours: cycle, reworked: reworked.length, delivered: done.length, unfinished: open.length };
  }
  async saveRetro(sprintId) {
    const retro = this.retro(sprintId), sprint = this.board.sprints.find(item => item.id === sprintId);
    const file = `scrum/retro/${local(this.now())}-${slug(sprint.name)}.md`;
    await mkdir(path.join(this.repo, 'scrum/retro'), { recursive: true });
    await writeFile(path.join(this.repo, file), retro.markdown);
    return { ...retro, path: file };
  }
  async tick() {
    const time = this.board.settings?.dailyTime, now = this.now(), today = local(now);
    if (!time || this.board.lastDaily === today || !this.board.stories.length) return null;
    const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    if (clock < time) return null;
    this.board.lastDaily = today;
    await this.finops?.report({ fresh: true }).catch(() => null);
    const daily = await this.saveDaily();
    await this.save();
    const { done, doing, blocked } = daily.counts;
    const T = translator(this.language());
    await this.announce({ title: T('Daily'), body: `${T('{done} done · {doing} in progress', { done, doing })}${blocked ? T(' · {blocked} waiting for you', { blocked }) : ''}`, view: 'scrum' });
    return daily;
  }
}
