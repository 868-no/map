// The status page (D-240): its wording, and the page over a status view.
import { afterEach, beforeEach, describe as suite, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { StatusNode, StatusView } from '../src/derive/views'
import { describe, figures, span, tally, uptimeLine, worstFirst } from '../src/status/describe'

const H = 3_600_000
const NOW = Date.parse('2026-12-01T12:00:00Z')
const node = (over: Partial<StatusNode>): StatusNode => ({
  id: '!0000000a', status: 'observed', state: 'ok', online: true, offline_after_ms: 6 * H, issues: [], quiet: false, quiet_ms: 0,
  last_seen: '2026-12-01T11:55:00Z', packets: 5, gateways: 2, is_gateway: false, ...over,
})

suite('status wording', () => {
  it('says when a node was heard, its battery and its gateways', () => {
    expect(describe(node({ battery: 87 }), NOW, 'the last 72 h')).toEqual(['heard 5m ago', 'battery 87 %', '2 gateways'])
    expect(describe(node({ battery: 101, gateways: 1 }), NOW, 'the last 72 h')).toEqual(['heard 5m ago', 'external power', '1 gateway'])
  })

  it('says when an offline node was last heard and what offline means for it', () => {
    const got = describe(node({ state: 'offline', online: false, last_seen: '2026-11-30T12:00:00Z' }), NOW, 'the last 72 h')
    expect(got[0]).toMatch(/^last heard 1d ago \(Nov 30 \d\d:00\)$/)
    expect(got[1]).toBe('usually broadcasts at least every 6 h')
  })

  it('says so when a node was not heard at all', () => {
    expect(describe(node({ state: 'offline', online: false, status: 'absent', last_seen: undefined }), NOW, 'the last 72 h')).toEqual(['not heard in the last 72 h'])
    expect(describe(node({ state: 'offline', online: false, status: 'referenced', last_seen: undefined }), NOW, 'the last 72 h')).toEqual(['not heard itself in the last 72 h: only named by other nodes'])
  })

  it('counts states worst first and orders a list that way, then by name', () => {
    const nodes = [node({ id: '!00000001', long_name: 'Bravo' }), node({ id: '!00000002', state: 'offline', long_name: 'Zulu' }), node({ id: '!00000003', long_name: 'Alfa' }), node({ id: '!00000004', state: 'warning' })]
    expect(tally(nodes)).toEqual([['offline', 1], ['warning', 1], ['ok', 2]])
    expect(worstFirst(nodes).map((n) => n.id)).toEqual(['!00000002', '!00000004', '!00000003', '!00000001'])
  })

  it('lists the figures known of a node, and how much of the period it was heard in', () => {
    const stats = { cells: [0, 0, 2, 2, 1, 2], cell_ms: 3 * H, outage_after_ms: 3 * H, outages: 1, longest_outage_ms: 3 * H, availability: 0.75, receptions: 1217, links: 46, uptime_s: 23 * 86_400, ch_util: 4.83, air_util: 0.676, airtime: 0.0063 }
    expect(uptimeLine(stats)).toBe('Up 75 % · 1 outage, 3 h')
    expect(uptimeLine({ ...stats, outages: 3, longest_outage_ms: 16 * H, availability: 0.997 })).toBe('Up 99.7 % · 3 outages, the longest 16 h')
    expect(uptimeLine({ ...stats, outages: 0, longest_outage_ms: undefined, availability: 1 })).toBe('Up 100 % · no outages')
    const relaying = { expected: 4000, seen: 3000, witnesses: 9, received_as_gateway: 3900 }
    expect(figures(node({ stats: { ...stats, relaying } })).map((f) => `${f.label} ${f.value}`)).toEqual(['Uptime 23 days', 'Relayed 3,000 (75 %)', 'Links 46', 'Receptions 1,217', 'Channel use 4.8 %', 'Airtime 0.6 %'])
    // What it should have relayed is mostly inferred: the count, without a share. No telemetry: no uptime or channel use.
    const bare = { cells: [2], cell_ms: 3 * H, outage_after_ms: 3 * H, outages: 0, availability: 1, receptions: 2, links: 0, relaying: { ...relaying, received_as_gateway: 0 } }
    expect(figures(node({ stats: bare })).map((f) => `${f.label} ${f.value}`)).toEqual(['Relayed 3,000', 'Links 0', 'Receptions 2'])
    expect(figures(node({}))).toEqual([])
  })

  it('writes spans in minutes, hours and days', () => {
    expect([span(20_000), span(90 * 60_000), span(6 * H), span(6 * H + 2962), span(72 * H)]).toEqual(['1 min', '1.5 h', '6 h', '6 h', '3 days'])
  })
})

// The page itself, over a view the engine would have built.
const asked: string[] = []
let view: StatusView | undefined
// One object each, as a query keeps its data between renders.
const caps = { data: { default_window_hours: 72, max_window_hours: 336, geolocation: {}, live_quantum_seconds: 10, features: {} } }
const snapshot = { data: { nodes: [{ id: '!000000aa', status: 'observed', identity: { long_name: 'Gråkallen', short_name: 'GRK' } }] } }
vi.mock('../src/state/data', () => ({
  useCapabilities: () => caps,
  useRetention: () => ({}),
  useSnapshot: () => snapshot,
  useStatus: (list: string) => {
    asked.push(list)
    return { data: list ? view : undefined, error: null, isLoading: !!list && !view }
  },
  useWindowParams: () => ({ params: new URLSearchParams(), identity: '', epoch: '' }),
}))
vi.mock('../src/state/stream', () => ({ useRowStream: () => true }))
let progress: unknown = null
vi.mock('../src/derive/client', () => ({ initDerive: () => {}, setMaxNodes: () => {}, loadProgressNow: () => progress, onLoadProgress: () => () => {} }))

const { default: StatusApp } = await import('../src/status/StatusApp')

function open(query: string) {
  window.history.replaceState(null, '', `/status${query}`)
  return render(<QueryClientProvider client={new QueryClient()}><StatusApp /></QueryClientProvider>)
}
const meta = { window: { start: '2026-11-28T12:00:00Z', end: '2026-12-01T12:00:00Z', rolling: true }, data_until: '2026-12-01T12:00:00Z' }

suite('the status page', () => {
  beforeEach(() => {
    asked.length = 0
    view = {
      meta, loaded: true,
      nodes: [
        node({ id: '!0000000a', long_name: 'Bringebærpai', role: 'ROUTER' }),
        node({ id: '!0000000b', long_name: 'Oftenåsen', state: 'offline', online: false, last_seen: '2026-11-30T12:00:00Z', issues: [{ node: '!0000000b', kind: 'silent', severity: 'warning', summary: 'Router silent since {{t:1796040000000}}', detail: 'Gateways stopped hearing it.' }] }),
      ],
    }
  })
  afterEach(cleanup)

  it('covers the longest period the server serves, and shows how far the loading has come', () => {
    view = undefined
    progress = { phase: 'download', done: 6, total: 15 }
    const first = open('?region=Trøndelag')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40')
    expect(screen.getByRole('status').textContent).toBe('Downloading the last 14 days of traffic: 40 %')
    // The default period is not written into the link.
    expect(window.location.search).toBe('?region=Tr%C3%B8ndelag')
    first.unmount()
    progress = { phase: 'build' }
    open('?region=Trøndelag')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Working out the states from the last 14 days of traffic…')
    progress = null
  })

  it('shows the nodes its link lists, in that order, each with its state', () => {
    open('?nodes=0000000a,0000000b&title=Trondheim+backbone')
    expect(asked.at(-1)).toBe('!0000000a,!0000000b')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Trondheim backbone')
    expect(document.title).toBe('Trondheim backbone · 868.no Map')
    const rows = [...document.querySelectorAll('.status-row')]
    expect(rows.map((r) => r.querySelector('.status-badge')!.textContent)).toEqual(['Online', 'Offline'])
    expect(rows[0].querySelector('a')!.getAttribute('href')).toMatch(/\/\?node=!0000000a$/)
    expect(rows[1].textContent).toContain('Router silent since')
    expect(rows[1].textContent).not.toContain('{{t:')
    expect(document.querySelector('.status-summary')!.textContent).toBe('2 nodes:1 offline1 online')
  })

  it("shows a region's routers worst first", () => {
    view = { ...view!, region: 'Trøndelag' }
    open('?region=Tr%C3%B8ndelag')
    expect(asked.at(-1)).toBe('region:Trøndelag')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Routers in Trøndelag')
    expect([...document.querySelectorAll('.status-row .status-name a')].map((a) => a.textContent)).toEqual(['Oftenåsen', 'Bringebærpai'])
    expect(screen.queryByText('Edit list')).toBeNull()
  })

  it('writes an edited list back to the address', () => {
    open('?nodes=0000000a,0000000b')
    fireEvent.click(screen.getByText('Edit list'))
    fireEvent.click(screen.getByLabelText('Move Oftenåsen up'))
    expect(window.location.search).toBe('?nodes=0000000b,0000000a')
    fireEvent.click(screen.getByLabelText('Remove Bringebærpai'))
    expect(window.location.search).toBe('?nodes=0000000b')
    fireEvent.change(screen.getByPlaceholderText('Name or id (!4e95f741)'), { target: { value: 'gråk' } })
    fireEvent.click(screen.getByText('Gråkallen'))
    expect(window.location.search).toBe('?nodes=0000000b,000000aa')
    fireEvent.change(screen.getByPlaceholderText('Node status'), { target: { value: 'Mine' } })
    expect(window.location.search).toBe('?nodes=0000000b,000000aa&title=Mine')
  })

  it('starts with the editor when its link lists nothing, and asks the engine for nothing', () => {
    open('')
    expect(asked.at(-1)).toBe('')
    expect(screen.getByLabelText('Edit the list')).toBeTruthy()
    fireEvent.click(screen.getByText('Østlandet'))
    expect(decodeURIComponent(window.location.search)).toBe('?region=Østlandet')
  })
})
