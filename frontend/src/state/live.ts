// The map's live stream for the rolling window: every new row goes to the
// derivation worker and heartbeats and reconnects schedule the gap-filling
// sync (state/stream.ts); here, recent radio rows also become pings and
// lines of the open packet log.
import { useEffect, type RefObject } from 'react'
import { serverNow } from '../lib/serverClock'
import type { ObsRow } from '../api/types'
import { onTransmissions } from '../derive/client'
import { addTransmission, clearPings, painting, PING_MAX_AGE_MS, pingWanted, type Transmission } from '../map/pings'
import { useStore, type Filters } from './store'
import { useLiveLog } from './liveLog'
import { useRowStream } from './stream'

/** Transmission batches kept for the next frame while the page is not painted. */
const MAX_DEFERRED = 50

/**
 * A live row passes the view filters (the stream itself is unfiltered).
 * Mirrors the channel, broker and type part of the engine's filter_fn
 * (frontend/engine/src/views/filters.rs); keep the two in step.
 */
function passes(r: ObsRow, f: Filters): boolean {
  return (!f.channels.length || (r.c != null && f.channels.includes(r.c))) && (!f.brokers.length || f.brokers.includes(r.b)) && (!f.types.length || f.types.includes(r.y))
}

/**
 * The rows of a streamed batch to animate, by index; those passing the
 * filters also go to the open packet log.
 */
function livePings(rows: ObsRow[]): number[] {
  // Read here, not subscribed: a filter change needs no re-render.
  const f = useStore.getState().filters
  // By the server's clock, which a thawing tab's backlog of stale
  // heartbeats does not set back (D-176).
  const now = serverNow()
  useLiveLog.getState().addRows(rows.filter((r) => passes(r, f)))
  // Pings: radio traffic only (not a node's own map report), passing the
  // filters, recent, and only while someone is watching: the tab is
  // visible (D-034, D-048); whether it is being painted is decided when
  // the transmissions come back (D-113).
  return rows.flatMap((r, k) => (r.y !== 'mapreport' && passes(r, f) && pingWanted(r.t, now, document.hidden) ? [k] : []))
}

/** The stream ended (a fixed window, or the page went): nothing animates or logs on. */
function stopLive() {
  clearPings()
  useLiveLog.getState().clear()
}

/**
 * Subscribes while the window is rolling. positions: the drawn markers, for
 * placing pings. Returns whether the stream is up.
 */
export function useLiveStream(positions: RefObject<Map<string, [number, number]>>): boolean {
  // The worker attributes live rows to transmissions; the animation places them.
  // Animated at once while the page is being painted; otherwise on the next
  // frame, if that comes while the rows are still recent, each on its own
  // timeline: started when it arrived, so after a covered or frozen window
  // gets frames again its last seconds of traffic play out staggered as they
  // happened, mostly already fading, rather than all bursting at once (D-113).
  useEffect(() => {
    // One pending frame and a bounded buffer: a covered window that gets no
    // frames holds at most the last MAX_DEFERRED batches, none older than
    // PING_MAX_AGE_MS when they finally play.
    const deferred: { at: number; ts: Transmission[] }[] = []
    let pending = 0
    const flush = () => {
      pending = 0
      const now = Date.now(), perf = performance.now()
      for (const d of deferred.splice(0)) if (now - d.at < PING_MAX_AGE_MS) d.ts.forEach((t) => addTransmission(t, positions.current, perf - (now - d.at)))
    }
    const off = onTransmissions((ts) => {
      useLiveLog.getState().addTransmissions(ts) // the open packet log, at once
      // No pings while the animation is off: nothing would draw or expire them.
      if (!useStore.getState().toggles.animation) return
      if (painting()) return ts.forEach((t) => addTransmission(t, positions.current))
      deferred.push({ at: Date.now(), ts })
      if (deferred.length > MAX_DEFERRED) deferred.shift()
      if (!pending) pending = requestAnimationFrame(flush)
    })
    return () => {
      off()
      cancelAnimationFrame(pending)
    }
  }, [positions])

  return useRowStream(livePings, stopLive)
}
