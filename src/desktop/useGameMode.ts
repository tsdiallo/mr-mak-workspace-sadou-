import { useEffect, useState } from 'react'
import { api, onServiceEvent } from './client'
import type { GameModeStatus } from './types'

export function useGameMode() {
  const [state, setState] = useState<GameModeStatus | null>(null)
  useEffect(() => {
    let alive = true
    void api<GameModeStatus>('/game-mode').then(value => { if (alive) setState(value) }).catch(() => {})
    const off = onServiceEvent(event => { if (event.type === 'game-mode' && event.gameMode) setState(event.gameMode) })
    return () => { alive = false; off() }
  }, [])
  return state
}
