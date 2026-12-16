package weather

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/868-no/map/internal/upstream"
)

// DefaultBaseURL is MET Norway's OPeNDAP root, holding the MET Nordic
// analysis archive (metpparchive) with its last three days (metpplatest),
// and MEPS runs (meps25epsarchive).
const DefaultBaseURL = "https://thredds.met.no/thredds/dodsC"

// Attribution is what MET Norway's licence (CC BY 4.0) asks for.
const Attribution = "Weather: MET Nordic analysis and MEPS from MET Norway (CC BY 4.0)"

// Hour is the weather in one cell for one hour; nil where MET Norway has no value.
type Hour struct {
	T           time.Time `json:"t" doc:"Valid time (UTC, on the hour)"`
	TempC       *float64  `json:"temp_c,omitempty" doc:"Air temperature 2 m above ground, °C"`
	PrecipMM    *float64  `json:"precip_mm,omitempty" doc:"Precipitation in the hour before t, mm"`
	HumidityPct *float64  `json:"humidity_pct,omitempty" doc:"Relative humidity 2 m above ground, %"`
	CloudPct    *float64  `json:"cloud_pct,omitempty" doc:"Cloud cover, %"`
	SunWM2      *float64  `json:"sun_wm2,omitempty" doc:"Sunlight reaching the ground (downwelling shortwave radiation), mean over the hour before t, W/m²"`
	WindMS      *float64  `json:"wind_ms,omitempty" doc:"Wind speed 10 m above ground, m/s"`
	GustMS      *float64  `json:"gust_ms,omitempty" doc:"Strongest gust 10 m above ground, m/s, from the first hours of a MEPS forecast run (the analysis has none)"`
	FogPct      *float64  `json:"fog_pct,omitempty" doc:"Share of the area around the point in fog at t, %, from the same MEPS forecast run as the gust (the analysis has none)"`
}

const (
	freshFor   = 3 * time.Hour    // fresh hours may still be re-analysed, or not be published yet
	freshTTL   = 20 * time.Minute // how long a fresh hour is reused
	missingTTL = 10 * time.Minute // a fresh hour not yet published
	gustsFor   = 12 * time.Hour   // MEPS runs reach the archive hours late: an hour without a gust is asked again until then
	goneTTL    = 6 * time.Hour    // an old hour missing from the archive
	maxEntries = 200_000          // cached hours, about 20 MB
	maxQueue   = 20_000           // hours waiting to be fetched, in each of the two queues
	// Hours one visitor may have waiting. Visitors are served in turn, an
	// hour each, so one asking for much delays others by little (D-141).
	maxPerClient = 5_000
	// The archive answers 429 to more than one request at a time, so one
	// worker fetches every hour in turn, pausing Interval between requests.
	defaultInterval = 100 * time.Millisecond
	maxRuns         = 50_000 // cached MEPS runs (gusts and fog per cell)
	defaultBackoff  = 30 * time.Second
	// metpplatest keeps the last 72 analysis hours; hours younger than this
	// are looked for there when the archive lacks them (it is sometimes down
	// for days while metpplatest stays up).
	latestFor = 66 * time.Hour
)

// SettledAfter is how long after an hour the hour may still change: past
// it, an hour is never asked for again.
const SettledAfter = gustsFor

// Client fetches hours in the background and serves them from memory.
// Create it with New and start its worker with Run.
type Client struct {
	HTTP      *http.Client
	BaseURL   string
	UserAgent string
	Now       func() time.Time
	Interval  time.Duration // between upstream requests
	Store     *Store        // where fetched hours are kept; nil: memory only
	Log       *slog.Logger

	mu    sync.Mutex
	cache *upstream.Cache[key, entry]
	// Hours to fetch: what visitors (Protect's client key) asked for first,
	// each visitor's in turn, then what Keep queued. An hour stays queued
	// until it is in memory.
	queue *upstream.Queue[key]
	runs  map[runKey]runEntry
	wake  chan struct{}
}

// runKey is one MEPS run at one MEPS cell.
type runKey struct {
	c   Cell
	run int64 // Unix hour of the run
}

// runEntry holds a run's gusts and fog by lead hour (NaN: none), or that the
// archive lacked it until expires.
type runEntry struct {
	gusts   []float64 // m/s; nil: the archive lacks the run
	fog     []float64 // share of the cell, 0 to 1
	expires time.Time // zero: never
}

