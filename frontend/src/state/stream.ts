// The live stream (SSE) of a rolling window, without anything of the map:
// every new row goes to the derivation worker, and heartbeats and reconnects
// schedule the gap-filling sync. The map adds its pings and live log through
// the callbacks (state/live.ts); the status page (D-240) needs only the rows.
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { subscribeLive } from '../api/client'
import { noteServerTime } from '../lib/serverClock'
import type { ObsRow } from '../api/types'
import { sendLiveRows } from '../derive/client'
import { useLiveEpoch } from './data'
import { apiParams, defaultFilters, useStore } from './store'

const NO_PINGS = (): number[] => []
const NOTHING = () => {}

/**
 * Subscribes while the window is rolling. `pings`: called with each batch of
 * streamed rows, returns the indexes of those to animate (none by default);
 * `onStop`: called when the subscription ends. Both must be stable (module
 * functions): a new one starts the stream again. Returns whether the stream
 * is up.
 */
export function useRowStream(pings: (rows: ObsRow[]) => number[] = NO_PINGS, onStop: () => void = NOTHING): boolean {
  const win = useStore((s) => s.win)
  const limitsReady = useStore((s) => s.limitsReady)
  const bump = useLiveEpoch((s) => s.bump)
  const qc = useQueryClient()
  const [liveOK, setLiveOK] = useState(true)

  // Live updates for the rolling window only. The stream carries every new
  // row (unfiltered: the browser's copy needs them all).
  useEffect(() => {
    if (!win.live || !limitsReady) return
    const params = apiParams({ win, filters: defaultFilters })
    let lastRefresh = Date.now() // the views were just loaded
    let wasLive = true
    const unsub = subscribeLive(params, {
      onHeartbeat: (h) => {
        noteServerTime(h.now)
        // Every row arrives over the stream; this sync only fills gaps the
        // stream might have left (and slides an idle window), once a minute.
        if (Date.now() - lastRefresh > 60_000) {
          lastRefresh = Date.now()
          bump(h.window.end)
        }
      },
      onDelta: (events) => {
        const rows = events.flatMap((e) => (e.row ? [e.row] : []))
        sendLiveRows(rows, pings(rows))
      },
      onStatus: (ok, reason) => {
        setLiveOK(ok)
        // Back after an interruption, or the server dropped events for us
        // (too slow): fetch whatever the stream missed.
        if (ok && (!wasLive || reason === 'lagged')) {
          lastRefresh = Date.now()
          bump(`reconnect:${Date.now()}`)
        }
        wasLive = ok
      },
      // Sent after every maintenance run, whether or not it deleted anything.
      // No view changes: a rolling window (the only kind with a stream) is at
      // most 14 days and retention at least a month. Only the retention
      // figures shown are read again; every tab refetching everything at
      // once would only load the server.
      onRetention: () => void qc.invalidateQueries({ queryKey: ['retention'] }),
    })
    return () => {
      unsub()
      onStop()
    }
  }, [win, limitsReady, bump, qc, pings, onStop])

  return liveOK
}
