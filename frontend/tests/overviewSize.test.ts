// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { clampSize } from '../src/map/overviewSize'

// D-235: the overview map is resizable, but never too small to use, and
// never larger than the room it is given (up to the header and the tool rail).
describe('overview map size', () => {
  const room = { w: 1400, h: 900 }
  it('keeps a size within the limits as it is', () => {
    expect(clampSize({ w: 340, h: 260 }, room)).toEqual({ w: 340, h: 260 })
  })
  it('is never smaller than 200 × 150', () => {
    expect(clampSize({ w: 10, h: -40 }, room)).toEqual({ w: 200, h: 150 })
  })
  it('takes all of the room, and no more', () => {
    expect(clampSize({ w: 5000, h: 5000 }, room)).toEqual({ w: 1400, h: 900 })
    expect(clampSize({ w: 5000, h: 5000 }, { w: Infinity, h: Infinity })).toEqual({ w: 5000, h: 5000 })
  })
  it('keeps its smallest size where there is less room than that', () => {
    expect(clampSize({ w: 400, h: 400 }, { w: 120, h: 90 })).toEqual({ w: 200, h: 150 })
  })
  it('rounds to whole pixels', () => {
    expect(clampSize({ w: 300.4, h: 199.6 }, room)).toEqual({ w: 300, h: 200 })
  })
})