type key struct {
	c Cell
	h int64 // Unix hour
}

func (k key) t() time.Time { return time.Unix(k.h*3600, 0).UTC() }

type entry struct {
	h       Hour
	missing bool
	expires time.Time // zero: never
}

// expiry is when an hour fetched at `fetched` should be asked for again:
// never once it had settled, sooner while it was fresh, not yet published or
// still waiting for its MEPS run.
func expiry(h Hour, fetched time.Time, missing bool) time.Time {
	age := fetched.Sub(h.T)
	switch {
	case missing && age < freshFor:
		return fetched.Add(missingTTL)
	case missing:
		return fetched.Add(goneTTL)
	case age < freshFor:
		return fetched.Add(freshTTL)
	case h.GustMS == nil && age < gustsFor:
		return fetched.Add(missingTTL)
	}
	return time.Time{}
}

func (e entry) valid(now time.Time) bool { return e.expires.IsZero() || now.Before(e.expires) }

func New(baseURL, userAgent string) *Client {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	return &Client{HTTP: &http.Client{Timeout: 15 * time.Second}, BaseURL: strings.TrimRight(baseURL, "/"), UserAgent: userAgent,
		Interval: defaultInterval, cache: upstream.NewCache[key, entry](maxEntries),
		queue: upstream.NewQueue[key](maxPerClient, maxQueue, maxQueue), runs: map[runKey]runEntry{}, wake: make(chan struct{}, 1)}
}

func (c *Client) now() time.Time {
	if c.Now != nil {
		return c.Now().UTC()
	}
	return time.Now().UTC()
}

// Series returns the known hours in [start, end) for a cell, oldest first,
// leaving out hours the analysis lacks. Hours neither in memory nor in the
// store are queued for the worker ahead of background work, newest first,
// and reported as incomplete: asking again later fills them in.
func (c *Client) Series(ctx context.Context, cell Cell, start, end time.Time) (hours []Hour, incomplete bool) {
	return c.SeriesFor(ctx, "", cell, start, end)
}

// SeriesFor is Series for one visitor: its missing hours wait in its own
// queue, served in turn with other visitors' (D-141).
func (c *Client) SeriesFor(ctx context.Context, client string, cell Cell, start, end time.Time) (hours []Hour, incomplete bool) {
	return c.series(ctx, client, cell, start, end, true)
}

// Keep fills the weather of the cells sites returns, over the span before
// now, whenever every elapses, so visitors find it ready (D-133). It runs
// until ctx ends; visitors' requests go first.
func (c *Client) Keep(ctx context.Context, every, span time.Duration, sites func(context.Context) ([]Cell, error)) {
	for {
		cells, err := sites(ctx)
		if err != nil {
			c.warn("weather sites failed", err)
		}
		// A day at a time across all cells, newest first: every site gets its
		// latest days before any gets its oldest.
		now := c.now()
		for d := time.Duration(0); d < span; d += 24 * time.Hour {
			for _, cell := range cells {
				c.series(ctx, "", cell, now.Add(-min(d+24*time.Hour, span)), now.Add(-d), false)
			}
		}
		select {
		case <-time.After(every):
		case <-ctx.Done():
			return
		}
	}
}

