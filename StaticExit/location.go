package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/netip"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var errLocation = errors.New("出口归属地查询失败。")
var countryCode = regexp.MustCompile("^[A-Z]{2}$")
var nonPublicRanges = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001:db8::/32"), netip.MustParsePrefix("3fff::/20"),
}

func locationIP(ip string) bool {
	addr, err := netip.ParseAddr(ip)
	addr = addr.Unmap()
	if err != nil || addr.Zone() != "" || !addr.IsGlobalUnicast() || addr.IsPrivate() {
		return false
	}
	for _, block := range nonPublicRanges {
		if block.Contains(addr) {
			return false
		}
	}
	return !addr.Is6() || netip.MustParsePrefix("2000::/3").Contains(addr)
}

func cleanPlace(place exitLocation) bool {
	for _, v := range []string{place.Country, place.City, place.Region} {
		if utf8.RuneCountInString(v) > 100 || strings.IndexFunc(v, func(r rune) bool { return unicode.Is(unicode.C, r) }) >= 0 {
			return false
		}
	}
	return strings.TrimSpace(place.Country+place.City+place.Region) != ""
}

type placeResult struct {
	place       exitLocation
	code        string
	lat, lon    float64
	coordinates bool
}

func (p placeResult) near(q placeResult) bool {
	if !p.coordinates || !q.coordinates || p.code == "" || p.code != q.code {
		return false
	}
	const radians = math.Pi / 180
	dLat, dLon := math.Sin((p.lat-q.lat)*radians/2), math.Sin((p.lon-q.lon)*radians/2)
	a := dLat*dLat + math.Cos(p.lat*radians)*math.Cos(q.lat*radians)*dLon*dLon
	return 12742*math.Asin(math.Sqrt(math.Min(1, a))) <= 150
}

func requestPlace(ctx context.Context, client *http.Client, ip string, localized bool) *placeResult {
	endpoint := "https://ipinfo.io/" + ip + "/json"
	if localized {
		endpoint = "https://ipwho.is/" + ip + "?lang=zh-CN&fields=success,ip,country,country_code,region,city,latitude,longitude,timezone"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16385))
	if err != nil || len(body) > 16384 || !utf8.Valid(body) {
		return nil
	}
	var v struct {
		IP, Country, Region, City, Loc string
		Success, Bogon                 bool
		CountryCode                    string `json:"country_code"`
		Latitude, Longitude            *float64
		Timezone                       json.RawMessage
	}
	if json.Unmarshal(body, &v) != nil || v.IP != ip || v.Bogon || localized && !v.Success {
		return nil
	}
	result := &placeResult{place: exitLocation{City: v.City, Region: v.Region}, code: v.Country}
	if localized {
		result.place.Country = v.Country
		result.code = v.CountryCode
		var zone struct{ ID string }
		if json.Unmarshal(v.Timezone, &zone) == nil && validZone(zone.ID) {
			result.place.Timezone = zone.ID
		}
		if v.Latitude != nil && v.Longitude != nil {
			result.lat, result.lon, result.coordinates = *v.Latitude, *v.Longitude, true
		}
	} else if lat, lon, ok := strings.Cut(v.Loc, ","); ok {
		x, e1 := strconv.ParseFloat(lat, 64)
		y, e2 := strconv.ParseFloat(lon, 64)
		result.lat, result.lon, result.coordinates = x, y, e1 == nil && e2 == nil
	}
	if !cleanPlace(result.place) || result.code != "" && !countryCode.MatchString(result.code) {
		return nil
	}
	result.coordinates = result.coordinates && math.Abs(result.lat) <= 90 && math.Abs(result.lon) <= 180
	result.place.Country = strings.TrimSpace(result.place.Country)
	result.place.Region = strings.TrimSpace(result.place.Region)
	result.place.City = strings.TrimSpace(result.place.City)
	return result
}

func resolvePlace(ctx context.Context, client *http.Client, ip string) (exitLocation, error) {
	if !locationIP(ip) {
		return exitLocation{}, errLocation
	}
	primary := make(chan *placeResult, 1)
	go func() { primary <- requestPlace(ctx, client, ip, false) }()
	local := requestPlace(ctx, client, ip, true)
	first := <-primary
	if local != nil && (first == nil || first.near(*local)) {
		return local.place, nil
	}
	if first == nil {
		return exitLocation{}, errLocation
	}
	first.place.Country = first.code
	if local != nil {
		if local.code == first.code && local.place.Country != "" {
			first.place.Country = local.place.Country
		}
		first.place.Timezone = local.place.Timezone
	}
	return first.place, nil
}

func lookupLocation(ctx context.Context, ip string) (exitLocation, error) {
	client := &http.Client{Transport: &http.Transport{}, Timeout: 5500 * time.Millisecond, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	defer client.CloseIdleConnections()
	return resolvePlace(ctx, client, ip)
}

type placeEntry struct {
	Place              exitLocation
	Fetched, Attempted time.Time
}

type placeLookup func(context.Context, string) (exitLocation, error)

func locationCache(dir string, fetch placeLookup) placeLookup {
	if !filepath.IsAbs(dir) {
		return fetch
	}
	file := filepath.Join(dir, "exit-locations.json")
	return func(ctx context.Context, ip string) (exitLocation, error) {
		if !locationIP(ip) {
			return exitLocation{}, errLocation
		}
		now := time.Now()
		entries := map[string]placeEntry{}
		if saved, err := readSettingsFile[map[string]placeEntry](file); err == nil && saved != nil && len(*saved) <= 64 {
			for key, row := range *saved {
				if !locationIP(key) || row.Attempted.After(now) || now.Sub(row.Attempted) > 30*24*time.Hour {
					continue
				}
				if row.Fetched.After(now) || now.Sub(row.Fetched) > 30*24*time.Hour || !cleanPlace(row.Place) {
					row.Place = exitLocation{}
					row.Fetched = time.Time{}
				}
				if !validZone(row.Place.Timezone) {
					row.Place.Timezone = ""
				}
				entries[key] = row
			}
		}
		item := entries[ip]
		fresh := now.Sub(item.Fetched) <= 7*24*time.Hour
		if fresh && item.Place.Timezone != "" {
			return item.Place, nil
		}
		if now.Sub(item.Attempted) >= 5*time.Minute {
			place, err := fetch(ctx, ip)
			if ctx.Err() != nil {
				return exitLocation{}, ctx.Err()
			}
			item.Attempted = now
			if err == nil {
				item.Fetched, item.Place = now, place
				fresh = true
			}
			entries[ip] = item
			if len(entries) > 64 {
				oldest := ip
				for key, row := range entries {
					if row.Attempted.Before(entries[oldest].Attempted) {
						oldest = key
					}
				}
				delete(entries, oldest)
			}
			_ = writeSettingsFile(file, entries)
		}
		if item.Fetched.IsZero() {
			return exitLocation{}, errLocation
		}
		item.Place.Stale = !fresh
		if !fresh {
			item.Place.Timezone = ""
		}
		return item.Place, nil
	}
}
