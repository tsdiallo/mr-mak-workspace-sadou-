import { useSyncExternalStore } from 'react'
import { fr } from './i18n-fr'

// Interface language. The English text is the key: t('Open chat') returns the
// French text when French is active and a translation exists, otherwise the
// English text itself, so an untranslated string never breaks a screen.
export type Language = 'en' | 'fr'
export type LanguageSetting = 'auto' | Language

const system = (): Language => typeof navigator !== 'undefined' && /^fr\b/i.test(navigator.language || '') ? 'fr' : 'en'
let current: Language = system()
const listeners = new Set<() => void>()

export function setLanguage(setting: LanguageSetting | null | undefined) {
  const next = setting === 'fr' || setting === 'en' ? setting : system()
  if (next === current) return
  current = next
  if (typeof document !== 'undefined') document.documentElement.lang = next
  listeners.forEach(listener => listener())
}
export const language = () => current
export function useLanguage() { return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => current) }

export function t(text: string, values?: Record<string, string | number>) {
  let out = current === 'fr' ? fr[text] ?? text : text
  if (values) for (const [name, value] of Object.entries(values)) out = out.split(`{${name}}`).join(String(value))
  return out
}
// "1 chat" / "3 chats": pass both English forms; French uses its own.
export function plural(count: number, one: string, many: string) { return t(count === 1 ? one : many, { count }) }
