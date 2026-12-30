//! The status page (D-240): a list of nodes, each with one state a reader
//! can take in at a glance, from the rules the map already goes by: whether
//! it is online (D-230), and the problems and warnings Health found for it
//! (D-095). One interval judges silence throughout, the online rule's: the
//! state, the outages and the bar's cells. (The watchlist's quiet rule,
//! D-188, went by another, the usual gap between any two packets, and so
//! is no state here: a node could be "quiet" well inside its interval.) The list is either the ids the
//! page's link carries, or a region's routers.

use serde::Serialize;

use crate::graph::Edge;
use crate::health::{heard_times, Issue, NodeAirtime};
use crate::landsdel::Regions;
use crate::reliability::Relaying;
use crate::roles;
use crate::row::Row;
use crate::util::{map, FxMap, FxSet};
use crate::views::Node;
use crate::watch::{watch, Watched};

/// The most nodes one status view answers for: a list of ids is the page's
/// link, which a stranger may have written.
pub const STATUS_MAX: usize = 200;

/// Not known: nothing was received from anyone then, or it is before the node was first heard.
pub const SPAN_UNKNOWN: u8 = 0;
/// An outage: part of a silence as long as the one the map calls offline after.
pub const SPAN_DOWN: u8 = 1;
/// Heard often enough to count as online.
pub const SPAN_UP: u8 = 2;

/// With nothing received from any node for this long, the collector was not
/// receiving: a node's silence then says nothing of the node.
const COLLECTOR_GAP_MS: i64 = 15 * 60_000;
/// The grain the collector's gaps are found at.
const COLLECTOR_STEP_MS: i64 = 5 * 60_000;
/// Gaps are read as the collector's only on a mesh busy enough for a gap to
/// mean that: one that, outside its silences of this length and more, is
/// heard from in at least COLLECTOR_BUSY of the steps, and in at least half
/// of all the window's steps (a mesh heard in two bursts is not busy, only
/// short of evidence). On a small mesh a quarter of an hour without a packet
/// is ordinary, and calling it not known would hide every outage.
const COLLECTOR_LONG_MS: i64 = 3_600_000;
const COLLECTOR_BUSY: f64 = 0.9;
/// A node the offline rule has no silence for is in an outage after this long (the rule's longest).
const OUTAGE_DEFAULT_MS: i64 = 24 * 3_600_000;

/// The most cells of one node's bar.
const CELLS_MAX: i64 = 120;

/// A stretch of the window in one state, for a node's timeline.
#[derive(Debug, PartialEq, Clone, Copy)]
pub struct Span {
    /// SPAN_UNKNOWN (0), SPAN_DOWN (1) or SPAN_UP (2).
    pub state: u8,
    pub ms: i64,
}

/// Figures about a node heard in the window, beside its state: nothing here
/// decides the state.
#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct NodeStats {
    /// The window in cells of cell_ms each, oldest first, counted back from
    /// its end (so the first may be shorter): each SPAN_UP, SPAN_DOWN or
    /// SPAN_UNKNOWN, whichever most of the cell was (an outage before up
    /// before unknown when equal). Up: heard often enough to be online.
    /// Down: an outage, a silence of at least outage_after_ms between two
    /// times it was heard, or up to the window's end, counted from its
    /// start. Unknown: before it was first heard; or nothing was received
    /// from anyone, which does not count towards a silence's length either.
    pub cells: Vec<u8>,
    /// One cell's length (ms): outage_after_ms, the node's own interval, or
    /// a multiple of it where the window would have more than CELLS_MAX.
    pub cell_ms: i64,
    /// The silence that counts as an outage (ms): the one after which the map
    /// calls the node offline (offline_after_ms, D-230: twice its NodeInfo
    /// and position cadence, between 4 and 24 hours).
    pub outage_after_ms: i64,
    /// The outages, and the longest (ms, without the time nothing was received).
    pub outages: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub longest_outage_ms: Option<i64>,
    /// The share of the known time it was up; None when none is known.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub availability: Option<f64>,
    /// Receptions of its packets by other gateways (its own uplinks left out).
    pub receptions: usize,
    /// From its newest device telemetry: seconds since it started, and the
    /// channel and transmit utilisation it measured (%).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub uptime_s: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub ch_util: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub air_util: Option<f64>,
    /// Routers: how often it is seen relaying what it should relay (D-078).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub relaying: Option<Relaying>,
    /// Nodes it has a measured radio link with, in either direction.
    pub links: usize,
    /// Its share of the estimated airtime: its packets with their rebroadcasts (§6.17).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub airtime: Option<f64>,
}

