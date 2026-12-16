import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJson, saveJson } from './util.mjs';
import { answerPrompt, readPrompt } from './terminal-prompt.mjs';

const KEEP = 500;
// eslint-disable-next-line no-control-regex
const clean = (value, max) => String(value ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/^[│|\s]+|[│|\s]+$/g, '').replace(/\s+/g, ' ').slice(0, max);

// What was answered, from where and when: every answer given through Mr. Mak's
// buttons (computer or phone) to an agent's question. Keys typed straight into
// a terminal are not seen here. A free-text answer is logged as such, without
// its text. Runtime state: it lives in the state folder, outside Git.
export class Approvals {
  constructor({ stateDir, sessions, changed = () => {}, now = () => new Date() }) {
    Object.assign(this, { sessions, changed, now });
    this.file = path.join(stateDir, 'approvals.json');
    this.saves = Promise.resolve();
  }
  async init() { this.items = (await readJson(this.file, { items: [] })).items || []; return this; }
  save() { this.saves = this.saves.catch(() => {}).then(() => saveJson(this.file, { items: this.items })); return this.saves; }

  async answer({ source, device = null, id, promptId, choice }) {
    const prompt = await readPrompt(this.sessions, id);
    const result = await answerPrompt(this.sessions, id, promptId, choice);
    let chat = {};
    try { chat = this.sessions.get(id); } catch { /* The chat closed meanwhile; keep its id. */ }
    const answer = choice === 'cancel' ? 'Cancelled'
      : choice && typeof choice === 'object' && 'text' in choice ? 'Own answer'
        : choice && typeof choice === 'object' && Array.isArray(choice.checked) ? choice.checked.map(index => prompt?.options?.[index]).filter(Boolean).join(', ') || 'None selected'
          : Number.isInteger(choice) ? prompt?.options?.[choice] ?? `Option ${choice + 1}` : String(choice);
    const entry = {
      id: randomUUID(), at: this.now().toISOString(), source: source === 'phone' ? 'phone' : 'desktop', device: device ? clean(device, 60) : null,
      chatId: id, chat: clean(chat.name || '', 80), agent: chat.agent || null,
      question: clean(prompt?.question || '', 200), detail: (prompt?.detail || []).map(line => clean(line, 200)).filter(Boolean).slice(0, 2).join(' — '),
      answer: clean(answer, 120),
    };
    this.items.push(entry);
    if (this.items.length > KEEP) this.items = this.items.slice(-KEEP);
    await this.save(); this.changed(entry);
    return result;
  }
  list({ limit = 100, chatId } = {}) {
    const items = chatId ? this.items.filter(item => item.chatId === chatId) : this.items;
    return items.slice(-Math.min(Math.max(1, Number(limit) || 100), KEEP)).reverse();
  }
  summary(since) {
    const recent = this.items.filter(item => item.at >= since);
    return { total: recent.length, phone: recent.filter(item => item.source === 'phone').length, refused: recent.filter(item => /^(no\b|cancel)/i.test(item.answer)).length };
  }
}
