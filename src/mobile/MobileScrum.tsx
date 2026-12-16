import { useCallback, useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Icon } from '../desktop/Icons'
import { mobileApi, onMobileEvent, useMobile } from './client'
import './scrum.css'

type Status = 'backlog' | 'todo' | 'doing' | 'review' | 'done'
type Chat = { id: string; activity?: string | null; attention?: boolean; status?: string; missing?: boolean }
type Story = { id: string; title: string; points: number | null; sprintId: string | null; status: Status; chatId: string | null; chat: Chat | null; acceptance: string[] }
type Board = { sprints: { id: string; name: string; goal: string; end: string | null }[]; stories: Story[]; activeSprintId: string | null }

const order: Status[] = ['todo', 'doing', 'review', 'done']
const labels: Record<Status, string> = { backlog: 'Backlog', todo: 'To do', doing: 'In progress', review: 'Review', done: 'Done' }
const badge = (chat: Chat | null) => !chat || chat.missing ? null : chat.activity === 'waiting' || chat.attention ? ['waiting', 'Waiting for you'] : chat.activity === 'working' ? ['working', 'Agent working'] : ['idle', 'Agent idle']

// The sprint on the phone: follow the cards, move them after review, start a
// story, open its chat and read the daily. Planning stays on the computer.
export default function MobileScrum({ active, onOpenChat }: { active: boolean; onOpenChat: (id: string) => void }) {
  const state = useMobile()
  const [board, setBoard] = useState<Board | null>(null)
  const [daily, setDaily] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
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
      <small>{done} / {total} points{sprint.end ? ` · ends ${sprint.end}` : ''}</small>
      <div className="mobile-scrum-progress"><span style={{ width: `${total ? Math.round(done / total * 100) : 0}%` }} /></div>
      <button className="mobile-scrum-daily" onClick={() => void act('daily', async () => setDaily((await mobileApi<{ markdown: string }>('/scrum/daily')).markdown))}><Icon name="history" size={15} />Daily</button>
    </section> : <section className="mobile-scrum-sprint"><h2>No active sprint</h2><p>Plan and start a sprint in the Scrum panel on your computer.</p></section>}
    {error && <p className="mobile-error" role="alert">{error}</p>}
    {waiting.length > 0 && <p className="mobile-scrum-alert">{waiting.length === 1 ? '1 story waits' : `${waiting.length} stories wait`} for your approval.</p>}
    {sprint && order.map(status => { const items = stories.filter(item => item.status === status); return <section key={status} className="mobile-scrum-column" aria-label={labels[status]}>
      <h3>{labels[status]}<span>{items.length}</span></h3>
      {items.map(story => { const tag = badge(story.chat), index = order.indexOf(story.status)
        return <article key={story.id} className="mobile-scrum-card">
          <div><strong>{story.title}</strong>{story.points != null && <span className="mobile-scrum-points">{story.points}</span>}</div>
          {tag && <span className={`mobile-scrum-chat ${tag[0]}`}>{tag[1]}</span>}
          <footer>
            {index > 0 && <button aria-label={`Move ${story.title} back`} disabled={busy === story.id} onClick={() => void act(story.id, () => mobileApi('/scrum/move', { id: story.id, status: order[index - 1] }))}>←</button>}
            {story.chatId && !story.chat?.missing ? <button onClick={() => onOpenChat(story.chatId!)}>Open chat</button>
              : story.status !== 'done' && agent && <button disabled={busy === story.id || !state.connected} onClick={() => void act(story.id, () => mobileApi('/scrum/start', { id: story.id, agent }))}>Start</button>}
            {index < order.length - 1 && <button aria-label={`Move ${story.title} forward`} disabled={busy === story.id} onClick={() => void act(story.id, () => mobileApi('/scrum/move', { id: story.id, status: order[index + 1] }))}>→</button>}
          </footer>
        </article> })}
      {!items.length && <p className="mobile-scrum-empty">Nothing here.</p>}
    </section> })}
    {daily && <div className="mobile-modal-backdrop" onClick={() => setDaily('')}><div className="mobile-modal mobile-scrum-doc" role="dialog" aria-label="Daily" onClick={event => event.stopPropagation()}>
      <header><h2>Daily</h2><button className="mobile-icon" aria-label="Close daily" onClick={() => setDaily('')}><Icon name="close" /></button></header>
      <div className="mobile-scrum-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{daily.replace(/^# .*\n/, '')}</ReactMarkdown></div>
    </div></div>}
  </main>
}
