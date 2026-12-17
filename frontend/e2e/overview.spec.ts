import { expect, test, type Page } from '@playwright/test'
import { mockObservations, nodeRows } from './mock'

// D-235: the overview map is a second, smaller map of the same data at a
// zoom of its own. It moves only when the viewer moves it, outlines the main
// map's view, shares the selection, and is resizable; phones have none.
type HookLayer = { id: string; data: unknown[] }
type HookMap = {
  jumpTo: (o: object) => void; getZoom: () => number; getCenter: () => { lng: number; lat: number }; isMoving: () => boolean
  project: (p: [number, number]) => { x: number; y: number }; getCanvas: () => HTMLCanvasElement
}
type Hook = { layers: () => HookLayer[]; map: HookMap }
type Hooks = { __meshmap: Hook; __meshmapOverview?: Hook }

// Three nodes in Trondheim, apart at local zooms, and one in Oslo.
const TRD: [number, number] = [10.4, 63.43], OSLO: [number, number] = [10.75, 59.91]
const rows = [
  ...nodeRows(0x30000001, 'ALFA', { lat: 63.43, lon: 10.39 }),
  ...nodeRows(0x30000002, 'BRAV', { lat: 63.45, lon: 10.45, role: 'ROUTER' }),
  ...nodeRows(0x30000003, 'CHAR', { lat: 63.41, lon: 10.35 }),
  ...nodeRows(0x30000004, 'FARX', { lat: OSLO[1], lon: OSLO[0] }),
]

const view = (page: Page, which: keyof Hooks) =>
  page.evaluate((which) => {
    const m = (window as unknown as Hooks)[which]!.map
    const c = m.getCenter()
    return { lng: +c.lng.toFixed(4), lat: +c.lat.toFixed(4), zoom: +m.getZoom().toFixed(3) }
  }, which)

const settled = (page: Page, which: keyof Hooks) =>
  expect.poll(() => page.evaluate((which) => !(window as unknown as Hooks)[which]!.map.isMoving(), which)).toBe(true)

/** Where a place is on the page, on either map. */
const pointOf = (page: Page, which: keyof Hooks, at: [number, number]) =>
  page.evaluate(([which, at]) => {
    const m = (window as unknown as Hooks)[which]!.map
    const r = m.getCanvas().getBoundingClientRect()
    const p = m.project(at)
    return { x: r.left + p.x, y: r.top + p.y }
  }, [which, at] as const)

/** How many nodes a map draws, on their own or in a cluster. */
const drawn = (page: Page, which: keyof Hooks) =>
  page.evaluate((which) => {
    const ls = (window as unknown as Hooks)[which]!.layers()
    const clusters = (ls.find((l) => l.id === 'node-clusters')?.data ?? []) as { members: unknown[] }[]
    return { alone: ls.find((l) => l.id === 'nodes')?.data.length ?? 0, clustered: clusters.reduce((n, c) => n + c.members.length, 0) }
  }, which)

async function open(page: Page) {
  await mockObservations(page, rows)
  await page.goto('/')
  await page.waitForFunction(() => !!(window as unknown as Hooks).__meshmap)
  await expect(page.locator('.counters')).toContainText('4 positioned')
  await page.waitForTimeout(1500) // the main map's fit to the data
  await page.getByRole('button', { name: 'Layers', exact: true }).click()
  await page.getByLabel('Overview map').check()
  await page.waitForFunction(() => !!(window as unknown as Hooks).__meshmapOverview)
  await expect.poll(() => drawn(page, '__meshmapOverview').then((d) => d.alone + d.clustered)).toBe(4)
}

