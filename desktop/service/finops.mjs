import { open } from 'node:fs/promises';
import path from 'node:path';
import { readJson, saveJson } from './util.mjs';
import { readStatus } from './claude-status.mjs';
import { codexTranscript } from './codex-history.mjs';
import { claudeTranscript } from './native-events.mjs';
import { translator } from './language.mjs';

// FinOps for agents on subscriptions. What limits a Claude Pro or ChatGPT Plus
// user is the plan's rolling windows, so they come first: Claude's 5-hour and
// 7-day usage (from its status line) and Codex's primary and secondary windows
// (from its rollout). Tokens, time and Claude Code's own API-equivalent cost
// estimate are added up per agent, project, sprint, story and role (developer,
// reviewer, tester) from files the CLIs already write. Nothing is sent anywhere.
const n = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const add = (a, b) => (a ?? 0) + (b ?? 0);

// The last JSON records of a file, newest first, read from its end only.
async function tailRecords(file, bytes = 4 * 1024 * 1024) {
  let handle;
  try {
    handle = await open(file, 'r');
    const { size } = await handle.stat();
    const start = Math.max(0, size - bytes), buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    if (start) lines.shift();
    return lines.reverse().map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  } catch { return []; } finally { await handle?.close(); }
}

// Codex: the newest token_count event holds session totals and the plan windows.
export function codexUsage(records) {
  const record = records.find(item => item.type === 'event_msg' && item.payload?.type === 'token_count' && (item.payload.info || item.payload.rate_limits));
  if (!record) return null;
  const total = record.payload.info?.total_token_usage || {}, at = Date.parse(record.timestamp) || null;
  const window = value => {
    if (!value || n(value.used_percent) === null) return null;
    const resetsAt = n(value.resets_at) ?? (n(value.resets_in_seconds) !== null && at ? Math.round(at / 1000) + value.resets_in_seconds : null);
    return { usedPercent: Math.min(100, value.used_percent), windowMinutes: n(value.window_minutes), resetsAt };
  };
  return {
    at, inputTokens: n(total.input_tokens), cachedTokens: n(total.cached_input_tokens), outputTokens: add(n(total.output_tokens), n(total.reasoning_output_tokens)) || n(total.output_tokens),
    costUsd: null, durationMs: null,
    rateLimits: { primary: window(record.payload.rate_limits?.primary), secondary: window(record.payload.rate_limits?.secondary) },
  };
}

// Claude without Mr. Mak's status line (the person has their own): tokens from
// the transcript, one count per answer, no cost and no plan windows.
export function claudeTranscriptUsage(records) {
  const seen = new Set(); let input = 0, cached = 0, output = 0, found = false, at = null;
  for (const record of records) {
    if (record.type !== 'assistant' || record.isSidechain || !record.message?.usage || record.message.model === '<synthetic>') continue;
    const id = record.message.id || record.uuid; if (seen.has(id)) continue; seen.add(id); found = true;
    const u = record.message.usage;
    input += add(n(u.input_tokens), n(u.cache_creation_input_tokens)); cached += n(u.cache_read_input_tokens) ?? 0; output += n(u.output_tokens) ?? 0;
    at ||= Date.parse(record.timestamp) || null;
  }
  return found ? { at, inputTokens: input, cachedTokens: cached, outputTokens: output, costUsd: null, durationMs: null, rateLimits: null } : null;
}

const codexFiles = new Map();
export const readers = {
  async claude(session, stateDir) {
    const status = (await readStatus(stateDir, session.id)).chat;
    if (status?.usage) {
      const u = status.usage;
      return { at: n(status.at), inputTokens: u.inputTokens, cachedTokens: null, outputTokens: u.outputTokens, costUsd: u.costUsd, durationMs: u.durationMs, linesAdded: u.linesAdded, linesRemoved: u.linesRemoved, rateLimits: u.rateLimits };
    }
    if (!session.nativeId) return null;
    return claudeTranscriptUsage(await tailRecords(await claudeTranscript(session.cwd, session.nativeId), 16 * 1024 * 1024));
  },
  async codex(session) {
    if (!session.nativeId) return null;
    // Finding a rollout walks the Codex sessions folder: remember where it was.
    let file = codexFiles.get(session.nativeId);
    if (!file) { file = await codexTranscript(session.nativeId).catch(() => null); if (file) codexFiles.set(session.nativeId, file); }
    return file ? codexUsage(await tailRecords(file)) : null;
  },
};

const isoWeek = time => {
  const date = new Date(time); date.setUTCHours(0, 0, 0, 0); date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const first = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return `${date.getUTCFullYear()}-W${String(Math.ceil(((date - first) / 86400000 + 1) / 7)).padStart(2, '0')}`;
};

export class FinOps {
  constructor({ stateDir, sessions, scrum = null, settings = () => ({}), announce = async () => {}, now = () => new Date(), read = readers }) {
    Object.assign(this, { stateDir, sessions, scrum, settings, announce, now, read });
    this.file = path.join(stateDir, 'finops.json');
    this.cache = null;
  }
  async init() { this.alerted = (await readJson(this.file, { alerted: [] })).alerted || []; return this; }
  start() { this.timer = setInterval(() => { void this.check().catch(() => {}); }, 5 * 60 * 1000); this.timer.unref?.(); return this; }
  close() { clearInterval(this.timer); }
  threshold() { const value = Number(this.settings().finopsThreshold); return Number.isFinite(value) && value >= 10 && value <= 100 ? value : 80; }

