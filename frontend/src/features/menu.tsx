// The Settings panel (tool rail, D-066): display settings, installing the
// app, and what the site is: source code, API docs, license and privacy policy.
import { useState } from 'react'
import { DEFAULT_MAX_NODES, MAX_NODES_RANGE, UI_SCALES, useStore } from '../state/store'
import type { ThemeChoice } from '../theme'
import { API_DOCS_URL, LICENSE_HREF, PRIVACY_URL, REVISION_HREF, SOURCE_HREF, SOURCE_REVISION } from '../links'
import { resetEverything } from '../reset'
import { STATUS_PATH } from '../status/link'
import { useWide } from '../lib/wide'

const THEMES: [ThemeChoice, string][] = [['system', 'Auto'], ['light', 'Light'], ['dark', 'Dark']]

/**
 * How many nodes the map keeps, the most active first (D-182). Applied when
 * the field is left or Enter pressed: every change rebuilds every view.
 */
function MaxNodes() {
  const value = useStore((s) => s.toggles.maxNodes)
  const setT = useStore((s) => s.setToggles)
  const [draft, setDraft] = useState(String(value))
  // A change from elsewhere (Reset) replaces the draft during render, not in an effect after it.
  const [shown, setShown] = useState(value)
  if (value !== shown) {
    setShown(value)
    setDraft(String(value))
  }
  const commit = () => {
    const n = Math.round(Number(draft))
    if (!Number.isFinite(n) || draft.trim() === '') return setDraft(String(value))
    const v = Math.min(Math.max(n, MAX_NODES_RANGE[0]), MAX_NODES_RANGE[1])
    setDraft(String(v))
    if (v !== value) setT({ maxNodes: v })
  }
  return (
    <>
      <h3 id="settings-max-nodes">Nodes on the map</h3>
      <p className="muted small">
        At most this many nodes are shown, the most active first ({DEFAULT_MAX_NODES.toLocaleString('en')} by default). More costs memory and makes every
        update slower; links, estimates and counts always use every node.
      </p>
      <input
        type="number" aria-labelledby="settings-max-nodes" min={MAX_NODES_RANGE[0]} max={MAX_NODES_RANGE[1]} step={500}
        value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
      />
      {value !== DEFAULT_MAX_NODES && (
        <>
          {' '}
          <button className="linkish" onClick={() => setT({ maxNodes: DEFAULT_MAX_NODES })}>Reset to {DEFAULT_MAX_NODES.toLocaleString('en')}</button>
        </>
      )}
    </>
  )
}

/**
 * The size of the header, rail, panels and banners (not the map), kept with
 * the theme in this browser: a choice of fixed steps, 100 % by default.
 */
function UiScale() {
  const scale = useStore((s) => s.toggles.uiScale)
  const setT = useStore((s) => s.setToggles)
  return (
    <>
      <h3 id="settings-ui-scale">Interface size</h3>
      <div className="segmented" role="radiogroup" aria-labelledby="settings-ui-scale">
        {UI_SCALES.map((v) => (
          <label key={v} title={v === 1 ? 'The default size' : undefined}>
            <input type="radio" name="settings-ui-scale" value={v} checked={scale === v} onChange={() => setT({ uiScale: v })} />
            <span>{Math.round(v * 100)}%</span>
          </label>
        ))}
      </div>
      <p className="muted small">The header, tool rail and panels; the map keeps its size (zoom it as usual).</p>
    </>
  )
}

/** Whether the map may turn at all (D-200), north up by default; whether overlapping markers group (D-218); and whether the overview map frames the main view (D-235). */
function MapSettings() {
  const on = useStore((s) => s.toggles.northUp)
  const clusters = useStore((s) => s.toggles.markerClusters)
  const frame = useStore((s) => s.toggles.overviewFrame)
  const wide = useWide()
  const setT = useStore((s) => s.setToggles)
  return (
    <>
      <h3>Map</h3>
      <label><input type="checkbox" checked={on} onChange={(e) => setT({ northUp: e.target.checked })} /> Keep north up</label>
      <p className="muted small">The map never turns. Switch off to let a two-finger twist or Shift+arrow keys rotate it.</p>
      <label><input type="checkbox" checked={clusters} onChange={(e) => setT({ markerClusters: e.target.checked })} /> Group overlapping markers</label>
      <p className="muted small">Below zoom 10, markers that overlap are one disc with their count. Switch off to draw every marker on its own at any zoom.</p>
      {/* Phones have no overview map (D-235). */}
      {wide && (
        <>
          <label><input type="checkbox" checked={frame} onChange={(e) => setT({ overviewFrame: e.target.checked })} /> Outline the main view on the overview map</label>
          <p className="muted small">The overview map (Layers) frames the area the main map shows. Switch off to hide the frame.</p>
        </>
      )}
    </>
  )
}

export function SettingsPanel({ canInstall, install }: { canInstall: boolean; install: () => void }) {
  const theme = useStore((s) => s.toggles.theme)
  const setT = useStore((s) => s.setToggles)
  const id = 'settings'
  return (
    <div className="panel settings">
      <h3 id={`${id}-theme`}>Theme</h3>
      <div className="segmented" role="radiogroup" aria-labelledby={`${id}-theme`}>
        {THEMES.map(([v, label]) => (
          <label key={v} title={v === 'system' ? 'Follow your browser\'s light or dark setting' : undefined}>
            <input type="radio" name={`${id}-theme`} value={v} checked={theme === v} onChange={() => setT({ theme: v })} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <UiScale />
      <MapSettings />
      <MaxNodes />
      {canInstall && (
        <>
          <h3>App</h3>
          <button className="menu-item" onClick={install}>Install 868.no Map on this device</button>
        </>
      )}
      <h3>About</h3>
      <nav aria-label="About this site">
        <a className="menu-item" href={STATUS_PATH} target="_blank" rel="noreferrer">Status pages ↗</a>
        <a className="menu-item" href={SOURCE_HREF} target="_blank" rel="noreferrer">Source code on GitHub ↗</a>
        <a className="menu-item" href={API_DOCS_URL} target="_blank" rel="noreferrer">API documentation ↗</a>
        <a className="menu-item" href={LICENSE_HREF} target="_blank" rel="noreferrer">License: GNU GPL v3 ↗</a>
        <a className="menu-item" href={PRIVACY_URL} target="_blank" rel="noreferrer">Privacy policy ↗</a>
      </nav>
      <p className="muted small version">
        Version{' '}
        {SOURCE_REVISION ? (
          <a href={REVISION_HREF} target="_blank" rel="noreferrer" title={`Built from commit ${SOURCE_REVISION}`}><code>{SOURCE_REVISION.slice(0, 7)}</code></a>
        ) : (
          <span title="Built without a source revision (set SOURCE_REVISION when building the web image)">development build</span>
        )}
      </p>
      <h3>Reset</h3>
      <p className="muted">Forget everything this site stored in your browser: layer choices, theme, interface size, watched nodes, the saved copy of the mesh data and the offline cache. The page then reloads and fetches the data again.</p>
      <button className="danger" onClick={() => window.confirm('Clear all stored data and settings, and reload?') && void resetEverything()}>
        Reset and reload
      </button>
    </div>
  )
}
