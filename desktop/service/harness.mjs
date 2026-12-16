import { execFile } from 'node:child_process';
import { cp, mkdir, readFile, readdir, stat, writeFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// The project harness every agent shares. AGENTS.md is the one rulebook (Codex,
// OpenCode and most agents read it; CLAUDE.md imports it), harness.json holds
// the commands, branches and protected paths Mr. Mak and the agents use,
// memory/ is the project's shared memory, and the review and testing skills are
// installed for Claude and Codex alike. Mr. Mak also checks every diff against
// the harness itself: secrets and protected paths.
const run = promisify(execFile);
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const skillsRoot = fileURLToPath(new URL('../../.agents/skills/', import.meta.url));
export const SHARED_SKILLS = ['mr-review', 'qa-testing', 'project-memory', 'methode-prompting-poteto'];

export const STACKS = {
  node: { label: 'Node / TypeScript', commands: { install: 'npm ci', test: 'npm ci && npm test', lint: 'npm run lint --if-present', build: 'npm run build --if-present' }, ignore: ['node_modules/', 'dist/', 'coverage/', '.env', '.env.*', '!.env.example'] },
  python: { label: 'Python', commands: { install: 'pip install -r requirements.txt', test: 'python -m pytest -q', lint: 'python -m ruff check .', build: '' }, ignore: ['__pycache__/', '.venv/', '.pytest_cache/', '*.pyc', '.env', '.env.*', '!.env.example'] },
  generic: { label: 'Generic', commands: { install: '', test: '', lint: '', build: '' }, ignore: ['.env', '.env.*', '!.env.example'] },
};
export const DEFAULT_PROTECTED = ['.env', '.env.*', '**/*.pem', '**/*.key', '**/id_rsa*', 'secrets/**', '.github/workflows/**', 'harness.json'];

export function harnessFile({ name, stack = 'generic', description = '', language = 'en' }) {
  const kit = STACKS[stack] || STACKS.generic;
  return {
    version: 1, name, description, stack, language: language === 'fr' ? 'fr' : 'en',
    commands: kit.commands,
    branches: { base: 'main', production: 'main', story: 'story/<title>-<id>' },
    protected: DEFAULT_PROTECTED,
    definitionOfDone: language === 'fr' ? [
      'Chaque critère d\'acceptation est rempli et prouvé',
      'Des tests couvrent le changement et la commande de tests passe',
      'Aucun secret, aucune donnée personnelle ni modification sans rapport dans le diff',
      'memory/ mis à jour quand une décision, une convention ou un piège a été appris',
      'Un court résumé explique ce qui a changé et comment le vérifier',
    ] : [
      'Every acceptance criterion is met and shown',
      'Tests cover the change and the test command passes',
      'No secret, personal data or unrelated change in the diff',
      'memory/ updated when a decision, convention or pitfall was learned',
      'A short summary explains what changed and how to check it',
    ],
  };
}

export function agentsFile(h) {
  const fr = h.language === 'fr';
  const command = (key, fallback) => h.commands?.[key] ? `\`${h.commands[key]}\`` : fallback;
  if (fr) return `# ${h.name}

${h.description || 'Décrivez le projet en une ou deux phrases.'}

Ce fichier est le règlement que suit chaque agent ici : Claude, Codex et les
autres. \`CLAUDE.md\` l'importe. Mr. Mak lit \`harness.json\` pour les mêmes
commandes, branches et chemins protégés.

## Avant de commencer

1. Lisez \`memory/conventions.md\`, \`memory/pitfalls.md\` et les décisions de
   \`memory/decisions/\` qui touchent votre tâche (skill \`project-memory\`).
2. Si vous avez reçu le brief d'une story, lisez-le : ses critères
   d'acceptation et sa Definition of Done font foi.
3. Travaillez selon la skill \`methode-prompting-poteto\` : reformulez le but,
   livrez d'abord la plus petite version utilisable de bout en bout, tranchez
   les détails avec des valeurs par défaut et prouvez ce que vous affirmez.

## Commandes

- Installation : ${command('install', '_pas encore définie_')}
- Tests : ${command('test', '_pas encore définie : ajoutez-la dans harness.json_')}
- Lint : ${command('lint', '_non définie_')}
- Build : ${command('build', '_non définie_')}

Lancez la commande de tests avant d'annoncer une tâche terminée.

## Branches

- Travaillez sur la branche de votre story (\`${h.branches.story}\`), créée depuis \`${h.branches.base}\`.
- Ne committez jamais sur \`${h.branches.production}\`, ne fusionnez pas, ne forcez
  jamais un push. Un relecteur et un testeur vérifient la branche ; la personne fusionne.

## Rôles

- **Développeur** : réalise la story sur sa branche, avec des tests, et termine
  par ce qui a changé et la preuve de chaque critère.
- **Relecteur** (skill \`mr-review\`) : lit le diff préparé par Mr. Mak, ne
  modifie aucun fichier, écrit le verdict.
- **Testeur** (skill \`qa-testing\`) : ne modifie que des fichiers de test,
  prouve chaque critère par un test, écrit le rapport.

## Jamais

- Committer un secret, un jeton, un mot de passe ou une donnée personnelle.
  Utilisez \`.env\` (ignoré) et tenez \`.env.example\` à jour.
- Modifier un chemin protégé sans qu'on le demande : ${h.protected.map(item => `\`${item}\``).join(', ')}.
- Toucher des fichiers sans rapport, reformater des fichiers entiers ou mettre
  à jour des dépendances dont la tâche n'a pas besoin. Les idées en plus vont
  dans la liste « Plus tard », pas dans la branche.