test('the overview shows the same nodes at its own zoom and never moves by itself', async ({ page }) => {
  await open(page)
  const frame = page.locator('.overview')
  await expect(frame).toBeVisible()
  await expect(frame.getByRole('region', { name: 'Overview map' })).toBeVisible()
  // It opens on the whole mesh: Trondheim and Oslo are both inside it.
  const box = (await frame.boundingBox())!
  for (const at of [TRD, OSLO]) {
    const p = await pointOf(page, '__meshmapOverview', at)
    expect(p.x).toBeGreaterThan(box.x)
    expect(p.x).toBeLessThan(box.x + box.width)
    expect(p.y).toBeGreaterThan(box.y)
    expect(p.y).toBeLessThan(box.y + box.height)
  }
  const start = await view(page, '__meshmapOverview')

  // The main map goes local: every Trondheim node on its own there, while the
  // overview keeps its view, its own clustering, and outlines the main view.
  await page.evaluate((c) => (window as unknown as Hooks).__meshmap.map.jumpTo({ center: c, zoom: 11 }), TRD)
  await expect.poll(() => drawn(page, '__meshmap')).toEqual({ alone: 4, clustered: 0 })
  await expect.poll(() => drawn(page, '__meshmapOverview')).toEqual({ alone: 1, clustered: 3 })
  expect(await view(page, '__meshmapOverview')).toEqual(start)
  const outline = await page.evaluate(() => (window as unknown as Hooks).__meshmapOverview!.layers().find((l) => l.id === 'main-view')?.data[0] as [number, number][])
  expect(outline).toHaveLength(4)
  const lons = outline.map((p) => p[0]), lats = outline.map((p) => p[1])
  expect(Math.min(...lons)).toBeLessThan(TRD[0])
  expect(Math.max(...lons)).toBeGreaterThan(TRD[0])
  expect(Math.min(...lats)).toBeLessThan(TRD[1])
  expect(Math.max(...lats)).toBeGreaterThan(TRD[1])
  expect(Math.min(...lats)).toBeGreaterThan(OSLO[1] + 2) // a local view: nowhere near Oslo
  expect(await page.evaluate(() => (window as unknown as Hooks).__meshmap.layers().some((l) => l.id === 'main-view'))).toBe(false)
  // Settings can hide the frame, and bring it back.
  const framed = () => page.evaluate(() => (window as unknown as Hooks).__meshmapOverview!.layers().some((l) => l.id === 'main-view'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Outline the main view on the overview map').uncheck()
  await expect.poll(framed).toBe(false)
  await page.getByLabel('Outline the main view on the overview map').check()
  await expect.poll(framed).toBe(true)

  // A node clicked on the overview is selected: the main map flies to it, the overview stays.
  const oslo = await pointOf(page, '__meshmapOverview', OSLO)
  await page.mouse.move(oslo.x, oslo.y)
  await expect(frame.getByRole('tooltip')).toContainText('FARX')
  await page.mouse.click(oslo.x, oslo.y)
  await expect(page.locator('#dock')).toContainText('FARX')
  await expect.poll(async () => Math.abs((await view(page, '__meshmap')).lat - OSLO[1]) < 0.05, { timeout: 10_000 }).toBe(true)
  await settled(page, '__meshmap')
  expect(await view(page, '__meshmapOverview')).toEqual(start)

  // Dragged, it moves, and the main map does not.
  const main = await view(page, '__meshmap')
  const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 + 30 }
  await page.mouse.move(mid.x, mid.y)
  await page.mouse.down()
  await page.mouse.move(mid.x + 40, mid.y + 25, { steps: 5 })
  await page.mouse.up()
  await settled(page, '__meshmapOverview')
  expect(await view(page, '__meshmapOverview')).not.toEqual(start)
  expect(await view(page, '__meshmap')).toEqual(main)
})

test('the overview is resizable, remembers its size and view, and closes', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Layers', exact: true }).click() // close the panel: it lies over a large overview's corner
  const frame = page.locator('.overview')
  const before = (await frame.boundingBox())!
  const handle = (await frame.getByRole('button', { name: 'Overview map size' }).boundingBox())!
  const from = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 120, from.y - 80, { steps: 5 })
  await page.mouse.up()
  // Anchored at the bottom left: it grows to the right and upwards.
  await expect.poll(async () => (await frame.boundingBox())!).toEqual({ x: before.x, y: before.y - 80, width: before.width + 120, height: before.height + 80 })
  // The map inside fills the new size.
  await expect.poll(() => page.evaluate(() => (window as unknown as Hooks).__meshmapOverview!.map.getCanvas().getBoundingClientRect().width)).toBeGreaterThan(before.width + 100)
  // Arrow keys on the handle resize it too; it never gets smaller than its minimum.
  await frame.getByRole('button', { name: 'Overview map size' }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(async () => (await frame.boundingBox())!.width).toBe(before.width + 100)


  // Dragged as far as it goes, it stops short of the header and the tool rail.
  const grip = (await frame.getByRole('button', { name: 'Overview map size' }).boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(1439, 1, { steps: 5 })
  await page.mouse.up()
  const full = (await frame.boundingBox())!, head = (await page.locator('#topbar').boundingBox())!, rail = (await page.locator('.rail').boundingBox())!
  expect(full.y).toBeGreaterThanOrEqual(head.y + head.height)
  expect(full.y).toBeLessThan(head.y + head.height + 20)
  expect(full.x + full.width).toBeLessThanOrEqual(rail.x)
  expect(full.x + full.width).toBeGreaterThan(rail.x - 20)
  // Its close button is clear of the main map's zoom buttons, which lie over that corner.
  await frame.getByRole('button', { name: 'Close overview map' }).click({ trial: true })
  await frame.getByRole('button', { name: 'Overview map size' }).dblclick() // back to the default size
  await expect.poll(async () => (await frame.boundingBox())!.width).toBe(before.width)
  await frame.getByRole('button', { name: 'Overview map size' }).press('ArrowRight')
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')

  await page.evaluate((c) => (window as unknown as Hooks).__meshmapOverview!.map.jumpTo({ center: c, zoom: 6.5 }), TRD)
  const moved = await view(page, '__meshmapOverview')
  await page.reload()
  await page.waitForFunction(() => !!(window as unknown as Hooks).__meshmapOverview)
  await expect.poll(async () => (await frame.boundingBox())!.width).toBe(before.width + 100)
  expect(await view(page, '__meshmapOverview')).toEqual(moved)

  // No room for it on a phone; back when the window is wide again.
  await page.setViewportSize({ width: 600, height: 900 })
  await expect(frame).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(frame).toBeVisible()

  await frame.getByRole('button', { name: 'Close overview map' }).click()
  await expect(frame).toHaveCount(0)
  await page.getByRole('button', { name: 'Layers', exact: true }).click()
  await expect(page.getByLabel('Overview map')).not.toBeChecked()
})
