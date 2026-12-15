//! Each packet's gateway copies, grouped once per build with the transmitter
//! each copy was heard from (D-083). Zero-cost detection (D-068), router
//! reliability (D-078) and the airtime estimate (D-095) all walk every
//! packet's copies; grouping and resolving last-hop bytes (D-024) once
//! serves them all, and spotting gateways that uplink every copy they hear
//! (D-084).

use crate::graph::RelayContext;
use crate::row::{ty, HeardFrom, Row};
use crate::util::{map, set, FxMap, FxSet};

#[derive(Clone, Copy)]
pub struct Heard<'a> {
    pub row: &'a Row,
    /// Who the gateway heard this copy from: the originator for direct
    /// receptions, else the relay its last-hop byte resolves to. Only for
    /// copies with a hop limit, uplinked by a gateway other than the originator.
    pub sender: Option<u32>,
}

/// Radio copies reported by a gateway (no map reports, no copies that came
/// over MQTT or from outside RF), grouped by packet (packets in order of their first copy), in row order within a
/// packet. Copies are positions in the window's rows rather than references,
/// so the grouping is kept with the build (views::Built) for its views.
#[derive(Default)]
pub struct Copies {
    heard: Vec<(u32, Option<u32>)>, // (row position, sender), packet by packet
    ends: Vec<u32>,                 // where each packet's copies end in `heard`
}

/// One packet's copies.
#[derive(Clone, Copy)]
pub struct Packet<'s, 'a> {
    heard: &'s [(u32, Option<u32>)],
    rows: &'s [&'a Row],
}

impl<'s, 'a> Packet<'s, 'a> {
    pub fn first(&self) -> Heard<'a> {
        self.get(0)
    }
    fn get(&self, k: usize) -> Heard<'a> {
        let (p, sender) = self.heard[k];
        Heard { row: self.rows[p as usize], sender }
    }
    pub fn iter(&self) -> impl Iterator<Item = Heard<'a>> + '_ {
        (0..self.heard.len()).map(|k| self.get(k))
    }
}

impl Copies {
    /// `resolved`: relays already resolved with `ctx`, by row id
    /// (views::EdgeResult::resolved); other relayed copies resolve here.
    pub fn new(rows: &[&Row], ctx: &RelayContext, resolved: &FxMap<i64, Option<u32>>) -> Self {
        // Senders worked out in row order (rows sit in time order in memory),
        // then sorting (packet, position) groups the copies with no map or
        // per-packet allocation, in row order within each packet.
        let mut keyed: Vec<(u64, u32, Option<u32>)> = Vec::new();
        for (k, &r) in rows.iter().enumerate() {
            let Some(gw) = r.gw.filter(|_| r.ty != ty::MAPREPORT && r.over_radio()) else { continue };
            let sender = match (r.hl, r.heard_from()) {
                (Some(_), HeardFrom::Direct) => Some(r.src),
                (Some(_), HeardFrom::Relayed(Some(b))) => match resolved.get(&r.id) {
                    Some(&n) => n,
                    None => ctx.resolve(b, r.src, gw, r.rssi.map(f64::from)).and_then(Result::ok),
                },
                _ => None,
            };
            keyed.push((r.lp, k as u32, sender));
        }
        keyed.sort_unstable_by_key(|&(lp, p, _)| (lp, p));
        let mut c = Copies { heard: Vec::with_capacity(keyed.len()), ends: Vec::new() };
        for (k, &(lp, p, sender)) in keyed.iter().enumerate() {
            if k > 0 && keyed[k - 1].0 != lp {
                c.ends.push(k as u32);
            }
            c.heard.push((p, sender));
        }
        if !keyed.is_empty() {
            c.ends.push(keyed.len() as u32);
        }
        // Packets in the order of their first copy, so walking them visits
        // the rows (in time order) about in sequence instead of in key order.
        let mut groups: Vec<(u32, u32, u32)> = Vec::with_capacity(c.ends.len());
        let mut a = 0;
        for &e in &c.ends {
            groups.push((c.heard[a as usize].0, a, e));
            a = e;
        }
        groups.sort_unstable();
        let mut heard = Vec::with_capacity(c.heard.len());
        for (k, &(_, a, e)) in groups.iter().enumerate() {
            heard.extend_from_slice(&c.heard[a as usize..e as usize]);
            c.ends[k] = heard.len() as u32;
        }
        c.heard = heard;
        c
    }

    /// Every packet's copies, by packet key; `rows`: the rows they were grouped from.
    pub fn packets<'s, 'a>(&'s self, rows: &'s [&'a Row]) -> impl Iterator<Item = Packet<'s, 'a>> {
        (0..self.ends.len()).map(move |k| {
            let a = if k == 0 { 0 } else { self.ends[k - 1] as usize };
            Packet { heard: &self.heard[a..self.ends[k] as usize], rows }
        })
    }
}

/// Packets a gateway must have uplinked more than one copy of before it
/// counts as uplinking every copy it hears.
pub const MULTI_UPLINK_MIN_PACKETS: usize = 3;
/// The share of the packets it uplinked that those must make up (D-231). A
/// burst of retries in one minute (seen: 7 of a gateway's 120 packets that
/// hour) stays well under it; a gateway uplinking every copy is far above
/// (seen: 82 % over two weeks).
pub const MULTI_UPLINK_MIN_SHARE: f64 = 0.2;

/// Gateways that uplink every copy they hear (D-084). Firmware today uplinks
/// only the first copy of a packet; a gateway with a future option to upload
/// each copy reports one packet several times, from different last hops (or
/// hop limits, or traceroute routes). Its own packets do not count. Copies
/// are distinct receptions (observation keys): ingest collapses
/// byte-identical re-deliveries only within its dedupe window, so a late
/// re-upload of one reception is another row with the same key, not a copy.
/// Two copies count only within `COPY_LOOKBACK_MS` of each other, as a
/// packet's rebroadcasts are: one sent again hours later, after the gateway
/// forgot it, is uplinked as new by any firmware (D-231).
pub fn multi_uplinkers(rows: &[&Row]) -> FxSet<u32> {
    // Each (gateway, packet)'s copies in time order.
    let mut copies: Vec<(u32, u64, i64)> = Vec::new();
    let mut seen: FxSet<u64> = set();
    for &r in rows {
        let Some(g) = r.gw else { continue };
        if g == r.src || r.ty == ty::MAPREPORT || !r.over_radio() || !seen.insert(r.ok) {
            continue;
        }
        copies.push((g, r.lp, r.t));
    }
    copies.sort_unstable();
    // Per gateway: its packets, and those with two copies close together.
    let mut count: FxMap<u32, (usize, usize)> = map();
    for packet in copies.chunk_by(|a, b| (a.0, a.1) == (b.0, b.1)) {
        let c = count.entry(packet[0].0).or_default();
        c.0 += 1;
        c.1 += packet.windows(2).any(|w| w[1].2 - w[0].2 <= crate::COPY_LOOKBACK_MS) as usize;
    }
    let mut out = set();
    out.extend(count.into_iter().filter(|&(_, (all, multi))| multi >= MULTI_UPLINK_MIN_PACKETS && multi as f64 >= MULTI_UPLINK_MIN_SHARE * all as f64).map(|(g, _)| g));
    out
}
