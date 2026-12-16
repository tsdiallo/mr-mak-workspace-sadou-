import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FinOps, claudeTranscriptUsage, codexUsage, readers } from '../finops.mjs';
import { Scrum } from '../scrum.mjs';

test('Codex usage comes from the newest token_count event, with both plan windows', () => {
  const records = [
    { type: 'event_msg', timestamp: '2026-12-17T10:00:00Z', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 9000, cached_input_tokens: 4000, output_tokens: 1000, reasoning_output_tokens: 500 } }, rate_limits: { primary: { used_percent: 82, window_minutes: 300, resets_in_seconds: 3600 }, secondary: { used_percent: 30.5, window_minutes: 10080, resets_at: 1798000000 } } } },
    { type: 'event_msg', timestamp: '2026-12-17T09:00:00Z', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1 } } } },
  ];
  assert.deepEqual(codexUsage(records), { at: Date.parse('2026-12-17T10:00:00Z'), inputTokens: 9000, cachedTokens: 4000, outputTokens: 1500, costUsd: null, durationMs: null,
    rateLimits: { primary: { usedPercent: 82, windowMinutes: 300, resetsAt: Date.parse('2026-12-17T10:00:00Z') / 1000 + 3600 }, secondary: { usedPercent: 30.5, windowMinutes: 10080, resetsAt: 1798000000 } } });
  assert.equal(codexUsage([{ type: 'response_item' }]), null);
});

test('Claude transcript usage counts each answer once and skips side chains', () => {
  const answer = (id, usage, extra = {}) => ({ type: 'assistant', timestamp: '2026-12-17T10:00:00Z', message: { id, model: 'claude-opus-4-7', usage }, ...extra });
  const usage = claudeTranscriptUsage([
    answer('m2', { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 50 }),
    answer('m2', { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 50 }),
    answer('m1', { input_tokens: 20, output_tokens: 30 }),
    answer('s1', { input_tokens: 999, output_tokens: 999 }, { isSidechain: true }),
  ]);
  assert.deepEqual({ ...usage, at: undefined }, { at: undefined, inputTokens: 35, cachedTokens: 100, outputTokens: 80, costUsd: null, durationMs: null, rateLimits: null });
});

test('the Claude status line file gives cost, tokens and plan windows', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'mrmak-finops-'));
  await mkdir(path.join(stateDir, 'claude-status'), { recursive: true });
  await writeFile(path.join(stateDir, 'claude-status', 'c1.json'), JSON.stringify({ at: 5, usage: { costUsd: 1.5, durationMs: 60000, inputTokens: 1000, outputTokens: 200, linesAdded: 3, linesRemoved: 1, rateLimits: { fiveHour: { usedPercent: 40, resetsAt: 100 }, sevenDay: null } } }));
  const usage = await readers.claude({ id: 'c1', agent: 'claude' }, stateDir);
  assert.equal(usage.costUsd, 1.5); assert.equal(usage.inputTokens, 1000); assert.deepEqual(usage.rateLimits.fiveHour, { usedPercent: 40, resetsAt: 100 });
});

