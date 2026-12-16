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
type Story = { id: string; title: string; description: string; acceptance: string[]; points: number | null; sprintId: string | null; status: Status; chatId: string | null; brief: string | null; chat: Chat | null; updatedAt: string }
type Sprint = { id: string; name: string; goal: string; start: string | null; end: string | null; status: 'planned' | 'active' | 'closed'; retro?: string; velocity?: number }
type Board = { sprints: Sprint[]; stories: Story[]; definitionOfDone: string[]; activeSprintId: string | null; settings?: { dailyTime: string | null }; root?: string }
type Approval = { id: string; at: string; source: 'desktop' | 'phone'; device: string | null; chat: string; chatId: string; question: string; detail: string; answer: string }
type Draft = { id?: string; title: string; description: string; acceptance: string; points: string; sprintId: string }

const columns: { id: Status; label: string }[] = [
  { id: 'backlog', label: 'Backlog' }, { id: 'todo', label: 'To do' }, { id: 'doing', label: 'In progress' }, { id: 'review', label: 'Review' }, { id: 'done', label: 'Done' },
]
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
  const move = (story: Story, status: Status) => run(() => status === 'backlog'
    ? api('/scrum/stories', { id: story.id, sprintId: null })
    : api('/scrum/stories', { id: story.id, sprintId: story.sprintId || sprint?.id || null, status }))
  const drop = (event: DragEvent, status: Status) => {
    event.preventDefault(); const story = board?.stories.find(item => item.id === event.dataTransfer.getData('text/story-id')); setDragging('')
    if (story && (status !== 'backlog' && !story.sprintId && !sprint ? setError(t('Create a sprint before planning stories.')) : true)) void move(story, status)
  }
  const saveStory = async (event: FormEvent) => {
    event.preventDefault(); if (!draft) return
    await run(() => api('/scrum/stories', { id: draft.id, title: draft.title, description: draft.description, acceptance: draft.acceptance.split('\n').map(line => line.replace(/^\s*[-*]\s*(\[ ?\]\s*)?/, '').trim()).filter(Boolean), points: draft.points === '' ? null : Number(draft.points), sprintId: draft.sprintId || null }))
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
    <button className="desk-secondary" onClick={() => setDraft({ title: '', description: '', acceptance: '', points: '', sprintId: '' })}><Icon name="plus" size={14} /> {t('Story')}</button>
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
          <div className="scrum-card-title"><button className="scrum-title" onClick={() => setDraft({ id: story.id, title: story.title, description: story.description, acceptance: story.acceptance.join('\n'), points: story.points == null ? '' : String(story.points), sprintId: story.sprintId || '' })}>{story.title}</button>{story.points != null && <span className="scrum-points" title={t('Story points')}>{story.points}</span>}</div>
          {story.acceptance.length > 0 && <small className="scrum-meta">{t(story.acceptance.length === 1 ? '1 acceptance criterion' : '{count} acceptance criteria', { count: story.acceptance.length })}</small>}
          {badge && <span className={`scrum-chat ${badge.tone}`}>{badge.text}</span>}
          <div className="scrum-card-actions">
            {index > 0 && <button aria-label={`Move ${story.title} back`} title={t('Move back')} onClick={() => void move(story, columns[index - 1].id)}>←</button>}
            {story.chatId && !story.chat?.missing ? <button onClick={() => openChat(story)}>{t('Open chat')}</button> : story.status !== 'done' && <button onClick={() => void start(story)} title={t('Open a chat that works on this story')}>{t('Start with {agent}', { agent: agent === 'claude' ? 'Claude' : 'Codex' })}</button>}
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
    </details>
    {draft && <div className="scrum-modal" role="dialog" aria-label={draft.id ? t('Edit story') : t('New story')}><form onSubmit={event => void saveStory(event)}>
      <h3>{draft.id ? t('Edit story') : t('New story')}</h3>
      <label>{t('Title')}<input autoFocus required maxLength={140} value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} placeholder={t('As a user, I can…')} /></label>
      <label>{t('Description')}<textarea rows={3} value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} /></label>
      <label>{t('Acceptance criteria · one per line')}<textarea rows={4} value={draft.acceptance} onChange={event => setDraft({ ...draft, acceptance: event.target.value })} /></label>
      <div className="scrum-row"><label>{t('Points')}<select value={draft.points} onChange={event => setDraft({ ...draft, points: event.target.value })}><option value="">–</option>{[0, 1, 2, 3, 5, 8, 13, 21].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label>{t('Sprint')}<select value={draft.sprintId} onChange={event => setDraft({ ...draft, sprintId: event.target.value })}><option value="">{t('Backlog')}</option>{board?.sprints.filter(item => item.status !== 'closed').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
      <footer>{draft.id && <button type="button" className="scrum-delete" onClick={() => { const id = draft.id; setDraft(null); void run(() => api('/scrum/stories/remove', { id })) }}>{t('Delete')}</button>}<span /><button type="button" className="desk-secondary" onClick={() => setDraft(null)}>{t('Cancel')}</button><button className="desk-primary">{t('Save')}</button></footer>
    </form></div>}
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
