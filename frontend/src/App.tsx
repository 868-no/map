import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import MapView from './map/MapView'
import Overview from './map/Overview'
import { useWide } from './lib/wide'
import { setPingPositions } from './map/pings'
import { LiveIndicator, PeriodPanel } from './timeline/Timeline'
import { usePwa } from './pwa'
import { EdgePanel } from './features/EdgePanel'
import { NodeList } from './features/NodeList'
import { NodePanel } from './features/node/NodePanel'
import { activeFilters, FilterPanel, LayersPanel, Legend } from './features/controls'
import { SettingsPanel } from './features/menu'
import { HealthPanel } from './features/health'
import { Dock, Rail, type PanelId } from './features/rail'
import { TrendsPanel } from './features/trends'
import { RegionsPanel } from './features/regions'
import { useCapabilities, useHealth, useRetention, useSnapshot, useWatched } from './state/data'
import { useWatch, useWatchAlerts } from './state/watch'
import { useKonami } from './state/beta'
import { useTerrainClasses } from './state/terrain'
import type { Counts } from './derive/views'
import { useLiveStream } from './state/live'
import { initDerive, setMaxNodes } from './derive/client'
import { toQuery, useStore } from './state/store'
import { applyTheme, applyUiScale, useTheme } from './theme'

export default function App() {
  const caps = useCapabilities()
  const retention = useRetention()
  const snap = useSnapshot()
  const health = useHealth()
  const serious = (health.data?.issues ?? []).filter((i) => i.severity !== 'notice').length
  const watched = useWatched(useWatch((s) => s.ids))
  const win = useStore((s) => s.win)
  const filters = useStore((s) => s.filters)
  const selection = useStore((s) => s.selection)
  const region = useStore((s) => s.region)
  const { online, servedOffline, canInstall, install, updateReady, update } = usePwa()
  const [notice, setNotice] = useState<string | null>(null)
  const [mapError, setMapError] = useState<string | null>(null) // why there is no map
  // Beta mode (D-215): the Konami code turns early features on or off.
  useKonami(useCallback((on: boolean) => setNotice(on ? 'Beta mode on: early features are shown. Enter the code again to turn it off.' : 'Beta mode off.'), []))
  const geo = useRef<Map<string, [number, number]>>(new Map())
  const theme = useTheme()
  useEffect(() => applyTheme(theme), [theme])
  const uiScale = useStore((s) => s.toggles.uiScale)
  // The overview map (D-235), where there is room for one.
  const overview = useStore((s) => s.toggles.overview)
  const wide = useWide()
  useEffect(() => applyUiScale(uiScale), [uiScale])
  const onPositions = useCallback((pos: Map<string, [number, number]>) => {
    geo.current = pos
    setPingPositions(pos) // pings follow the markers as estimates move
  }, [])
  const liveOK = useLiveStream(geo)
  useWatchAlerts(watched.data?.nodes, health.data?.issues, win.live)
  useTerrainClasses(snap.data) // line of sight of router links, for the engine's ranging (D-143)

  // The derivation worker applies the operator's geolocation settings.
  useEffect(() => {
    if (caps.data) initDerive(caps.data)
  }, [caps.data])
  // How many nodes the snapshot keeps, chosen in Settings (D-182).
  const maxNodes = useStore((s) => s.toggles.maxNodes)
  useEffect(() => setMaxNodes(maxNodes), [maxNodes])

  // The floating header's height, for the map controls and banners below it.
  const topbar = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = topbar.current
    if (!el) return
    const set = () => (el.closest('.app') as HTMLElement | null)?.style.setProperty('--head-h', `${el.offsetHeight}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(el)
    return () => ro.disconnect()
  }, [caps.data]) // the header exists once the app has loaded

  // State -> URL (shareable links). The URL seeds the store before the first
  // render (state/store.ts); entries are replaced, not pushed: back leaves the map.
  useEffect(() => {
    if (caps.data) useStore.getState().applyLimits(caps.data.default_window_hours, caps.data.max_window_hours)
  }, [caps.data])
  useEffect(() => {
    const q = toQuery({ win, filters, selection, region }).toString()
    const url = q ? `?${q}` : window.location.pathname
    if (url !== window.location.search) window.history.replaceState(null, '', url)
  }, [win, filters, selection, region])

  // One panel at a time, beside the tool rail; all start closed. Selecting a
  // node or link opens Details; if the selection opened it, clearing the
  // selection closes it again (D-066).
  // A link to a region's page opens the Regions panel on it (D-194).
  const [panel, setPanel] = useState<PanelId | null>(() => (useStore.getState().region ? 'regions' : null))
  // Leaving the Regions panel leaves its page: the URL stops naming it.
  // A Regions layer the panel showed goes with it (D-201).
  useEffect(() => {
    if (panel === 'regions') return
    const s = useStore.getState()
    if (s.region) s.setRegion(null)
    if (s.regionsPeek) s.setRegionsPeek(false)
  }, [panel])
  const autoOpened = useRef(false)
  useEffect(() => {
    if (selection) {
      setPanel((p) => {
        if (p !== 'details') autoOpened.current = p === null
        return 'details'
      })
    } else if (autoOpened.current) {
      autoOpened.current = false
      setPanel((p) => (p === 'details' ? null : p))
    }
  }, [selection])
  // Closing Details (its button, ×, Escape) keeps the selection on the map:
  // on a phone it is how to see the map again without losing what was picked.
  // Clicking empty map clears it; clicking it again, or Details, reopens it.
  const closePanel = () => {
    autoOpened.current = false
    setPanel(null)
  }
  const togglePanel = (p: PanelId) => {
    if (p === panel) return closePanel()
    autoOpened.current = false
    setPanel(p)
  }
  // Closing the Nodes panel clears its search (and the dimming it causes);
  // a node picked from it opens Details and keeps the search for going back.
  useEffect(() => {
    if (panel !== 'nodes' && panel !== 'details' && useStore.getState().search) useStore.getState().setSearch('')
  }, [panel])
  // Escape closes the panel, except while typing in a field.
  useEffect(() => {
    if (!panel) return
    const esc = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      // Escape in a text field (search, dates) is the field's own: it clears or leaves it, not the panel.
      const typing = t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && ['text', 'search', 'datetime-local', 'date', 'time', 'number'].includes(t.type))
      if (e.key === 'Escape' && !typing) closePanel()
    }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [panel])

  // Fixed windows that fall out of retention while open: notify and clamp.
  useEffect(() => {
    if (win.live || !win.start || !retention.data) return
    if (Date.parse(win.start) < Date.parse(retention.data.configured_cutoff)) {
      setNotice('The selected window now starts before the retention limit; it was moved to the oldest available time.')
      const dur = Date.parse(win.end!) - Date.parse(win.start)
      // An hour clear of the limit, so the next retention poll (every 5 minutes) does not move it again.
      const s = Math.ceil(Date.parse(retention.data.configured_cutoff) / 3_600_000) * 3_600_000 + 3_600_000
      useStore.getState().setFixed(new Date(s).toISOString(), new Date(s + dur).toISOString())
    }
  }, [retention.data, win])

  // A selected link is the node pair; either direction may be missing.
  const edges = snap.data?.edges
  const linkSel = useMemo(
    () => (selection?.kind === 'edge' && (edges ?? []).some((e) => !!e.mqtt === !!selection.mqtt && ((e.src === selection.src && e.dst === selection.dst) || (e.src === selection.dst && e.dst === selection.src))) ? selection : undefined),
    [selection, edges],
  )

  // A failed refetch keeps the capabilities already loaded; only a first load that fails ends here.
  if (!caps.data) return caps.error ? <div className="boot error">Backend unavailable: {String(caps.error)}</div> : <div className="boot">Loading…</div>

  const sel = selection
  const counts = snap.data?.counts
  const empty = snap.data && counts && counts.packets === 0 && (snap.data.nodes ?? []).length === 0

  return (
    <div className="app">
      <main className={`main${panel ? '' : ' panel-closed'}`}>
        {/* The header floats over the map as an island too (D-082). */}
        <header id="topbar" className="topbar" ref={topbar}>
          <div className="topbar-row">
            <h1 className="brand" aria-label="868.no Map">
              <span className="brand-num">868</span><span className="brand-tld">.no</span> <span className="brand-map">Map</span>
            </h1>
            <LiveIndicator caps={caps.data} retention={retention.data} snapshot={snap.data} liveOK={liveOK} onOpen={() => togglePanel('period')} />
            {snap.isFetching && <span className="spinner" aria-label="Updating" />}
          </div>
          <Counters counts={counts} />
        </header>
        <MapView caps={caps.data} snapshot={snap.data} onPositions={onPositions} onError={setMapError} />
        {overview && wide && <Overview caps={caps.data} snapshot={snap.data} />}
        <Dock open={panel} onClose={closePanel}>
          {panel === 'nodes' && <NodeList snapshot={snap.data} />}
          {panel === 'details' && (sel?.kind === 'node' ? <NodePanel id={sel.id} snapshot={snap.data} /> : linkSel ? <EdgePanel a={linkSel.src} b={linkSel.dst} mqtt={!!linkSel.mqtt} snapshot={snap.data} /> : <div className="panel muted">Select a node or link on the map, or find one under Nodes.</div>)}
          {panel === 'health' && <HealthPanel snapshot={snap.data} />}
          {panel === 'regions' && <RegionsPanel snapshot={snap.data} />}
          {panel === 'trends' && <TrendsPanel />}
          {panel === 'period' && <PeriodPanel caps={caps.data} retention={retention.data} snapshot={snap.data} />}
          {panel === 'filters' && <FilterPanel snapshot={snap.data} />}
          {panel === 'layers' && <LayersPanel />}
          {panel === 'legend' && <Legend snapshot={snap.data} />}
          {panel === 'settings' && <SettingsPanel canInstall={canInstall} install={install} />}
        </Dock>
        <Rail open={panel} onToggle={togglePanel} badges={{ filters: activeFilters(filters), health: serious }} />
        <div className="banners">
          {(!online || servedOffline) && (
            <div className="banner hist" role="status">
              {online ? 'Offline: the server is not answering; showing' : 'Offline: showing'} the data last received{snap.data ? ` (up to ${new Date(snap.data.meta.data_until).toLocaleString()})` : ''}. Live updates resume when {online ? 'it answers again' : 'the connection returns'}.
            </div>
          )}
          {updateReady && <button type="button" className="banner" onClick={update}>A new version of the map is ready. Click to reload.</button>}
          {mapError && <div className="banner error">Map unavailable: {mapError}.{mapError.startsWith('map style') ? ' Is the basemap built (scripts/basemap_import.sh)?' : ''}</div>}
          {snap.error && <div className="banner error">{String((snap.error as Error).message)}</div>}
          {!snap.data && snap.isLoading && <div className="banner">Loading window…</div>}
          {empty && <div className="banner">No observed data for this interval.</div>}
          {counts?.nodes_truncated && <div className="banner">Large network: showing the {maxNodes.toLocaleString('en')} most active nodes (Settings).</div>}
          {snap.data?.edges_truncated && <div className="banner">Showing the best-supported links only.</div>}
          {/* Always mounted, so screen readers announce a notice inserted into it. */}
          <div className="banner-live" role="status">
            {notice && <button type="button" className="banner" onClick={() => setNotice(null)}>{notice} (click to dismiss)</button>}
          </div>
        </div>
      </main>
    </div>
  )
}

// Header counters. Until the first snapshot arrives, each number is a
// placeholder bar about as wide as a typical value, so the header keeps
// roughly its final size instead of growing when the counts load.
const COUNTERS: ['packets' | 'receptions' | 'nodes' | 'referenced' | 'positioned' | 'estimated' | 'edges', string, number, string][] = [
  ['nodes', ' heard · ', 3, 'Nodes heard in the window: they sent something, or uplinked as a gateway'],
  ['referenced', ' only named · ', 3, 'Further nodes never heard themselves, only named in others\' NeighborInfo or traceroutes'],
  ['positioned', ' positioned · ', 3, 'Nodes with a position they reported in the window (of all nodes above)'],
  ['estimated', ' estimated · ', 2, 'Nodes without a reported position whose location is estimated from who hears them'],
  ['edges', ' links · ', 4, 'Radio links between node pairs (one per pair, as drawn), whatever the map\'s link filters show'],
  ['packets', ' packets / ', 4, 'Distinct packets in the window'],
  ['receptions', ' receptions', 5, 'Gateway receptions of those packets: one per gateway and copy'],
]
function Counters({ counts }: { counts?: Counts }) {
  return (
    <span className="counters" aria-busy={!counts}>
      {COUNTERS.map(([k, label, digits, title]) => (
        <span key={k} title={title}>
          {counts ? counts[k] : <span className="counter-ph" style={{ width: `${digits}ch` }} aria-hidden />}
          {label}
        </span>
      ))}
    </span>
  )
}