#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StatusNode {
    /// What the watchlist says of it: names, last heard, quiet, battery, gateways.
    #[serde(flatten)]
    pub node: Watched,
    /// The one word for it, worst first: offline (not online, or not heard
    /// in the window at all), problem (Health has one), warning (Health has
    /// one), ok.
    #[cfg_attr(test, ts(type = "'offline' | 'problem' | 'warning' | 'ok'"))]
    pub state: &'static str,
    /// Heard within offline_after_ms of the window's end (D-230).
    pub online: bool,
    /// Silent this long before the window's end, it counts as offline (ms).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub offline_after_ms: Option<i64>,
    /// Health's problems and warnings for it, in Health's order; notices are left out.
    pub issues: Vec<Issue>,
    /// Figures about it; None for a node not heard in the window.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub stats: Option<NodeStats>,
    /// In a region's list only by its links: it has no position or estimate
    /// of its own, and most of its placed radio neighbours lie in the region.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<_>", optional))]
    pub region_from_links: bool,
}

/// What the status view reads of the window besides its rows and nodes.
pub struct Window<'a> {
    pub start: i64,
    /// Online is judged against the end (D-230).
    pub end: i64,
    /// Health's issues and airtime for the window.
    pub issues: &'a [Issue],
    pub airtime: &'a [NodeAirtime],
    /// The snapshot's links.
    pub edges: &'a [Edge],
    /// The nodes that are in a region's list by their links (routers_in).
    pub by_links: &'a FxSet<u32>,
}

#[derive(Serialize, Debug, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Status {
    /// The region whose routers these are, when the list was asked for by region.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub region: Option<&'static str>,
    /// False while a region's list waits for the outlines (the worker hands
    /// them over after start-up): its nodes are not known yet.
    pub loaded: bool,
    pub nodes: Vec<StatusNode>,
}

/// A region's routers (D-240): the nodes heard in the window that report the
/// role ROUTER or ROUTER_LATE and whose place lies in `region`, by num. The
/// place is the reported position, else the estimate, else the stale position.
/// A router with none of those is placed by its neighbours: it joins the
/// region that more of the placed nodes it has a measured radio link with lie
/// in than any other (a tie places it nowhere); those are also in the second
/// list, for the page to say so.
pub fn routers_in<'a>(regions: &Regions, region: &str, nodes: impl Iterator<Item = &'a Node> + Clone, edges: &[Edge]) -> (Vec<u32>, FxSet<u32>) {
    let place = |x: &Node| x.position.as_ref().map(|p| (p.lat, p.lon)).or_else(|| x.estimate.as_ref().map(|e| (e.lat, e.lon))).or_else(|| x.stale_position.as_ref().map(|p| (p.lat, p.lon)));
    let placed: FxMap<u32, &'static str> = nodes.clone().filter_map(|x| place(x).and_then(|(lat, lon)| regions.region_at(lat, lon)).map(|r| (x.num, r))).collect();
    let mut ids = Vec::new();
    let mut by_links: FxSet<u32> = crate::util::set();
    for x in nodes.filter(|x| x.status == "observed" && roles::is_router(x.identity.as_ref().map_or("", |id| id.role.as_str()))) {
        if place(x).is_some() {
            if placed.get(&x.num).copied() == Some(region) {
                ids.push(x.num);
            }
            continue;
        }
        let mut neighbours: FxSet<u32> = crate::util::set();
        for e in edges.iter().filter(|e| !e.mqtt && !e.inferred) {
            if e.src_num == x.num {
                neighbours.insert(e.dst_num);
            } else if e.dst_num == x.num {
                neighbours.insert(e.src_num);
            }
        }
        let mut votes: FxMap<&'static str, usize> = map();
        for r in neighbours.iter().filter_map(|n| placed.get(n)) {
            *votes.entry(r).or_default() += 1;
        }
        let here = votes.get(region).copied().unwrap_or(0);
        if here > 0 && votes.iter().all(|(&r, &v)| r == region || v < here) {
            ids.push(x.num);
            by_links.insert(x.num);
        }
    }
    ids.sort_unstable();
    (ids, by_links)
}

