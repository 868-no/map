import { describe, expect, it } from 'vitest'
// The engine's golden output (frontend/engine/tests/golden.rs): real views.
import golden from '../engine/tests/fixtures/mesh-12h/engine.json'
import type { HealthView, LinkHistory, NodeView, PacketLog, PacketRoute, ReachView, RegionsView, SnapshotView, StatusView, TrafficView, WatchView } from '../src/derive/views'

// derive/views.ts builds the views' types on derive/views.gen.ts, which
// ts-rs generates from the engine's Rust view structs (D-202). This file is
// type-checked (npm run typecheck): every view kind in the golden fixture must
// fit them, so a field serde writes otherwise than its generated type says
// (a ts attribute beside it missing or wrong) fails the build. JSON imports type strings as plain strings, so
// string unions are widened to string for the check; the meta block is the
// worker's own and absent from the engine's output.
// Index signatures allow undefined: JSON arrays of objects infer missing keys as `?: undefined`.
type Loose<T> = T extends string
  ? string
  : T extends readonly (infer U)[]
    ? Loose<U>[]
    : T extends object
      ? string extends keyof T
        ? { [k: string]: Loose<T[string & keyof T]> | undefined }
        : { [K in keyof T]: Loose<T[K]> }
      : T
type Body<T> = Loose<Omit<T, 'meta'>>

const snapshot: Body<SnapshotView> = golden.snapshot
const snapshot2: Body<SnapshotView> = golden.snapshot_position_nodeinfo
const traffic: Body<TrafficView> = golden.traffic
const nodes: Record<string, Body<NodeView>> = golden.nodes
const packetlogs: Record<string, Body<PacketLog>> = golden.packetlogs
const routes: Record<string, Body<PacketRoute>> = golden.routes
const health: Body<HealthView> = golden.health
const reach: Record<string, Body<ReachView>> = golden.reach
const links: Record<string, Body<LinkHistory>> = golden.links
const watch: Body<WatchView> = golden.watch
const regions: Body<RegionsView> = golden.regions
const status: Body<StatusView> = golden.status
const statusRegion: Body<StatusView> = golden.status_region

describe('engine view types', () => {
  it('the golden fixture covers every checked view', () => {
    expect(snapshot.nodes.length).toBeGreaterThan(0)
    expect(snapshot2.nodes.length).toBeGreaterThan(0)
    expect(traffic.buckets.length).toBeGreaterThan(0)
    expect(health.issues.length).toBeGreaterThan(0)
    expect(watch.nodes.length).toBeGreaterThan(0)
    expect(regions.regions.length).toBeGreaterThan(0)
    expect(status.nodes.length).toBeGreaterThan(0)
    expect(statusRegion.nodes.length).toBeGreaterThan(0)
    for (const m of [nodes, packetlogs, routes, reach, links]) expect(Object.keys(m).length).toBeGreaterThan(0)
  })
})