func (c *Client) series(ctx context.Context, client string, cell Cell, start, end time.Time, urgent bool) (hours []Hour, incomplete bool) {
	first := start.UTC().Truncate(time.Hour)
	if first.Before(start) {
		first = first.Add(time.Hour)
	}
	now := c.now()
	// Hours not yet over have no analysis.
	var ks []key
	for t := first; t.Before(end) && !t.After(now); t = t.Add(time.Hour) {
		ks = append(ks, key{cell, t.Unix() / 3600})
	}
	if len(ks) == 0 {
		return nil, false
	}
	if lo, hi, ok := c.unknown(ks, now); ok && c.Store != nil {
		rows, err := c.Store.load(ctx, cell, lo.t(), hi.t().Add(time.Hour))
		if err != nil {
			c.warn("weather store read failed", err)
		}
		c.mu.Lock()
		for _, r := range rows {
			k := key{cell, r.h.T.Unix() / 3600}
			if e, ok := c.cache.Get(k); ok && e.valid(now) {
				// Memory is as new as the store or newer, and may hold what
				// was deliberately not stored (an hour whose gust failed).
				continue
			}
			exp := expiry(r.h, r.fetched, r.missing)
			if r.old {
				exp = r.fetched // already due: lacks what this version fetches
			}
			c.cache.Put(k, entry{r.h, r.missing, exp})
		}
		c.mu.Unlock()
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	var want []key
	for _, k := range ks {
		e, ok := c.cache.Get(k)
		if !ok || !e.valid(now) {
			want = append(want, k)
			incomplete = true
			if !ok {
				continue
			}
		}
		if !e.missing {
			hours = append(hours, e.h)
		}
	}
	for i := len(want) - 1; i >= 0; i-- {
		// A visitor's hour already waiting in the background queue is queued
		// again in front; the worker skips whichever copy comes second. An
		// hour already waiting (for anyone) is not added again: browsers
		// re-poll every few seconds while incomplete.
		k := want[i]
		if urgent {
			c.queue.PushUrgent(client, k)
		} else {
			c.queue.PushBackground(k)
		}
	}
	if len(want) > 0 {
		select {
		case c.wake <- struct{}{}:
		default:
		}
	}
	return hours, incomplete
}

// pending is how many hours wait in the queues.
func (c *Client) pending() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.queue.Len()
}

// unknown is the first and last of ks (in order) missing from memory or
// outdated there and not queued; ok false when there are none. A queued hour
// was looked up in the store when it was queued and stays queued until it is
// in memory (Run): browsers re-polling do not look it up again.
func (c *Client) unknown(ks []key, now time.Time) (lo, hi key, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, k := range ks {
		if e, cached := c.cache.Get(k); (!cached || !e.valid(now)) && c.queue.State(k) == upstream.None {
			if !ok {
				lo, ok = k, true
			}
			hi = k
		}
	}
	return lo, hi, ok
}

func (c *Client) warn(msg string, err error) {
	if c.Log != nil {
		c.Log.Warn(msg, "err", err)
	}
}

// Run fetches queued hours one at a time until ctx ends. A failed hour is
// dropped from the queue; the next request for it queues it again.
func (c *Client) Run(ctx context.Context) {
	for {
		c.mu.Lock()
		var k key
		ok := false
		for !ok {
			var more bool
			if k, more = c.queue.Pop(); !more {
				break
			}
			// Skip a copy whose hour was fetched (through its other copy) or
			// loaded from the store since it was queued.
			if e, cached := c.cache.Get(k); cached && e.valid(c.now()) {
				c.queue.Done(k)
				continue
			}
			ok = c.queue.State(k) != upstream.None
		}
		c.mu.Unlock()
		if !ok {
			select {
			case <-c.wake:
				continue
			case <-ctx.Done():
				return
			}
		}
		h, missing, gustFailed, wait, err := c.fetch(ctx, k.c, k.t())
		now := c.now()
		c.mu.Lock()
		c.queue.Done(k)
		kept := false
		if err == nil {
			exp := expiry(h, now, missing)
			if gustFailed {
				// Not "no run has it": ask again soon, whatever the hour's age.
				exp = now.Add(missingTTL)
			}
			// An hour we hold that upstream now lacks stays as it is, and is
			// asked for again later: when MET Norway's datasets are away the
			// server answers 404 for every hour, and hours due again (stored
			// by an older version, or still fresh) must not be lost to that.
			if old, ok := c.cache.Get(k); ok && missing && !old.missing {
				h, missing, exp, kept = old.h, false, now.Add(goneTTL), true
			}
			c.cache.Put(k, entry{h, missing, exp})
		}
		c.mu.Unlock()
		// An hour whose gust request failed is not stored: an old hour
		// stored without a gust counts as settled and would never get it.
		// Nor is an hour kept over a missing answer: its row stands.
		if err == nil && !gustFailed && !kept && c.Store != nil {
			if err := c.Store.save(ctx, k.c, stored{h: h, missing: missing, fetched: now}); err != nil {
				c.warn("weather store write failed", err)
			}
		}
		select {
		case <-time.After(max(wait, c.Interval)):
		case <-ctx.Done():
			return
		}
	}
}

