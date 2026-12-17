// What the main map shows, for the overview map's outline of it (D-235).
import type * as maplibregl from 'maplibre-gl'
import { create } from 'zustand'

/** The corners of a map's view, clockwise from the top left. */
export type Outline = [number, number][]

export const useMainView = create<{ outline: Outline | null }>(() => ({ outline: null }))

/** A map's view by its corners: four points, as a turned map's view is not a box of latitudes and longitudes (D-200). */
export function mainViewOutline(map: maplibregl.Map): Outline {
  const { clientWidth: w, clientHeight: h } = map.getContainer()
  return ([[0, 0], [w, 0], [w, h], [0, h]] as [number, number][]).map((p) => map.unproject(p).toArray())
}
