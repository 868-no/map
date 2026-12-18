// What the map gives up while it moves, to keep dragging smooth (D-237). It is drawn
// at half resolution, a quarter of the pixels: dragging is limited by how
// many pixels the GPU fills each frame (a quarter-size window drags smoothly
// on the same machine). MapView also leaves out the pings, node names and glyphs.
// Everything returns as soon as the map rests.
import type * as maplibregl from 'maplibre-gl'
import type { MapLibreOverlay } from '@deck.gl/maplibre'

/** The pixel ratio while moving, as a share of the device's own. */
const MOVING_SCALE = 0.5
/** Rest before the map counts as still: wheel zoom moves in bursts, and each change of resolution reallocates the canvas. */
const REST_MS = 200

/** The mesh layers left out while the map moves: node names with their leader lines, and the glyphs on the markers. */
export const PAUSED_LAYERS: ReadonlySet<string> = new Set(['node-labels', 'label-leaders', 'node-glyphs'])

/**
 * Calls on(true) when the map starts to move and on(false) once it has
 * rested for REST_MS. Returns the cleanup.
 */
export function whileMoving(map: maplibregl.Map, on: (moving: boolean) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let moving = false
  const onStart = () => {
    clearTimeout(timer)
    if (moving) return
    moving = true
    on(true)
  }
  const onEnd = () => {
    if (!moving) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      moving = false
      on(false)
    }, REST_MS)
  }
  map.on('movestart', onStart)
  map.on('moveend', onEnd)
  return () => {
    clearTimeout(timer)
    map.off('movestart', onStart)
    map.off('moveend', onEnd)
  }
}

/**
 * Halves the map's pixel ratio (low), or returns it to the device's own.
 * Returns the ratio now applied (null: the device's own), for canvases
 * beside the map's that should follow.
 */
export function setMovingResolution(map: maplibregl.Map, low: boolean): number | null {
  // Not map.setPixelRatio: its resize() stops the gesture under way and
  // fires move events of its own. This resizes the canvas and nothing else.
  const m = map as unknown as { _overridePixelRatio: number | null | undefined; _resizeInternal: () => void }
  const ratio = low ? devicePixelRatio * MOVING_SCALE : null
  m._overridePixelRatio = ratio
  m._resizeInternal()
  map.triggerRepaint()
  return ratio
}

/**
 * Tells an interleaved overlay the size the map's canvas has now. deck.gl
 * draws into the map's own drawing buffer but learns its size only when the
 * canvas changes size on the page, which a change of pixel ratio is not: left
 * alone, it would go on drawing for the old size, every marker out of place.
 */
export function syncDrawingBuffer(overlay: MapLibreOverlay, map: maplibregl.Map): void {
  const deck = (overlay as unknown as { _deck?: { device?: { canvasContext?: { setDrawingBufferSize: (w: number, h: number) => void } } } })._deck
  const { width, height } = map.getCanvas()
  deck?.device?.canvasContext?.setDrawingBufferSize(width, height)
}
