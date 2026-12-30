// The status page (D-240): a list of nodes, each with one state, on a page
// of its own beside the map. It runs the map's engine (the same worker, rows
// and rules) and shows only its status view, so it needs no map library.
// The list is the page's link: node ids, or a region's name for its routers.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { NodeStats, StatusNode, StatusView } from '../derive/views'
import { initDerive, loadProgressNow, onLoadProgress, setMaxNodes } from '../derive/client'
import { useCapabilities, useRetention, useSnapshot, useStatus } from '../state/data'
import { nodeLink, REGION_NAMES, toQuery, defaultFilters, useStore } from '../state/store'
import { useRowStream } from '../state/stream'
import { useWatch } from '../state/watch'
import { usePwa } from '../pwa'
import { applyTheme, applyUiScale, useTheme } from '../theme'
import { formatShort, localizeTimes } from '../lib/time'
import { useFlash } from '../lib/useFlash'
import { matchesSearch, nodeName } from '../map/model'
import { describe, figures, nameOf, SPAN_MEANING, span, STATE_LABEL, STATE_MEANING, STATES, tally, uptimeLine, worstFirst } from './describe'
import { nodeIdOf, parseStatus, STATUS_MAX, statusArg, statusLink, statusQuery, TITLE_MAX, type StatusList } from './link'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export default function StatusApp() {
  const caps = useCapabilities()
  useRetention() // the server's clock and generation, as the map reads them
  const win = useStore((s) => s.win)
  const theme = useTheme()
  useEffect(() => applyTheme(theme), [theme])
  const uiScale = useStore((s) => s.toggles.uiScale)
  useEffect(() => applyUiScale(uiScale), [uiScale])
  // The engine with this browser's settings, as on the map: one rule set, one answer.
  useEffect(() => {
    if (!caps.data) return
    initDerive(caps.data)
    // The longest period the server serves is this page's default (14 days,
    // against the map's 3): a node silent for days is still listed, with
    // when it was last heard. A link's duration= still decides.
    useStore.getState().applyLimits(caps.data.max_window_hours, caps.data.max_window_hours)
  }, [caps.data])
  const maxNodes = useStore((s) => s.toggles.maxNodes)
  useEffect(() => setMaxNodes(maxNodes), [maxNodes])
  const liveOK = useRowStream()
  const { online, servedOffline, updateReady, update } = usePwa()

  // The list is the link: read once, and written back as it is edited
  // (replaced, not pushed: Back leaves the page, as on the map).
  const [list, setList] = useState<StatusList>(() => parseStatus(new URLSearchParams(window.location.search)))
  const limitsReady = useStore((s) => s.limitsReady)
  useEffect(() => {
    if (!limitsReady) return // the default period is not known yet: a link without one must stay without
    const q = statusQuery(list, toQuery({ win, filters: defaultFilters }))
    const url = `${window.location.pathname}${q ? `?${q}` : ''}`
    if (url !== window.location.pathname + window.location.search) window.history.replaceState(null, '', url)
  }, [list, win, limitsReady])

  const status = useStatus(statusArg(list))
  const empty = !list.region && list.nodes.length === 0
  const [editing, setEditing] = useState(empty)
  const heading = list.title || (list.region ? `Routers in ${list.region}` : 'Node status')
  useEffect(() => {
    document.title = `${heading} · 868.no Map`
  }, [heading])

  if (!caps.data) return caps.error ? <div className="boot error">Backend unavailable: {String(caps.error)}</div> : <div className="boot">Loading…</div>

  const period = win.live ? `the last ${span(win.durationH * 3_600_000)}` : 'the selected period'
  return (
    <div className="status-page">
      <header className="status-head">
        <a className="brand status-brand" href="/" title="Open the map">
          <span className="brand-num">868</span><span className="brand-tld">.no</span> <span className="brand-map">Map</span>
        </a>
        <nav className="status-regions" aria-label="Routers by region">
          {REGION_NAMES.map((r) => (
            <button key={r} type="button" aria-pressed={list.region === r} onClick={() => { setList({ nodes: [], region: r, title: '' }); setEditing(false) }} title={`The routers in ${r}`}>{r}</button>
          ))}
        </nav>
      </header>
      <main>
        <div className="status-title">
          <h1>{heading}</h1>
          {!empty && <CopyLink list={list} />}
          {!list.region && <button type="button" className="linkish" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Edit list'}</button>}
        </div>
        {(!online || servedOffline) && <p className="status-note warn" role="status">Offline: showing the data last received{status.data ? ` (up to ${formatShort(status.data.meta.data_until)})` : ''}.</p>}
        {updateReady && <p className="status-note"><button type="button" className="linkish" onClick={update}>A new version is ready. Click to reload.</button></p>}
        {empty && <p className="muted">A status page shows a list of nodes and whether each is online, from the same data and rules as the map. Pick a region above for its routers, or build a list of your own below. The list lives in the page's address: share the link, and whoever opens it sees the same nodes.</p>}
        {!empty && <StatusBody view={status.data} error={status.error} loading={status.isLoading} list={list} period={period} editing={editing} setList={setList} />}
        {editing && !list.region && <Editor list={list} setList={setList} />}
        {!empty && status.data && <Footer view={status.data} live={win.live && liveOK} period={period} region={!!list.region} />}
      </main>
    </div>
  )
}

/** Copies the page's link. */
function CopyLink({ list }: { list: StatusList }) {
  const [state, flash] = useFlash<'idle' | 'copied' | 'failed'>('idle')
  const share = async () => {
    const url = statusLink(list)
    try {
      await navigator.clipboard.writeText(url)
      flash('copied')
    } catch {
      flash('failed')
    }
  }
  return (
    <button type="button" className="linkish" onClick={() => void share()} title="Copy a link to this page: the list is in the link">
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy' : 'Copy link'}
    </button>
  )
}

function StatusBody({ view, error, loading, list, period, editing, setList }: { view: StatusView | undefined; error: Error | null; loading: boolean; list: StatusList; period: string; editing: boolean; setList: (l: StatusList) => void }) {
  // A region's routers worst first; a list of one's own in its own order.
  const nodes = useMemo(() => (view ? (list.region ? worstFirst(view.nodes) : view.nodes) : []), [view, list.region])
  if (error && !view) return <p className="status-note error" role="alert">{error.message}</p>
  if (!view) return <Loading period={period} waiting={!loading} />
  if (!view.loaded) return <p className="muted" role="status">Loading the region outlines…</p>
  const now = Date.parse(view.meta.window.end)
  const from = Date.parse(view.meta.window.start)
  const counts = tally(view.nodes)
  const what = list.region ? 'router' : 'node'
  const move = (id: string, by: number) => {
    const at = list.nodes.indexOf(id), to = at + by
    if (at < 0 || to < 0 || to >= list.nodes.length) return
    const next = [...list.nodes]
    next.splice(to, 0, ...next.splice(at, 1))
    setList({ ...list, nodes: next })
  }
  return (
    <>
      <p className="status-summary" role="status">
        {view.nodes.length === 0 ? `No ${what}s heard in ${list.region} in ${period}.` : (
          <>
            <span>{plural(view.nodes.length, what)}:</span>
            {counts.map(([s, n]) => <span key={s} className={`status-chip state-${s}`}>{n} {STATE_LABEL[s].toLowerCase()}</span>)}
          </>
        )}
      </p>
      <ul className="status-list">
        {nodes.map((n, k) => (
          <StatusRow key={n.id} n={n} from={from} now={now} period={period}>
            {editing && !list.region && (
              <span className="status-edit">
                <button type="button" onClick={() => move(n.id, -1)} disabled={k === 0} aria-label={`Move ${nameOf(n)} up`} title="Move up">↑</button>
                <button type="button" onClick={() => move(n.id, 1)} disabled={k === nodes.length - 1} aria-label={`Move ${nameOf(n)} down`} title="Move down">↓</button>
                <button type="button" onClick={() => setList({ ...list, nodes: list.nodes.filter((x) => x !== n.id) })} aria-label={`Remove ${nameOf(n)}`} title="Remove from the list">×</button>
              </span>
            )}
          </StatusRow>
        ))}
      </ul>
    </>
  )
}

const ISSUE_ICON = { problem: '⛔', warning: '⚠️', notice: 'ℹ️' } as const

function StatusRow({ n, from, now, period, children }: { n: StatusNode; from: number; now: number; period: string; children?: React.ReactNode }) {
  const name = nameOf(n)
  return (
    <li className={`status-row state-${n.state}`}>
      <span className="status-badge" title={STATE_MEANING[n.state]}>{STATE_LABEL[n.state]}</span>
      <div className="status-what">
        <div className="status-name">
          <a href={nodeLink(n.id)} title="Show it on the map">{name}</a>
          {n.long_name && n.short_name && <span className="status-short">{n.short_name}</span>}
          {name !== n.id && <span className="status-id">{n.id}</span>}
          {n.role && <span className="status-role">{n.role}</span>}
          {n.is_gateway && <span className="status-role" title="It uplinks what it hears to MQTT">gateway</span>}
          {n.region_from_links && <span className="status-role status-guess" title="It has reported no position and the map has no estimate for it: it is listed here because most of the placed nodes it has a radio link with are in this region">region from its links</span>}
        </div>
        <div className="status-facts">{describe(n, now, period).join(' · ')}</div>
        {n.stats && <Stats n={n} stats={n.stats} from={from} now={now} />}
        {n.issues.length > 0 && (
          <ul className="status-issues">
            {n.issues.map((i) => (
              <li key={i.kind + i.summary}>
                <details>
                  <summary><span aria-label={i.severity}>{ISSUE_ICON[i.severity]}</span> {localizeTimes(i.summary)}</summary>
                  <p>{localizeTimes(i.detail)}</p>
                </details>
              </li>
            ))}
          </ul>
        )}
      </div>
      {children}
    </li>
  )
}

/**
 * A node's figures: a strip of when it was heard through the period, oldest
 * first, and what is known of its uptime, relaying, links and airtime.
 */
function Stats({ n, stats, from, now }: { n: StatusNode; stats: NodeStats; from: number; now: number }) {
  // Cells are counted back from the period's end, so only the first can be shorter: it is drawn as much narrower.
  const count = stats.cells.length
  const firstMs = Math.min(stats.cell_ms, Math.max(0, now - from - (count - 1) * stats.cell_ms))
  const rule = `Each cell is ${span(stats.cell_ms)}. An outage is a silence of ${span(stats.outage_after_ms)} or more for this node: as long as the map waits before it calls the node offline. It is counted from its start.`
  return (
    <div className="status-stats">
      <div className="status-heard">
        <span className="status-strip" role="img" aria-label={uptimeLine(stats)}>
          {stats.cells.map((state, k) => {
            const to = now - (count - 1 - k) * stats.cell_ms
            const since = k === 0 ? to - firstMs : to - stats.cell_ms
            return <i key={k} className={`span-${state}`} style={k === 0 && firstMs < stats.cell_ms ? { flexGrow: firstMs / stats.cell_ms } : undefined} title={`${formatShort(new Date(since).toISOString())} to ${formatShort(new Date(to).toISOString())}: ${SPAN_MEANING[state as 0 | 1 | 2]}`} />
          })}
        </span>
        <span className="status-heard-share" title={rule}>{uptimeLine(stats)} · cells of {span(stats.cell_ms)}</span>
      </div>
      <dl className="status-figures">
        {figures(n).map((f) => (
          <div key={f.label} title={f.title}><dt>{f.label}</dt><dd>{f.value}</dd></div>
        ))}
      </dl>
    </div>
  )
}

/**
 * Shown until the first view arrives: a bar that fills as the period's rows
 * are downloaded (part by part: days and slices), then runs while the engine
 * works them out, which reports no fraction.
 */
function Loading({ period, waiting }: { period: string; waiting: boolean }) {
  const p = useSyncExternalStore(onLoadProgress, loadProgressNow)
  const share = p?.phase === 'download' && p.total > 0 ? p.done / p.total : null
  const text = waiting ? 'Waiting for the data…' : p?.phase === 'build' ? `Working out the states from ${period} of traffic…` : share !== null ? `Downloading ${period} of traffic: ${Math.round(100 * share)} %` : `Loading ${period} of traffic…`
  return (
    <div className="status-loading" role="status" aria-live="polite">
      <div className={`status-bar${share === null ? ' running' : ''}`} role="progressbar" aria-label="Loading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share === null ? undefined : Math.round(100 * share)}>
        <i style={share === null ? undefined : { width: `${100 * share}%` }} />
      </div>
      <p className="muted">{text}</p>
    </div>
  )
}

/** Building a list of one's own: a heading, and nodes found by name or id. */
function Editor({ list, setList }: { list: StatusList; setList: (l: StatusList) => void }) {
  const [q, setQ] = useState('')
  const watched = useWatch((s) => s.ids)
  // The window's nodes, for finding them by name: asked for only while editing (this is mounted only then).
  const snap = useSnapshot()
  const query = q.trim().toLowerCase()
  const full = list.nodes.length >= STATUS_MAX
  const found = useMemo(() => {
    if (query.length < 2) return []
    return (snap.data?.nodes ?? []).filter((n) => !list.nodes.includes(n.id) && matchesSearch(n, query)).slice(0, 8)
  }, [snap.data, query, list.nodes])
  // An id typed or pasted in full can be added whether or not it is heard now.
  const typed = nodeIdOf(q)
  const direct = typed && !list.nodes.includes(typed) && !found.some((n) => n.id === typed) ? typed : null
  const add = (ids: string[]) => {
    const next = [...list.nodes]
    for (const id of ids) if (!next.includes(id) && next.length < STATUS_MAX) next.push(id)
    setList({ ...list, nodes: next })
    setQ('')
  }
  const missing = watched.filter((id) => !list.nodes.includes(id))
  return (
    <section className="status-editor" aria-label="Edit the list">
      <label>
        Heading
        <input type="text" value={list.title} maxLength={TITLE_MAX} placeholder="Node status" onChange={(e) => setList({ ...list, title: e.target.value.replace(/\s+/g, ' ').trimStart().slice(0, TITLE_MAX) })} />
      </label>
      <label>
        Add a node
        <input type="search" value={q} disabled={full} placeholder="Name or id (!4e95f741)" onChange={(e) => setQ(e.target.value)} />
      </label>
      {full && <p className="muted small">A list holds at most {STATUS_MAX} nodes.</p>}
      {!full && (found.length > 0 || direct) && (
        <ul className="status-found">
          {direct && <li><button type="button" onClick={() => add([direct])}>Add {direct}</button></li>}
          {found.map((n) => (
            <li key={n.id}><button type="button" onClick={() => add([n.id])}>{nodeName(n, n.id)} <span className="status-id">{n.id}</span></button></li>
          ))}
        </ul>
      )}
      {!full && query.length >= 2 && found.length === 0 && !direct && <p className="muted small">{snap.data ? 'No node heard in the period matches. An id in full (8 hex digits) can be added anyway.' : 'Loading the nodes…'}</p>}
      {!full && missing.length > 0 && <p><button type="button" className="linkish" onClick={() => add(missing)}>Add the {plural(missing.length, 'node')} I watch on the map</button></p>}
      <p className="muted small">The list is kept in this page's address and nowhere else: copy the link to keep or share it.</p>
    </section>
  )
}

function Footer({ view, live, period, region }: { view: StatusView; live: boolean; period: string; region: boolean }) {
  return (
    <footer className="status-foot">
      <p className="muted small">
        Worked out in your browser from {period} of traffic, by the map's own rules; data up to {formatShort(view.meta.data_until)}{live ? ', updating live' : ''}.
        {' '}The bar under a node is the period, oldest first and the same length for every node, in cells of the node's own interval: the silence after which the map calls it offline (twice its usual NodeInfo and position interval, never less than 4 nor more than 24 hours), so a node with a short interval has more and narrower cells. A cell is filled while the node was heard often enough to count as online, a hollow red outline for an outage (a silence that long, counted from its start), faint where that is not known (nothing was received from anyone, or it is before the node was first heard in the period).
        {region && ' Routers are those reporting the role ROUTER or ROUTER_LATE whose position or estimate lies in the region, or, having neither, most of whose radio neighbours do (marked “region from its links”); one not heard at all in the period is not listed.'}
      </p>
      <dl className="status-key">
        {[...STATES].reverse().map((s) => (
          <div key={s} className={`state-${s}`}>
            <dt><span className="status-badge">{STATE_LABEL[s]}</span></dt>
            <dd>{STATE_MEANING[s]}</dd>
          </div>
        ))}
      </dl>
    </footer>
  )
}
