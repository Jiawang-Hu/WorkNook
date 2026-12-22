package main

import (
	"context"
	"errors"
	"fmt"
	"path"
	"strings"
	"time"

	"go.yaml.in/yaml/v3"
)

type vergeSubscription struct {
	subscription
	ID      string `json:"vergeID"`
	Name    string `json:"name"`
	URL     string `json:"url"`
	Relay   string `json:"relay,omitempty"`
	Updated string `json:"updated,omitempty"`
}

type vergeImport struct {
	Subscriptions []vergeSubscription `json:"subscriptions"`
	Current       string              `json:"current,omitempty"`
	Exit          *exit               `json:"exit,omitempty"`
}

func importVerge(ctx context.Context, files map[string]string) (vergeImport, error) {
	var imported vergeImport
	var manifest struct {
		Current string `yaml:"current"`
		Items   []struct {
			ID                    string `yaml:"uid"`
			Name, Type, File, URL string
			Updated               int64
			Extra                 map[string]int64
			Selected              []struct{ Now string }
		} `yaml:"items"`
	}
	metadata := files["profiles.yaml"]
	_, standalone := files["active.json"]
	if !standalone && (len(metadata) == 0 || len(metadata) > maxDocument || yaml.Unmarshal([]byte(metadata), &manifest) != nil) {
		return imported, errors.New("请选择包含 profiles.yaml 和 profiles 文件夹的 Clash Verge 数据目录。")
	}
	if len(manifest.Items) > 1000 {
		return imported, errors.New("Clash Verge 配置条目过多。")
	}
	seen := make(map[string]bool)
	for _, item := range manifest.Items {
		if item.Type != "local" && item.Type != "remote" {
			continue
		}
		if item.ID == "" || seen[item.ID] || item.File == "" || path.Base(item.File) != item.File || strings.Contains(item.File, `\`) {
			return imported, errors.New("Clash Verge 配置的资料标识或文件名无效。")
		}
		seen[item.ID] = true
		cached, err := readSubscription(ctx, request{Text: files["profiles/"+item.File]})
		if err != nil {
			return imported, fmt.Errorf("第 %d 个 Clash Verge 订阅无法迁移。", len(imported.Subscriptions)+1)
		}
		name := shortLocation(item.Name)
		if name == "" {
			name = "导入订阅"
		}
		row := vergeSubscription{subscription: cached, ID: item.ID, Name: name}
		if item.Type == "remote" {
			if address, err := subscriptionURL(item.URL); err == nil {
				row.URL = address.String()
			}
		}
		var counters []string
		for key, value := range item.Extra {
			counters = append(counters, fmt.Sprintf("%s=%d", key, value))
		}
		row.Usage = subscriptionUsage(strings.Join(counters, ";"))
		if item.Updated > 0 && item.Updated < 253402300799 {
			row.Updated = time.Unix(item.Updated, 0).UTC().Format(time.RFC3339)
		}
		row.Relay = row.Nodes[0].Name
	selection:
		for _, chosen := range item.Selected {
			for _, candidate := range row.Nodes {
				if candidate.Name == chosen.Now {
					row.Relay = candidate.Name
					break selection
				}
			}
		}
		imported.Subscriptions = append(imported.Subscriptions, row)
	}
	imported.Current = manifest.Current
	runtime, ok := files["clash-verge.yaml"]
	if standalone {
		runtime, ok = files["active.json"]
	}
	if ok {
		var active struct {
			Proxies []struct {
				Name, Type, Server, Username, Password string
				Port                                   int
				TLS                                    bool
			}
			Groups []struct {
				Name    string
				Proxies []string
			} `yaml:"proxy-groups"`
		}
		if len(runtime) > maxDocument || yaml.Unmarshal([]byte(runtime), &active) != nil {
			return vergeImport{}, errors.New("无法读取运行配置，迁移已取消。")
		}
		for _, group := range active.Groups {
			if group.Name != "静态IP机场中转" || len(group.Proxies) != 1 {
				continue
			}
			for i, sub := range imported.Subscriptions {
				if sub.ID != imported.Current {
					continue
				}
				for _, node := range sub.Nodes {
					if node.Name == group.Proxies[0] {
						imported.Subscriptions[i].Relay = node.Name
					}
				}
			}
			break
		}
		for _, proxy := range active.Proxies {
			if proxy.Name != "静态IP出口" || (proxy.Type != "socks5" && proxy.Type != "http") {
				continue
			}
			profile := &exit{Name: proxy.Server, Server: proxy.Server, Port: proxy.Port, Username: proxy.Username, Password: proxy.Password}
			if err := profile.validate(); err != nil {
				return vergeImport{}, err
			}
			profile.Protocol = proxy.Type
			if proxy.Type == "http" && proxy.TLS {
				profile.Protocol = "https"
			}
			imported.Exit = profile
			break
		}
	}
	if len(imported.Subscriptions) == 0 && imported.Exit == nil {
		return imported, errors.New("目录里没有可迁移的订阅或静态出口。")
	}
	return imported, nil
}
