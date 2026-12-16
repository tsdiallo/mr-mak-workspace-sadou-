import { useCallback, useEffect, useState } from 'react'
import { api } from './client'
import { Icon } from './Icons'
import { language, t } from '../i18n'
import type { Settings } from './types'
import './finops.css'

type Window = { usedPercent: number; resetsAt: number | null; windowMinutes?: number | null } | null
type Group = { key: string; chats: number; tokens: number; outputTokens: number; costUsd: number | null; durationMs: number | null; agents: Record<string, number>; roles?: Record<string, number> }
type Report = {
  at: string; threshold: number
  plans: { claude: { fiveHour: Window; sevenDay: Window; at: number | null }; codex: { primary: Window; secondary: Window; at: number | null } }
  totals: { chats: number; tokens: number; costUsd: number | null }
  byAgent: Group[]; byProject: Group[]; bySprint: Group[]; byStory: (Group & { roles: Record<string, number> })[]; byRole: Group[]; byWeek: Group[]
}

const locale = () => language() === 'fr' ? 'fr-FR' : 'en-GB'
const tokens = (value: number) => value >= 1e6 ? `${(value / 1e6).toLocaleString(locale(), { maximumFractionDigits: 1 })} M` : value >= 1e3 ? `${Math.round(value / 1e3).toLocaleString(locale())} k` : String(value)
const money = (value: number | null) => value === null ? '—' : value.toLocaleString(locale(), { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })
const duration = (ms: number | null) => ms === null ? '—' : ms >= 3600000 ? `${(ms / 3600000).toLocaleString(locale(), { maximumFractionDigits: 1 })} h` : `${Math.round(ms / 60000)} min`
const resets = (window: Window) => window?.resetsAt ? t('resets {when}', { when: new Date(window.resetsAt * 1000).toLocaleString(locale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }) }) : ''

export function PlanBar({ label, window, threshold }: { label: string; window: Window; threshold: number }) {
  const used = window ? Math.round(window.usedPercent) : null
  return <div className="finops-plan-bar">
    <div><span>{label}</span><strong className={used !== null && used >= threshold ? 'hot' : ''}>{used === null ? '—' : `${used} %`}</strong></div>
    <div className="finops-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={used ?? 0}><span className={used !== null && used >= threshold ? 'hot' : ''} style={{ width: `${used ?? 0}%` }} /><i style={{ left: `${threshold}%` }} /></div>
    <small>{window ? resets(window) : t('No data yet')}</small>
  </div>
}

function Table({ title, rows, roles = false }: { title: string; rows: Group[]; roles?: boolean }) {
  const top = Math.max(1, ...rows.map(row => row.tokens))
  return <section className="finops-table"><h3>{title}</h3>
    {rows.length ? <table><thead><tr><th /><th>{t('Chats')}</th><th>{t('Tokens')}</th><th>{t('API-equivalent cost')}</th><th>{t('Time')}</th></tr></thead><tbody>
      {rows.slice(0, 12).map(row => <tr key={row.key}><td><span className="finops-name">{row.key}</span>
        {roles && row.roles ? <span className="finops-split">{(['developer', 'reviewer', 'tester'] as const).map(role => <i key={role} className={role} style={{ width: `${(row.roles![role] || 0) / top * 100}%` }} title={`${t(role)} · ${tokens(row.roles![role] || 0)}`} />)}</span>
          : <span className="finops-bar"><i style={{ width: `${row.tokens / top * 100}%` }} /></span>}</td>
        <td>{row.chats}</td><td>{tokens(row.tokens)}</td><td>{money(row.costUsd)}</td><td>{duration(row.durationMs)}</td></tr>)}
    </tbody></table> : <p className="finops-empty">{t('Nothing yet.')}</p>}
    {roles && rows.length > 0 && <p className="finops-legend"><i className="developer" /> {t('developer')} <i className="reviewer" /> {t('reviewer')} <i className="tester" /> {t('tester')}</p>}
  </section>
}

