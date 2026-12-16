import { useEffect, useState } from 'react'
import { api, onServiceEvent, useDesktop } from './client'
import type { Effort, Settings } from './types'
import { defaultEffort, efforts } from './effort'
import { Icon } from './Icons'
import DictationSettings from '../components/DictationSettings'
import { useDictation } from './useDictation'
import ThemePicker from '../components/ThemePicker'
import { isMac, shellName } from './platform'
import { t } from '../i18n'
import { useGameMode } from './useGameMode'

type NativeSettings = { available: boolean; winKey: boolean; label?: string; error?: string }
export default function WorkspaceSettings({ onClose }: { onClose: () => void }) {
  const game = useGameMode()
  const dictation = useDictation()
  const { settings, repo } = useDesktop()
  const [native, setNative] = useState<NativeSettings>({ available: false, winKey: false })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const refresh = () => api<NativeSettings>('/native/settings').then(setNative).catch(error => setError(String(error.message || error)))
    void refresh()
    return onServiceEvent(event => { if (event.type === 'native-settings') void refresh() })
  }, [])
  const change = async (patch: Partial<Settings>) => {
    setBusy(true); setError('')
    try { await api('/settings', patch) } catch (error) { setError(String(error instanceof Error ? error.message : error)) }
    finally { setBusy(false) }
  }
  const winKey = async (enabled: boolean) => {
    setBusy(true); setError('')
    try { setNative(await api<NativeSettings>('/native/settings', { winKey: enabled })) }
    catch (error) { setError(String(error instanceof Error ? error.message : error)) }
    finally { setBusy(false) }
  }
  return <div className="files-panel workspace-settings"><header><h2>{t('Settings')}</h2><button className="desk-icon" onClick={onClose} aria-label="Close settings"><Icon name="close" size={17} /></button></header>
    <div className="settings-scroll"><section><h3>{t('Appearance')}</h3><label>{t('Language')}<select disabled={busy} value={settings.language || 'auto'} onChange={event => void change({ language: event.target.value as Settings['language'] })}><option value="auto">{t('Automatic (system)')}</option><option value="fr">Français</option><option value="en">English</option></select></label><p>{t('Also used for the daily, the retro and phone notifications.')}</p><ThemePicker /><ThemePicker target="chat" /></section><section><h3>{isMac ? t('Shortcut') : 'Windows'}</h3><label className="setting-toggle"><span>{t('{key} shows Mr. Mak', { key: native.label || (isMac ? '⌃⌥⌘Space' : 'Win key') })}<small>{isMac ? t('Bring back open windows from any app.') : t('Bring back open windows. Win shortcuts keep working; Ctrl+Esc opens Start.')}</small></span><input type="checkbox" checked={native.winKey} disabled={busy || !native.available} onChange={event => void winKey(event.target.checked)} /></label>{!native.available && <p>{native.error || t('Available in the Windows and macOS desktop app.')}</p>}</section>
    <section><h3>{t('Game Mode')}</h3><label>{t('Game Mode')}<select disabled={busy} value={settings.gameMode || 'auto'} onChange={event => void change({ gameMode: event.target.value as Settings['gameMode'] })}><option value="auto">{t('Automatic: when a full-screen game runs')}</option><option value="on">{t('On')}</option><option value="off">{t('Off')}</option></select></label>
      <p>{t('Agents run at a lower priority, Mr. Mak does not bring its windows over the game, local read-aloud is unloaded, and questions reach your phone.')} {game && !game.detection && settings.gameMode !== 'on' ? t('Automatic detection works on Windows; here, choose On while you play.') : ''}</p>
      {game?.active && <p className="game-mode-state">🎮 {t('Active')}{game.app ? ` · ${game.app}` : ''} · {t('{count} processes slowed', { count: game.slowed })}</p>}
      <label>{t('Games to always detect')}<input disabled={busy} defaultValue={(settings.gameApps || []).join(', ')} placeholder="factorio, minecraft" onBlur={event => void change({ gameApps: event.target.value.split(',').map(item => item.trim()).filter(Boolean) })} /></label>
      <label>{t('Full-screen apps that are not games')}<input disabled={busy} defaultValue={(settings.gameIgnored || []).join(', ')} placeholder="obs64, discord" onBlur={event => void change({ gameIgnored: event.target.value.split(',').map(item => item.trim()).filter(Boolean) })} /></label>
      <p>{t('Process names, without .exe. Browsers and video players are already ignored.')}</p></section><section><h3>{t('Chats')}</h3><label>{t('Default agent')}<select disabled={busy} value={settings.defaultAgent} onChange={event => void change({ defaultAgent: event.target.value as Settings['defaultAgent'] })}><option value="codex">Codex</option><option value="claude">Claude</option><option value="antigravity">Antigravity</option><option value="opencode">OpenCode</option><option value="kimi">Kimi</option><option value="shell">{shellName}</option></select></label>
      <label>{t('Default reasoning effort')}<select disabled={busy} value={settings.defaultEffort || defaultEffort} onChange={event => void change({ defaultEffort: event.target.value as Effort })}>{efforts.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><p>{t('Applies to new Codex, Claude and Antigravity chats. Mr. Mak still chooses effort for the chats it opens.')}</p>
      <label>{t('Terminal text size')}<select disabled={busy} value={settings.terminalFontSize || 13} onChange={event => void change({ terminalFontSize: Number(event.target.value) })}>{Array.from({ length: 15 }, (_, i) => i + 10).map(size => <option key={size} value={size}>{size} px</option>)}</select></label>
      <label>{t('Terminal appearance')}<select disabled={busy} value={settings.terminalAppearance || 'original'} onChange={event => void change({ terminalAppearance: event.target.value as Settings['terminalAppearance'] })}><option value="original">{t('Original CLI colors')}</option><option value="focus">{t('Mr. Mak Focus · muted colors')}</option></select></label><p>Original preserves CLI colors, including added and removed lines. Focus uses muted colors. Your choice is saved for all chats and applies immediately without restarting them.</p>
      {isMac && <label className="setting-toggle"><span>{t('Use Option as Meta key')}<small>{t("Sends Meta shortcuts to the CLI. When off, Option types your keyboard layout's characters, such as @ or #.")}</small></span><input type="checkbox" checked={!!settings.terminalOptionMeta} disabled={busy} onChange={event => void change({ terminalOptionMeta: event.target.checked })} /></label>}
      <label className="setting-toggle"><span>{t('Bypass CLI permissions')}<small>{t('Default for new chats.')}</small></span><input type="checkbox" checked={settings.defaultBypass} disabled={busy} onChange={event => void change({ defaultBypass: event.target.checked })} /></label>
      <label className="setting-toggle"><span>{t('Bypass permissions for phone chats')}<small>{t('Off: chats started from your phone ask before acting, and you approve on the phone. Independent of the desktop default.')}</small></span><input type="checkbox" checked={!!settings.mobileBypass} disabled={busy} onChange={event => void change({ mobileBypass: event.target.checked })} /></label>
      <label className="setting-toggle"><span>{t('Show the question in phone notifications')}<small>{t('A waiting chat says what it asks, such as the command to approve. Your lock screen shows this text.')}</small></span><input type="checkbox" checked={!!settings.mobileNotificationDetails} disabled={busy} onChange={event => void change({ mobileNotificationDetails: event.target.checked })} /></label>
    </section><DictationSettings info={dictation.info} onChange={dictation.choose} /><section><h3>Mr. Mak</h3><label>{t('Voice')}<select disabled={busy} value={settings.voiceName || 'cedar'} onChange={event => void change({ voiceName: event.target.value })}><option value="cedar">Cedar</option><option value="marin">Marin</option></select></label><label>{t('Coordinator reasoning')}<select disabled={busy} value={settings.coordinatorEffort || 'medium'} onChange={event => void change({ coordinatorEffort: event.target.value as Settings['coordinatorEffort'] })}><option value="medium">{t('Medium')}</option><option value="high">{t('High')}</option></select></label><p>{t('Voice changes apply to your next conversation.')}</p></section>
      <section><h3>{t('Project')}</h3><p className="settings-repo">{repo}</p><p>{t('Skills, knowledge and processes belong to this repository.')}</p></section>
      {error && <p className="desk-error-inline" role="alert">{error}</p>}
    </div></div>
}
