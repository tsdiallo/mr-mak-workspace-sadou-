import { lazy, Suspense, useEffect } from 'react'
import App from '../App'
import { dismissError, sendEvent, startDesktop, surface, useDesktop } from './client'
import FilesRail, { FilePreview } from './FilesRail'
import VoiceDock from './VoiceDock'
import { Icon, Nose } from './Icons'
import { setLanguage, t, useLanguage } from '../i18n'
import { useGameMode } from './useGameMode'
import './desktop.css'

const Chats = lazy(() => import('./Chats'))

export default function DesktopApp() {
  const state = useDesktop()
  useLanguage()
  const game = useGameMode()
  useEffect(() => { setLanguage(state.settings.language) }, [state.settings.language])
  useEffect(() => { startDesktop() }, [])
  useEffect(() => {
    if (surface !== 'workspace') return
    const route = () => sendEvent({ type: 'workspace-route', route: location.hash })
    window.addEventListener('hashchange', route)
    return () => window.removeEventListener('hashchange', route)
  }, [])
  if (!state.ready) return <div className="desktop-boot"><Nose size={70} /><h1>Mr. Mak</h1><p>{state.error || t('Opening your workspace…')}</p>{state.error && <button className="desk-secondary" onClick={() => startDesktop()}>Reconnect</button>}</div>
  return <div className={`desktop-root ${surface}-root`}>
    {surface === 'chats' ? <Suspense fallback={<div className="desktop-boot"><Nose size={50} /></div>}><Chats /></Suspense> : <><div className="workspace-surface"><App />{state.preview && <FilePreview file={state.preview} />}</div><FilesRail /></>}
    {state.error && <div className="desktop-error" role="alert"><span>{state.error}</span><button onClick={dismissError} aria-label="Dismiss error"><Icon name="close" size={16} /></button></div>}
    {game?.active && <div className="game-mode-pill" role="status" title={t('Agents run at a lower priority and Mr. Mak does not bring its windows forward. Questions go to your phone.')}>🎮 {t('Game Mode')}{game.app ? ` · ${game.app}` : ''}</div>}
    {!state.connected && <div className="desktop-offline">{t('Reconnecting to the local service…')}</div>}
    <VoiceDock />
  </div>
}
