// The map survives what a phone does to it (D-238): the mesh is drawn while
// basemap tiles are still on their way, and a map that loses its WebGL
// context is built anew at the same view.
import { expect, test, type Page } from '@playwright/test'

type Hook = { map: { loaded: () => boolean; getZoom: () => number; getCenter: () => { lng: number; lat: number }; jumpTo: (o: object) => void; isMoving: () => boolean }; layers: () => { id: string; data: unknown[] }[] }
type Win = { __meshmap?: Hook; __lost?: unknown }

const nodes = (page: Page) => page.evaluate(() => (window as unknown as Win).__meshmap?.layers().find((l) => l.id === 'nodes')?.data.length ?? 0)

test('the mesh is drawn although basemap tiles never arrive', async ({ page }) => {
  // The archive's header and directories answer; no tile after them does.
  let asked = 0
  await page.route('**/tiles/**', (route) => (++asked > 3 ? undefined : route.continue()))
  await page.goto('/')
  await expect.poll(() => nodes(page), { timeout: 30_000 }).toBeGreaterThan(0)
  // A stack without a basemap asks for no tiles: there is nothing to wait for then.
  const stalled = await expect.poll(() => asked, { timeout: 10_000 }).toBeGreaterThan(3).then(() => true, () => false)
  test.skip(!stalled, 'no basemap in this stack')
  expect(await page.evaluate(() => (window as unknown as Win).__meshmap!.map.loaded()), 'tiles are still awaited').toBe(false)
})

for (const [name, canvas] of [['the map', '.maplibregl-canvas'], ['the pings', 'canvas:not(.maplibregl-canvas)']] as const) {
  test(`a lost WebGL context of ${name} rebuilds the map at its view`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto('/')
    await expect.poll(() => nodes(page), { timeout: 30_000 }).toBeGreaterThan(0)
    await page.evaluate(() => (window as unknown as Win).__meshmap!.map.jumpTo({ center: [10.4, 63.4], zoom: 8.5 }))
    await page.evaluate((sel) => {
      const w = window as unknown as Win
      w.__lost = w.__meshmap!.map
      // Lost and never given back, as a browser may leave it.
      document.querySelector<HTMLCanvasElement>(`.map ${sel}`)!.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext()
    }, canvas)
    await expect.poll(() => page.evaluate(() => {
      const w = window as unknown as Win
      return !!w.__meshmap && w.__meshmap.map !== w.__lost
    })).toBe(true)
    await expect.poll(() => nodes(page), { timeout: 30_000 }).toBeGreaterThan(0)
    const view = await page.evaluate(() => {
      const m = (window as unknown as Win).__meshmap!.map
      return { zoom: m.getZoom(), ...m.getCenter() }
    })
    expect(view.zoom).toBeCloseTo(8.5, 1)
    expect(view.lng).toBeCloseTo(10.4, 2)
    expect(view.lat).toBeCloseTo(63.4, 2)
    await expect(page.locator('.banner.error')).toHaveCount(0)
    expect(errors).toEqual([])
  })
}
