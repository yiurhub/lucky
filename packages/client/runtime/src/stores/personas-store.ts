import { useMemo } from 'react'
import type { Persona, ModelInfo } from '@lucky/contracts/types.js'
import { usePersonas } from './context'

export interface PersonasState {
  list: Persona[]
  current: Persona | null
  hasModel: boolean | null
  models: ModelInfo[]
  loading: boolean
}

export type PersonasAction =
  | { type: 'set-loading'; loading: boolean }
  | { type: 'set-list'; list: Persona[] }
  | { type: 'set-models'; models: ModelInfo[] }
  | { type: 'set-current'; persona: Persona; hasModel: boolean | null }
  | { type: 'set-has-model'; hasModel: boolean }

export function personasReducer(state: PersonasState, action: PersonasAction): PersonasState {
  switch (action.type) {
    case 'set-loading':
      return { ...state, loading: action.loading }
    case 'set-list':
      return { ...state, list: action.list }
    case 'set-models':
      return { ...state, models: action.models }
    case 'set-current':
      return { ...state, current: action.persona, hasModel: action.hasModel }
    case 'set-has-model':
      return { ...state, hasModel: action.hasModel }
    default:
      return state
  }
}

export const initialPersonas: PersonasState = {
  list: [],
  current: null,
  hasModel: null,
  models: [],
  // `loading` reads as "the first read has not settled", not "a read is in
  // flight" — starting at false made an unread store render as an empty
  // library. Consumers must run the non-silent boot load, whose `finally`
  // clears it; a silent recovery refetch deliberately leaves it alone.
  loading: true,
}

/** Action bundle for the personas store. */
export function usePersonasActions() {
  const personas = usePersonas()
  const dispatch = personas[1]
  return useMemo(
    () => ({
      setLoading: (l: boolean) => { dispatch({ type: 'set-loading', loading: l }) },
      setList: (l: Persona[]) => { dispatch({ type: 'set-list', list: l }) },
      setModels: (m: ModelInfo[]) => { dispatch({ type: 'set-models', models: m }) },
      setCurrent: (p: Persona, has: boolean | null) => { dispatch({ type: 'set-current', persona: p, hasModel: has }) },
    }),
    [dispatch],
  )
}
