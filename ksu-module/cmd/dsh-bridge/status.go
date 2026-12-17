package main

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

// bridgeState is the small slice of runtime state the local config page shows.
// It is deliberately tiny: the page exists so a phone-only user can read status
// and change the endpoint/token without a desktop, not as a second control plane.
var bridgeState struct {
	mu       sync.RWMutex
	live     bool
	lastErr  string
	started  time.Time
	endpoint string
}

// setLive records whether a bridge connection is currently up.
func setLive(client *wsClient) {
	bridgeState.mu.Lock()
	bridgeState.live = client != nil
	if client != nil {
		bridgeState.started = time.Now()
	}
	bridgeState.mu.Unlock()
}

// setLastError records the reason the last connection attempt ended. nil clears
// it, which is what a successful handshake does.
func setLastError(err error) {
	bridgeState.mu.Lock()
	if err == nil {
		bridgeState.lastErr = ""
	} else {
		bridgeState.lastErr = err.Error()
	}
	bridgeState.mu.Unlock()
}

// startConfigUI serves a one-page console on 127.0.0.1. It returns the address it
// actually bound, so the log line can print the real port when :0 was requested.
func startConfigUI(addr, configPath string) (string, error) {
	if addr == "" {
		return "", fmt.Errorf("disabled")
	}
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return "", err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			handleConfigSave(w, r, configPath)
			return
		}
		renderConfigPage(w, configPath)
	})
	go func() {
		_ = http.Serve(listener, mux)
	}()
	return listener.Addr().String(), nil
}

func handleConfigSave(w http.ResponseWriter, r *http.Request, configPath string) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	cfg, err := loadConfig(configPath)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if v := strings.TrimSpace(r.FormValue("endpoint")); v != "" {
		cfg.Endpoint = v
	}
	if v := strings.TrimSpace(r.FormValue("token")); v != "" {
		cfg.Token = v
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if err := os.WriteFile(configPath, data, 0o600); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	renderConfigPageWith(w, configPath, "已保存，桥正在用新配置重连")
	// The supervisor (service.sh) restarts the bridge, so exiting is the cleanest
	// way to pick up the new endpoint without a second reload code path.
	go func() {
		time.Sleep(400 * time.Millisecond)
		os.Exit(0)
	}()
}

func renderConfigPage(w http.ResponseWriter, configPath string) {
	renderConfigPageWith(w, configPath, "")
}

func renderConfigPageWith(w http.ResponseWriter, configPath, flash string) {
	cfg, _ := loadConfig(configPath)
	bridgeState.mu.RLock()
	live, lastErr, started := bridgeState.live, bridgeState.lastErr, bridgeState.started
	bridgeState.mu.RUnlock()

	state, uptime := "未连接", "-"
	if live {
		state = "已连接"
		uptime = time.Since(started).Truncate(time.Second).String()
	}
	mode := strings.TrimSpace(readSmallFile(adbModePath))
	if mode == "" {
		mode = "off"
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprintf(w, `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1">
<title>手机桥</title>
<style>body{font:15px/1.5 system-ui;margin:1.2rem;max-width:34rem}
dt{color:#666;font-size:.85rem}dd{margin:0 0 .7rem}
input{width:100%%;padding:.5rem;box-sizing:border-box}
button{padding:.6rem 1.2rem;margin-top:.8rem}
.note{background:#eef;padding:.5rem .8rem;border-radius:6px}</style>
<h2>手机桥</h2>
%s
<dl>
<dt>连接</dt><dd>%s（%s）</dd>
<dt>最近错误</dt><dd>%s</dd>
<dt>无弹窗 ADB</dt><dd>%s</dd>
</dl>
<form method=post>
<dt>WS 地址</dt><dd><input name=endpoint value="%s" placeholder="ws://example.com/dsh-go/phone"></dd>
<dt>配对码</dt><dd><input name=token value="" placeholder="留空则不修改"></dd>
<button>保存并重连</button>
</form>
<p class=note>改完保存，桥会退出并让守护进程用新配置重连。</p>
`, flashHTML(flash), state, uptime, emptyDash(lastErr), mode, htmlAttr(cfg.Endpoint))
}

func flashHTML(flash string) string {
	if flash == "" {
		return ""
	}
	return fmt.Sprintf("<p class=note>%s</p>", htmlAttr(flash))
}

func emptyDash(s string) string {
	if strings.TrimSpace(s) == "" {
		return "-"
	}
	return htmlAttr(s)
}

// htmlAttr escapes text for both element content and quoted attribute values.
func htmlAttr(s string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&#39;")
	return r.Replace(s)
}