export default function FinOpsPanel({ onClose }: { onClose: () => void }) {
  const [report, setReport] = useState<Report | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState('')
  const refresh = useCallback(async (fresh = false) => {
    try { setReport(await api<Report>(`/finops${fresh ? '?fresh=1' : ''}`)); setError('') } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
  }, [])
  useEffect(() => {
    void Promise.resolve().then(() => refresh())
    void api<{ settings: Settings }>('/bootstrap').then(value => setSettings(value.settings)).catch(() => {})
    const timer = setInterval(() => void refresh(), 60000)
    return () => clearInterval(timer)
  }, [refresh])
  const change = async (patch: Partial<Settings>) => { try { setSettings(await api<Settings>('/settings', patch)); await refresh(true) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } }
  const threshold = report?.threshold ?? 80
  const weekTop = Math.max(1, ...(report?.byWeek || []).map(item => item.tokens))

  return <div className="files-panel finops-panel"><header><h2>FinOps</h2><div>
    <button className="desk-icon" onClick={() => void refresh(true)} title={t('Refresh')} aria-label="Refresh usage"><Icon name="refresh" size={15} /></button>
    <button className="desk-icon" onClick={onClose} aria-label="Close FinOps"><Icon name="close" size={17} /></button>
  </div></header>
    <div className="finops-body">
      {error && <p className="desk-error-inline" role="alert">{error}</p>}
      <div className="finops-plans">
        <section className="finops-plan"><h3>Claude <small>{t('Pro or Max subscription')}</small></h3>
          <PlanBar label={t('5-hour window')} window={report?.plans.claude.fiveHour ?? null} threshold={threshold} />
          <PlanBar label={t('7-day window')} window={report?.plans.claude.sevenDay ?? null} threshold={threshold} />
        </section>
        <section className="finops-plan"><h3>Codex <small>{t('ChatGPT subscription')}</small></h3>
          <PlanBar label={t('Short window')} window={report?.plans.codex.primary ?? null} threshold={threshold} />
          <PlanBar label={t('Weekly window')} window={report?.plans.codex.secondary ?? null} threshold={threshold} />
        </section>
        <section className="finops-plan finops-totals"><h3>{t('All chats')}</h3>
          <p><strong>{tokens(report?.totals.tokens ?? 0)}</strong> {t('tokens')} · {report?.totals.chats ?? 0} {t('chats')}</p>
          <p><strong>{money(report?.totals.costUsd ?? null)}</strong> <small>{t('API-equivalent cost estimated by Claude Code; a subscription does not bill it.')}</small></p>
          <label className="finops-setting"><input type="checkbox" checked={settings?.finopsAlerts !== false} onChange={event => void change({ finopsAlerts: event.target.checked })} /> {t('Notify my phone at')}
            <select aria-label={t('Alert threshold')} value={threshold} onChange={event => void change({ finopsThreshold: Number(event.target.value) })}>{[50, 70, 80, 90, 95].map(value => <option key={value} value={value}>{value} %</option>)}</select></label>
        </section>
      </div>
      {!report?.totals.chats && <p className="finops-empty">{t('No usage yet: Claude and Codex chats opened in Mr. Mak appear here. Plan windows show after their first answer.')}</p>}
      {!!report?.byWeek.length && <section className="finops-table"><h3>{t('By week')}</h3><div className="finops-weeks">{report.byWeek.slice(-8).map(week => <div key={week.key} title={`${week.key} · ${tokens(week.tokens)}`}><span style={{ height: `${week.tokens / weekTop * 100}%` }}>{Object.entries(week.agents).map(([agent, value]) => <i key={agent} className={agent} style={{ height: `${value / week.tokens * 100}%` }} />)}</span><small>{week.key.slice(5)}</small></div>)}</div>
        <p className="finops-legend"><i className="claude" /> Claude <i className="codex" /> Codex</p></section>}
      <div className="finops-grid">
        <Table title={t('By sprint')} rows={report?.bySprint || []} />
        <Table title={t('By story · developer, reviewer, tester')} rows={report?.byStory || []} roles />
        <Table title={t('By project')} rows={report?.byProject || []} />
        <Table title={t('By agent')} rows={report?.byAgent || []} />
      </div>
      <p className="finops-note">{t('Read from the files Claude Code and Codex write on this computer; nothing is sent anywhere. Updated every minute.')}</p>
    </div>
  </div>
}
