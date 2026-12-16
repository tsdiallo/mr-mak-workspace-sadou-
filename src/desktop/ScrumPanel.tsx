import { useCallback, useEffect, useState } from 'react'
import type { DragEvent, FormEvent } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api, onServiceEvent, selectChat, setPreview, windowAction } from './client'
import { Icon } from './Icons'
import type { Preview } from './types'
import { t } from '../i18n'
import './scrum.css'

type Status = 'backlog' | 'todo' | 'doing' | 'review' | 'done'
type Chat = { id: string; name?: string; agent?: string; status?: string; activity?: string | null; attention?: boolean; missing?: boolean }
type Story = { id: string; title: string; description: string; acceptance: string[]; points: number | null; sprintId: string | null; status: Status; chatId: string | null; brief: string | null; chat: Chat | null; review?: Review; qa?: Qa; cwd?: string | null; branch?: string; testCommand?: string | null; updatedAt: string }
type Sprint = { id: string; name: string; goal: string; start: string | null; end: string | null; status: 'planned' | 'active' | 'closed'; retro?: string; velocity?: number }
type Review = { round: number; status: 'reviewing' | 'changes' | 'approved' | 'escalated' | 'error'; chatId?: string; agent?: string; mode?: 'branch' | 'worktree'; branch?: string | null; base?: string; error?: string | null; summary?: string; forced?: boolean; sent?: boolean
  criteria?: { criterion: string; met: boolean; evidence: string }[]; findings?: { severity: 'blocker' | 'major' | 'minor'; file: string; line: number | null; message: string }[]; outOfScope?: string[]; files?: { diff: string; brief: string; verdict: string }; history?: { round: number; verdict: string }[] }
type Qa = { round: number; status: 'testing' | 'verifying' | 'passed' | 'failed' | 'error'; chatId?: string; agent?: string; branch?: string; command?: string | null; error?: string; reasons?: string[]; outside?: string[]; testFiles?: string[]
  report?: { verdict: string; summary: string; criteria: { criterion: string; tests: string[]; passed: boolean }[]; tools: string[]; notes: string }; run?: { command: string; commit: string; exitCode: number; timedOut: boolean; durationMs: number; tail: string }; files?: { brief: string; report: string; run: string } }
type Board = { sprints: Sprint[]; stories: Story[]; definitionOfDone: string[]; activeSprintId: string | null; settings?: { dailyTime: string | null; autoReview?: boolean; baseBranch?: string; reviewer?: 'auto' | 'claude' | 'codex'; qaAuto?: boolean; requireGate?: boolean; testCommand?: string | null; prodBranch?: string; tester?: 'auto' | 'claude' | 'codex' }; root?: string }
type Approval = { id: string; at: string; source: 'desktop' | 'phone'; device: string | null; chat: string; chatId: string; question: string; detail: string; answer: string }
type Draft = { id?: string; title: string; description: string; acceptance: string; points: string; sprintId: string; cwd: string; testCommand: string }

