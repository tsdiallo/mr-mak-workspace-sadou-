import { useCallback, useEffect, useState } from 'react'
import type { DragEvent, FormEvent } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api, onServiceEvent, selectChat, setPreview, windowAction } from './client'
import { Icon } from './Icons'
import type { Preview } from './types'
import './scrum.css'

type Status = 'backlog' | 'todo' | 'doing' | 'review' | 'done'
type Chat = { id: string; name?: string; agent?: string; status?: string; activity?: string | null; attention?: boolean; missing?: boolean }
type Story = { id: string; title: string; description: string; acceptance: string[]; points: number | null; sprintId: string | null; status: Status; chatId: string | null; brief: string | null; chat: Chat | null; updatedAt: string }
type Sprint = { id: string; name: string; goal: string; start: string | null; end: string | null; status: 'planned' | 'active' | 'closed'; retro?: string; velocity?: number }
type Board = { sprints: Sprint[]; stories: Story[]; definitionOfDone: string[]; activeSprintId: string | null; settings?: { dailyTime: string | null }; root?: string }
type Draft = { id?: string; title: string; description: string; acceptance: string; points: string; sprintId: string }

const columns: { id: Status; label: string }[] = [
  { id: 'backlog', label: 'Backlog' }, { id: 'todo', label: 'To do' }, { id: 'doing', label: 'In progress' }, { id: 'review', label: 'Review' }, { id: 'done', label: 'Done' },
]
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
function chatBadge(chat: Chat | null) {
  if (!chat) return null
  if (chat.missing) return { text: 'Chat closed', tone: 'idle' }
  if (chat.activity === 'waiting' || chat.attention) return { text: 'Waiting for you', tone: 'waiting' }
  if (chat.activity === 'working' || chat.status === 'starting') return { text: 'Agent working', tone: 'working' }
  return { text: 'Agent idle', tone: 'idle' }
}

