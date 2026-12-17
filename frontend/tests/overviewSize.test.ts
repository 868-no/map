// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { clampSize } from '../src/map/overviewSize'

// D-235: the overview map is resizable, but never too small to use, and it
// leaves the main map most of the window.
describe('overview map size', () => {
  const room = { w: 1400, h: 900 }
  it('keeps a size within the limits as it is', () => {
    expect(clampSize({ w: 340, h: 260 }, room)).toEqual({ w: 340, h: 260 })
  })
  it('is never smaller than 200 × 150', () => {
    expect(clampSize({ w: 10, h: -40 }, room)).toEqual({ w: 200, h: 150 })
  })
  it('takes at most 60 % of the room each way', () => {
    expect(clampSize({ w: 5000, h: 5000 }, room)).toEqual({ w: 840, h: 540 })
  })
  it('keeps its smallest size in a window too small for the share', () => {
    expect(clampSize({ w: 400, h: 400 }, { w: 300, h: 200 })).toEqual({ w: 200, h: 150 })
  })
  it('rounds to whole pixels', () => {
    expect(clampSize({ w: 300.4, h: 199.6 }, room)).toEqual({ w: 300, h: 200 })
  })
})
