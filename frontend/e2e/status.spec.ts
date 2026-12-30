import { expect, test } from '@playwright/test'
import { mockObservations, nodeRows } from './mock'

// The status page (D-240): a list of nodes with one state each, on a page of
// its own that runs the map's engine without the map. The list is its link.

const H = 3_600_000
const ALFA = 0x35000001, BRAV = 0x35000002, GONE = 0x35000003, OSLO = 0x35000004, HAND = 0x35000005, GW = 0x35000009

/** Routers around Trondheim (one silent for 30 h), a handheld there, and a router in Oslo. */
// A node that is heard: online, or with a warning (in a mesh this small, one node soon has a large share of the airtime).
const UP = /^(Online|Warning)$/

const rows = () => [
  ...nodeRows(GW, 'GATE', { lat: 63.42, lon: 10.4 }),
  ...nodeRows(ALFA, 'ALFA', { lat: 63.43, lon: 10.39, role: 'ROUTER', gw: GW }),
  ...nodeRows(BRAV, 'BRAV', { lat: 63.44, lon: 10.45, role: 'ROUTER_LATE', gw: GW, t: Date.now() - 30 * H }),
  ...nodeRows(HAND, 'HAND', { lat: 63.41, lon: 10.41, role: 'CLIENT', gw: GW }),
  ...nodeRows(OSLO, 'OSLO', { lat: 59.91, lon: 10.75, role: 'ROUTER', gw: GW }),
]

test('a link lists nodes by id, each with its state, without loading the map', async ({ page }) => {
  await mockObservations(page, rows())
  const requests: string[] = []
  page.on('request', (r) => requests.push(new URL(r.url()).pathname))
  await page.goto(`/status?nodes=${ALFA.toString(16)},${BRAV.toString(16)},${GONE.toString(16)}&title=E2E+backbone`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('E2E backbone')
  await expect(page).toHaveTitle('E2E backbone · 868.no Map')
  const list = page.locator('.status-row')
  await expect(list).toHaveCount(3, { timeout: 30_000 })
  // In the link's order, not by state.
  await expect(list.locator('.status-badge')).toHaveText([UP, 'Offline', 'Offline'])
  await expect(list.nth(0)).toContainText('ALFA long')
  await expect(list.nth(0)).toContainText('ROUTER')
  await expect(list.nth(1)).toContainText(/last heard 1d ago .* usually broadcasts at least every 4 h/)
  await expect(list.nth(2)).toContainText(/not heard in the last \d+ days/)
  await expect(page.locator('.status-summary')).toContainText('3 nodes')
  // Each node heard has a bar of the period in cells of its own interval: BRAV's ends in an outage; a node never heard has none.
  const bar = (k: number) => list.nth(k).locator('.status-strip i')
  await expect(list.nth(0).locator('.status-heard-share')).toHaveText(/^Up 100 % · no outages · cells of 4 h$/)
  expect(await bar(0).count()).toBeGreaterThan(10)
  await expect(list.nth(1).locator('.status-heard-share')).toHaveText(/^Up 0 % · 1 outage, 1\.\d days? · cells of 4 h$|^Up 0 % · 1 outage, \d+ h · cells of 4 h$/)
  await expect(bar(1).last()).toHaveClass('span-1')
  await expect(bar(1).first()).toHaveClass('span-0') // before it was first heard: not known
  await expect(bar(2)).toHaveCount(0)
  await expect(list.nth(0).getByRole('link', { name: 'ALFA long' })).toHaveAttribute('href', /\/\?node=!35000001$/)
  // The page is the engine without the map: no map library, style or tile is asked for.
  expect(requests.filter((p) => /maplibre|deckgl|^\/tiles\/|^\/styles\//.test(p))).toEqual([])
  expect(requests.some((p) => /engine_bg.*\.wasm$/.test(p))).toBe(true)
})

test('a bar shows how far the loading has come until the list is there', async ({ page }) => {
  await mockObservations(page, rows())
  // The rows arrive late (registered last, so asked first; it hands on to the mock).
  await page.route('**/api/v1/observations**', async (route) => {
    await new Promise((r) => setTimeout(r, 300))
    await route.fallback()
  })
  await page.goto('/status?region=Trøndelag')
  await expect(page.getByRole('progressbar', { name: 'Loading' })).toBeVisible()
  await expect(page.locator('.status-loading')).toContainText(/the last \d+ days of traffic/)
  await expect(page.locator('.status-row')).toHaveCount(2, { timeout: 30_000 })
  await expect(page.getByRole('progressbar')).toHaveCount(0)
})

test("a region's link lists its routers, worst first", async ({ page }) => {
  await mockObservations(page, rows())
  await page.goto('/status?region=Trøndelag')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Routers in Trøndelag')
  const names = page.locator('.status-row .status-name a')
  // ROUTER and ROUTER_LATE placed in the region: not the handheld, the gateway or Oslo's router.
  await expect(names).toHaveText(['BRAV long', 'ALFA long'], { timeout: 30_000 })
  await expect(page.locator('.status-row .status-badge')).toHaveText(['Offline', UP])
  await expect(page.getByRole('button', { name: 'Edit list' })).toHaveCount(0)

  // Another region from the page's own buttons: the address follows.
  await page.getByRole('button', { name: 'Østlandet' }).click()
  await expect(names).toHaveText(['OSLO long'])
  await expect(page).toHaveURL(/\/status\?region=%C3%98stlandet$/)
})

test('a list is built on the page and kept in its address', async ({ page }) => {
  await mockObservations(page, rows())
  await page.goto('/status')
  await expect(page.getByRole('region', { name: 'Edit the list' })).toBeVisible()
  await page.getByPlaceholder('Name or id (!4e95f741)').fill('alfa')
  await page.getByRole('button', { name: /ALFA long/ }).click({ timeout: 30_000 })
  await expect(page.locator('.status-row')).toHaveCount(1)
  // An id in full is added whether or not the node is heard.
  await page.getByPlaceholder('Name or id (!4e95f741)').fill('!35000003')
  await page.getByRole('button', { name: 'Add !35000003' }).click()
  await expect(page.locator('.status-row .status-badge')).toHaveText([UP, 'Offline'])
  await expect(page).toHaveURL(/\/status\?nodes=35000001,35000003$/)
  await page.getByRole('button', { name: 'Move !35000003 up' }).click()
  await expect(page).toHaveURL(/\/status\?nodes=35000003,35000001$/)
  // The address is the list: opening it again shows the same.
  await page.reload()
  await expect(page.locator('.status-row .status-badge')).toHaveText(['Offline', UP], { timeout: 30_000 })
})

test('the map links to the status pages', async ({ page }) => {
  await mockObservations(page, rows())
  await page.goto('/?region=Trøndelag')
  await expect(page.getByRole('link', { name: 'Router status ↗' })).toHaveAttribute('href', /\/status\?region=Tr%C3%B8ndelag$/, { timeout: 30_000 })
})