// get reads single values from an OPeNDAP ASCII URL; missing is true when
// the file does not exist (not yet, or never, published), and wait is how
// long to hold off when the server asks us to.
func (c *Client) get(ctx context.Context, url string) (vals map[string][]float64, missing bool, wait time.Duration, err error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, false, 0, err
	}
	if c.UserAgent != "" {
		req.Header.Set("User-Agent", c.UserAgent)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, false, 0, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		return nil, true, 0, nil
	case http.StatusTooManyRequests, http.StatusServiceUnavailable:
		wait = defaultBackoff
		if s, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && s > 0 {
			wait = time.Duration(s) * time.Second
		}
		return nil, false, wait, fmt.Errorf("weather: upstream status %d", resp.StatusCode)
	default:
		return nil, false, 0, fmt.Errorf("weather: upstream status %d", resp.StatusCode)
	}
	vals, err = parseASCII(io.LimitReader(resp.Body, 64<<10))
	return vals, false, 0, err
}

// index is an OPeNDAP hyperslab of single indices, URL-escaped: [a][b]...
func index(is ...int) string {
	var b strings.Builder
	for _, i := range is {
		fmt.Fprintf(&b, "%%5B%d%%5D", i)
	}
	return b.String()
}

func round2(v float64) *float64 {
	v = math.Round(v*100) / 100
	return &v
}

// fetch reads one hour at one analysis cell, from the archive or, for a
// recent hour it lacks, metpplatest, and its gust from MEPS; missing is true
// when neither has a file for that hour, gustFailed when the
// gust request failed (rather than no run having the hour).
func (c *Client) fetch(ctx context.Context, cell Cell, t time.Time) (h Hour, missing, gustFailed bool, wait time.Duration, err error) {
	at := index(0, cell.Y, cell.X)
	vars := []string{"air_temperature_2m", "precipitation_amount", "relative_humidity_2m", "cloud_area_fraction", "wind_speed_10m",
		"integral_of_surface_downwelling_shortwave_flux_in_air_wrt_time"}
	q := make([]string, len(vars))
	for i, v := range vars {
		q[i] = v + at
	}
	url := func(dir string) string {
		return fmt.Sprintf("%s/%s/met_analysis_1_0km_nordic_%s.nc.ascii?%s", c.BaseURL, dir, t.Format("20060102T15Z"), strings.Join(q, ","))
	}
	vals, missing, wait, err := c.get(ctx, url("metpparchive/"+t.Format("2006/01/02")))
	if err == nil && missing && c.now().Sub(t) < latestFor {
		select {
		case <-time.After(c.Interval):
		case <-ctx.Done():
			return Hour{T: t}, false, false, 0, ctx.Err()
		}
		vals, missing, wait, err = c.get(ctx, url("metpplatest"))
	}
	if err != nil || missing {
		return Hour{T: t}, missing, false, wait, err
	}
	h = Hour{T: t}
	if v, ok := first(vals, "air_temperature_2m"); ok {
		h.TempC = round2(v - 273.15)
	}
	if v, ok := first(vals, "precipitation_amount"); ok {
		h.PrecipMM = round2(math.Max(v, 0))
	}
	if v, ok := first(vals, "relative_humidity_2m"); ok {
		h.HumidityPct = round2(math.Min(math.Max(v, 0), 1) * 100)
	}
	if v, ok := first(vals, "cloud_area_fraction"); ok {
		h.CloudPct = round2(math.Min(math.Max(v, 0), 1) * 100)
	}
	if v, ok := first(vals, "integral_of_surface_downwelling_shortwave_flux_in_air_wrt_time"); ok {
		h.SunWM2 = round2(math.Max(v, 0) / 3600) // W s/m² over the hour
	}
	if v, ok := first(vals, "wind_speed_10m"); ok {
		h.WindMS = round2(math.Max(v, 0))
	}
	// A failed gust request keeps the analysis hour without its gust, marked
	// so that the hour is asked again soon and not stored as settled
	// (whatever its age). The wait still holds.
	h.GustMS, h.FogPct, wait, err = c.gust(ctx, cell, t)
	if err != nil && ctx.Err() == nil {
		c.warn("weather gust failed", err)
		return h, false, true, wait, nil
	}
	return h, false, false, wait, err
}