- Écrire « fait » sans preuve : une commande et sa sortie, un fichier, un test.

## Après la tâche

- Une décision qui dure : un ADR dans \`memory/decisions/\`.
- Une convention suivie ou posée : \`memory/conventions.md\`.
- Un piège rencontré (et la sortie) : \`memory/pitfalls.md\`.
`;
  return `# ${h.name}

${h.description || 'Describe the project in one or two sentences.'}

This file is the rulebook every agent follows here: Claude, Codex and the
others. \`CLAUDE.md\` imports it. Mr. Mak reads \`harness.json\` for the same
commands, branches and protected paths.

## Before you start

1. Read \`memory/conventions.md\`, \`memory/pitfalls.md\` and the decisions in
   \`memory/decisions/\` that touch your task. Use the \`project-memory\` skill.
2. If you were given a story brief, read it: its acceptance criteria and
   Definition of Done are the contract.
3. Work the way the \`methode-prompting-poteto\` skill describes: restate the
   goal, build the smallest usable version end to end first, settle details
   with sensible defaults, and prove what you claim.

## Commands

- Install: ${command('install', '_not set yet_')}
- Test: ${command('test', '_not set yet: add one to harness.json_')}
- Lint: ${command('lint', '_not set_')}
- Build: ${command('build', '_not set_')}

Run the test command before you report a task as finished.

## Branches

- Work on your story branch (\`${h.branches.story}\`), created from \`${h.branches.base}\`.
- Never commit to \`${h.branches.production}\`, never merge, never force-push.
  A reviewer and a tester check the branch; the person merges.

## Roles

- **Developer**: build the story on its branch, with tests, and finish with a
  summary of what changed and how each criterion is met.
- **Reviewer** (\`mr-review\` skill): read the diff Mr. Mak prepared, change no
  file, write the verdict.
- **Tester** (\`qa-testing\` skill): change test files only, prove each
  criterion with a test, write the report.

## Never

- Commit secrets, tokens, passwords or personal data. Use \`.env\` (ignored)
  and keep \`.env.example\` up to date.
- Change protected paths without being asked: ${h.protected.map(item => `\`${item}\``).join(', ')}.
- Change unrelated files, reformat whole files or upgrade dependencies that the
  task does not need. Extra ideas go in a "Later" list, not in the branch.
- Say "done" without proof: a command and its output, a file, a test.

## After the task

