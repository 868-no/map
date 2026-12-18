//! The broker's swapped copies (D-236). To carry a message from one region
//! to another, the broker republishes what a gateway uplinks on a channel
//! named after another region, with the region in the topic root and the
//! one in the channel name swapped: `…/Trøndelag/2/e/Vestlandet/!gw` is
//! published again as `…/Vestlandet/2/e/Trøndelag/!gw`. The copy is no
//! reception: the same gateway, sender and radio figures, under a root the
//! gateway never used and with another logical packet key (the channel name
//! is part of it). Left in, it counts the packet twice and credits the
//! gateway and the sender to the other region.
//!
//! Both rows have the same shape (a root naming one region, a channel named
//! after another), so which is the copy takes the gateway's home: the
//! regions whose root it uplinks everything else under. The copy is the row
//! whose channel names a home region and whose root names none of them.

use crate::landsdel::{region_of_topic, NAMES};
use crate::row::{Interner, Row};
use crate::util::{map, set, FxMap, FxSet};

/// Reads which regions a row's topic root and channel name.
struct Shape<'a> {
    i: &'a Interner,
    /// The interned id of each region's name, when anything is named so.
    channels: [Option<u32>; NAMES.len()],
    /// The region each topic root names, looked up once per root.
    roots: FxMap<u32, Option<u8>>,
    invalid: Option<u32>,
}

impl<'a> Shape<'a> {
    /// None when no string held is a region's name: no channel is named
    /// after one, so nothing was swapped.
    fn new(i: &'a Interner) -> Option<Self> {
        let channels = NAMES.map(|n| i.get(n));
        channels.iter().any(Option::is_some).then(|| Shape { i, channels, roots: map(), invalid: i.get("invalid") })
    }

    fn channel(&self, r: &Row) -> Option<u8> {
        if r.channel == 0 {
            return None;
        }
        self.channels.iter().position(|&c| c == Some(r.channel)).map(|k| k as u8)
    }

    fn root(&mut self, r: &Row) -> Option<u8> {
        if r.topic == 0 {
            return None;
        }
        let i = self.i;
        *self.roots.entry(r.topic).or_insert_with(|| region_of_topic(i.s(r.topic)).and_then(|n| NAMES.iter().position(|&x| x == n)).map(|k| k as u8))
    }

    /// A row uplinked under one region's root on a channel named after
    /// another: its gateway, root region and channel region.
    fn crossing(&mut self, r: &Row) -> Option<(u32, u8, u8)> {
        let ch = self.channel(r)?;
        let gw = r.gw?;
        let root = self.root(r)?;
        (root != ch).then_some((gw, root, ch))
    }

    /// Each of `gws`' home regions, as a bit per region: the roots it
    /// uplinked valid rows under that are no crossing (an ordinary channel,
    /// its own map report, a channel named after the root's own region).
    fn homes<'r>(&mut self, rows: impl Iterator<Item = &'r Row>, gws: &FxSet<u32>) -> FxMap<u32, u8> {
        let mut homes: FxMap<u32, u8> = map();
        for r in rows {
            let Some(gw) = r.gw.filter(|g| gws.contains(g)) else { continue };
            if Some(r.ty) == self.invalid {
                continue; // evidence of nothing (D-093)
            }
            let Some(root) = self.root(r) else { continue };
            if self.channel(r).is_none_or(|c| c == root) {
                *homes.entry(gw).or_default() |= 1 << root;
            }
        }
        homes
    }
}

/// A crossing is the broker's copy when its channel names a home region of
/// its gateway and its root names none.
fn swapped(homes: &FxMap<u32, u8>, (gw, root, ch): (u32, u8, u8)) -> bool {
    homes.get(&gw).is_some_and(|&h| h & (1 << ch) != 0 && h & (1 << root) == 0)
}

/// The broker's swapped copies among `rows`, as indices into it. The
/// gateways' homes are read from the same rows.
pub fn copies(rows: &[Row], i: &Interner) -> FxSet<u32> {
    let Some(mut shape) = Shape::new(i) else { return set() };
    let crossings: Vec<(u32, (u32, u8, u8))> = rows.iter().enumerate().filter_map(|(k, r)| shape.crossing(r).map(|c| (k as u32, c))).collect();
    if crossings.is_empty() {
        return set();
    }
    let gws: FxSet<u32> = crossings.iter().map(|&(_, (gw, _, _))| gw).collect();
    let homes = shape.homes(rows.iter(), &gws);
    crossings.into_iter().filter(|&(_, c)| swapped(&homes, c)).map(|(k, _)| k).collect()
}

