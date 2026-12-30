// The status page's wording (D-240): each node's state as a word and a
// sentence, from the engine's status view. Kept apart from the page so the
// sentences are tested without rendering it.
import type { NodeStats, StatusNode } from '../derive/views'
import { formatShort, relativeAge } from '../lib/time'

export type State = StatusNode['state']

/** States worst first: the order a region's list is shown in, and the summary's. */
export const STATES: readonly State[] = ['offline', 'problem', 'warning', 'ok']

export const STATE_LABEL: Record<State, string> = { offline: 'Offline', problem: 'Problem', warning: 'Warning', ok: 'Online' }

/** What each state means, for the page's key. */
export const STATE_MEANING: Record<State, string> = {
  ok: 'heard recently, and nothing known to be wrong',
  warning: 'online, with a warning from the health rules',
  problem: 'online, with a problem from the health rules',
  offline: 'not heard within twice its usual NodeInfo and position interval (never less than 4 nor more than 24 hours), or not heard in the period at all',
}

/** A span in minutes, hours or days. */
export function span(ms: number): string {
  const h = ms / 3_600_000
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`
  if (h < 48) return `${h < 10 ? Number(h.toFixed(1)) : Math.round(h)} h` // 6.0008 h reads "6 h"
  return `${Math.round(h / 24)} days`
}

/** The name a node goes by: its long name, else its short one, else its id. */
export const nameOf = (n: Pick<StatusNode, 'id' | 'long_name' | 'short_name'>): string => n.long_name || n.short_name || n.id

/**
 * What is known of a node, as the parts of one line. `now`: the end of the
 * period the view was built for, which ages count from; `period`: that
 * period in words ("the last 72 h").
 */
export function describe(n: StatusNode, now: number, period: string): string[] {
  const parts: string[] = []
  if (n.status === 'absent') return [`not heard in ${period}`]
  if (n.status === 'referenced' || !n.last_seen) return [`not heard itself in ${period}: only named by other nodes`]
  if (n.state === 'offline') {
    parts.push(`last heard ${relativeAge(n.last_seen, now)} (${formatShort(n.last_seen)})`)
    // One interval throughout: the silence after which the map calls it offline, which its bar's cells have too.
    if (n.offline_after_ms !== undefined) parts.push(`usually broadcasts at least every ${span(n.offline_after_ms)}`)
  } else {
    parts.push(`heard ${relativeAge(n.last_seen, now)}`)
  }
  if (n.battery !== undefined) parts.push(n.battery > 100 ? 'external power' : `battery ${Math.round(n.battery)} %`)
  // As the watchlist counts them: the gateways that got its packets, itself included when it uplinks its own.
  parts.push(`${n.gateways} gateway${n.gateways === 1 ? '' : 's'}`)
  return parts
}

/** One figure about a node: what it is, its value, and what that counts (a tooltip). */
export type Figure = { label: string; value: string; title: string }

/** Below this many packets a router should have relayed, its relayed share says little (as the node panel, D-078). */
const MIN_EXPECTED = 10
const pct = (share: number): string => `${share > 0 && share < 0.0095 ? (100 * share).toFixed(1) : Math.round(100 * share)} %`
const count = (n: number): string => n.toLocaleString('en-US')

/** What each kind of stretch in a node's timeline says, by its state (Span.state). */
export const SPAN_MEANING = ['not known: nothing was received from anyone, or it is before the node was first heard in the period', 'not heard: an outage', 'heard often enough to count as online'] as const

/** A share of time up: never "100 %" for a node that had an outage. */
const upShare = (a: number): string => (a >= 1 ? '100 %' : a >= 0.99 ? `${Math.min(99.9, 100 * a).toFixed(1)} %` : `${Math.round(100 * a)} %`)

/** A node's timeline in words: how much of the known time it was up, and its outages. */
export function uptimeLine(stats: NodeStats): string {
  const up = stats.availability !== undefined ? `Up ${upShare(stats.availability)}` : 'Not known'
  if (!stats.outages) return `${up} · no outages`
  return `${up} · ${stats.outages} outage${stats.outages === 1 ? '' : 's'}${stats.longest_outage_ms !== undefined ? `, ${stats.outages === 1 ? '' : 'the longest '}${span(stats.longest_outage_ms)}` : ''}`
}

/**
 * The figures of a node heard in the period, beside its state. Only what is
 * known is listed: a node that sent no telemetry has no uptime here.
 */
export function figures(n: StatusNode): Figure[] {
  const s = n.stats
  if (!s) return []
  const out: Figure[] = []
  if (s.uptime_s !== undefined) out.push({ label: 'Uptime', value: span(s.uptime_s * 1000), title: 'Time since it last started, by its newest device telemetry' })
  const r = s.relaying
  if (r) {
    // The share only where most of what it should have relayed is known to have reached it (it uplinked them itself): otherwise the count alone.
    const share = r.expected >= MIN_EXPECTED && r.received_as_gateway * 10 >= r.expected
    out.push({
      label: 'Relayed',
      value: share ? `${count(r.seen)} (${pct(r.seen / r.expected)})` : count(r.seen),
      title: `Packets it was seen rebroadcasting, of ${count(r.expected)} it probably received where one of the ${r.witnesses} gateway${r.witnesses === 1 ? '' : 's'} hearing it directly could have seen that. A lower bound: a gateway uplinks only the first copy it hears.`,
    })
  }
  out.push({ label: 'Links', value: count(s.links), title: 'Nodes it has a measured radio link with, in either direction' })
  out.push({ label: 'Receptions', value: count(s.receptions), title: 'Times other gateways received its own packets in the period' })
  if (s.ch_util !== undefined) out.push({ label: 'Channel use', value: `${s.ch_util.toFixed(1)} %`, title: `Channel utilisation it measured${s.air_util !== undefined ? `; its own transmissions: ${s.air_util.toFixed(1)} % of the last hour` : ''}, by its newest device telemetry` })
  if (s.airtime !== undefined) out.push({ label: 'Airtime', value: pct(s.airtime), title: "Its share of the mesh's estimated airtime in the period: its packets with every rebroadcast of them seen" })
  return out
}

/** How many nodes are in each state, worst first, states with none left out. */
export function tally(nodes: readonly StatusNode[]): [State, number][] {
  return STATES.map((s): [State, number] => [s, nodes.filter((n) => n.state === s).length]).filter(([, n]) => n > 0)
}

/** A region's list as shown: worst first, then by name. */
export function worstFirst(nodes: readonly StatusNode[]): StatusNode[] {
  return [...nodes].sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || nameOf(a).localeCompare(nameOf(b)))
}