- A decision with lasting impact: add an ADR in \`memory/decisions/\`.
- A convention you followed or set: add it to \`memory/conventions.md\`.
- A trap you hit (and how you got out): add it to \`memory/pitfalls.md\`.
`;
}


export const claudeFile = (language = 'en') => language === 'fr' ? `@AGENTS.md

Les notes propres à Claude vont ci-dessous ; les règles communes restent dans AGENTS.md pour que chaque agent suive les mêmes.
` : `@AGENTS.md

Claude-specific notes go below; the shared rules live in AGENTS.md so every agent follows the same ones.
`;

const memoryFiles = h => h.language === 'fr' ? ({
  'memory/README.md': `# Mémoire du projet\n\nPartagée par chaque agent et chaque personne sur ${h.name}. À lire avant de travailler, à compléter après. Voir la skill \`project-memory\`.\n\n- \`conventions.md\` : comment on fait ici.\n- \`pitfalls.md\` : les pièges déjà rencontrés, et la sortie.\n- \`decisions/\` : les décisions d'architecture, une par fichier.\n- \`delivered.md\` : les stories fusionnées, écrit par Mr. Mak.\n`,
  'memory/conventions.md': '# Conventions\n\n<!-- Une ligne chacune : la règle, puis pourquoi. -->\n',
  'memory/pitfalls.md': '# Pièges\n\n<!-- Une entrée chacun : ce qui a mal tourné, comment ça s\'est vu, comment l\'éviter. -->\n',
  'memory/decisions/0001-record-decisions.md': `# 1. Consigner les décisions d'architecture\n\nDate : ${new Date().toISOString().slice(0, 10)}\n\n## Statut\n\nAcceptée\n\n## Contexte\n\nPlusieurs agents et personnes travaillent sur ce projet ; les décisions doivent survivre à une conversation.\n\n## Décision\n\nLes décisions qui durent sont écrites en fiches numérotées dans memory/decisions/.\n\n## Conséquences\n\nLes agents lisent les fiches concernées avant de modifier une zone.\n`,
  'memory/delivered.md': '# Livré\n\n<!-- Écrit par Mr. Mak quand une story est fusionnée. -->\n',
}) : ({
  'memory/README.md': `# Project memory\n\nShared by every agent and person on ${h.name}. Read before working; add what you learned after. See the \`project-memory\` skill.\n\n- \`conventions.md\`: how things are done here.\n- \`pitfalls.md\`: traps already hit, and the way out.\n- \`decisions/\`: architecture decision records, one per file.\n- \`delivered.md\`: stories merged, written by Mr. Mak.\n`,
  'memory/conventions.md': '# Conventions\n\n<!-- One line each: the rule, then why. -->\n',
  'memory/pitfalls.md': '# Pitfalls\n\n<!-- One entry each: what went wrong, how it showed, how to avoid it. -->\n',
  'memory/decisions/0001-record-decisions.md': `# 1. Record architecture decisions\n\nDate: ${new Date().toISOString().slice(0, 10)}\n\n## Status\n\nAccepted\n\n## Context\n\nSeveral agents and people work on this project; decisions must outlive one chat.\n\n## Decision\n\nDecisions with lasting impact are written as numbered records in memory/decisions/.\n\n## Consequences\n\nAgents read the relevant records before changing an area.\n`,
  'memory/delivered.md': '# Delivered\n\n<!-- Written by Mr. Mak when a story is merged. -->\n',
});

const exists = file => stat(file).then(() => true, () => false);

