package main

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
)

func TestSubscriptionNamesUseProviderMetadataWithoutLeakingURL(t *testing.T) {
	address, _ := url.Parse("https://fixture.example/private-token?key=fixture-secret")
	header := http.Header{}
	header.Set("Content-Disposition", "attachment; filename=old.yaml; filename*=UTF-8''%E6%B5%8B%E8%AF%95.yml")
	header.Set("Profile-Title", "base64:"+base64.RawStdEncoding.EncodeToString([]byte("模拟服务商.yaml")))
	if got := subscriptionDisplayName(header, address); got != "模拟服务商" {
		t.Fatal(got)
	}
	header.Set("Profile-Title", "base64:!")
	if got := subscriptionDisplayName(header, address); got != "测试" {
		t.Fatal(got)
	}
	header.Del("Content-Disposition")
	if got := subscriptionDisplayName(header, address); got != "fixture.example" {
		t.Fatal(got)
	}
	if got := safeSubscriptionName("模拟\u202e订阅.yml", true); got != "模拟订阅" {
		t.Fatal(got)
	}
}

func TestSubscriptionFetchAndUsageRefreshAreSeparate(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.UserAgent(), "clash.meta") {
			t.Error("subscription request missing compatible client identifier")
		}
		w.Header().Add("Subscription-Userinfo", "upload=3; download=4")
		w.Header().Add("Subscription-Userinfo", "total=18; expire=1893456000")
		if r.URL.Path == "/broken" {
			fmt.Fprint(w, "invalid YAML")
			return
		}
		w.Header().Set("Profile-Title", "fixture")
		fmt.Fprint(w, "proxies: [{name: node, type: socks5, server: relay.example, port: 1080}]")
	}))
	defer server.Close()
	ctx := context.Background()
	saved, err := readSubscription(ctx, request{URL: server.URL + "/subscription?access=test"})
	if err != nil || saved.Name != "fixture" || len(saved.Nodes) != 1 || saved.Usage == nil || saved.Usage.Used != 7 || saved.Usage.Total != 18 {
		t.Fatalf("unexpected subscription result: %+v %v", saved, err)
	}
	body, usage, _, err := downloadSubscription(ctx, server.URL+"/broken", true)
	if err != nil || len(body) != 0 || usage == nil || usage.Total != 18 {
		t.Fatalf("usage refresh parsed or downloaded nodes: %+v %v", usage, err)
	}
	if _, err := readSubscription(ctx, request{URL: server.URL + "/broken"}); err == nil {
		t.Fatal("node refresh accepted malformed YAML")
	}
	if result := subscriptionUsage("total=20; total=99; unknown=1"); result != nil {
		t.Fatal("ambiguous or unknown fields became usage")
	}
}

func TestMihomoChecksSubscriptionBeforeSave(t *testing.T) {
	core := os.Getenv("WORKNOOK_TEST_MIHOMO")
	if core == "" {
		t.Skip("set WORKNOOK_TEST_MIHOMO to an absolute Mihomo path")
	}
	m := manager{core: core}
	ctx := context.Background()
	if err := m.validateSubscription(ctx, "proxies: [{name: node, type: socks5, server: relay.example, port: 1080}]"); err != nil {
		t.Fatal(err)
	}
	if err := m.validateSubscription(ctx, "proxies: [{name: node, type: ss, server: relay.example, port: 1080, cipher: invalid-cipher, password: example}]"); err == nil {
		t.Fatal("saved a node the configured core rejects")
	}
}
