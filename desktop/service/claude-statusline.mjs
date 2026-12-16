// Claude Code runs this as a chat's status line command and writes its live session
// state to stdin as JSON (https://code.claude.com/docs/en/statusline). It saves the
// model and effort for Mr. Mak's chat footer, and prints nothing, so the terminal
// keeps its own layout.
//
// Usage: node claude-statusline.mjs <file.json>.
import { renameSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
const num = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const limit = value => value && num(value.used_percentage) !== null ? { usedPercent: Math.min(100, value.used_percentage), resetsAt: num(value.resets_at) } : null;
setTimeout(() => process.exit(0), 3000).unref();
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; if (input.length > 2_000_000) process.exit(0); });
process.stdin.on('end', () => {
  if (!file) return;
  try {
    const data = JSON.parse(input);
    // No paths, names or transcript locations.
    const state = {
      at: Date.now(),
      sessionId: typeof data.session_id === 'string' ? data.session_id : null,
      version: typeof data.version === 'string' ? data.version : null,
      model: { id: typeof data.model?.id === 'string' ? data.model.id : null, displayName: typeof data.model?.display_name === 'string' ? data.model.display_name : null },
      effort: typeof data.effort?.level === 'string' ? data.effort.level : null,
      // Usage for the FinOps view: Claude Code's own cost estimate, token totals
      // and the plan's rolling limits (Pro/Max only, after the first answer).
      usage: {
        costUsd: num(data.cost?.total_cost_usd), durationMs: num(data.cost?.total_duration_ms), apiDurationMs: num(data.cost?.total_api_duration_ms),
        linesAdded: num(data.cost?.total_lines_added), linesRemoved: num(data.cost?.total_lines_removed),
        inputTokens: num(data.context_window?.total_input_tokens), outputTokens: num(data.context_window?.total_output_tokens),
        rateLimits: { fiveHour: limit(data.rate_limits?.five_hour), sevenDay: limit(data.rate_limits?.seven_day) },
      },
    };
    writeFileSync(`${file}.tmp`, JSON.stringify(state));
    renameSync(`${file}.tmp`, file);
  } catch { /* A partial or unexpected payload leaves the last saved state. */ }
});
