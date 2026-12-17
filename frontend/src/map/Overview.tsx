// The overview map (D-235): a second, smaller map in the bottom-left corner
// showing the same data, layers, filters and selection as the main map at a
// zoom of its own: the main map on a local area, this one on the region. It
// moves only when the viewer moves it, and outlines what the main map shows.
// Its size is dragged at its free corner (arrow keys too) and kept per browser.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Capabilities } from '../api/types'
import type { SnapshotView } from '../derive/views'
import { useStore } from '../state/store'
import MapView from './MapView'
import { clampSize, DEFAULT_SIZE, KEY_STEP, savedSize, storeSize, type Size } from './overviewSize'

export default function Overview({ caps, snapshot }: { caps: Capabilities; snapshot: SnapshotView | undefined }) {
  const frame = useRef<HTMLDivElement>(null)
  // The room it may grow into from its corner: up to the header and across
  // to the tool rail, a gap short of each, so it never covers either. (The
  // same limits as .overview's max-width and max-height in index.css.)
  const room = (): Size => {
    const f = frame.current?.getBoundingClientRect(), main = frame.current?.parentElement?.getBoundingClientRect()
    if (!f || !main) return { w: Infinity, h: Infinity }
    const gap = f.left - main.left
    const head = document.getElementById('topbar')?.getBoundingClientRect(), rail = document.querySelector('.rail')?.getBoundingClientRect()
    return { w: (rail?.left ?? main.right) - gap - f.left, h: f.bottom - (head?.bottom ?? main.top) - gap }
  }
  const [size, setSize] = useState<Size>(() => clampSize(savedSize() ?? DEFAULT_SIZE, { w: Infinity, h: Infinity }))
  // The size as the viewer set it: a smaller window only shows it smaller.
  const wanted = useRef(size)
  useEffect(() => {
    const onResize = () => setSize(clampSize(wanted.current, room()))
    onResize() // a saved size may be more than this window has room for
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // A drag applies each step, and stores the size once it ends (persist).
  const set = (s: Size | null, persist = true) => {
    const next = clampSize(s ?? DEFAULT_SIZE, room())
    wanted.current = next
    setSize(next)
    if (persist) storeSize(s && next)
  }

  const drag = useRef<{ x: number; y: number; size: Size } | null>(null)
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, size }
    document.body.classList.add('resizing-overview')
  }
  // Anchored at the bottom left: dragging right widens it, dragging up makes it taller.
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    if (d) set({ w: d.size.w + e.clientX - d.x, h: d.size.h + d.y - e.clientY }, false)
  }
  const onPointerUp = () => {
    if (drag.current) set(wanted.current)
    drag.current = null
    document.body.classList.remove('resizing-overview')
  }
  useEffect(() => () => document.body.classList.remove('resizing-overview'), [])
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const { w, h } = wanted.current
    if (e.key === 'ArrowRight') set({ w: w + KEY_STEP, h })
    else if (e.key === 'ArrowLeft') set({ w: w - KEY_STEP, h })
    else if (e.key === 'ArrowUp') set({ w, h: h + KEY_STEP })
    else if (e.key === 'ArrowDown') set({ w, h: h - KEY_STEP })
    else if (e.key === 'Home') set(null)
    else return
    e.preventDefault()
  }

  return (
    <div ref={frame} className="overview" style={{ width: size.w, height: size.h }}>
      <MapView caps={caps} snapshot={snapshot} overview />
      <button type="button" className="overview-resize" aria-label="Overview map size" title="Drag to resize the overview map (arrow keys too); double-click resets"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onDoubleClick={() => set(null)} onKeyDown={onKeyDown}>
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M3 1.5h7.5V9M6.5 1.5 10.5 5.5" />
        </svg>
      </button>
      {/* Beside the handle, not in the left corner: at full height the main map's zoom buttons lie over that one. */}
      <button type="button" className="overview-close" onClick={() => useStore.getState().setToggles({ overview: false })} aria-label="Close overview map" title="Close the overview map (Layers switches it back on)">×</button>
    </div>
  )
}
