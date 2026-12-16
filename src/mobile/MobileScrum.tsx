import { useCallback, useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Icon } from '../desktop/Icons'
import TerminalPrompt, { type PromptChoice, type TerminalPromptData } from '../components/TerminalPrompt'
import { mobileApi, onMobileEvent, useMobile } from './client'
import { PlanBar } from '../desktop/FinOpsPanel'
import { t } from '../i18n'
import './scrum.css'

type Status = 'backlog' | 'todo' | 'doing' | 'review' | 'done'
type Chat = { id: string; activity?: string | null; attention?: boolean; status?: string; missing?: boolean }
type Review = { round: number; status: 'reviewing' | 'changes' | 'approved' | 'escalated' | 'error'; summary?: string; error?: string | null; criteria?: { criterion: string; met: boolean; evidence: string }[]; findings?: { severity: string; file: string; line: number | null; message: string }[] }
type Story = { id: string; title: string; points: number | null; sprintId: string | null; status: Status; chatId: string | null; chat: Chat | null; acceptance: string[]; review?: Review; qa?: { round: number; status: 'testing' | 'verifying' | 'passed' | 'failed' | 'error'; reasons?: string[]; error?: string } }
type Approval = { id: string; at: string; source: 'desktop' | 'phone'; device: string | null; chat: string; question: string; detail: string; answer: string }
type Board = { sprints: { id: string; name: string; goal: string; end: string | null }[]; stories: Story[]; activeSprintId: string | null }

const order: Status[] = ['todo', 'doing', 'review', 'done']
const labels: Record<Status, string> = { backlog: 'Backlog', todo: 'To do', doing: 'In progress', review: 'Review', done: 'Done' }
const reviewLabel = (review: Review) => review.status === 'reviewing' ? t('Review running · round {round}', { round: review.round }) : review.status === 'changes' ? t('Changes requested · round {round}', { round: review.round }) : review.status === 'approved' ? t('Code review approved') : review.status === 'escalated' ? t('Needs you after {round} rounds', { round: review.round }) : t('Review failed')
const badge = (chat: Chat | null) => !chat || chat.missing ? null : chat.activity === 'waiting' || chat.attention ? ['waiting', 'Waiting for you'] : chat.activity === 'working' ? ['working', 'Agent working'] : ['idle', 'Agent idle']