/// Whether `r` (a live row, perhaps not yet among `rows`) is the broker's
/// swapped copy, by its gateway's homes in `rows`. `rows` is read only for
/// a crossing, which few rows are.
pub fn is_copy(r: &Row, rows: &[Row], i: &Interner) -> bool {
    let Some(mut shape) = Shape::new(i) else { return false };
    let Some(c) = shape.crossing(r) else { return false };
    let gws: FxSet<u32> = std::iter::once(c.0).collect();
    let homes = shape.homes(rows.iter(), &gws);
    swapped(&homes, c)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::row::JRow;

    const TR: &str = "msh/EU_868/NO/Trøndelag";
    const VE: &str = "msh/EU_868/NO/Vestlandet";

    fn rows(i: &mut Interner, list: &[(u32, &str, Option<&str>, &str)]) -> Vec<Row> {
        list.iter()
            .enumerate()
            .map(|(k, &(gw, topic, ch, ty))| {
                let ch = ch.map_or(String::new(), |c| format!(r#""c":"{c}","#));
                serde_json::from_str::<JRow>(&format!(r#"{{"i":{k},"t":{k},"b":"x","g":{gw},"s":5,{ch}"y":"{ty}","l":"{k:016x}","o":"{k:016x}","sg":"unsigned","tp":"{topic}"}}"#)).unwrap().into_row(i)
            })
            .collect()
    }

    fn found(list: &[(u32, &str, Option<&str>, &str)]) -> Vec<u32> {
        let mut i = Interner::default();
        let rows = rows(&mut i, list);
        let mut got: Vec<u32> = copies(&rows, &i).into_iter().collect();
        got.sort_unstable();
        for (k, r) in rows.iter().enumerate() {
            assert_eq!(is_copy(r, &rows, &i), got.contains(&(k as u32)), "row {k}: a live row is judged as a stored one");
        }
        got
    }

    #[test]
    fn the_copy_is_the_crossing_under_a_root_its_gateway_does_not_use() {
        // Gateway 7 is at home in Trøndelag; a packet sent into #Vestlandet
        // comes in twice, the second time swapped by the broker.
        assert_eq!(found(&[(7, TR, Some("NarrowFast"), "text"), (7, TR, Some("Vestlandet"), "text"), (7, VE, Some("Trøndelag"), "text")]), vec![2]);
        // Its own map report (no channel) says where it is at home as well.
        assert_eq!(found(&[(7, TR, None, "mapreport"), (7, TR, Some("Vestlandet"), "text"), (7, VE, Some("Trøndelag"), "text")]), vec![2]);
        // So does a channel named after the root's own region.
        assert_eq!(found(&[(7, TR, Some("Trøndelag"), "text"), (7, VE, Some("Trøndelag"), "text")]), vec![1]);
        // The answer from Vestlandet: gateway 8's own uplink there stays, the broker's copy into Trøndelag goes.
        assert_eq!(found(&[(8, VE, Some("NarrowFast"), "text"), (8, VE, Some("Trøndelag"), "text"), (8, TR, Some("Vestlandet"), "text"), (7, TR, Some("NarrowFast"), "text")]), vec![2]);
    }

    #[test]
    fn nothing_goes_without_a_home_that_says_so() {
        // No other uplink from the gateway: either row could be the copy.
        assert!(found(&[(7, TR, Some("Vestlandet"), "text"), (7, VE, Some("Trøndelag"), "text")]).is_empty());
        // Another gateway's home says nothing about this one.
        assert!(found(&[(8, TR, Some("NarrowFast"), "text"), (7, VE, Some("Trøndelag"), "text")]).is_empty());
        // At home under both roots (two brokers, or a root corrected in the window): both stay.
        assert!(found(&[(7, TR, Some("NarrowFast"), "text"), (7, VE, Some("NarrowFast"), "text"), (7, TR, Some("Vestlandet"), "text"), (7, VE, Some("Trøndelag"), "text")]).is_empty());
        // An invalid row is evidence of no home.
        assert!(found(&[(7, TR, Some("NarrowFast"), "invalid"), (7, VE, Some("Trøndelag"), "text")]).is_empty());
        // A root naming no region, a channel named after a third one: no crossing into a home.
        assert!(found(&[(7, TR, Some("NarrowFast"), "text"), (7, "msh/EU_868/NO", Some("Trøndelag"), "text"), (7, VE, Some("Østlandet"), "text")]).is_empty());
        // No channel named after a region at all.
        assert!(found(&[(7, TR, Some("NarrowFast"), "text"), (7, VE, Some("NarrowFast"), "text")]).is_empty());
    }
}