// Adds every missing harness file; existing files are never overwritten.
export async function installHarness(dir, { name = path.basename(dir), stack = 'generic', description = '', language = 'en' } = {}) {
  if (!path.isAbsolute(dir)) fail('Choose a project folder.');
  if (!(await stat(dir).catch(() => null))?.isDirectory()) fail('This project folder does not exist.', 404);
  const existing = await readHarness(dir);
  const h = existing || harnessFile({ name, stack, description, language });
  const fr = h.language === 'fr';
  const files = {
    'harness.json': JSON.stringify(h, null, 2) + '\n',
    'AGENTS.md': agentsFile(h), 'CLAUDE.md': claudeFile(h.language),
    ...memoryFiles(h),
    '.env.example': fr ? '# Noms des variables d\'environnement du projet, sans valeurs.\n' : '# Names of the environment variables the project needs, without values.\n',
  };
  const added = [], kept = [];
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(dir, relative);
    if (await exists(file)) { kept.push(relative); continue; }
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content); added.push(relative);
  }
  // .gitignore: append the stack's entries it lacks.
  const ignoreFile = path.join(dir, '.gitignore'), current = await readFile(ignoreFile, 'utf8').catch(() => null);
  const missing = (STACKS[h.stack] || STACKS.generic).ignore.filter(line => !(current || '').split(/\r?\n/).includes(line));
  if (missing.length) { await writeFile(ignoreFile, `${current ? `${current.replace(/\n*$/, '\n')}\n` : ''}# Mr. Mak harness\n${missing.join('\n')}\n`); (current ? kept : added).push('.gitignore'); }
  // The shared skills, for Codex (.agents) and Claude (.claude).
  for (const skill of SHARED_SKILLS) for (const root of ['.agents/skills', '.claude/skills']) {
    const target = path.join(dir, root, skill);
    if (await exists(target)) { kept.push(`${root}/${skill}`); continue; }
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(skillsRoot, skill), target, { recursive: true }); added.push(`${root}/${skill}`);
  }
  return { dir, harness: h, added, kept };
}

export async function readHarness(dir) {
  if (!dir) return null;
  try { const value = JSON.parse(await readFile(path.join(dir, 'harness.json'), 'utf8')); return value && typeof value === 'object' && value.version ? value : null; } catch { return null; }
}