// The sprint on the phone: follow the cards, move them after review, start a
// story, open its chat and read the daily. Planning stays on the computer.
export default function MobileScrum({ active, onOpenChat }: { active: boolean; onOpenChat: (id: string) => void }) {
  const state = useMobile()
  const [board, setBoard] = useState<Board | null>(null)
  const [daily, setDaily] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [answering, setAnswering] = useState<{ chatId: string; prompt: TerminalPromptData | null; sending: boolean } | null>(null)
  const [history, setHistory] = useState<Approval[] | null>(null)
  const [verdict, setVerdict] = useState<Story | null>(null)
  type Window = { usedPercent: number; resetsAt: number | null } | null
  const [plans, setPlans] = useState<{ threshold: number; plans: { claude: { fiveHour: Window; sevenDay: Window }; codex: { primary: Window; secondary: Window } } } | null>(null)
  useEffect(() => { if (active) void mobileApi<NonNullable<typeof plans>>('/finops').then(setPlans).catch(() => {}) }, [active])
  const openPrompt = (chatId: string) => void act(chatId, async () => {
    const { prompt } = await mobileApi<{ prompt: TerminalPromptData | null }>(`/sessions/${chatId}/prompt`)
    if (!prompt) throw new Error(t('No question is open in this chat any more.'))
    setAnswering({ chatId, prompt, sending: false })
  })
  const answer = async (choice: PromptChoice) => {
    if (!answering?.prompt) return
    setAnswering({ ...answering, sending: true }); setError('')
    try { await mobileApi(`/sessions/${answering.chatId}/prompt`, { id: answering.prompt.id, choice }); setAnswering(null); await refresh() }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); setAnswering(null) }
  }
  const refresh = useCallback(async () => { try { setBoard(await mobileApi<Board>('/scrum')); setError('') } catch (err) { setError(err instanceof Error ? err.message : String(err)) } }, [])
  useEffect(() => { if (active) void Promise.resolve().then(refresh) }, [active, refresh])
  useEffect(() => onMobileEvent(event => { if (event.type === 'scrum' || event.type === 'session') void refresh() }), [refresh])
  const act = async (id: string, action: () => Promise<unknown>) => {
    setBusy(id); setError('')
    try { await action(); await refresh() } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy('') }
  }
  const agent = state.agents.some(item => item.id === state.defaultAgent && ['claude', 'codex'].includes(item.id)) ? state.defaultAgent! : state.agents.find(item => ['claude', 'codex'].includes(item.id))?.id
  const sprint = board?.sprints.find(item => item.id === board.activeSprintId) || null
  const stories = (board?.stories || []).filter(item => sprint && item.sprintId === sprint.id)
  const total = stories.reduce((sum, item) => sum + (item.points || 0), 0), done = stories.filter(item => item.status === 'done').reduce((sum, item) => sum + (item.points || 0), 0)
  const waiting = stories.filter(item => badge(item.chat)?.[0] === 'waiting')

  return <main className="mobile-scrum">
    {sprint ? <section className="mobile-scrum-sprint"><h2>{sprint.name}</h2>{sprint.goal && <p>{sprint.goal}</p>}
      <small>{t('{done} / {total} points', { done, total })}{sprint.end ? ` · ${t('ends {date}', { date: sprint.end })}` : ''}</small>
      <div className="mobile-scrum-progress"><span style={{ width: `${total ? Math.round(done / total * 100) : 0}%` }} /></div>
<div className="mobile-scrum-tools">      <button className="mobile-scrum-daily" onClick={() => void act('daily', async () => setDaily((await mobileApi<{ markdown: string }>('/scrum/daily')).markdown))}><Icon name="history" size={15} />{t('Daily')}</button><button className="mobile-scrum-daily" onClick={() => void act('approvals', async () => setHistory(await mobileApi<Approval[]>('/approvals')))}><Icon name="terminal" size={15} />{t('Approvals')}</button></div>
    </section> : <section className="mobile-scrum-sprint"><h2>{t('No active sprint')}</h2><p>{t('Plan and start a sprint in the Scrum panel on your computer.')}</p></section>}
    {plans && (plans.plans.claude.fiveHour || plans.plans.claude.sevenDay || plans.plans.codex.primary || plans.plans.codex.secondary) && <section className="mobile-scrum-sprint mobile-plans"><h2>{t('Plan usage')}</h2>
      {(plans.plans.claude.fiveHour || plans.plans.claude.sevenDay) && <><PlanBar label={`Claude · ${t('5-hour window')}`} window={plans.plans.claude.fiveHour} threshold={plans.threshold} /><PlanBar label={`Claude · ${t('7-day window')}`} window={plans.plans.claude.sevenDay} threshold={plans.threshold} /></>}
      {(plans.plans.codex.primary || plans.plans.codex.secondary) && <><PlanBar label={`Codex · ${t('Short window')}`} window={plans.plans.codex.primary} threshold={plans.threshold} /><PlanBar label={`Codex · ${t('Weekly window')}`} window={plans.plans.codex.secondary} threshold={plans.threshold} /></>}
    </section>}
    {error && <p className="mobile-error" role="alert">{error}</p>}
    {waiting.length > 0 && <p className="mobile-scrum-alert">{waiting.length === 1 ? t('1 story waits for your approval.') : t('{count} stories wait for your approval.', { count: waiting.length })}</p>}
    {sprint && order.map(status => { const items = stories.filter(item => item.status === status); return <section key={status} className="mobile-scrum-column" aria-label={t(labels[status])}>
      <h3>{t(labels[status])}<span>{items.length}</span></h3>
      {items.map(story => { const tag = badge(story.chat), index = order.indexOf(story.status)
        return <article key={story.id} className="mobile-scrum-card">
          <div><strong>{story.title}</strong>{story.points != null && <span className="mobile-scrum-points">{story.points}</span>}</div>
          {tag && <span className={`mobile-scrum-chat ${tag[0]}`}>{t(tag[1])}</span>}
          {story.review && <button className={`mobile-scrum-review ${story.review.status}`} onClick={() => setVerdict(story)}>{reviewLabel(story.review)}</button>}
          {story.qa && <span className={`mobile-scrum-review qa-${story.qa.status}`}>{story.qa.status === 'passed' ? t('Tests passed · ready for production') : story.qa.status === 'failed' ? t('Tests failed · round {round}', { round: story.qa.round }) : story.qa.status === 'error' ? t('Tests need you') : t('Tests running · round {round}', { round: story.qa.round })}</span>}
          <footer>
            {index > 0 && <button aria-label={`Move ${story.title} back`} disabled={busy === story.id} onClick={() => void act(story.id, () => mobileApi('/scrum/move', { id: story.id, status: order[index - 1] }))}>←</button>}
            {tag?.[0] === 'waiting' && story.chatId ? <button className="mobile-scrum-answer" disabled={busy === story.chatId} onClick={() => openPrompt(story.chatId!)}>{t('Answer')}</button>
              : story.chatId && !story.chat?.missing ? <button onClick={() => onOpenChat(story.chatId!)}>{t('Open chat')}</button>
              : story.status !== 'done' && agent && <button disabled={busy === story.id || !state.connected} onClick={() => void act(story.id, () => mobileApi('/scrum/start', { id: story.id, agent }))}>{t('Start')}</button>}
            {story.review?.status === 'approved' && story.qa?.status === 'passed' && story.status === 'review' && <button className="mobile-scrum-merge" disabled={busy === story.id} onClick={() => void act(story.id, () => mobileApi('/scrum/move', { id: story.id, status: 'done' }))}>{t('Merged')}</button>}
            {index < order.length - 1 && <button aria-label={`Move ${story.title} forward`} disabled={busy === story.id} onClick={() => void act(story.id, () => mobileApi('/scrum/move', { id: story.id, status: order[index + 1] }))}>→</button>}
          </footer>
        </article> })}
      {!items.length && <p className="mobile-scrum-empty">{t('Nothing here.')}</p>}
    </section> })}
    {answering?.prompt && <div className="mobile-modal-backdrop" onClick={() => !answering.sending && setAnswering(null)}><div className="mobile-modal mobile-scrum-doc" role="dialog" aria-label={t('Answer')} onClick={event => event.stopPropagation()}>
      <header><h2>{stories.find(item => item.chatId === answering.chatId)?.title || t('Answer')}</h2><button className="mobile-icon" aria-label={t('Close')} onClick={() => setAnswering(null)}><Icon name="close" /></button></header>
      <TerminalPrompt prompt={answering.prompt} answering={answering.sending} onAnswer={choice => void answer(choice)} onOpenTerminal={() => { const id = answering.chatId; setAnswering(null); onOpenChat(id) }} />
    </div></div>}
    {verdict?.review && <div className="mobile-modal-backdrop" onClick={() => setVerdict(null)}><div className="mobile-modal mobile-scrum-doc" role="dialog" aria-label={t('Review')} onClick={event => event.stopPropagation()}>
      <header><h2>{verdict.title}</h2><button className="mobile-icon" aria-label={t('Close')} onClick={() => setVerdict(null)}><Icon name="close" /></button></header>
      <span className={`mobile-scrum-review ${verdict.review.status}`}>{reviewLabel(verdict.review)}</span>
      {verdict.review.error && <p className="mobile-error">{verdict.review.error}</p>}
      {verdict.review.summary && <p className="mobile-scrum-summary">{verdict.review.summary}</p>}
      {!!verdict.review.criteria?.length && <ul className="mobile-verdict">{verdict.review.criteria.map(item => <li key={item.criterion} className={item.met ? 'met' : 'unmet'}><strong>{item.met ? '✓' : '✗'} {item.criterion}</strong>{item.evidence && <small>{item.evidence}</small>}</li>)}</ul>}
      {!!verdict.review.findings?.length && <ul className="mobile-verdict">{verdict.review.findings.map((item, index) => <li key={index}><strong>{item.severity} · {item.file}{item.line ? `:${item.line}` : ''}</strong><small>{item.message}</small></li>)}</ul>}
    </div></div>}
    {history && <div className="mobile-modal-backdrop" onClick={() => setHistory(null)}><div className="mobile-modal mobile-scrum-doc" role="dialog" aria-label={t('Approvals')} onClick={event => event.stopPropagation()}>
      <header><h2>{t('Approvals')}</h2><button className="mobile-icon" aria-label={t('Close')} onClick={() => setHistory(null)}><Icon name="close" /></button></header>
      {history.length ? <ul className="mobile-approvals">{history.map(item => <li key={item.id}>
        <div><strong>{item.answer}</strong><small>{new Date(item.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {item.source === 'phone' ? `📱 ${item.device || t('Phone')}` : `💻 ${t('Computer')}`}</small></div>
        <p>{item.chat}{item.question ? ` — ${item.question}` : ''}</p>{item.detail && <code>{item.detail}</code>}
      </li>)}</ul> : <p className="mobile-scrum-empty">{t('No answer recorded yet. Answers given with the buttons on the computer or the phone appear here.')}</p>}
    </div></div>}
    {daily && <div className="mobile-modal-backdrop" onClick={() => setDaily('')}><div className="mobile-modal mobile-scrum-doc" role="dialog" aria-label="Daily" onClick={event => event.stopPropagation()}>
      <header><h2>{t('Daily')}</h2><button className="mobile-icon" aria-label="Close daily" onClick={() => setDaily('')}><Icon name="close" /></button></header>
      <div className="mobile-scrum-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{daily.replace(/^# .*\n/, '')}</ReactMarkdown></div>
    </div></div>}
  </main>
}