/// The stretches of [start, end) in which nothing was received from anyone
/// (COLLECTOR_GAP_MS or longer, at COLLECTOR_STEP_MS), in time order; none on
/// a mesh too quiet to tell (COLLECTOR_BUSY).
fn collector_gaps(live: &[&Row], start: i64, end: i64) -> Vec<(i64, i64)> {
    let n = ((end - start).max(0) as usize).div_ceil(COLLECTOR_STEP_MS as usize);
    let mut got = vec![false; n];
    for r in live.iter().filter(|r| r.t >= start && r.t < end) {
        got[((r.t - start) / COLLECTOR_STEP_MS) as usize] = true;
    }
    let mut out = Vec::new();
    let (mut heard, mut ordinary) = (0usize, 0usize); // steps with a packet; steps outside the long silences
    let mut k = 0;
    while k < n {
        if got[k] {
            heard += 1;
            ordinary += 1;
            k += 1;
            continue;
        }
        let from = k;
        while k < n && !got[k] {
            k += 1;
        }
        let (a, b) = (start + from as i64 * COLLECTOR_STEP_MS, (start + k as i64 * COLLECTOR_STEP_MS).min(end));
        if b - a < COLLECTOR_LONG_MS {
            ordinary += k - from;
        }
        if b - a >= COLLECTOR_GAP_MS {
            out.push((a, b));
        }
    }
    if (heard as f64) < COLLECTOR_BUSY * ordinary as f64 || heard * 2 < n {
        out.clear();
    }
    out
}

/// A node's timeline over [start, end) from the times it was heard (`ts`, in
/// order, not empty): the spans, the outages and the longest one.
fn timeline(ts: &[i64], start: i64, end: i64, outage_after: i64, gaps: &[(i64, i64)]) -> (Vec<Span>, usize, Option<i64>) {
    let mut spans: Vec<Span> = Vec::new();
    let mut push = |state: u8, ms: i64| {
        if ms <= 0 {
            return;
        }
        match spans.last_mut() {
            Some(last) if last.state == state => last.ms += ms,
            _ => spans.push(Span { state, ms }),
        }
    };
    let first = ts[0].clamp(start, end);
    push(SPAN_UNKNOWN, first - start);
    let (mut outages, mut longest) = (0, None::<i64>);
    let ends = ts.iter().skip(1).copied().chain([end]);
    let mut g = 0; // the first gap that may reach past `a`: both lists are in time order
    for (a, b) in ts.iter().copied().zip(ends).map(|(a, b)| (a.clamp(start, end), b.clamp(start, end))) {
        while g < gaps.len() && gaps[g].1 <= a {
            g += 1;
        }
        let inside: Vec<(i64, i64)> = gaps[g..].iter().take_while(|&&(x, _)| x < b).map(|&(x, y)| (x.max(a), y.min(b))).filter(|(x, y)| y > x).collect();
        let silent = (b - a) - inside.iter().map(|(x, y)| y - x).sum::<i64>();
        let state = if silent >= outage_after { SPAN_DOWN } else { SPAN_UP };
        if state == SPAN_DOWN {
            outages += 1;
            longest = Some(longest.map_or(silent, |l| l.max(silent)));
        }
        let mut at = a;
        for (x, y) in inside {
            push(state, x - at);
            push(SPAN_UNKNOWN, y - x);
            at = y;
        }
        push(state, b - at);
    }
    (spans, outages, longest)
}