// gust is the strongest gust in the hour before t at a cell, and the share
// of the cell in fog at t (D-232), from the latest MEPS run in the archive
// that covers t with one of its first hours: runs start every 3 h and reach
// the archive hours late. One request reads a run's first hours at once, so
// the hours after reuse it. Nil when no run has them yet.
func (c *Client) gust(ctx context.Context, cell Cell, t time.Time) (gust, fog *float64, wait time.Duration, err error) {
	mc, ok := meps.cell(analysis.centre(cell))
	if !ok {
		return nil, nil, 0, nil
	}
	run := t.Truncate(3 * time.Hour)
	for range 3 {
		lead := int(t.Sub(run) / time.Hour)
		e, wait, err := c.run(ctx, mc, run)
		if err != nil {
			return nil, nil, wait, err
		}
		if e.gusts != nil {
			// The run is there: what it lacks for this hour stays unknown.
			if lead < len(e.gusts) && !math.IsNaN(e.gusts[lead]) {
				gust = round2(e.gusts[lead])
			}
			if lead < len(e.fog) && !math.IsNaN(e.fog[lead]) {
				fog = round2(math.Min(math.Max(e.fog[lead], 0), 1) * 100)
			}
			return gust, fog, 0, nil
		}
		run = run.Add(-3 * time.Hour)
	}
	return nil, nil, 0, nil
}

// runLeads are the lead hours read from a run: enough for an hour two runs back.
const runLeads = 9

// run is a MEPS run's gusts and fog at a cell by lead hour, its gusts nil
// when the archive does not have the run (yet).
func (c *Client) run(ctx context.Context, mc Cell, run time.Time) (runEntry, time.Duration, error) {
	k := runKey{mc, run.Unix() / 3600}
	now := c.now()
	c.mu.Lock()
	e, ok := c.runs[k]
	c.mu.Unlock()
	if ok && (e.expires.IsZero() || now.Before(e.expires)) {
		return e, 0, nil
	}
	select {
	case <-time.After(c.Interval):
	case <-ctx.Done():
		return runEntry{}, 0, ctx.Err()
	}
	at := fmt.Sprintf("%%5B0:%d%%5D%s", runLeads-1, index(0, mc.Y, mc.X))
	vals, missing, wait, err := c.get(ctx, fmt.Sprintf("%s/meps25epsarchive/%s/meps_det_2_5km_%s.nc.ascii?x_wind_gust_10m%s,y_wind_gust_10m%s,fog_area_fraction%s",
		c.BaseURL, run.Format("2006/01/02"), run.Format("20060102T15Z"), at, at, at))
	if err != nil {
		return runEntry{}, wait, err
	}
	e = runEntry{expires: now.Add(missingTTL)}
	if !missing {
		// A vector in the grid's axes: its length is the gust speed.
		x, y := vals["x_wind_gust_10m"], vals["y_wind_gust_10m"]
		e = runEntry{gusts: make([]float64, min(len(x), len(y))), fog: vals["fog_area_fraction"]}
		for i := range e.gusts {
			e.gusts[i] = math.Hypot(x[i], y[i])
		}
	}
	c.mu.Lock()
	if len(c.runs) >= maxRuns {
		clear(c.runs)
	}
	c.runs[k] = e
	c.mu.Unlock()
	return e, 0, nil
}

// parseASCII reads an OPeNDAP ASCII response of grids: a line
// "name.name[n]..." followed by lines "[i]..., v[, v...]" holding the values
// in order, up to a blank line. NaN values stay NaN.
func parseASCII(r io.Reader) (map[string][]float64, error) {
	out := map[string][]float64{}
	sc := bufio.NewScanner(r)
	var grid string
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			grid = ""
			continue
		}
		if name, _, ok := strings.Cut(line, "."); ok && strings.HasPrefix(line[len(name)+1:], name+"[") {
			grid = name
			continue
		}
		if i := strings.LastIndex(line, "], "); grid != "" && strings.HasPrefix(line, "[") && i > 0 {
			for _, f := range strings.Split(line[i+3:], ", ") {
				v, err := strconv.ParseFloat(strings.TrimSpace(f), 64)
				if err != nil || math.IsInf(v, 0) {
					v = math.NaN()
				}
				out[grid] = append(out[grid], v)
			}
		}
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, errors.New("weather: no values in upstream response")
	}
	return out, nil
}

// first is a grid's first value, if it has one that is a number.
func first(vals map[string][]float64, name string) (float64, bool) {
	if v := vals[name]; len(v) > 0 && !math.IsNaN(v[0]) {
		return v[0], true
	}
	return 0, false
}
