//! The status page (D-240): a list of nodes, each with one state a reader
//! can take in at a glance, from the rules the map already goes by: whether
//! it is online (D-230), whether it went quiet for longer than its own
//! rhythm (D-188, as the watchlist says it, D-192), and the problems and
//! warnings Health found for it (D-095). The list is either the ids the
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

/// The parts the window is cut into for when a node was heard (NodeStats::heard).
pub const STATUS_BUCKETS: usize = 24;

/// Not known: nothing was received from anyone then, or it is before the node was first heard.
pub const HEARD_UNKNOWN: u8 = 0;
/// The collector was receiving, and the node had been heard before, but not then.
pub const HEARD_SILENT: u8 = 1;
pub const HEARD_YES: u8 = 2;

/// Figures about a node heard in the window, beside its state: nothing here
/// decides the state.
#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct NodeStats {
    /// The window in STATUS_BUCKETS equal parts, oldest first: in each,
    /// whether it was heard (HEARD_YES: its own packets or its uplinks, as
    /// last heard counts them), not heard (HEARD_SILENT) or that is not
    /// known (HEARD_UNKNOWN).
    pub heard: Vec<u8>,
    /// The length of one part (ms).
    pub bucket_ms: i64,
    /// The share of the known parts it was heard in; None when none is known.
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
    /// in the window at all), problem (Health has one), quiet (silent for
    /// much longer than usual, though not yet offline), warning (Health has
    /// one), ok.
    #[cfg_attr(test, ts(type = "'offline' | 'problem' | 'quiet' | 'warning' | 'ok'"))]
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

/// The part of [start, end) that `t` falls in, of STATUS_BUCKETS.
fn bucket(t: i64, start: i64, end: i64) -> usize {
    let span = (end - start).max(1) as i128;
    ((((t - start) as i128 * STATUS_BUCKETS as i128) / span).clamp(0, STATUS_BUCKETS as i128 - 1)) as usize
}

/// The state of each of `ids`, in that order, with its figures. `rows`,
/// `live` and `nodes` are the watchlist's (watch::watch).
pub fn status<'a>(ids: &[u32], rows: &[&Row], live: &[&Row], nodes: impl Iterator<Item = &'a Node> + Clone, w: &Window) -> Vec<StatusNode> {
    let want: FxSet<u32> = ids.iter().copied().collect();
    let newest = live.iter().map(|r| r.t).max().unwrap_or(0);
    let by: FxMap<u32, &Node> = nodes.clone().filter(|x| want.contains(&x.num)).map(|x| (x.num, x)).collect();
    // The parts of the window anything at all was received in: silence in the others says nothing of a node.
    let mut receiving = [false; STATUS_BUCKETS];
    for r in live {
        receiving[bucket(r.t, w.start, w.end)] = true;
    }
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
            } else if watched.quiet {
                "quiet"
            } else if has("warning") {
                "warning"
            } else {
                "ok"
            };
            let stats = x.zip(heard.get(n).filter(|ts| !ts.is_empty())).map(|(x, ts)| {
                let first = bucket(ts[0], w.start, w.end);
                let mut parts: Vec<u8> = receiving.iter().enumerate().map(|(k, &r)| if r && k >= first { HEARD_SILENT } else { HEARD_UNKNOWN }).collect();
                for &t in ts {
                    parts[bucket(t, w.start, w.end)] = HEARD_YES;
                }
                let known = parts.iter().filter(|&&p| p != HEARD_UNKNOWN).count();
                let t = x.telemetry.as_ref();
                NodeStats {
                    availability: (known > 0).then(|| parts.iter().filter(|&&p| p == HEARD_YES).count() as f64 / known as f64),
                    heard: parts,
                    bucket_ms: (w.end - w.start) / STATUS_BUCKETS as i64,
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
                ("!00000005", "quiet", true, 1), // quiet before its warning, and not yet offline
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
        // A 24 h window, so each part is an hour. Nothing is received from anyone in hours 0 to 1 and 10 to 11.
        // Node 1 is first heard in hour 4, then every hour but 8 and 9 and the last two.
        let mut rows: Vec<Row> = Vec::new();
        for h in (2..10).chain(12..24) {
            rows.push(sent(&mut i, 9000 + h as u64, 2, h * H + 5 * M));
        }
        for h in (4..8).chain(12..22) {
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
        // Hours 0 to 3: before it was first heard; 10 and 11: nothing received from anyone.
        assert_eq!(s.heard, [0, 0, 0, 0, 2, 2, 2, 2, 1, 1, 0, 0, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1]);
        assert_eq!((s.bucket_ms, s.availability), (H, Some(14.0 / 18.0)));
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