/// A timeline (spans from `start`, adding up to the window) as cells of
/// `cell` ms counted back from `end`: each the state most of it was in.
fn cells(spans: &[Span], start: i64, end: i64, cell: i64) -> Vec<u8> {
    let cell = cell.max(1);
    let n = ((end - start).max(0) + cell - 1) / cell;
    let mut time = vec![[0i64; 3]; n as usize];
    let mut at = start;
    for s in spans {
        let (a, b) = (at, at + s.ms);
        at = b;
        // The cells [a, b) reaches into: cell k is [end - (n - k) * cell, end - (n - k - 1) * cell).
        let first = ((a - (end - n * cell)) / cell).clamp(0, n - 1);
        for k in first..n {
            let (lo, hi) = (end - (n - k) * cell, end - (n - k - 1) * cell);
            if lo >= b {
                break;
            }
            time[k as usize][s.state as usize] += (b.min(hi) - a.max(lo)).max(0);
        }
    }
    time.iter().map(|t| if t[1] > 0 && t[1] >= t[2] && t[1] >= t[0] { SPAN_DOWN } else if t[2] > 0 && t[2] >= t[0] { SPAN_UP } else { SPAN_UNKNOWN }).collect()
}

/// The state of each of `ids`, in that order, with its figures. `rows`,
/// `live` and `nodes` are the watchlist's (watch::watch).
pub fn status<'a>(ids: &[u32], rows: &[&Row], live: &[&Row], nodes: impl Iterator<Item = &'a Node> + Clone, w: &Window) -> Vec<StatusNode> {
    let want: FxSet<u32> = ids.iter().copied().collect();
    let newest = live.iter().map(|r| r.t).max().unwrap_or(0);
    let by: FxMap<u32, &Node> = nodes.clone().filter(|x| want.contains(&x.num)).map(|x| (x.num, x)).collect();
    // When nothing at all was received: silence then says nothing of a node.
    let gaps = collector_gaps(live, w.start, w.end);
    let heard = heard_times(live, |n| want.contains(&n));
    let mut neighbours: FxMap<u32, FxSet<u32>> = map();
    for e in w.edges.iter().filter(|e| !e.mqtt && !e.inferred) {
        for (a, b) in [(e.src_num, e.dst_num), (e.dst_num, e.src_num)] {
            if want.contains(&a) {
                neighbours.entry(a).or_default().insert(b);
            }
        }
    }
    watch(ids, rows, live, nodes)
        .into_iter()
        .zip(ids)
        .map(|(watched, n)| {
            let x = by.get(n).copied();
            let offline_after_ms = x.and_then(|x| x.offline_after_ms);
            // When it was last heard: quiet_ms counts back from the newest data.
            let silent = watched.quiet_ms.map(|q| w.end - (newest - q));
            let online = matches!((silent, offline_after_ms), (Some(s), Some(a)) if s <= a);
            let own: Vec<Issue> = w.issues.iter().filter(|i| i.node == watched.id && i.severity != "notice").cloned().collect();
            let has = |severity: &str| own.iter().any(|i| i.severity == severity);
            let state = if !online {
                "offline"
            } else if has("problem") {
                "problem"
            } else if has("warning") {
                "warning"
            } else {
                "ok"
            };
            let stats = x.zip(heard.get(n).filter(|ts| !ts.is_empty())).map(|(x, ts)| {
                // An outage is a silence the map would have called offline (D-230): one rule for the present and the past.
                let outage_after = offline_after_ms.unwrap_or(OUTAGE_DEFAULT_MS);
                let (spans, outages, longest) = timeline(ts, w.start, w.end, outage_after, &gaps);
                let time = |state: u8| spans.iter().filter(|s| s.state == state).map(|s| s.ms).sum::<i64>();
                let (up, down) = (time(SPAN_UP), time(SPAN_DOWN));
                // A cell is the node's interval, or a multiple of it in a window too long for that.
                let most = outage_after.max(1) * CELLS_MAX;
                let cell_ms = outage_after.max(1) * (((w.end - w.start).max(0) + most - 1) / most).max(1);
                let t = x.telemetry.as_ref();
                NodeStats {
                    availability: (up + down > 0).then(|| up as f64 / (up + down) as f64),
                    cells: cells(&spans, w.start, w.end, cell_ms),
                    cell_ms,
                    outage_after_ms: outage_after,
                    outages,
                    longest_outage_ms: longest,
                    receptions: x.receptions.saturating_sub(x.own_uplinks),
                    uptime_s: t.and_then(|t| t.uptime),
                    ch_util: t.and_then(|t| t.ch_util),
                    air_util: t.and_then(|t| t.air_util),
                    relaying: x.relaying.clone(),
                    links: neighbours.get(n).map_or(0, FxSet::len),
                    airtime: w.airtime.iter().find(|a| a.num == *n).map(|a| a.caused),
                }
            });
            StatusNode { node: watched, state, online, offline_after_ms, issues: own, stats, region_from_links: w.by_links.contains(n) }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::row::{Interner, JRow};

    const M: i64 = 60_000;
    const H: i64 = 60 * M;

    fn sent(i: &mut Interner, k: u64, src: u32, t: i64) -> Row {
        let text = format!(r#"{{"i":{k},"t":{t},"b":"x","g":9,"s":{src},"y":"text","l":"{k:016x}","o":"{k:016x}","sg":"unsigned"}}"#);
        serde_json::from_str::<JRow>(&text).unwrap().into_row(i)
    }

    fn heard(n: u32, offline_after: i64) -> Node {
        let mut x = Node::new(n);
        x.offline_after_ms = Some(offline_after);
        x
    }

    fn none() -> &'static FxSet<u32> {
        static NONE: std::sync::OnceLock<FxSet<u32>> = std::sync::OnceLock::new();
        NONE.get_or_init(crate::util::set)
    }

    fn window(start: i64, end: i64, issues: &[Issue]) -> Window<'_> {
        Window { start, end, issues, airtime: &[], edges: &[], by_links: none() }
    }

    fn issue(n: u32, severity: &'static str) -> Issue {
        Issue { node: crate::util::node_id(n), kind: "test", severity, summary: String::new(), detail: String::new(), weight: 0.0 }
    }

    #[test]
    fn the_worst_of_what_is_known_is_the_state() {
        let mut i = Interner::default();
        let mut rows: Vec<Row> = Vec::new();
        // Nodes 1 to 4 and 6: every 10 minutes for 30 h. Node 5 likewise, but silent for the last 3 h.
        for n in [1, 2, 3, 4, 6] {
            rows.extend((0..=180).map(|k| sent(&mut i, n as u64 * 1000 + k, n, k as i64 * 10 * M)));
        }
        rows.extend((0..=162).map(|k| sent(&mut i, 5000 + k, 5, k as i64 * 10 * M)));
        // Node 7: heard once, 20 h before the end.
        rows.push(sent(&mut i, 7000, 7, 10 * H));
        let refs: Vec<&Row> = rows.iter().collect();
        let mut named = Node::new(8);
        named.status = "referenced";
        let nodes = [heard(1, 4 * H), heard(2, 4 * H), heard(3, 4 * H), heard(4, 4 * H), heard(5, 4 * H), heard(6, 4 * H), heard(7, 4 * H), named];
        let issues = [issue(2, "warning"), issue(3, "problem"), issue(3, "warning"), issue(4, "notice"), issue(5, "warning"), issue(7, "problem")];
        let got = status(&[1, 2, 3, 4, 5, 7, 8, 9], &refs, &refs, nodes.iter(), &window(0, 30 * H + 1, &issues));
        let states: Vec<(&str, &str, bool, usize)> = got.iter().map(|s| (s.node.id.as_str(), s.state, s.online, s.issues.len())).collect();
        assert_eq!(
            states,
            [
                ("!00000001", "ok", true, 0),
                ("!00000002", "warning", true, 1),
                ("!00000003", "problem", true, 2),
                ("!00000004", "ok", true, 0), // a notice is no state, and is not listed
                ("!00000005", "warning", true, 1), // silent for 3 h of its 4: still online, so its warning shows
                ("!00000007", "offline", false, 1), // offline whatever Health says
                ("!00000008", "offline", false, 0), // only named by others: never online
                ("!00000009", "offline", false, 0), // not in the window
            ]
        );
        assert_eq!((got[0].offline_after_ms, got[6].offline_after_ms, got[7].node.status), (Some(4 * H), None, "absent"));
    }

    #[test]
    fn online_is_judged_at_the_end_of_the_window_not_at_the_newest_data() {
        let mut i = Interner::default();
        // Heard until 5 h before the window's end, with nothing newer from anyone.
        let rows: Vec<Row> = (0..10).map(|k| sent(&mut i, k, 1, k as i64 * 10 * M)).collect();
        let refs: Vec<&Row> = rows.iter().collect();
        let nodes = [heard(1, 4 * H)];
        let at = |end: i64| status(&[1], &refs, &refs, nodes.iter(), &window(0, end, &[]))[0].online;
        assert!(at(90 * M + 4 * H));
        assert!(!at(90 * M + 4 * H + 1));
    }

    #[test]
    fn figures_say_when_it_was_heard_and_what_it_reported() {
        let mut i = Interner::default();
        // A 24 h window. Something is received every 5 minutes, but not in hours 0 to 1 and 10 to 11.
        let mut rows: Vec<Row> = Vec::new();
        for m in (2 * 60..10 * 60).chain(12 * 60..24 * 60).step_by(5) {
            rows.push(sent(&mut i, 9000 + m as u64, 2, m * M + M));
        }
        // Node 1 is heard hourly from 4:10 to 7:10, then not until 16:10, then hourly to 21:10.
        for h in (4..8).chain(16..22) {
            rows.push(sent(&mut i, 1000 + h as u64, 1, h * H + 10 * M));
        }
        let refs: Vec<&Row> = rows.iter().collect();
        let mut x = heard(1, 4 * H);
        x.receptions = 40;
        x.own_uplinks = 4;
        x.telemetry = Some(crate::views::Telemetry { battery: Some(90.0), voltage: None, ch_util: Some(12.5), air_util: Some(1.5), uptime: Some(86_400), observed_at: "2026-11-05T00:00:00Z".into() });
        let nodes = [x, Node::new(3)];
        let air = [NodeAirtime { node: "!00000001".into(), num: 1, caused: 0.25, transmitted: 0.1, packets: 14, transmissions: 30, by_type: vec![] }];
        let w = Window { start: 0, end: 24 * H, issues: &[], airtime: &air, edges: &[], by_links: none() };
        let got = status(&[1, 3, 9], &refs, &refs, nodes.iter(), &w);
        let s = got[0].stats.as_ref().unwrap();
        // Offline after four hours of silence, so that long makes an outage. Before 4:10 it had not been heard;
        // the 9 h of silence are an outage from their start, 7 h long without the 2 h nothing was received in,
        // which stay not known; the 2 h 50 min to the end are not one yet.
        let span = |state: u8, m: i64| Span { state, ms: m * M };
        let spans = [span(0, 250), span(2, 180), span(1, 170), span(0, 120), span(1, 250), span(2, 470)];
        assert_eq!(timeline(&[250 * M, 310 * M, 370 * M, 430 * M, 970 * M, 1030 * M, 1090 * M, 1150 * M, 1210 * M, 1270 * M], 0, 24 * H, 4 * H, &[(0, 2 * H), (10 * H, 12 * H)]).0, spans);
        // Cells of its four hours: 0-4 not known, 4-8 up (180 of 240 min), 8-12 half down and half not known, 12-16 down, then up.
        assert_eq!((s.cells.as_slice(), s.cell_ms), ([0u8, 2, 1, 1, 2, 2].as_slice(), 4 * H));
        // A mesh heard from only every half hour has no collector gaps to speak of: its silences are ordinary.
        let sparse: Vec<Row> = (0..48).map(|k| sent(&mut i, 20_000 + k, 2, k as i64 * 30 * M)).collect();
        assert!(collector_gaps(&sparse.iter().collect::<Vec<_>>(), 0, 24 * H).is_empty());
        // Nor has one heard from in two bursts, a day apart: that is too little to call the rest the collector's.
        assert!(collector_gaps(&[&sparse[0], &sparse[47]], 0, 24 * H).is_empty());
        assert_eq!(collector_gaps(&refs, 0, 24 * H), [(0, 2 * H), (10 * H, 12 * H)]);
        // Counted back from the end: in 22 h the first cell is the short one. A long window takes cells of several intervals.
        assert_eq!(cells(&[span(1, 150), span(2, 1170)], 0, 22 * H, 4 * H), [1, 2, 2, 2, 2, 2]);
        assert_eq!(cells(&[span(2, 600), span(1, 840)], 0, 24 * H, 12 * H), [2, 1]);
        assert_eq!((s.outage_after_ms, s.outages, s.longest_outage_ms, s.availability), (4 * H, 1, Some(7 * H), Some(650.0 / 1070.0)));
        assert_eq!((s.receptions, s.uptime_s, s.ch_util, s.air_util, s.airtime, s.links), (36, Some(86_400), Some(12.5), Some(1.5), Some(0.25), 0));
        // A node in the window that was never heard itself, and one not in it, have no figures.
        assert!(got[1].stats.is_none() && got[2].stats.is_none());
    }

    #[test]
    fn a_regions_routers_are_listed_wherever_their_place_comes_from() {
        let rs = crate::landsdel::tests::fixture();
        let pos = |lat: f64, lon: f64| crate::views::Position { lat, lon, alt: None, precision_bits: 32, precision_known: true, signature: "unsigned".into(), observed_at: "2026-11-05T00:00:00Z".into(), source: "position".into() };
        let node = |n: u32, role: &str| {
            let mut x = Node::new(n);
            x.identity = Some(crate::views::Identity { role: role.into(), ..Default::default() });
            x
        };
        let at = |mut x: Node, lat: f64, lon: f64| {
            x.position = Some(pos(lat, lon));
            x
        };
        let mut stale = node(4, "ROUTER");
        stale.stale_position = Some(pos(63.42, 10.38));
        let mut named = at(node(6, "ROUTER"), 63.41, 10.41);
        named.status = "referenced";
        let nodes = [
            at(node(3, "ROUTER_LATE"), 63.40, 10.40), // Trondheim
            at(node(1, "ROUTER"), 63.43, 10.39),
            at(node(2, "CLIENT_BASE"), 63.40, 10.40), // no router
            stale,
            at(node(5, "ROUTER"), 59.91, 10.75), // Oslo
            named,                               // never heard itself
            node(7, "ROUTER"),                   // no place at all
        ];
        let ids = |region: &str, edges: &[Edge]| routers_in(&rs, region, nodes.iter(), edges);
        assert_eq!(ids("Trøndelag", &[]).0, [1, 3, 4]);
        assert_eq!(ids("Østlandet", &[]).0, [5]);
        assert!(ids("Vestlandet", &[]).0.is_empty() && ids("Trøndelag", &[]).1.is_empty());

        // The router with no place joins the region most of its placed radio neighbours lie in.
        let link = |a: u32, b: u32| Edge { src_num: a, dst_num: b, ..Edge::default() };
        let mqtt = |a: u32, b: u32| Edge { mqtt: true, ..link(a, b) };
        // Two in Trøndelag (one link in each direction, one of them twice), one in Oslo; an MQTT hop is no radio link.
        let most = [link(7, 1), link(1, 7), link(3, 7), link(7, 5), mqtt(7, 5), mqtt(5, 7)];
        assert_eq!(ids("Trøndelag", &most), (vec![1, 3, 4, 7], [7].into_iter().collect()));
        assert_eq!(ids("Østlandet", &most), (vec![5], crate::util::set()));
        // A tie, or neighbours without a place, places it nowhere.
        let tie = [link(7, 1), link(7, 5)];
        assert_eq!((ids("Trøndelag", &tie).0, ids("Østlandet", &tie).0), (vec![1, 3, 4], vec![5]));
        assert_eq!(ids("Trøndelag", &[link(7, 8)]).0, [1, 3, 4]);
    }
}
