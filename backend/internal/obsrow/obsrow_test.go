package obsrow

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"
)

func TestTailRoundTrip(t *testing.T) {
	gw := uint32(42)
	r := New(Fields{ID: 9, At: time.UnixMilli(1_800_000_000_123), Broker: "b", Gateway: &gw, Source: 7, Type: "position",
		Logical: []byte{1, 2}, Reception: []byte{3}, Sig: "unsigned"},
		[]byte(`{"topic_root":"msh/EU_868","position":{"lat":63.5,"lon":10.25,"precision_bits":13,"precision_known":true}}`))
	tail, err := EncodeTail(r)
	if err != nil {
		t.Fatal(err)
	}
	want, _ := json.Marshal(r)
	if got := WithID(9, tail); string(got) != string(want) {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
}

// A map report's identity and has_default_channel reach the row (version 3):
// the browser names nodes heard only through their own map reports, and
// trusts the reported preset only when a default channel proves it is used.
// Its firmware version comes too, without the build hash (version 10, D-196).
func TestMapReportRowCarriesIdentity(t *testing.T) {
	r := New(Fields{ID: 1, At: time.UnixMilli(1_800_000_000_000), Source: 7, Type: "mapreport", Sig: "not-applicable"},
		[]byte(`{"mapreport":{"role":"CLIENT_BASE","region":"EU_868","hw_model":"SEEED_XIAO_S3","long_name":"NT Motorklubb","short_name":"NTMK","modem_preset":"LONG_FAST","firmware_version":"2.7.19.bb3d6d5","online_local_nodes":1}}`))
	want := ObsMapReport{Region: "EU_868", ModemPreset: "LONG_FAST", LongName: "NT Motorklubb", ShortName: "NTMK", HwModel: "SEEED_XIAO_S3", Role: "CLIENT_BASE", FirmwareVersion: "2.7.19"}
	if r.MapReport == nil || *r.MapReport != want {
		t.Fatalf("map report %+v, want %+v", r.MapReport, want)
	}
	b, _ := json.Marshal(r)
	if bytes.Contains(b, []byte("bb3d6d5")) || bytes.Contains(b, []byte("online_local_nodes")) {
		t.Fatalf("row carries fields the browser does not use: %s", b)
	}
	// A report with nothing but a version that is none is no report.
	if r := New(Fields{ID: 2, Source: 7, Type: "mapreport", Sig: "not-applicable"}, []byte(`{"mapreport":{"firmware_version":"custom build"}}`)); r.MapReport != nil {
		t.Fatalf("map report %+v, want none", r.MapReport)
	}
}

// Firmware versions are cut to major.minor.patch; what does not start with
// one is dropped rather than grouped wrongly.
func TestShortVersion(t *testing.T) {
	for in, want := range map[string]string{
		"2.7.15.567b8ea": "2.7.15",
		"2.6.11":         "2.6.11",
		"2.8.0-alpha":    "2.8.0",
		"10.20.3000.x":   "10.20.3000",
		"":               "",
		"2.7":            "",
		"2.7.":           "",
		"v2.7.15":        "",
		"2.7.12345":      "",
		"2..1":           "",
		"custom":         "",
	} {
		if got := ShortVersion(in); got != want {
			t.Errorf("ShortVersion(%q) = %q, want %q", in, got, want)
		}
	}
}

// A NodeInfo row carries the id its key derives (D-142), never the key: on
// firmware 2.8 it equals the sender (here a made-up key, bytes 1 to 32,
// whose CRC-32 is 0x87e6ec25); a malformed key gives none.
func TestNodeInfoRowCarriesKeyID(t *testing.T) {
	const key = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="
	row := func(key string) ObsRow {
		return New(Fields{ID: 1, At: time.UnixMilli(1_800_000_000_000), Source: 0x87e6ec25, Type: "nodeinfo", Sig: "verified"},
			[]byte(`{"nodeinfo":{"long_name":"Test node","short_name":"TEST","public_key":"`+key+`"}}`))
	}
	r := row(key)
	if r.NodeInfo == nil || r.NodeInfo.KeyID == nil || *r.NodeInfo.KeyID != 0x87e6ec25 || !r.NodeInfo.HasPublicKey {
		t.Fatalf("node info %+v", r.NodeInfo)
	}
	if b, _ := json.Marshal(r); bytes.Contains(b, []byte(key[:12])) {
		t.Fatalf("row carries the key: %s", b)
	}
	if r := row("c2hvcnQ="); r.NodeInfo.KeyID != nil {
		t.Fatalf("a short key gave key id %d", *r.NodeInfo.KeyID)
	}
}

// Local statistics reach the row as their noise floor only (row format 11).
func TestLocalStatsRowCarriesNoiseFloor(t *testing.T) {
	r := New(Fields{ID: 1, At: time.UnixMilli(1_800_000_000_000), Source: 7, Type: "telemetry", Sig: "unsigned"},
		[]byte(`{"telemetry":{"kind":"local","noise_floor":-108,"uptime":60,"packets_rx":900,"rx_dupe":300}}`))
	if r.Telemetry == nil || r.Telemetry.Kind != "local" || r.Telemetry.NoiseFloor == nil || *r.Telemetry.NoiseFloor != -108 {
		t.Fatalf("telemetry %+v", r.Telemetry)
	}
	if b, _ := json.Marshal(r); bytes.Contains(b, []byte("uptime")) || bytes.Contains(b, []byte("rx_dupe")) {
		t.Fatalf("row carries counters the browser does not use: %s", b)
	}
}

// A packet sent with next-hop routing carries its next_hop byte in the row
// (row format 12); a flooded one carries none.
func TestRowCarriesNextHop(t *testing.T) {
	f := Fields{ID: 1, At: time.UnixMilli(1_800_000_000_000), Source: 7, Type: "text", Sig: "unsigned"}
	if r := New(f, []byte(`{"next_hop":171}`)); r.NextHop == nil || *r.NextHop != 171 {
		t.Fatalf("next hop %v", r.NextHop)
	}
	r := New(f, []byte(`{}`))
	if r.NextHop != nil {
		t.Fatalf("flooded packet has next hop %d", *r.NextHop)
	}
	if b, _ := json.Marshal(r); bytes.Contains(b, []byte(`"nh"`)) {
		t.Fatalf("flooded row carries nh: %s", b)
	}
}
