// The overview map's size (D-235): dragged at its corner, kept per browser as a convenience.
export type Size = { w: number; h: number }
const SIZE_KEY = 'meshmap.overviewSize'
export const DEFAULT_SIZE: Size = { w: 340, h: 260 }
const MIN_SIZE: Size = { w: 200, h: 150 }
/** The most of the window, each way, the overview may take from the main map. */
const MAX_SHARE = 0.6
export const KEY_STEP = 20

export function savedSize(): Size | null {
  try {
    const v = JSON.parse(localStorage.getItem(SIZE_KEY) ?? 'null') as Partial<Size> | null
    return v && [v.w, v.h].every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0) ? { w: v.w!, h: v.h! } : null
  } catch {
    return null
  }
}

export function storeSize(s: Size | null) {
  try {
    if (s) localStorage.setItem(SIZE_KEY, JSON.stringify(s))
    else localStorage.removeItem(SIZE_KEY)
  } catch {
    /* storage unavailable: the size lasts for this visit */
  }
}

/** Within its limits: no smaller than is usable, and leaving the main map most of the window. */
export function clampSize(s: Size, within: Size): Size {
  const fit = (v: number, min: number, room: number) => Math.round(Math.min(Math.max(v, min), Math.max(min, room * MAX_SHARE)))
  return { w: fit(s.w, MIN_SIZE.w, within.w), h: fit(s.h, MIN_SIZE.h, within.h) }
}
