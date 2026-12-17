import { useSyncExternalStore } from 'react'

// Wider than a phone or small tablet: the same breakpoint as index.css
// (max-width: 820px), where the rail moves to the bottom edge (D-132).
const query = typeof window !== 'undefined' ? window.matchMedia?.('(min-width: 821px)') : undefined

const subscribe = (fn: () => void) => {
  query?.addEventListener('change', fn)
  return () => query?.removeEventListener('change', fn)
}

/** Whether the window is wide enough for what phones leave out (the overview map, D-235). */
export function useWide(): boolean {
  return useSyncExternalStore(subscribe, () => query?.matches ?? true)
}