async function fixture() {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'mrmak-finops-'));
  const sessions = new EventEmitter();
  const list = [
    { id: 'dev', agent: 'claude', name: 'Export CSV', cwd: '/work/shop', updatedAt: '2026-12-15T10:00:00Z' },
    { id: 'rev', agent: 'codex', name: 'Review · Export CSV', cwd: '/work/shop', updatedAt: '2026-12-16T10:00:00Z' },
    { id: 'qa', agent: 'codex', name: 'Tests · Export CSV', cwd: '/work/shop', updatedAt: '2026-12-16T11:00:00Z' },
    { id: 'free', agent: 'claude', name: 'Idea', cwd: '/work/notes', updatedAt: '2026-12-08T10:00:00Z' },
    { id: 'sh', agent: 'shell', name: 'Shell', cwd: '/work' },
  ];
  sessions.list = () => list; sessions.get = id => list.find(item => item.id === id);
  const usage = {
    dev: { at: 10, inputTokens: 50000, outputTokens: 8000, costUsd: 2.4, durationMs: 600000, rateLimits: { fiveHour: { usedPercent: 85, resetsAt: 1798000000 }, sevenDay: { usedPercent: 40, resetsAt: 1798500000 } } },
    free: { at: 5, inputTokens: 1000, outputTokens: 500, costUsd: 0.1, durationMs: 1000, rateLimits: { fiveHour: { usedPercent: 10, resetsAt: 1 }, sevenDay: null } },
    rev: { at: 20, inputTokens: 20000, cachedTokens: 5000, outputTokens: 2000, costUsd: null, rateLimits: { primary: { usedPercent: 50, resetsAt: 1 }, secondary: { usedPercent: 12, resetsAt: 2 } } },
    qa: { at: 30, inputTokens: 10000, cachedTokens: 0, outputTokens: 1000, costUsd: null, rateLimits: { primary: { usedPercent: 55, resetsAt: 1 }, secondary: { usedPercent: 13, resetsAt: 2 } } },
  };
  const read = { claude: async session => usage[session.id], codex: async session => usage[session.id] };
  const scrum = await new Scrum({ repo: await mkdtemp(path.join(os.tmpdir(), 'mrmak-finops-repo-')), sessions }).init(); scrum.close();
  const sprint = await scrum.saveSprint({ name: 'Sprint 8', status: 'active' });
  const story = await scrum.saveStory({ title: 'Export CSV', sprintId: sprint.id });
  Object.assign(scrum.story(story.id), { chatId: 'dev', chats: [{ id: 'dev', role: 'developer' }, { id: 'rev', role: 'reviewer' }, { id: 'qa', role: 'tester' }] });
  const announced = [], settings = { finopsThreshold: 80 };
  const finops = await new FinOps({ stateDir, sessions, scrum, settings: () => settings, read, announce: async value => announced.push(value) }).init();
  scrum.finops = finops;
  return { finops, announced, settings, stateDir, scrum };
}

test('usage adds up per agent, project, sprint, story and role, with the newest plan windows', async () => {
  const { finops } = await fixture();
  const report = await finops.report();
  assert.equal(report.totals.chats, 4, 'the shell is not an agent');
  assert.equal(report.totals.tokens, 58000 + 1500 + 27000 + 11000);
  assert.equal(report.totals.costUsd, 2.5);
  assert.deepEqual(report.plans.claude.fiveHour, { usedPercent: 85, resetsAt: 1798000000 }, 'the newest Claude status wins');
  assert.deepEqual(report.plans.codex.primary, { usedPercent: 55, resetsAt: 1 });
  assert.deepEqual(report.byAgent.map(item => [item.key, item.tokens]), [['claude', 59500], ['codex', 38000]]);
  assert.deepEqual(report.byProject.map(item => [item.key, item.chats]), [['shop', 3], ['notes', 1]]);
  assert.deepEqual(report.bySprint.map(item => [item.key, item.tokens]), [['Sprint 8', 96000]]);
  assert.deepEqual(report.byStory[0].roles, { developer: 58000, reviewer: 27000, tester: 11000 });
  assert.deepEqual(report.byRole.map(item => item.key).sort(), ['chat', 'developer', 'reviewer', 'tester']);
  assert.deepEqual(report.byWeek.map(item => item.key), ['2026-W50', '2026-W51']);
});

test('crossing the threshold notifies once per plan window and reset; the daily shows the plans', async () => {
  const { finops, announced, settings, stateDir, scrum } = await fixture();
  assert.deepEqual(await finops.check(), ['claude:fiveHour:1798000000']);
  assert.equal(announced[0].title, 'Plan usage'); assert.match(announced[0].body, /^Claude · 5 hours · 85 %/);
  assert.deepEqual(await finops.check(), [], 'once per window');
  assert.deepEqual(JSON.parse(await readFile(path.join(stateDir, 'finops.json'), 'utf8')).alerted, ['claude:fiveHour:1798000000']);
  settings.finopsThreshold = 50;
  assert.deepEqual(await finops.check(), ['codex:primary:1']);
  settings.finopsAlerts = false;
  assert.deepEqual(await finops.check(), []);
  assert.match(scrum.daily().markdown, /## Plan usage\n\nClaude 5 h 85 % · 7 days 40 % — Codex 55 % · 13 %/);
});
