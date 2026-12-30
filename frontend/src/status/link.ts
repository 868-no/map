// The status page's list, as its link carries it (D-240): either node ids
// (`nodes=4e95f741,a1b2c3d4`, in the order shown) or a region's name
// (`region=Trøndelag`, for its routers), and an optional heading (`title=`).
// The link is the whole list: nothing is stored on the server or in the
// browser, so whoever has the link has the page.
import { REGION_NAMES } from '../state/store'

/** The most nodes a link lists (the watchlist's limit, D-192): more is a second node list. */
export const STATUS_MAX = 30
/** The longest heading a link may give its page. */
export const TITLE_MAX = 80
/** Where the page is served (web/Caddyfile; the service worker and the dev server know it too). */
export const STATUS_PATH = '/status'

export interface StatusList {
  /** Node ids (`!` and 8 hex digits) in the order shown; empty for a region's list. */
  nodes: string[]
  /** The region whose routers are listed, instead of `nodes`. */
  region: string | null
  /** The page's heading, when the link gives one. */
  title: string
}

const HEX = /^[0-9a-f]{8}$/

/** A node id from what a link or a person wrote: 8 hex digits, with or without the `!`, in either case. */
export function nodeIdOf(text: string): string | null {
  const hex = text.trim().toLowerCase().replace(/^!/, '')
  return HEX.test(hex) ? `!${hex}` : null
}

/** A heading as shown: one line, no control characters, at most TITLE_MAX characters. */
export function cleanTitle(text: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are what is removed
  return [...text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, TITLE_MAX).join('')
}

/**
 * The list a link names. Ids that do not parse are ignored, as the map
 * ignores a bad `node=`; a repeated id counts once; a known region wins
 * over ids, since the page shows one list.
 */
export function parseStatus(q: URLSearchParams): StatusList {
  const title = cleanTitle(q.get('title') ?? '')
  const region = q.get('region')
  if (region && (REGION_NAMES as readonly string[]).includes(region)) return { nodes: [], region, title }
  const nodes: string[] = []
  for (const part of (q.get('nodes') ?? '').split(',')) {
    const id = nodeIdOf(part)
    if (id && !nodes.includes(id) && nodes.length < STATUS_MAX) nodes.push(id)
  }
  return { nodes, region: null, title }
}

/**
 * The list as a query string, without the `?`. Ids are written bare (some
 * chat apps end a link at a `!`) with plain commas between them, so a link
 * stays readable and can be edited by hand. `rest`: further parameters to
 * keep (the page's window).
 */
export function statusQuery(list: StatusList, rest?: URLSearchParams): string {
  const parts: string[] = []
  if (list.region) parts.push(`region=${encodeURIComponent(list.region)}`)
  else if (list.nodes.length) parts.push(`nodes=${list.nodes.map((id) => id.slice(1)).join(',')}`)
  if (list.title) parts.push(`title=${encodeURIComponent(list.title)}`)
  const more = rest?.toString()
  if (more) parts.push(more)
  return parts.join('&')
}

/** A link to the status page of a list. */
export function statusLink(list: StatusList, origin = window.location.origin): string {
  const q = statusQuery(list)
  return `${origin}${STATUS_PATH}${q ? `?${q}` : ''}`
}

/** What the engine's status view is asked for: the ids, or the region. Empty when the list is. */
export function statusArg(list: StatusList): string {
  return list.region ? `region:${list.region}` : list.nodes.join(',')
}
