//! The broker's swapped copies (D-236): an uplink on a channel named after
//! another region, published again by the broker under that region's root.
//! Rows as production stored them on 2026-12-08: a node in Trøndelag sending
//! into #Vestlandet through a gateway at home in Trøndelag.

use serde_json::{json, Value};

use meshmap_engine::Engine;

const T0: i64 = 1_796_731_200_000;
const HOUR: i64 = 3_600_000;
const GW: u32 = 0x3afa_b911;
const SENDER: u32 = 0xf029_1a8a;
const OTHER: u32 = 0x0a00_00a1;
const TR: &str = "msh/EU_868/NO/Trøndelag";
const VE: &str = "msh/EU_868/NO/Vestlandet";

fn row(i: i64, t: i64, src: u32, pid: u32, channel: &str, topic: &str, lp: u64) -> Value {
    json!({"i": i, "t": T0 + t, "b": "no868", "g": GW, "s": src, "p": pid, "c": channel, "y": "telemetry", "l": format!("{lp:016x}"), "o": format!("{i:016x}"),
        "sn": 8.75, "rs": -90, "hs": 4, "hl": 1, "r": 143, "sg": "unsigned", "rr": "relayed", "cr": "ctr_unauthenticated", "by": 28, "tp": topic})
}

/// The gateway's ordinary uplink, then one packet into #Vestlandet and the
/// broker's copy of it 28 ms later, under the other root and channel name
/// and so with another logical packet key.
fn rows() -> Vec<Value> {
    vec![
        row(1, 1_000, OTHER, 11, "NarrowFast", TR, 0x01),
        row(2, 60_000, SENDER, 2_668_012_546, "Vestlandet", TR, 0x7187_98c4_f636_0ece),
        row(3, 60_028, SENDER, 2_668_012_546, "Trøndelag", VE, 0xb981_1f72_abb4_c22d),
    ]
}

fn engine(rows: &[Value]) -> Engine {
    let mut e = Engine::new();
    e.add_rows(&Value::Array(rows.to_vec()).to_string(), f64::NEG_INFINITY).unwrap();
    e
}

fn view(e: &mut Engine, kind: &str, filters: &str, arg: &str) -> Value {
    serde_json::from_str(&e.view(kind, T0 as f64, (T0 + HOUR) as f64, filters, arg).unwrap()).unwrap()
}

#[test]
fn the_copy_counts_nowhere() {
    let mut e = engine(&rows());
    let s = view(&mut e, "snapshot", "{}", "");
    assert_eq!((&s["counts"]["packets"], &s["counts"]["receptions"]), (&json!(2), &json!(2)), "the packet once, heard once");
    let sender = s["nodes"].as_array().unwrap().iter().find(|n| n["id"] == format!("!{SENDER:08x}")).unwrap();
    assert_eq!(sender["packets"], json!(1));
    // The gateway uplinked under one root, and the sender was heard on one channel there.
    let gw = view(&mut e, "node", "{}", &format!("!{GW:08x}"));
    let topics: Vec<&str> = gw["radio"]["uplink_topics"].as_array().unwrap().iter().map(|t| t["topic"].as_str().unwrap()).collect();
    assert_eq!(topics, vec![TR]);
    let n = view(&mut e, "node", "{}", &format!("!{SENDER:08x}"));
    let heard: Vec<(&str, &str)> = n["radio"]["heard_as"].as_array().unwrap().iter().map(|h| (h["topic"].as_str().unwrap(), h["channel"].as_str().unwrap())).collect();
    assert_eq!(heard, vec![(TR, "Vestlandet")]);
    let log = view(&mut e, "packetlog", "{}", &format!("!{SENDER:08x}"));
    assert_eq!(log["own"].as_array().unwrap().len(), 1, "one packet in its log");
}

#[test]
fn filters_do_not_bring_it_back() {
    // Only the copy's channel: the uplinks that say where the gateway is at
    // home are filtered out, the copy stays out all the same.
    let mut e = engine(&rows());
    let s = view(&mut e, "snapshot", r#"{"channels":["Trøndelag"]}"#, "");
    assert_eq!(s["counts"]["packets"], json!(0));
    let s = view(&mut e, "snapshot", r#"{"channels":["Vestlandet"]}"#, "");
    assert_eq!(s["counts"]["packets"], json!(1));
}

#[test]
fn a_gateway_with_no_home_keeps_both() {
    // Without another uplink from the gateway nothing says which row the broker made.
    let mut e = engine(&rows()[1..]);
    assert_eq!(view(&mut e, "snapshot", "{}", "")["counts"]["packets"], json!(2));
}

#[test]
fn a_live_copy_draws_nothing() {
    let rows = rows();
    let mut e = engine(&rows[..2]);
    let live = |e: &mut Engine, r: &Value| -> usize { serde_json::from_str::<Vec<Vec<Value>>>(&e.transmissions(&json!([r]).to_string()).unwrap()).unwrap()[0].len() };
    assert!(live(&mut e, &rows[1]) > 0, "the uplink itself is drawn");
    assert_eq!(live(&mut e, &rows[2]), 0);
}