const columns: { id: Status; label: string }[] = [
  { id: 'backlog', label: 'Backlog' }, { id: 'todo', label: 'To do' }, { id: 'doing', label: 'In progress' }, { id: 'review', label: 'Review' }, { id: 'done', label: 'Done' },
]
function qaLabel(qa: Qa) {
  if (qa.status === 'testing') return t('Tests running · round {round}', { round: qa.round })
  if (qa.status === 'verifying') return t('Mr. Mak runs the tests…')
  if (qa.status === 'passed') return t('Tests passed · ready for production')
  if (qa.status === 'failed') return t('Tests failed · round {round}', { round: qa.round })
  return t('Tests need you')
}
function reviewLabel(review: Review) {
  if (review.status === 'reviewing') return t('Review running · round {round}', { round: review.round })
  if (review.status === 'changes') return t('Changes requested · round {round}', { round: review.round })
  if (review.status === 'approved') return t('Code review approved')
  if (review.status === 'escalated') return t('Needs you after {round} rounds', { round: review.round })
  return t('Review failed')
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
function chatBadge(chat: Chat | null) {
  if (!chat) return null
  if (chat.missing) return { text: t('Chat closed'), tone: 'idle' }
  if (chat.activity === 'waiting' || chat.attention) return { text: t('Waiting for you'), tone: 'waiting' }
  if (chat.activity === 'working' || chat.status === 'starting') return { text: t('Agent working'), tone: 'working' }
  return { text: t('Agent idle'), tone: 'idle' }
}

export default function ScrumPanel({ onClose }: { onClose: () => void }) {
  const [board, setBoard] = useState<Board | null>(null)
  const [sprintId, setSprintId] = useState<string>('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [sprintDraft, setSprintDraft] = useState<Partial<Sprint> | null>(null)
  const [agent, setAgent] = useState<'claude' | 'codex'>('claude')
  const [dragging, setDragging] = useState('')
  const [error, setError] = useState('')
  const [verdict, setVerdict] = useState<Story | null>(null)
  const [tests, setTests] = useState<Story | null>(null)
  const [project, setProject] = useState<{ mode: 'create' | 'equip'; parent: string; name: string; stack: string; description: string; path: string; stacks: Record<string, string>; done?: { dir: string; added: string[]; kept: string[] } } | null>(null)
  const openProject = () => void api<{ stacks: Record<string, string>; parent: string }>('/harness').then(info => setProject({ mode: 'create', parent: info.parent, name: '', stack: 'node', description: '', path: '', stacks: info.stacks })).catch(err => setError(message(err)))
  const saveProject = async (event: FormEvent) => {
    event.preventDefault(); if (!project) return
    setError('')
    try {
      const result = project.mode === 'create'
        ? await api<{ dir: string; added: string[]; kept: string[] }>('/harness/create', { parent: project.parent, name: project.name, stack: project.stack, description: project.description })
        : await api<{ dir: string; added: string[]; kept: string[] }>('/harness/install', { path: project.path, stack: project.stack, description: project.description })
      setProject({ ...project, done: result }); setProjects([])
    } catch (err) { setError(message(err)) }
  }
  const [projects, setProjects] = useState<{ path: string; name: string }[]>([])
  useEffect(() => { if ((draft || project) && !projects.length) void api<{ path: string; name: string }[]>('/scrum/projects').then(setProjects).catch(() => {}) }, [draft, project, projects.length])
  const [approvals, setApprovals] = useState<Approval[] | null>(null)
  const [doc, setDoc] = useState<{ title: string; markdown: string; path: string } | null>(null)
  const refresh = useCallback(async () => {
    try { setBoard(await api<Board>('/scrum')) } catch (error) { setError(message(error)) }
  }, [])
  useEffect(() => {
    void Promise.resolve().then(refresh)
    const off = onServiceEvent(event => { if (event.type === 'scrum' && event.board) setBoard(event.board as Board); if (event.type === 'session') void refresh() })
    return off
  }, [refresh])
  const sprint = board?.sprints.find(item => item.id === (sprintId || board.activeSprintId)) || null
  const shown = (status: Status) => (board?.stories || []).filter(story => status === 'backlog' ? !story.sprintId : story.sprintId === sprint?.id && story.status === status)
  const run = async (action: () => Promise<unknown>) => { setError(''); try { await action(); await refresh() } catch (error) { setError(message(error)) } }
  const move = (story: Story, status: Status, force = false) => run(() => status === 'backlog'
    ? api('/scrum/stories', { id: story.id, sprintId: null })
    : status === 'done' ? api('/scrum/stories/move', { id: story.id, status, force }) : api('/scrum/stories', { id: story.id, sprintId: story.sprintId || sprint?.id || null, status }))
  const drop = (event: DragEvent, status: Status) => {
    event.preventDefault(); const story = board?.stories.find(item => item.id === event.dataTransfer.getData('text/story-id')); setDragging('')
    if (story && (status !== 'backlog' && !story.sprintId && !sprint ? setError(t('Create a sprint before planning stories.')) : true)) void move(story, status)
  }
  const saveStory = async (event: FormEvent) => {
    event.preventDefault(); if (!draft) return
    await run(() => api('/scrum/stories', { id: draft.id, title: draft.title, description: draft.description, acceptance: draft.acceptance.split('\n').map(line => line.replace(/^\s*[-*]\s*(\[ ?\]\s*)?/, '').trim()).filter(Boolean), points: draft.points === '' ? null : Number(draft.points), sprintId: draft.sprintId || null, cwd: draft.cwd || null, testCommand: draft.testCommand || null }))
    setDraft(null)
  }
  const saveSprint = async (event: FormEvent) => {
    event.preventDefault(); if (!sprintDraft) return
    await run(async () => { const saved = await api<Sprint>('/scrum/sprints', sprintDraft); setSprintId(saved.id) }); setSprintDraft(null)
  }
  const writeDaily = () => run(async () => setDoc({ title: t('Daily'), ...await api<{ markdown: string; path: string }>('/scrum/daily', {}) }))
  const full = (relative: string) => board?.root ? `${board.root}/${relative}` : relative
  const openDoc = () => { if (doc?.path) api<Preview>(`/preview?path=${encodeURIComponent(full(doc.path))}`).then(preview => { setPreview(preview); setDoc(null); onClose() }).catch(error => setError(message(error))) }
  const showRetro = (item: Sprint) => run(async () => {
    if (item.retro) { const file = await api<Preview>(`/preview?path=${encodeURIComponent(full(item.retro))}`); setDoc({ title: t('Retro'), markdown: file.text || '', path: item.retro }); return }
    setDoc({ title: t('Retro preview'), markdown: (await api<{ markdown: string }>(`/scrum/retro?sprint=${encodeURIComponent(item.id)}`)).markdown, path: '' })
  })
  const closeSprint = (item: Sprint) => {
    if (!window.confirm(t('Close {name}? Its retro is written and unfinished stories return to the backlog.', { name: item.name }))) return
    void run(async () => { const closed = await api<Sprint>('/scrum/sprints', { id: item.id, status: 'closed' }); await showRetro(closed) })
  }
  const start = (story: Story) => run(async () => { await api('/scrum/stories/start', { id: story.id, agent }); windowAction('chats') })
  const openChat = (story: Story) => { if (story.chatId) { selectChat(story.chatId); windowAction('chats') } }
  const points = (status?: Status) => shown('todo').concat(shown('doing'), shown('review'), shown('done')).filter(item => !status || item.status === status).reduce((sum, item) => sum + (item.points || 0), 0)
  const closedSprint = sprint?.status === 'closed' && sprint.velocity != null
  const total = closedSprint ? (sprint as Sprint & { committed?: number }).committed ?? points() : points(), done = closedSprint ? sprint!.velocity! : points('done')

  return <div className="files-panel scrum-panel"><header><h2>{t('Scrum')}</h2><div>
    <label className="scrum-agent" title={t('Agent for new story chats')}><span>{t('Agent')}</span><select aria-label="Agent for story chats" value={agent} onChange={event => setAgent(event.target.value as 'claude' | 'codex')}><option value="claude">Claude</option><option value="codex">Codex</option></select></label>
    <button className="desk-secondary" onClick={() => void run(async () => setApprovals(await api<Approval[]>('/approvals?limit=200')))} title={t('Answers given to agents from the computer or the phone')}>{t('Approvals')}</button>
    <button className="desk-secondary" onClick={() => void writeDaily()} title={t("Write today's daily in scrum/daily")}>{t('Daily')}</button>
    <button className="desk-secondary" onClick={openProject} title={t('Create a project, or equip an existing one, with the harness every agent shares')}>{t('Project')}</button>
    <button className="desk-secondary" onClick={() => setDraft({ title: '', description: '', acceptance: '', points: '', sprintId: '', cwd: '', testCommand: '' })}><Icon name="plus" size={14} /> {t('Story')}</button>
    <button className="desk-icon" onClick={() => void refresh()} title={t('Refresh board')} aria-label="Refresh board"><Icon name="refresh" size={15} /></button>
    <button className="desk-icon" onClick={onClose} aria-label="Close Scrum"><Icon name="close" size={17} /></button>
  </div></header>
    <div className="scrum-sprint">
      <select aria-label="Sprint" value={sprint?.id || ''} onChange={event => setSprintId(event.target.value)}>
        {!board?.sprints.length && <option value="">{t('No sprint yet')}</option>}
        {board?.sprints.map(item => <option key={item.id} value={item.id}>{item.name}{item.status === 'active' ? ` · ${t('active')}` : item.status === 'closed' ? ` · ${t('closed')}` : ''}</option>)}
      </select>
      {sprint ? <div className="scrum-sprint-info"><strong>{sprint.goal || t('No sprint goal yet')}</strong><small>{sprint.start || '…'} → {sprint.end || '…'} · {t('{done} / {total} points', { done, total })}</small>
        <div className="scrum-progress" role="progressbar" aria-label="Sprint progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}><span style={{ width: `${total ? Math.round(done / total * 100) : 0}%` }} /></div></div>
        : <div className="scrum-sprint-info"><strong>{t('Plan a sprint to start working')}</strong><small>{t('Stories wait in the backlog until a sprint takes them.')}</small></div>}
      <div className="scrum-sprint-actions">
        {sprint && sprint.status !== 'active' && sprint.status !== 'closed' && <button className="desk-secondary" onClick={() => void run(() => api('/scrum/sprints', { id: sprint.id, status: 'active' }))}>{t('Start sprint')}</button>}
        {sprint && <button className="desk-secondary" onClick={() => void showRetro(sprint)}>{t('Retro')}</button>}
        {sprint?.status === 'active' && <button className="desk-secondary" onClick={() => closeSprint(sprint)}>{t('Close sprint')}</button>}
        {sprint && <button className="desk-secondary" onClick={() => setSprintDraft(sprint)}>{t('Edit')}</button>}
        <button className="desk-secondary" onClick={() => setSprintDraft({ name: '', goal: '', start: '', end: '' })}><Icon name="plus" size={14} /> {t('Sprint')}</button>
      </div>
    </div>
    {error && <p className="desk-error-inline scrum-error" role="alert">{error}</p>}
    <div className="scrum-columns">{columns.map(column => <section key={column.id} className={`scrum-column ${dragging ? 'droppable' : ''}`} aria-label={t(column.label)} onDragOver={event => event.preventDefault()} onDrop={event => drop(event, column.id)}>
      <h3>{t(column.label)}<span>{shown(column.id).length}</span></h3>
      {shown(column.id).map(story => { const badge = chatBadge(story.chat); const index = columns.findIndex(item => item.id === story.status)
        return <article key={story.id} className="scrum-card" draggable onDragStart={event => { event.dataTransfer.setData('text/story-id', story.id); setDragging(story.id) }} onDragEnd={() => setDragging('')}>
          <div className="scrum-card-title"><button className="scrum-title" onClick={() => setDraft({ id: story.id, title: story.title, description: story.description, acceptance: story.acceptance.join('\n'), points: story.points == null ? '' : String(story.points), sprintId: story.sprintId || '', cwd: story.cwd || '', testCommand: story.testCommand || '' })}>{story.title}</button>{story.points != null && <span className="scrum-points" title={t('Story points')}>{story.points}</span>}</div>
          {story.acceptance.length > 0 && <small className="scrum-meta">{t(story.acceptance.length === 1 ? '1 acceptance criterion' : '{count} acceptance criteria', { count: story.acceptance.length })}</small>}
          {badge && <span className={`scrum-chat ${badge.tone}`}>{badge.text}</span>}
          {story.review && <button className={`scrum-review ${story.review.status}`} onClick={() => setVerdict(story)} title={t('Show the review')}>{reviewLabel(story.review)}</button>}
          {story.qa && <button className={`scrum-review qa-${story.qa.status}`} onClick={() => setTests(story)} title={t('Show the acceptance tests')}>{qaLabel(story.qa)}</button>}
          <div className="scrum-card-actions">
            {index > 0 && <button aria-label={`Move ${story.title} back`} title={t('Move back')} onClick={() => void move(story, columns[index - 1].id)}>←</button>}
            {story.chatId && !story.chat?.missing ? <button onClick={() => openChat(story)}>{t('Open chat')}</button> : story.status !== 'done' && <button onClick={() => void start(story)} title={t('Open a chat that works on this story')}>{t('Start with {agent}', { agent: agent === 'claude' ? 'Claude' : 'Codex' })}</button>}
            {story.status === 'review' && (!story.review || ['error', 'escalated'].includes(story.review.status)) && <button onClick={() => void run(() => api('/scrum/review', { id: story.id }))} title={t('An independent agent reviews the branch against the acceptance criteria')}>{t('Review')}</button>}
            {story.review?.status === 'approved' && story.status === 'review' && (!story.qa || ['failed', 'error'].includes(story.qa.status)) && <button onClick={() => void run(() => api('/scrum/qa', { id: story.id }))} title={t('A tester proves each acceptance criterion with tests; Mr. Mak runs them')}>{t('Run acceptance tests')}</button>}
            {story.review?.status === 'approved' && story.qa?.status === 'passed' && story.status === 'review' && <button className="scrum-merge" onClick={() => void move(story, 'done')} title={t('After you merged the branch into {branch}', { branch: board?.settings?.prodBranch || 'main' })}>{t('Merged')}</button>}
            {index < columns.length - 1 && <button aria-label={`Move ${story.title} forward`} title={t('Move forward')} onClick={() => void (story.status === 'backlog' && !sprint ? setError(t('Create a sprint before planning stories.')) : move(story, columns[index + 1].id))}>→</button>}
          </div>
        </article> })}
      {!shown(column.id).length && <p className="scrum-empty">{column.id === 'backlog' ? t('Add stories with + Story.') : t('Drop a story here.')}</p>}
    </section>)}</div>
    <details className="scrum-dod"><summary>{t('Definition of Done · {count} items', { count: board?.definitionOfDone.length || 0 })} · {board?.settings?.dailyTime ? t('Daily at {time}', { time: board.settings.dailyTime }) : t('Daily off')}</summary>
      <DefinitionOfDone items={board?.definitionOfDone || []} onSave={items => void run(() => api('/scrum/done', { items }))} />
      <label className="scrum-daily-time"><input type="checkbox" checked={!!board?.settings?.dailyTime} onChange={event => void run(() => api('/scrum/settings', { dailyTime: event.target.checked ? '09:00' : null }))} /> {t('Write the daily automatically at')}
        <input type="time" aria-label="Daily time" disabled={!board?.settings?.dailyTime} value={board?.settings?.dailyTime || '09:00'} onChange={event => { if (/^\d\d:\d\d$/.test(event.target.value)) void run(() => api('/scrum/settings', { dailyTime: event.target.value })) }} />
        <small>{t('while Mr. Mak runs; paired phones get a notification.')}</small></label>
      <label className="scrum-daily-time"><input type="checkbox" checked={board?.settings?.autoReview !== false} onChange={event => void run(() => api('/scrum/settings', { autoReview: event.target.checked }))} /> {t('Review automatically when a story reaches Review, against the branch')}
        <input aria-label={t('Base branch')} className="scrum-base" defaultValue={board?.settings?.baseBranch || 'main'} onBlur={event => { if (event.target.value && event.target.value !== board?.settings?.baseBranch) void run(() => api('/scrum/settings', { baseBranch: event.target.value })) }} />
        <small>{t('After 3 rounds of changes the story comes back to you. Merging stays your decision.')}</small></label>
      <label className="scrum-daily-time"><input type="checkbox" checked={board?.settings?.qaAuto !== false} onChange={event => void run(() => api('/scrum/settings', { qaAuto: event.target.checked }))} /> {t('Run acceptance tests after an approved review')}
        <select aria-label={t('Tester')} value={board?.settings?.tester || 'auto'} onChange={event => void run(() => api('/scrum/settings', { tester: event.target.value }))}><option value="auto">{t('Tester: automatic')}</option><option value="claude">{t('Tester: Claude')}</option><option value="codex">{t('Tester: Codex')}</option></select>
        <small>{t('Test command Mr. Mak runs itself on a clean copy of the branch:')}</small>
        <input aria-label={t('Test command')} className="scrum-command" defaultValue={board?.settings?.testCommand || ''} placeholder="npm ci && npm test" onBlur={event => { if (event.target.value !== (board?.settings?.testCommand || '')) void run(() => api('/scrum/settings', { testCommand: event.target.value })) }} /></label>
      <label className="scrum-daily-time"><input type="checkbox" checked={board?.settings?.requireGate !== false} onChange={event => void run(() => api('/scrum/settings', { requireGate: event.target.checked }))} /> {t('Production gate: Merged needs an approved review and passing tests. Production branch')}
        <input aria-label={t('Production branch')} className="scrum-base" defaultValue={board?.settings?.prodBranch || 'main'} onBlur={event => { if (event.target.value && event.target.value !== board?.settings?.prodBranch) void run(() => api('/scrum/settings', { prodBranch: event.target.value })) }} /></label>
      <label className="scrum-daily-time">{t('Reviewer')} <select aria-label={t('Reviewer')} value={board?.settings?.reviewer || 'auto'} onChange={event => void run(() => api('/scrum/settings', { reviewer: event.target.value }))}><option value="auto">{t('Automatic: the other agent, else Claude')}</option><option value="claude">Claude</option><option value="codex">Codex</option></select>
        <small>{t('The reviewer always works in a fresh chat: it reads the story, the criteria and the diff, never the developer’s conversation.')}</small></label>
    </details>
    {draft && <div className="scrum-modal" role="dialog" aria-label={draft.id ? t('Edit story') : t('New story')}><form onSubmit={event => void saveStory(event)}>
      <h3>{draft.id ? t('Edit story') : t('New story')}</h3>
      <label>{t('Title')}<input autoFocus required maxLength={140} value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} placeholder={t('As a user, I can…')} /></label>
      <label>{t('Description')}<textarea rows={3} value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} /></label>
      <label>{t('Acceptance criteria · one per line')}<textarea rows={4} value={draft.acceptance} onChange={event => setDraft({ ...draft, acceptance: event.target.value })} /></label>
      <div className="scrum-row scrum-row-3"><label>{t('Points')}<select value={draft.points} onChange={event => setDraft({ ...draft, points: event.target.value })}><option value="">–</option>{[0, 1, 2, 3, 5, 8, 13, 21].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label>{t('Test command for this story')}<input value={draft.testCommand} onChange={event => setDraft({ ...draft, testCommand: event.target.value })} placeholder={board?.settings?.testCommand || 'npm ci && npm test'} /></label>
        <label>{t('Project folder')}<select value={draft.cwd} onChange={event => setDraft({ ...draft, cwd: event.target.value })}><option value="">{t('This workspace')}</option>{draft.cwd && !projects.some(item => item.path === draft.cwd) && <option value={draft.cwd}>{draft.cwd}</option>}{projects.filter(item => item.path !== board?.root).map(item => <option key={item.path} value={item.path}>{item.name} · {item.path}</option>)}</select></label>
        <label>{t('Sprint')}<select value={draft.sprintId} onChange={event => setDraft({ ...draft, sprintId: event.target.value })}><option value="">{t('Backlog')}</option>{board?.sprints.filter(item => item.status !== 'closed').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
      <footer>{draft.id && <button type="button" className="scrum-delete" onClick={() => { const id = draft.id; setDraft(null); void run(() => api('/scrum/stories/remove', { id })) }}>{t('Delete')}</button>}<span />{(() => { const brief = board?.stories.find(item => item.id === draft.id)?.brief; return brief ? <button type="button" className="desk-secondary" onClick={() => api<Preview>(`/preview?path=${encodeURIComponent(full(brief))}`).then(preview => { setPreview(preview); setDraft(null); onClose() }).catch(error => setError(message(error)))}>{t('Open brief')}</button> : null })()}<button type="button" className="desk-secondary" onClick={() => setDraft(null)}>{t('Cancel')}</button><button className="desk-primary">{t('Save')}</button></footer>
    </form></div>}
    {verdict?.review && <div className="scrum-modal" role="dialog" aria-label={t('Review')}><div className="scrum-daily"><div className="scrum-daily-body">
      <h1>{verdict.title}</h1>
      <p><span className={`scrum-review ${verdict.review.status}`}>{reviewLabel(verdict.review)}</span> {verdict.review.agent && t('by {agent}', { agent: verdict.review.agent === 'codex' ? 'Codex' : 'Claude' })} · {verdict.review.mode === 'branch' ? t('branch {branch} against {base}', { branch: verdict.review.branch || '', base: verdict.review.base || 'main' }) : t('uncommitted changes (no story branch)')}</p>
      {verdict.review.error && <p className="desk-error-inline">{verdict.review.error}</p>}
      {verdict.review.summary && <p>{verdict.review.summary}</p>}
      {verdict.review.forced && <p className="scrum-forced">{t('The reviewer approved, but an unmet criterion or a blocker turned it into changes.')}</p>}
      {!!verdict.review.criteria?.length && <><h2>{t('Acceptance criteria')}</h2><ul className="scrum-criteria">{verdict.review.criteria.map(item => <li key={item.criterion} className={item.met ? 'met' : 'unmet'}><strong>{item.met ? '✓' : '✗'} {item.criterion}</strong>{item.evidence && <small>{item.evidence}</small>}</li>)}</ul></>}
      {!!verdict.review.findings?.length && <><h2>{t('Findings')}</h2><ul className="scrum-findings">{verdict.review.findings.map((item, index) => <li key={index}><span className={`scrum-severity ${item.severity}`}>{t(item.severity)}</span> <code>{item.file}{item.line ? `:${item.line}` : ''}</code> {item.message}</li>)}</ul></>}
      {!!verdict.review.outOfScope?.length && <><h2>{t('Out of scope')}</h2><ul>{verdict.review.outOfScope.map(item => <li key={item}><code>{item}</code></li>)}</ul></>}
      {!!verdict.review.history?.length && <p className="scrum-history">{t('Rounds: {list}', { list: verdict.review.history.map(item => `${item.round} · ${item.verdict === 'approve' ? t('approved') : t('changes')}`).join(' → ') })}</p>}
    </div><footer>{verdict.review.files && <button type="button" className="desk-secondary" onClick={() => api<Preview>(`/preview?path=${encodeURIComponent(full(verdict.review!.files!.diff))}`).then(preview => { setPreview(preview); setVerdict(null); onClose() }).catch(error => setError(message(error)))}>{t('Open diff')}</button>}
      {verdict.review.chatId && <button type="button" className="desk-secondary" onClick={() => { selectChat(verdict.review!.chatId!); windowAction('chats') }}>{t('Open reviewer chat')}</button>}<span /><button type="button" className="desk-primary" onClick={() => setVerdict(null)}>{t('Close')}</button></footer></div></div>}
    {project && <div className="scrum-modal" role="dialog" aria-label={t('Project harness')}>{project.done ? <div className="scrum-daily"><div className="scrum-daily-body">
      <h1>{project.mode === 'create' ? t('Project created') : t('Project equipped')}</h1><p><code>{project.done.dir}</code></p>
      <p>{t('Every agent now follows AGENTS.md, uses the commands in harness.json and shares memory/. Review and test skills are installed for Claude and Codex.')}</p>
      {!!project.done.added.length && <><h2>{t('Added')}</h2><ul className="scrum-files">{project.done.added.map(item => <li key={item}><code>{item}</code></li>)}</ul></>}
      {!!project.done.kept.length && <><h2>{t('Kept as they were')}</h2><ul className="scrum-files">{project.done.kept.map(item => <li key={item}><code>{item}</code></li>)}</ul></>}
    </div><footer><span /><button type="button" className="desk-secondary" onClick={() => { const dir = project.done!.dir; setProject(null); setDraft({ title: '', description: '', acceptance: '', points: '', sprintId: sprint?.status === 'active' ? sprint.id : '', cwd: dir, testCommand: '' }) }}>{t('New story in this project')}</button><button type="button" className="desk-primary" onClick={() => setProject(null)}>{t('Close')}</button></footer></div>
      : <form onSubmit={event => void saveProject(event)}>
      <h3>{t('Project harness')}</h3>
      <div className="scrum-tabs" role="tablist">{(['create', 'equip'] as const).map(mode => <button key={mode} type="button" role="tab" aria-selected={project.mode === mode} className={project.mode === mode ? 'active' : ''} onClick={() => setProject({ ...project, mode })}>{mode === 'create' ? t('New project') : t('Equip an existing project')}</button>)}</div>
      {project.mode === 'create' ? <><label>{t('Name')}<input autoFocus required maxLength={60} value={project.name} onChange={event => setProject({ ...project, name: event.target.value })} placeholder="joblink-api" /></label>
        <label>{t('Parent folder')}<input required value={project.parent} onChange={event => setProject({ ...project, parent: event.target.value })} /></label></>
        : <label>{t('Project folder')}<select required value={project.path} onChange={event => setProject({ ...project, path: event.target.value })}><option value="">{t('Choose a project')}</option>{projects.map(item => <option key={item.path} value={item.path}>{item.name} · {item.path}</option>)}</select></label>}
      <div className="scrum-row"><label>{t('Stack')}<select value={project.stack} onChange={event => setProject({ ...project, stack: event.target.value })}>{Object.entries(project.stacks).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label></div>
      <label>{t('Description')}<textarea rows={2} value={project.description} onChange={event => setProject({ ...project, description: event.target.value })} /></label>
      <p className="scrum-hint">{project.mode === 'create' ? t('Creates the folder with AGENTS.md, CLAUDE.md, harness.json, memory/, the shared skills, a Git repository and a first commit on main.') : t('Adds what is missing (AGENTS.md, harness.json, memory/, skills, .gitignore lines). Existing files are never overwritten.')}</p>
      <footer><span /><button type="button" className="desk-secondary" onClick={() => setProject(null)}>{t('Cancel')}</button><button className="desk-primary">{project.mode === 'create' ? t('Create') : t('Equip')}</button></footer>
    </form>}</div>}
    {tests?.qa && <div className="scrum-modal" role="dialog" aria-label={t('Acceptance tests')}><div className="scrum-daily"><div className="scrum-daily-body">
      <h1>{tests.title}</h1>
      <p><span className={`scrum-review qa-${tests.qa.status}`}>{qaLabel(tests.qa)}</span> {tests.qa.agent && t('by {agent}', { agent: tests.qa.agent === 'codex' ? 'Codex' : 'Claude' })} · {tests.qa.branch}</p>
      {tests.qa.error && <p className="desk-error-inline">{tests.qa.error}</p>}
      {!!tests.qa.reasons?.length && <ul className="scrum-reasons">{tests.qa.reasons.map(item => <li key={item}>{item}</li>)}</ul>}
      {tests.qa.report?.summary && <p>{tests.qa.report.summary}</p>}
      {!!tests.qa.report?.criteria.length && <><h2>{t('Acceptance criteria')}</h2><ul className="scrum-criteria">{tests.qa.report.criteria.map(item => <li key={item.criterion} className={item.passed && item.tests.length ? 'met' : 'unmet'}><strong>{item.passed && item.tests.length ? '✓' : '✗'} {item.criterion}</strong>{item.tests.map(test => <small key={test}>{test}</small>)}{!item.tests.length && <small>{t('No test')}</small>}</li>)}</ul></>}
      {tests.qa.run && <><h2>{t('Run by Mr. Mak')}</h2><p><code>{tests.qa.run.command}</code> · {t('exit {code}', { code: tests.qa.run.exitCode })}{tests.qa.run.timedOut ? ` · ${t('timed out')}` : ''} · {Math.round(tests.qa.run.durationMs / 1000)} s · {tests.qa.run.commit.slice(0, 8)}</p><pre className="scrum-log">{tests.qa.run.tail}</pre></>}
      {!!tests.qa.testFiles?.length && <p className="scrum-history">{t('Test files')}: {tests.qa.testFiles.join(', ')}</p>}
      {!!tests.qa.report?.tools.length && <p className="scrum-history">{t('Tools')}: {tests.qa.report.tools.join(', ')}</p>}
      {tests.qa.report?.notes && <p className="scrum-history">{tests.qa.report.notes}</p>}
    </div><footer>{tests.qa.chatId && <button type="button" className="desk-secondary" onClick={() => { selectChat(tests.qa!.chatId!); windowAction('chats') }}>{t('Open tester chat')}</button>}
      {tests.status === 'review' && tests.qa.status !== 'passed' && <button type="button" className="desk-secondary" onClick={() => { if (window.confirm(t('Mark as merged without passing acceptance tests? This is recorded on the story.'))) { const story = tests; setTests(null); void move(story, 'done', true) } }}>{t('Merge anyway')}</button>}<span /><button type="button" className="desk-primary" onClick={() => setTests(null)}>{t('Close')}</button></footer></div></div>}
    {approvals && <div className="scrum-modal" role="dialog" aria-label={t('Approvals')}><div className="scrum-daily"><div className="scrum-daily-body"><h1>{t('Approvals')}</h1>
      {approvals.length ? <table className="scrum-approvals"><thead><tr><th>{t('When')}</th><th>{t('From')}</th><th>{t('Chat')}</th><th>{t('Question')}</th><th>{t('Answer given')}</th></tr></thead><tbody>{approvals.map(item => <tr key={item.id}>
        <td>{new Date(item.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td><td>{item.source === 'phone' ? `📱 ${item.device || t('Phone')}` : `💻 ${t('Computer')}`}</td>
        <td><button className="scrum-link" onClick={() => { selectChat(item.chatId); windowAction('chats') }}>{item.chat || '—'}</button></td><td>{item.question}{item.detail && <small>{item.detail}</small>}</td><td><strong>{item.answer}</strong></td></tr>)}</tbody></table>
        : <p>{t('No answer recorded yet. Answers given with the buttons on the computer or the phone appear here.')}</p>}</div>
      <footer><small>{t('Keys typed straight into a terminal are not recorded.')}</small><span /><button type="button" className="desk-primary" onClick={() => setApprovals(null)}>{t('Close')}</button></footer></div></div>}
    {doc && <div className="scrum-modal" role="dialog" aria-label={doc.title}><div className="scrum-daily"><div className="scrum-daily-body"><ReactMarkdown remarkPlugins={[remarkGfm]}>{doc.markdown}</ReactMarkdown></div>
      <footer><small>{doc.path ? t('Saved in {path}', { path: doc.path }) : t('Preview · written when the sprint closes')}</small><span />{doc.path && <button type="button" className="desk-secondary" onClick={openDoc}>{t('Open file')}</button>}<button type="button" className="desk-primary" onClick={() => setDoc(null)}>{t('Close')}</button></footer></div></div>}
    {sprintDraft && <div className="scrum-modal" role="dialog" aria-label={sprintDraft.id ? t('Edit sprint') : t('New sprint')}><form onSubmit={event => void saveSprint(event)}>
      <h3>{sprintDraft.id ? t('Edit sprint') : t('New sprint')}</h3>
      <label>{t('Name')}<input autoFocus maxLength={80} value={sprintDraft.name || ''} onChange={event => setSprintDraft({ ...sprintDraft, name: event.target.value })} placeholder={`Sprint ${(board?.sprints.length || 0) + 1}`} /></label>
      <label>{t('Sprint goal')}<textarea rows={2} maxLength={500} value={sprintDraft.goal || ''} onChange={event => setSprintDraft({ ...sprintDraft, goal: event.target.value })} /></label>
      <div className="scrum-row"><label>{t('Start')}<input type="date" value={sprintDraft.start || ''} onChange={event => setSprintDraft({ ...sprintDraft, start: event.target.value })} /></label><label>{t('End')}<input type="date" value={sprintDraft.end || ''} onChange={event => setSprintDraft({ ...sprintDraft, end: event.target.value })} /></label></div>
      <footer><span /><button type="button" className="desk-secondary" onClick={() => setSprintDraft(null)}>{t('Cancel')}</button><button className="desk-primary">{t('Save')}</button></footer>
    </form></div>}
  </div>
}

function DefinitionOfDone({ items, onSave }: { items: string[]; onSave: (items: string[]) => void }) {
  const [text, setText] = useState(items.join('\n'))
  useEffect(() => { void Promise.resolve().then(() => setText(items.join('\n'))) }, [items])
  return <div className="scrum-dod-body"><p>{t('Every story chat reads this list. An agent checks it before reporting a story as finished.')}</p>
    <textarea rows={5} aria-label="Definition of Done, one item per line" value={text} onChange={event => setText(event.target.value)} />
    <button className="desk-secondary" onClick={() => onSave(text.split('\n').map(line => line.trim()).filter(Boolean))}>{t('Save Definition of Done')}</button></div>
}