  // Which story, sprint and role each chat served, from the board.
  roles() {
    const map = new Map();
    for (const story of this.scrum?.board.stories || []) {
      const mark = (id, role) => { if (id && !map.has(id)) map.set(id, { role, storyId: story.id, story: story.title, sprintId: story.sprintId || story.carriedFrom || null }); };
      for (const chat of story.chats || []) mark(chat.id, chat.role);
      mark(story.chatId, 'developer'); mark(story.review?.chatId, 'reviewer'); mark(story.qa?.chatId, 'tester');
    }
    return map;
  }
  async report({ fresh = false } = {}) {
    if (!fresh && this.cache && Date.now() - this.cache.made < 20000) return this.cache.value;
    const roles = this.roles(), rows = [];
    const plans = { claude: { fiveHour: null, sevenDay: null, at: null }, codex: { primary: null, secondary: null, at: null } };
    for (const session of this.sessions.list()) {
      if (!['claude', 'codex'].includes(session.agent)) continue;
      const usage = await this.read[session.agent]?.(session, this.stateDir).catch(() => null);
      if (!usage) continue;
      const plan = plans[session.agent];
      if (usage.rateLimits && (usage.at ?? 0) >= (plan.at ?? 0) && Object.values(usage.rateLimits).some(Boolean)) Object.assign(plan, usage.rateLimits, { at: usage.at });
      const role = roles.get(session.id) || { role: 'chat', storyId: null, story: null, sprintId: null };
      const tokens = add(add(usage.inputTokens, usage.cachedTokens), usage.outputTokens);
      rows.push({ id: session.id, name: session.name, agent: session.agent, project: session.cwd ? path.basename(session.cwd) : '—', cwd: session.cwd, at: session.updatedAt || session.createdAt,
        inputTokens: usage.inputTokens, cachedTokens: usage.cachedTokens, outputTokens: usage.outputTokens, tokens, costUsd: usage.costUsd ?? null, durationMs: usage.durationMs ?? null, ...role });
    }
    const group = key => {
      const out = new Map();
      for (const row of rows) {
        const id = key(row); if (id == null) continue;
        const item = out.get(id) || { key: id, chats: 0, tokens: 0, outputTokens: 0, costUsd: null, durationMs: null, agents: {} };
        item.chats++; item.tokens += row.tokens; item.outputTokens += row.outputTokens ?? 0; item.agents[row.agent] = (item.agents[row.agent] || 0) + row.tokens;
        if (row.costUsd !== null) item.costUsd = add(item.costUsd, row.costUsd);
        if (row.durationMs !== null) item.durationMs = add(item.durationMs, row.durationMs);
        out.set(id, item);
      }
      return [...out.values()].sort((a, b) => b.tokens - a.tokens);
    };
    const sprints = new Map((this.scrum?.board.sprints || []).map(item => [item.id, item.name]));
    const value = {
      at: this.now().toISOString(), threshold: this.threshold(), plans,
      totals: { chats: rows.length, tokens: rows.reduce((s, r) => s + r.tokens, 0), costUsd: rows.some(r => r.costUsd !== null) ? rows.reduce((s, r) => add(s, r.costUsd), 0) : null },
      byAgent: group(row => row.agent), byProject: group(row => row.project),
      bySprint: group(row => row.sprintId ? sprints.get(row.sprintId) || row.sprintId : null),
      byStory: group(row => row.story).map(item => ({ ...item, roles: Object.fromEntries(['developer', 'reviewer', 'tester'].map(role => [role, rows.filter(row => row.story === item.key && row.role === role).reduce((s, r) => s + r.tokens, 0)])) })),
      byRole: group(row => row.role), byWeek: group(row => row.at ? isoWeek(Date.parse(row.at)) : null).sort((a, b) => a.key.localeCompare(b.key)),
      chats: rows.sort((a, b) => b.tokens - a.tokens).slice(0, 50),
    };
    this.cache = { made: Date.now(), value };
    return value;
  }
  // One notification per plan window and reset when usage crosses the threshold.
  async check() {
    if (this.settings().finopsAlerts === false) return [];
    const report = await this.report({ fresh: true }), threshold = report.threshold, sent = [];
    const T = translator(this.scrum?.language?.() || 'en');
    const windows = [['claude', 'fiveHour', 'Claude · 5 hours'], ['claude', 'sevenDay', 'Claude · 7 days'], ['codex', 'primary', 'Codex · short window'], ['codex', 'secondary', 'Codex · weekly window']];
    for (const [agent, name, label] of windows) {
      const window = report.plans[agent][name];
      if (!window || window.usedPercent < threshold) continue;
      const key = `${agent}:${name}:${window.resetsAt ?? 'unknown'}`;
      if (this.alerted.includes(key)) continue;
      this.alerted = [...this.alerted, key].slice(-50); sent.push(key);
      const reset = window.resetsAt ? new Date(window.resetsAt * 1000).toLocaleString(this.scrum?.language?.() === 'fr' ? 'fr-FR' : 'en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : null;
      await this.announce({ title: T('Plan usage'), body: `${T(label)} · ${Math.round(window.usedPercent)} %${reset ? ` · ${T('resets {when}', { when: reset })}` : ''}`, view: 'scrum' });
    }
    if (sent.length) await saveJson(this.file, { alerted: this.alerted });
    return sent;
  }
  // One line for the daily.
  planLine(T) {
    const plans = this.cache?.value.plans; if (!plans) return null;
    const pct = window => window ? `${Math.round(window.usedPercent)} %` : '—';
    const parts = [];
    if (plans.claude.fiveHour || plans.claude.sevenDay) parts.push(`Claude ${T('5 h')} ${pct(plans.claude.fiveHour)} · ${T('7 days')} ${pct(plans.claude.sevenDay)}`);
    if (plans.codex.primary || plans.codex.secondary) parts.push(`Codex ${pct(plans.codex.primary)} · ${pct(plans.codex.secondary)}`);
    return parts.length ? parts.join(' — ') : null;
  }
}