const git = (cwd, args) => run('git', ['-C', cwd, ...args], { windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
// A new project: folder, harness, Git repository and a first commit on main.
export async function createProject({ parent, name, stack = 'generic', description = '', language = 'en' }) {
  const fr = language === 'fr';
  if (typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,60}$/u.test(name.trim())) fail('Use a project name of letters, digits, spaces, . _ and -.');
  if (!STACKS[stack]) fail('Choose node, python or generic.');
  if (!path.isAbsolute(parent || '') || !(await stat(parent).catch(() => null))?.isDirectory()) fail('Choose an existing parent folder.');
  const dir = path.join(parent, name.trim());
  if (await exists(dir) && (await readdir(dir)).length) fail('This folder already exists and is not empty: equip it instead.', 409);
  await mkdir(dir, { recursive: true });
  const result = await installHarness(dir, { name: name.trim(), stack, description, language });
  await writeFile(path.join(dir, 'README.md'), `# ${name.trim()}\n\n${description || ''}\n\n${fr ? 'Travaillé avec Mr. Mak : règles dans AGENTS.md, commandes dans harness.json, mémoire partagée dans memory/.' : 'Worked on with Mr. Mak: rules in AGENTS.md, commands in harness.json, shared memory in memory/.'}\n`);
  // A starter test so the test command passes from the first commit (npm ci needs a lockfile).
  const smoke = fr ? 'le projet démarre' : 'the project starts';
  if (stack === 'node') {
    const id = name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: id, version: '0.1.0', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
    await writeFile(path.join(dir, 'package-lock.json'), JSON.stringify({ name: id, version: '0.1.0', lockfileVersion: 3, requires: true, packages: { '': { name: id, version: '0.1.0' } } }, null, 2) + '\n');
    await mkdir(path.join(dir, 'test'), { recursive: true });
    await writeFile(path.join(dir, 'test', 'smoke.test.js'), `import test from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('${smoke}', () => {\n  assert.equal(1 + 1, 2);\n});\n`);
  }
  if (stack === 'python') {
    await writeFile(path.join(dir, 'requirements.txt'), 'pytest\n'); await mkdir(path.join(dir, 'tests'), { recursive: true }); await writeFile(path.join(dir, 'tests', '__init__.py'), '');
    await writeFile(path.join(dir, 'tests', 'test_smoke.py'), `def test_smoke():\n    \"\"\"${smoke}\"\"\"\n    assert 1 + 1 == 2\n`);
  }
  await git(dir, ['init', '-q', '-b', 'main']);
  await git(dir, ['add', '-A']);
  await git(dir, ['-c', 'user.name=Mr. Mak', '-c', 'user.email=mr-mak@localhost', 'commit', '-q', '-m', fr ? 'Harness du projet : AGENTS.md, harness.json, mémoire partagée et skills' : 'Project harness: AGENTS.md, harness.json, shared memory and skills']);
  return { ...result, dir };
}

// Mr. Mak's own check of a diff against the harness. Secrets block a review.
const SECRET_FR = { 'private key': 'clé privée', 'AWS access key': 'clé d\'accès AWS', 'GitHub token': 'jeton GitHub', 'GitLab token': 'jeton GitLab', 'OpenAI or Anthropic key': 'clé OpenAI ou Anthropic', 'Slack token': 'jeton Slack', 'password or secret in code': 'mot de passe ou secret dans le code' };
const SECRETS = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}\b/],
  ['OpenAI or Anthropic key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['password or secret in code', /\b(?:password|passwd|secret|api[_-]?key|token)\b\s*[:=]\s*["'][^"'\s]{8,}["']/i],
];
const glob = pattern => new RegExp(`^${pattern.split('**/').map(part => part.split('**').map(piece => piece.split('*').map(text => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*')).join('(?:.*/)?')}$`);
export function scanDiff(patch, files = [], harness = null, language = harness?.language || 'en') {
  const findings = [], fr = language === 'fr';
  let file = null, line = 0;
  for (const text of String(patch || '').split('\n')) {
    const header = /^\+\+\+ b\/(.+)$/.exec(text); if (header) { file = header[1]; continue; }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text); if (hunk) { line = Number(hunk[1]) - 1; continue; }
    if (text.startsWith('+') && !text.startsWith('+++')) {
      line++;
      if (/\.env\.example$/.test(file || '')) continue;
      for (const [kind, pattern] of SECRETS) if (pattern.test(text)) { findings.push({ severity: 'blocker', file, line, message: fr ? `${SECRET_FR[kind][0].toUpperCase()}${SECRET_FR[kind].slice(1)} probable ajouté(e). Retirez-le de la branche et de son historique, changez-le, et lisez-le depuis l'environnement.` : `Possible ${kind} added. Remove it from the branch and its history, rotate it, and read it from the environment instead.` }); break; }
    } else if (!text.startsWith('-')) line++;
  }
  const protectedPaths = (harness?.protected || DEFAULT_PROTECTED).filter(item => item !== 'harness.json' || harness);
  for (const changed of files) if (protectedPaths.some(pattern => glob(pattern).test(changed)) && !/\.env\.example$/.test(changed))
    findings.push({ severity: 'major', file: changed, line: null, message: fr ? 'Chemin protégé modifié : vérifiez que la story le demande, sinon annulez la modification.' : 'Protected path changed: confirm the story asks for it, or revert it.' });
  return findings;
}

export async function recordDelivered(dir, story, at = new Date()) {
  const file = path.join(dir, 'memory', 'delivered.md');
  if (!(await exists(file))) return false;
  const fr = (await readHarness(dir))?.language === 'fr';
  const words = fr ? ['Branche', 'tours de revue', 'tours de recette', 'fusionné sans recette réussie'] : ['Branch', 'review rounds', 'test rounds', 'merged without passing tests'];
  const lines = [`\n## ${at.toISOString().slice(0, 10)} · ${story.title}`, '', ...(story.acceptance || []).map(item => `- ${item}`), '', `${words[0]} \`${story.branch || '—'}\`${story.review?.round ? ` · ${words[1]} ${story.review.round}` : ''}${story.qa?.round ? ` · ${words[2]} ${story.qa.round}` : ''}${story.forcedMerge ? ` · ${words[3]}` : ''}`, ''];
  await appendFile(file, lines.join('\n'));
  return true;
}