export default function ScrumPanel({ onClose }: { onClose: () => void }) {
  const [board, setBoard] = useState<Board | null>(null)
  const [sprintId, setSprintId] = useState<string>('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [sprintDraft, setSprintDraft] = useState<Partial<Sprint> | null>(null)
  const [agent, setAgent] = useState<'claude' | 'codex'>('claude')
  const [dragging, setDragging] = useState('')
  const [error, setError] = useState('')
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
    if (story && (status !== 'backlog' && !story.sprintId && !sprint ? setError('Create a sprint before planning stories.') : true)) void move(story, status)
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
  const writeDaily = () => run(async () => setDoc({ title: 'Daily', ...await api<{ markdown: string; path: string }>('/scrum/daily', {}) }))
  const full = (relative: string) => board?.root ? `${board.root}/${relative}` : relative
  const openDoc = () => { if (doc?.path) api<Preview>(`/preview?path=${encodeURIComponent(full(doc.path))}`).then(preview => { setPreview(preview); setDoc(null); onClose() }).catch(error => setError(message(error))) }
  const showRetro = (item: Sprint) => run(async () => {
    if (item.retro) { const file = await api<Preview>(`/preview?path=${encodeURIComponent(full(item.retro))}`); setDoc({ title: 'Retro', markdown: file.text || '', path: item.retro }); return }
    setDoc({ title: 'Retro preview', markdown: (await api<{ markdown: string }>(`/scrum/retro?sprint=${encodeURIComponent(item.id)}`)).markdown, path: '' })
  })
  const closeSprint = (item: Sprint) => {
    if (!window.confirm(`Close ${item.name}? Its retro is written and unfinished stories return to the backlog.`)) return
    void run(async () => { const closed = await api<Sprint>('/scrum/sprints', { id: item.id, status: 'closed' }); await showRetro(closed) })
  }
  const start = (story: Story) => run(async () => { await api('/scrum/stories/start', { id: story.id, agent }); windowAction('chats') })
  const openChat = (story: Story) => { if (story.chatId) { selectChat(story.chatId); windowAction('chats') } }
  const points = (status?: Status) => shown('todo').concat(shown('doing'), shown('review'), shown('done')).filter(item => !status || item.status === status).reduce((sum, item) => sum + (item.points || 0), 0)
  const closedSprint = sprint?.status === 'closed' && sprint.velocity != null
  const total = closedSprint ? (sprint as Sprint & { committed?: number }).committed ?? points() : points(), done = closedSprint ? sprint!.velocity! : points('done')

  return <div className="files-panel scrum-panel"><header><h2>Scrum</h2><div>
    <label className="scrum-agent" title="Agent for new story chats"><span>Agent</span><select aria-label="Agent for story chats" value={agent} onChange={event => setAgent(event.target.value as 'claude' | 'codex')}><option value="claude">Claude</option><option value="codex">Codex</option></select></label>
    <button className="desk-secondary" onClick={() => void writeDaily()} title="Write today's daily in scrum/daily">Daily</button>
    <button className="desk-secondary" onClick={() => setDraft({ title: '', description: '', acceptance: '', points: '', sprintId: '' })}><Icon name="plus" size={14} /> Story</button>
    <button className="desk-icon" onClick={() => void refresh()} title="Refresh board" aria-label="Refresh board"><Icon name="refresh" size={15} /></button>
    <button className="desk-icon" onClick={onClose} aria-label="Close Scrum"><Icon name="close" size={17} /></button>
  </div></header>
    <div className="scrum-sprint">
      <select aria-label="Sprint" value={sprint?.id || ''} onChange={event => setSprintId(event.target.value)}>
        {!board?.sprints.length && <option value="">No sprint yet</option>}
        {board?.sprints.map(item => <option key={item.id} value={item.id}>{item.name}{item.status === 'active' ? ' · active' : item.status === 'closed' ? ' · closed' : ''}</option>)}
      </select>
      {sprint ? <div className="scrum-sprint-info"><strong>{sprint.goal || 'No sprint goal yet'}</strong><small>{sprint.start || '…'} → {sprint.end || '…'} · {done} / {total} points</small>
        <div className="scrum-progress" role="progressbar" aria-label="Sprint progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}><span style={{ width: `${total ? Math.round(done / total * 100) : 0}%` }} /></div></div>
        : <div className="scrum-sprint-info"><strong>Plan a sprint to start working</strong><small>Stories wait in the backlog until a sprint takes them.</small></div>}
      <div className="scrum-sprint-actions">
        {sprint && sprint.status !== 'active' && sprint.status !== 'closed' && <button className="desk-secondary" onClick={() => void run(() => api('/scrum/sprints', { id: sprint.id, status: 'active' }))}>Start sprint</button>}
        {sprint && <button className="desk-secondary" onClick={() => void showRetro(sprint)}>Retro</button>}
        {sprint?.status === 'active' && <button className="desk-secondary" onClick={() => closeSprint(sprint)}>Close sprint</button>}
        {sprint && <button className="desk-secondary" onClick={() => setSprintDraft(sprint)}>Edit</button>}
        <button className="desk-secondary" onClick={() => setSprintDraft({ name: '', goal: '', start: '', end: '' })}><Icon name="plus" size={14} /> Sprint</button>
      </div>
    </div>
    {error && <p className="desk-error-inline scrum-error" role="alert">{error}</p>}
    <div className="scrum-columns">{columns.map(column => <section key={column.id} className={`scrum-column ${dragging ? 'droppable' : ''}`} aria-label={column.label} onDragOver={event => event.preventDefault()} onDrop={event => drop(event, column.id)}>
      <h3>{column.label}<span>{shown(column.id).length}</span></h3>
      {shown(column.id).map(story => { const badge = chatBadge(story.chat); const index = columns.findIndex(item => item.id === story.status)
        return <article key={story.id} className="scrum-card" draggable onDragStart={event => { event.dataTransfer.setData('text/story-id', story.id); setDragging(story.id) }} onDragEnd={() => setDragging('')}>
          <div className="scrum-card-title"><button className="scrum-title" onClick={() => setDraft({ id: story.id, title: story.title, description: story.description, acceptance: story.acceptance.join('\n'), points: story.points == null ? '' : String(story.points), sprintId: story.sprintId || '' })}>{story.title}</button>{story.points != null && <span className="scrum-points" title="Story points">{story.points}</span>}</div>
          {story.acceptance.length > 0 && <small className="scrum-meta">{story.acceptance.length} acceptance criteria</small>}
          {badge && <span className={`scrum-chat ${badge.tone}`}>{badge.text}</span>}
          <div className="scrum-card-actions">
            {index > 0 && <button aria-label={`Move ${story.title} back`} title="Move back" onClick={() => void move(story, columns[index - 1].id)}>←</button>}
            {story.chatId && !story.chat?.missing ? <button onClick={() => openChat(story)}>Open chat</button> : story.status !== 'done' && <button onClick={() => void start(story)} title={`Open a ${agent === 'claude' ? 'Claude' : 'Codex'} chat that works on this story`}>Start with {agent === 'claude' ? 'Claude' : 'Codex'}</button>}
            {index < columns.length - 1 && <button aria-label={`Move ${story.title} forward`} title="Move forward" onClick={() => void (story.status === 'backlog' && !sprint ? setError('Create a sprint before planning stories.') : move(story, columns[index + 1].id))}>→</button>}
          </div>
        </article> })}
      {!shown(column.id).length && <p className="scrum-empty">{column.id === 'backlog' ? 'Add stories with + Story.' : 'Drop a story here.'}</p>}
    </section>)}</div>
    <details className="scrum-dod"><summary>Definition of Done · {board?.definitionOfDone.length || 0} items · Daily {board?.settings?.dailyTime ? `at ${board.settings.dailyTime}` : 'off'}</summary>
      <DefinitionOfDone items={board?.definitionOfDone || []} onSave={items => void run(() => api('/scrum/done', { items }))} />
      <label className="scrum-daily-time"><input type="checkbox" checked={!!board?.settings?.dailyTime} onChange={event => void run(() => api('/scrum/settings', { dailyTime: event.target.checked ? '09:00' : null }))} /> Write the daily automatically at
        <input type="time" aria-label="Daily time" disabled={!board?.settings?.dailyTime} value={board?.settings?.dailyTime || '09:00'} onChange={event => { if (/^\d\d:\d\d$/.test(event.target.value)) void run(() => api('/scrum/settings', { dailyTime: event.target.value })) }} />
        <small>while Mr. Mak runs; paired phones get a notification.</small></label>
    </details>
    {draft && <div className="scrum-modal" role="dialog" aria-label={draft.id ? 'Edit story' : 'New story'}><form onSubmit={event => void saveStory(event)}>
      <h3>{draft.id ? 'Edit story' : 'New story'}</h3>
      <label>Title<input autoFocus required maxLength={140} value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} placeholder="As a user, I can…" /></label>
      <label>Description<textarea rows={3} value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} /></label>
      <label>Acceptance criteria · one per line<textarea rows={4} value={draft.acceptance} onChange={event => setDraft({ ...draft, acceptance: event.target.value })} /></label>
      <div className="scrum-row"><label>Points<select value={draft.points} onChange={event => setDraft({ ...draft, points: event.target.value })}><option value="">–</option>{[0, 1, 2, 3, 5, 8, 13, 21].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label>Sprint<select value={draft.sprintId} onChange={event => setDraft({ ...draft, sprintId: event.target.value })}><option value="">Backlog</option>{board?.sprints.filter(item => item.status !== 'closed').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
      <footer>{draft.id && <button type="button" className="scrum-delete" onClick={() => { const id = draft.id; setDraft(null); void run(() => api('/scrum/stories/remove', { id })) }}>Delete</button>}<span /><button type="button" className="desk-secondary" onClick={() => setDraft(null)}>Cancel</button><button className="desk-primary">Save</button></footer>
    </form></div>}
    {doc && <div className="scrum-modal" role="dialog" aria-label={doc.title}><div className="scrum-daily"><div className="scrum-daily-body"><ReactMarkdown remarkPlugins={[remarkGfm]}>{doc.markdown}</ReactMarkdown></div>
      <footer><small>{doc.path ? `Saved in ${doc.path}` : 'Preview · written when the sprint closes'}</small><span />{doc.path && <button type="button" className="desk-secondary" onClick={openDoc}>Open file</button>}<button type="button" className="desk-primary" onClick={() => setDoc(null)}>Close</button></footer></div></div>}
    {sprintDraft && <div className="scrum-modal" role="dialog" aria-label={sprintDraft.id ? 'Edit sprint' : 'New sprint'}><form onSubmit={event => void saveSprint(event)}>
      <h3>{sprintDraft.id ? 'Edit sprint' : 'New sprint'}</h3>
      <label>Name<input autoFocus maxLength={80} value={sprintDraft.name || ''} onChange={event => setSprintDraft({ ...sprintDraft, name: event.target.value })} placeholder={`Sprint ${(board?.sprints.length || 0) + 1}`} /></label>
      <label>Sprint goal<textarea rows={2} maxLength={500} value={sprintDraft.goal || ''} onChange={event => setSprintDraft({ ...sprintDraft, goal: event.target.value })} /></label>
      <div className="scrum-row"><label>Start<input type="date" value={sprintDraft.start || ''} onChange={event => setSprintDraft({ ...sprintDraft, start: event.target.value })} /></label><label>End<input type="date" value={sprintDraft.end || ''} onChange={event => setSprintDraft({ ...sprintDraft, end: event.target.value })} /></label></div>
      <footer><span /><button type="button" className="desk-secondary" onClick={() => setSprintDraft(null)}>Cancel</button><button className="desk-primary">Save</button></footer>
    </form></div>}
  </div>
}

function DefinitionOfDone({ items, onSave }: { items: string[]; onSave: (items: string[]) => void }) {
  const [text, setText] = useState(items.join('\n'))
  useEffect(() => { void Promise.resolve().then(() => setText(items.join('\n'))) }, [items])
  return <div className="scrum-dod-body"><p>Every story chat reads this list. An agent checks it before reporting a story as finished.</p>
    <textarea rows={5} aria-label="Definition of Done, one item per line" value={text} onChange={event => setText(event.target.value)} />
    <button className="desk-secondary" onClick={() => onSave(text.split('\n').map(line => line.trim()).filter(Boolean))}>Save Definition of Done</button></div>
}
