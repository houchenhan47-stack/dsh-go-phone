package main

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gorilla/websocket"

	"dsh-go-ksu/internal/adbclient"
	"dsh-go-ksu/internal/execx"
	"dsh-go-ksu/internal/screen"
)

var version = "ksu-1.3.0"

type Config struct {
	Endpoint string `json:"endpoint"`
	Token    string `json:"token"`
	Name     string `json:"name"`
	Insecure bool   `json:"insecure"`
	// DNS pins the resolvers used for the bridge endpoint. Android's netd keeps
	// DNS to itself and root on KernelSU resolves through ::1:53, which is
	// refused, so a fresh dial dies on "lookup ... connection refused".
	DNS []string `json:"dns"`
	// Resolve pins hostnames to literal IPs, e.g. {"dsh.example.com":"1.2.3.4"}.
	Resolve map[string]string `json:"resolve"`
	// AdbPort is where the module's own adbd listens (service.adb.tcp.port).
	AdbPort int `json:"adbPort"`
	// AdbKey is the private key used to authenticate against that adbd. It must
	// match a key already listed in /data/misc/adb/adb_keys.
	AdbKey string `json:"adbKey"`
}

// defaultDNS runs when the config does not name resolvers.
var defaultDNS = []string{"223.5.5.5:53", "223.6.6.6:53", "119.29.29.29:53", "8.8.8.8:53"}

// dialerFor builds the websocket dialer used for the endpoint. Hostnames are
// resolved through cfg.Resolve first, then the pinned DNS servers, and only
// then fall back to Go's own resolver (netd, when it happens to work).
func dialerFor(cfg Config) *websocket.Dialer {
	dialer := &websocket.Dialer{
		HandshakeTimeout: 20 * time.Second,
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: cfg.Insecure,
		},
	}
	servers := cfg.DNS
	if len(servers) == 0 {
		servers = defaultDNS
	}
	resolver := &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			var lastErr error
			for _, server := range servers {
				d := net.Dialer{Timeout: 4 * time.Second}
				conn, err := d.DialContext(ctx, "udp", server)
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			return nil, lastErr
		},
	}
	dialer.NetDialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err == nil && net.ParseIP(host) == nil {
			if ip, ok := cfg.Resolve[host]; ok && ip != "" {
				addr = net.JoinHostPort(ip, port)
			} else {
				lookup, lerr := resolver.LookupHost(ctx, host)
				if lerr == nil && len(lookup) > 0 {
					addr = net.JoinHostPort(lookup[0], port)
				} else if lerr != nil {
					// Pinned DNS unavailable (private DNS, captive portal): keep the
					// hostname so Go's own resolver still gets a chance.
					log.Printf("pinned dns failed for %s: %v", host, lerr)
				}
			}
		}
		d := net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
		return d.DialContext(ctx, network, addr)
	}
	return dialer
}

type wsClient struct {
	conn    *websocket.Conn
	writeMu sync.Mutex
}

func (c *wsClient) sendBinary(data []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(20 * time.Second))
	return c.conn.WriteMessage(websocket.BinaryMessage, data)
}

func (c *wsClient) send(value any) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(20 * time.Second))
	return c.conn.WriteJSON(value)
}

type session struct {
	client  *wsClient
	screen  *screen.Manager
	adb     *adbState
	watchMu sync.Mutex
	watch   bool
	videoCh chan screen.VideoFrame
	done    chan struct{}
}

// forwardVideo is called from the helper stdout reader. It must never block:
// a slow socket drops frames instead of stalling control replies.
func (s *session) forwardVideo(v screen.VideoFrame) {
	s.watchMu.Lock()
	on := s.watch
	s.watchMu.Unlock()
	if !on || s.videoCh == nil {
		return
	}
	select {
	case s.videoCh <- v:
	default:
		// Drop the oldest queued frame and keep the newest one for low latency.
		select {
		case <-s.videoCh:
		default:
		}
		select {
		case s.videoCh <- v:
		default:
		}
	}
}

// videoLoop forwards encoded frames to the plugin as binary packets:
//
//	30-byte header: 0x00 | flags(u8, bit0=key) | width(u32 BE) | height(u32 BE)
//	                | ptsUs(u64 BE) | sequence(u64 BE) | payloadLen(u32 BE)
//	followed by Annex-B H.264 payload.
func (s *session) videoLoop() {
	for {
		select {
		case <-s.done:
			return
		case v := <-s.videoCh:
			s.watchMu.Lock()
			on := s.watch
			s.watchMu.Unlock()
			if !on {
				continue
			}
			if len(v.Data) == 0 || len(v.Data) > 32<<20 {
				continue
			}
			pkt := make([]byte, 30+len(v.Data))
			pkt[0] = 0x00
			if v.Key {
				pkt[1] = 0x01
			}
			binary.BigEndian.PutUint32(pkt[2:6], uint32(v.Width))
			binary.BigEndian.PutUint32(pkt[6:10], uint32(v.Height))
			binary.BigEndian.PutUint64(pkt[10:18], uint64(v.PtsUs))
			binary.BigEndian.PutUint64(pkt[18:26], uint64(v.Seq))
			binary.BigEndian.PutUint32(pkt[26:30], uint32(len(v.Data)))
			copy(pkt[30:], v.Data)
			if err := s.client.sendBinary(pkt); err != nil {
				log.Printf("screen video send: %v", err)
				return
			}
		}
	}
}

// startPush turns video forwarding on and asks the encoder for an IDR frame.
func (s *session) startPush(fps int) {
	s.watchMu.Lock()
	s.watch = true
	s.watchMu.Unlock()
	if err := s.screen.Sync(); err != nil {
		log.Printf("screen sync: %v", err)
	}
}

func (s *session) stopPush() {
	s.watchMu.Lock()
	s.watch = false
	s.watchMu.Unlock()
}

func main() {
	configPath := flag.String("config", envOr("DSH_KSU_CONFIG", "/data/adb/dsh-phone/config.json"), "path to config.json")
	// The config page is opt-in: KernelSU renders the module card's UI from
	// webroot/index.html, so a loopback HTTP server would only be a second,
	// uglier surface. Pass -ui explicitly (or DSH_KSU_UI) to turn it back on.
	uiAddr := flag.String("ui", envOr("DSH_KSU_UI", ""), "loopback address of the optional config page (empty = off)")
	flag.Parse()

	setupLog()
	log.Printf("dsh-bridge %s starting (config=%s)", version, *configPath)
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	go func() {
		select {
		case sig := <-stop:
			log.Printf("received %s, exiting", sig)
			os.Exit(0)
		}
	}()

	if *uiAddr != "" {
		if addr, err := startConfigUI(*uiAddr, *configPath); err != nil {
			log.Printf("config ui: %v", err)
		} else {
			log.Printf("config ui on http://%s/", addr)
		}
	}

	moduleDir := envOr("DSH_KSU_DIR", "/data/adb/modules/dsh_phone")
	dex := filepath.Join(moduleDir, "screen-helper", "classes.dex")
	backoff := []time.Duration{time.Second, 2 * time.Second, 5 * time.Second, 10 * time.Second, 30 * time.Second}
	attempt := 0
	for {
		cfg, err := loadConfig(*configPath)
		if err != nil {
			log.Printf("config: %v (retrying in 30s)", err)
			time.Sleep(30 * time.Second)
			continue
		}
		startedAt := time.Now()
		err = runOnce(cfg, dex)
		connectedFor := time.Since(startedAt)
		setLastError(err)
		if err != nil {
			log.Printf("connection ended: %v", err)
		}
		if connectedFor > 60*time.Second {
			attempt = 0
		}
		delay := backoff[attempt]
		if attempt < len(backoff)-1 {
			attempt++
		}
		log.Printf("reconnecting in %s", delay)
		time.Sleep(delay)
	}
}

func runOnce(cfg Config, dex string) error {
	endpoint, err := normalizeEndpoint(cfg.Endpoint, cfg.Token)
	if err != nil {
		return err
	}
	dialer := dialerFor(cfg)
	log.Printf("connecting to %s", safeEndpoint(endpoint))
	var conn *websocket.Conn
	var dialErrs []string
	for _, candidate := range candidateEndpoints(endpoint) {
		c, response, dialErr := dialer.Dial(candidate, nil)
		if dialErr == nil {
			conn = c
			endpoint = candidate
			break
		}
		if response != nil {
			dialErrs = append(dialErrs, fmt.Sprintf("%s -> %v (http %d)", safeEndpoint(candidate), dialErr, response.StatusCode))
		} else {
			dialErrs = append(dialErrs, fmt.Sprintf("%s -> %v", safeEndpoint(candidate), dialErr))
		}
	}
	if conn == nil {
		return fmt.Errorf("dial failed: %s", strings.Join(dialErrs, " | "))
	}
	defer conn.Close()
	// Scripts arrive as one JSON frame, so the cap is a memory guard rather than
	// a command-size limit: 64 MiB holds a very large pasted script.
	conn.SetReadLimit(64 << 20)
	client := &wsClient{conn: conn}
	setLive(client)
	defer setLive(nil)
	defer setLastError(nil)
	manager := screen.NewManager(dex)
	defer manager.Stop()
	s := &session{
		client:  client,
		screen:  manager,
		adb:     adbStateFor(cfg, dex),
		videoCh: make(chan screen.VideoFrame, 4),
		done:    make(chan struct{}),
	}
	manager.SetVideoSink(s.forwardVideo)
	go s.videoLoop()
	defer close(s.done)
	defer s.stopPush()
	hub := newTunnelHub(client)
	defer hub.closeAll()

	if err := client.send(map[string]any{
		"type":   "hello",
		"device": deviceInfo(),
		"link":   linkInfo(endpoint),
	}); err != nil {
		return err
	}
	log.Printf("connected as %s", cfg.Name)

	for {
		_ = conn.SetReadDeadline(time.Now().Add(90 * time.Second))
		messageType, data, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		if messageType == websocket.BinaryMessage {
			// Raw upload chunks: "ADBC" + seq + bytes. Sending file bodies as
			// binary avoids base64 (+33%) and a multi-megabyte JSON parse.
			if len(data) >= 8 && string(data[:4]) == "ADBC" {
				if _, err := uploadWrite(data[8:]); err != nil {
					log.Printf("upload: %v", err)
				}
				continue
			}
			id, payload, ok := decodeTunnelFrame(data)
			if !ok {
				log.Printf("tunnel: undecodable binary frame (%d bytes, first=%d)", len(data), firstByte(data))
				continue
			}
			if !hub.write(id, payload) {
				log.Printf("tunnel: write to unknown id %q (%d bytes)", id, len(payload))
			}
			continue
		}
		var message map[string]any
		if err := json.Unmarshal(data, &message); err != nil {
			log.Printf("bad message: %v", err)
			continue
		}
		switch stringField(message, "type") {
		case "welcome":
			// The plugin greets first; our hello was already sent.
		case "ping":
			if err := client.send(map[string]any{"type": "pong"}); err != nil {
				return err
			}
		case "exec":
			go handleExec(client, message)
		case "screen":
			go handleScreen(s, message)
		case "touch":
			// Order matters for pointer events: handle inline, never in a goroutine.
			var tx, ty float64
			if v := floatField(message, "x"); v != nil {
				tx = *v
			}
			if v := floatField(message, "y"); v != nil {
				ty = *v
			}
			if err := s.screen.Touch(stringField(message, "input"), tx, ty); err != nil {
				if err.Error() != "screenNotStarted" {
					log.Printf("touch: %v", err)
				}
			}
		case "tunnel":
			handleTunnel(hub, message)
		case "adb":
			go handleAdb(s, client, hub, message)
		case "adbmode":
			go handleAdbMode(client, message)
		case "file-offer":
			go handleFileOffer(client, message)
		}
	}
}

func handleTunnel(hub *tunnelHub, message map[string]any) {
	id := stringField(message, "id")
	proto := stringField(message, "proto")
	if proto != "udp" {
		proto = "tcp"
	}
	switch stringField(message, "op") {
	case "open":
		// Register synchronously: the plugin streams the peer's first bytes (adb's
		// CNXN) right after this frame, so a goroutine here loses the handshake.
		hub.open(id, proto, stringFieldDefault(message, "host", "127.0.0.1"), int(int64Field(message, "port")), int64Field(message, "timeoutMs"))
		log.Printf("tunnel: open id=%q proto=%s port=%d", id, proto, int(int64Field(message, "port")))
	case "close":
		hub.close(id)
		log.Printf("tunnel: close id=%q", id)
	}
}

// candidateEndpoints: the nrtun tunnel speaks plain HTTP only, while older
// configs (and the shipped example) ask for wss://. Trying both schemes before
// giving up removes the "bridge is up but never connects" failure mode.
func candidateEndpoints(endpoint string) []string {
	switch {
	case strings.HasPrefix(endpoint, "wss://"):
		return []string{endpoint, "ws://" + strings.TrimPrefix(endpoint, "wss://")}
	case strings.HasPrefix(endpoint, "ws://"):
		return []string{endpoint, "wss://" + strings.TrimPrefix(endpoint, "ws://")}
	}
	return []string{endpoint}
}

// adbState holds the long-lived ADB transport to the device's own adbd.
//
// This is a *real* ADB client: the module speaks the ADB wire protocol to
// 127.0.0.1:<adbPort>, so `shell`/`pull`/`push` behave exactly like adb(1)
// rather than re-wrapping the command in a root shell.
type adbState struct {
	mu   sync.Mutex
	cfg  Config
	dir  string
	conn *adbclient.Conn
}

func newAdbState(dir string) *adbState { return &adbState{dir: dir} }

// adbStateFor keeps one state object per process so the ADB transport persists
// across reconnects (a fresh socket per reconnect would re-handshake needlessly).
var adbStateOnce sync.Once
var adbStateShared *adbState

func adbStateFor(cfg Config, dex string) *adbState {
	adbStateOnce.Do(func() {
		adbStateShared = newAdbState(filepath.Dir(filepath.Dir(dex)))
	})
	adbStateShared.configure(cfg)
	return adbStateShared
}

func (a *adbState) configure(cfg Config) {
	a.mu.Lock()
	a.cfg = cfg
	a.mu.Unlock()
}

func (a *adbState) keyPath() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cfg.AdbKey != "" {
		return a.cfg.AdbKey
	}
	return filepath.Join(a.dir, "adb", "client.key")
}

func (a *adbState) port() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cfg.AdbPort > 0 {
		return a.cfg.AdbPort
	}
	return 5555
}

func (a *adbState) dial() (*adbclient.Conn, error) {
	a.mu.Lock()
	if a.conn != nil {
		a.mu.Unlock()
		return a.conn, nil
	}
	a.mu.Unlock()
	identity, keyErr := adbclient.LoadIdentity(a.keyPath())
	if keyErr != nil {
		// 没有 client.key 不致命：免校验模式（ro.adb.secure=0）的 adbd 收到
		// CNXN 直接 OKAY，不需要签名。只有 secure=1 才会在 AUTH 阶段报错，
		// 那时用户开一次「无弹窗 ADB」或往模块里放 client.key 即可。
		identity = nil
	}
	conn, err := adbclient.Dial(fmt.Sprintf("127.0.0.1:%d", a.port()), 10*time.Second, identity)
	if err != nil {
		return nil, err
	}
	a.mu.Lock()
	a.conn = conn
	a.mu.Unlock()
	return conn, nil
}

func (a *adbState) reset() {
	a.mu.Lock()
	conn := a.conn
	a.conn = nil
	a.mu.Unlock()
	if conn != nil {
		_ = conn.Close()
	}
}

// ensureAdbd makes sure adbd is listening on the module's port.
func ensureAdbd(port int) (bool, string) {
	script := fmt.Sprintf("setprop service.adb.tcp.port %d; stop adbd; sleep 1; start adbd; sleep 2; getprop service.adb.tcp.port", port)
	res := execx.Run(script, "", 30*time.Second)
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		c, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", fmt.Sprint(port)), 800*time.Millisecond)
		if err == nil {
			_ = c.Close()
			return true, res.Stdout
		}
		time.Sleep(300 * time.Millisecond)
	}
	return false, res.Stdout
}

// adbModePath persists the experimental no-prompt switch. It lives in the
// module directory, not /data/adb/dsh-phone: post-fs-data runs before that data
// directory is guaranteed to exist, and it is post-fs-data that replays the
// choice into ro.adb.secure before adbd starts.
const adbModePath = "/data/adb/modules/dsh_phone/adb-mode"

// handleAdbMode reads or flips the experimental adb mode.
//
//	{type:"adbmode"}                 → report current mode
//	{type:"adbmode", value:"on"}     → ro.adb.secure=0, adbd restarted, no prompt
//	{type:"adbmode", value:"off"}    → ro.adb.secure=1, stock behaviour back
//
// The switch takes effect immediately (resetprop + adbd restart, ~1s); the phone
// does not have to reboot. Persisting the file is what makes the choice survive
// a reboot, because post-fs-data replays it before adbd starts.
func handleAdbMode(client *wsClient, message map[string]any) {
	// 回包必须带上请求 id：插件是按 id 匹配 pending 的，漏了它就会一直等到超时。
	reply := map[string]any{"type": "adbmode", "id": message["id"]}
	want := stringField(message, "value")
	if want != "" && want != "on" && want != "off" {
		reply["ok"] = false
		reply["error"] = "value must be on or off"
		_ = client.send(reply)
		return
	}
	if want != "" {
		if err := os.MkdirAll(filepath.Dir(adbModePath), 0o755); err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			_ = client.send(reply)
			return
		}
		if err := os.WriteFile(adbModePath, []byte(want+"\n"), 0o644); err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			_ = client.send(reply)
			return
		}
		// on: 5555 open with the key check off (must not prompt).
		// off: no TCP listener at all, so nothing off-device can reach adbd.
		//
		// Turning it off needs resetprop --delete, not setprop with an empty
		// value: Android's setprop rejects "" and adbd would keep listening on
		// 5555, which is why the switch looked like it did not work.
		var script string
		if want == "on" {
			script = "/data/adb/ksu/bin/resetprop ro.adb.secure 0 2>/dev/null || resetprop ro.adb.secure 0; " +
				"setprop service.adb.tcp.port 5555; setprop ctl.restart adbd"
		} else {
			script = "/data/adb/ksu/bin/resetprop ro.adb.secure 1 2>/dev/null || resetprop ro.adb.secure 1; " +
				"/data/adb/ksu/bin/resetprop --delete service.adb.tcp.port 2>/dev/null || setprop service.adb.tcp.port ''; " +
				"setprop ctl.restart adbd"
		}
		res := execx.Run(script, "", 25*time.Second)
		if res.ExitCode != 0 {
			reply["warning"] = strings.TrimSpace(res.Stderr)
		}
		log.Printf("adbmode: set %s (ro.adb.secure=%s, adbd restarted)", want, propOr("ro.adb.secure", "?"))
	}
	reply["ok"] = true
	reply["value"] = strings.TrimSpace(readSmallFile(adbModePath))
	reply["secure"] = prop("ro.adb.secure")
	reply["adbPort"] = propOr("service.adb.tcp.port", "5555")
	_ = client.send(reply)
}

// readSmallFile returns a file's contents, or "" when it does not exist.
func readSmallFile(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return string(data)
}

// handleAdb drives the real ADB transport. Ops:
//
//	enable  – bring adbd up on the TCP port and report reachability
//	key     – install the client private key (PEM) the module signs with
//	info    – connection + device summary
//	shell   – run a command through adbd's shell service (exit code, stderr)
//	pull    – fetch a device file, streamed back as base64 chunks
//	push    – write base64 bytes to a device path through the sync service
//
// transportBroken reports whether a shell/sync result shows the TCP transport
// under it died (typically because adbd was restarted). adbclient surfaces those
// failures as stderr text, so the cached conn has to be dropped explicitly.
func transportBroken(text string) bool {
	for _, marker := range []string{"broken pipe", "connection reset", "use of closed network connection", "EOF"} {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

func handleAdb(s *session, client *wsClient, hub *tunnelHub, message map[string]any) {
	id := stringField(message, "id")
	op := stringField(message, "op")
	state := s.adb
	reply := map[string]any{"type": "adb", "id": id, "op": op}
	if state == nil {
		reply["ok"] = false
		reply["error"] = "adb state unavailable"
		_ = client.send(reply)
		return
	}
	switch op {
	case "enable":
		port := int(int64Field(message, "port"))
		if port <= 0 {
			port = state.port()
		}
		listening, raw := ensureAdbd(port)
		reply["ok"] = listening
		reply["port"] = port
		reply["listening"] = listening
		reply["raw"] = raw
		if !listening {
			reply["error"] = "adbd 未在 127.0.0.1:" + fmt.Sprint(port) + " 监听"
		}
		_ = client.send(reply)
		return

	case "key":
		pem := stringField(message, "pem")
		if pem == "" {
			reply["ok"] = false
			reply["error"] = "pem 为空"
			_ = client.send(reply)
			return
		}
		path := state.keyPath()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			_ = client.send(reply)
			return
		}
		if err := os.WriteFile(path, []byte(pem), 0o600); err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			_ = client.send(reply)
			return
		}
		if pub := stringField(message, "pub"); pub != "" {
			if err := os.WriteFile(path+".pub", []byte(pub+"\n"), 0o600); err != nil {
				reply["ok"] = false
				reply["error"] = err.Error()
				_ = client.send(reply)
				return
			}
		}
		state.reset()
		reply["ok"] = true
		reply["path"] = path
		_ = client.send(reply)
		return

	case "info":
		conn, err := state.dial()
		if err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			reply["keyPath"] = state.keyPath()
			_ = client.send(reply)
			return
		}
		res := conn.Shell("getprop ro.product.model; getprop ro.build.version.release", 12*time.Second)
		reply["ok"] = true
		reply["model"] = strings.TrimSpace(res.Stdout)
		reply["port"] = state.port()
		reply["keyPath"] = state.keyPath()
		reply["mode"] = res.Mode
		_ = client.send(reply)
		return

	case "shell":
		command := stringField(message, "command")
		if strings.TrimSpace(command) == "" {
			reply["ok"] = false
			reply["error"] = "command 为空"
			_ = client.send(reply)
			return
		}
		timeout := time.Duration(int64Field(message, "timeoutMs")) * time.Millisecond
		if timeout <= 0 {
			timeout = 30 * time.Second
		}
		conn, err := state.dial()
		if err == nil {
			res := conn.Shell(command, timeout)
			if transportBroken(res.Stderr) {
				state.reset()
				err = fmt.Errorf("%s", strings.TrimSpace(res.Stderr))
			} else {
				reply["ok"] = true
				reply["exitCode"] = res.ExitCode
				reply["stdout"] = res.Stdout
				reply["stderr"] = res.Stderr
				reply["mode"] = "adb:" + res.Mode
				reply["timedOut"] = res.TimedOut
				reply["durationMs"] = res.DurationMs
				_ = client.send(reply)
				return
			}
		}
		// A stale transport (adbd restarted) shows up as a write error: retry once.
		state.reset()
		if conn2, err2 := state.dial(); err2 == nil {
			res := conn2.Shell(command, timeout)
			reply["ok"] = true
			reply["exitCode"] = res.ExitCode
			reply["stdout"] = res.Stdout
			reply["stderr"] = res.Stderr
			reply["mode"] = "adb:" + res.Mode
			reply["timedOut"] = res.TimedOut
			reply["durationMs"] = res.DurationMs
			_ = client.send(reply)
			return
		}
		reply["ok"] = false
		reply["error"] = err.Error()
		reply["hint"] = "确认 adbd 在 5555 监听、且 " + state.keyPath() + " 与 adb_keys 中的一条对应"
		_ = client.send(reply)
		return

	case "pull":
		path := stringField(message, "path")
		if path == "" {
			reply["ok"] = false
			reply["error"] = "path 为空"
			_ = client.send(reply)
			return
		}
		conn, err := state.dial()
		if err != nil {
			state.reset()
			conn, err = state.dial()
		}
		if err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			_ = client.send(reply)
			return
		}
		_ = client.send(map[string]any{"type": "adb-file-start", "id": id, "path": path})
		index := 0
		var total int64
		var sendErr error
		_, err = conn.Pull(path, func(chunk []byte) error {
			sendErr = client.send(map[string]any{
				"type":  "adb-file-chunk",
				"id":    id,
				"index": index,
				"data":  base64.StdEncoding.EncodeToString(chunk),
			})
			index++
			total += int64(len(chunk))
			return sendErr
		})
		if err != nil {
			_ = client.send(map[string]any{"type": "adb-file-end", "id": id, "ok": false, "error": err.Error(), "bytes": total})
			if sendErr != nil {
				state.reset()
			}
			return
		}
		_ = client.send(map[string]any{"type": "adb-file-end", "id": id, "ok": true, "bytes": total, "chunks": index})
		return

	case "push":
		path := stringField(message, "path")
		raw := stringField(message, "data")
		if path == "" || raw == "" {
			reply["ok"] = false
			reply["error"] = "path/data 为空"
			_ = client.send(reply)
			return
		}
		data, derr := base64.StdEncoding.DecodeString(raw)
		if derr != nil {
			reply["ok"] = false
			reply["error"] = "data 不是合法 base64"
			_ = client.send(reply)
			return
		}
		mode := uint32(int64Field(message, "mode"))
		if mode == 0 {
			mode = 0o644
		}
		conn, err := state.dial()
		if err != nil {
			state.reset()
			conn, err = state.dial()
		}
		if err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			_ = client.send(reply)
			return
		}
		perr := conn.Push(path, data, mode)
		if perr != nil && transportBroken(perr.Error()) {
			// A dead cached conn surfaces as EOF/broken pipe on the sync channel;
			// drop it and retry once on a fresh connection.
			state.reset()
			conn, err = state.dial()
			if err == nil {
				perr = conn.Push(path, data, mode)
			} else {
				perr = err
			}
		}
		if perr != nil {
			reply["ok"] = false
			reply["error"] = perr.Error()
			_ = client.send(reply)
			return
		}
		reply["ok"] = true
		reply["bytes"] = len(data)
		reply["path"] = path
		_ = client.send(reply)
		return

	case "push-begin":
		// Chunked upload: the desktop side streams a large file in pieces so a
		// 200 MB package never has to fit in one websocket message.
		path := stringField(message, "path")
		if path == "" {
			reply["ok"] = false
			reply["error"] = "path 为空"
			_ = client.send(reply)
			return
		}
		mode := uint32(int64Field(message, "mode"))
		if mode == 0 {
			mode = 0o644
		}
		if err := uploadBegin(state.dir, path, mode); err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			_ = client.send(reply)
			return
		}
		reply["ok"] = true
		reply["path"] = path
		_ = client.send(reply)
		return

	case "push-chunk":
		data, derr := base64.StdEncoding.DecodeString(stringField(message, "data"))
		if derr != nil {
			reply["ok"] = false
			reply["error"] = "data 不是合法 base64"
			_ = client.send(reply)
			return
		}
		n, err := uploadWrite(data)
		if err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			_ = client.send(reply)
			return
		}
		reply["ok"] = true
		reply["received"] = n
		_ = client.send(reply)
		return

	case "push-end":
		conn, err := state.dial()
		if err != nil {
			state.reset()
			conn, err = state.dial()
		}
		if err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			_ = client.send(reply)
			return
		}
		started := time.Now()
		sent, err := uploadFinish(conn)
		if err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			_ = client.send(reply)
			return
		}
		reply["ok"] = true
		reply["bytes"] = sent
		reply["ms"] = time.Since(started).Milliseconds()
		_ = client.send(reply)
		return
	}
	reply["ok"] = false
	reply["error"] = "unsupported op"
	_ = client.send(reply)
}

func handleExec(client *wsClient, message map[string]any) {
	id := stringField(message, "id")
	command := stringField(message, "command")
	cwd := stringField(message, "cwd")
	timeoutMs := int64Field(message, "timeoutMs")
	if timeoutMs <= 0 {
		timeoutMs = 30000
	}
	result := execx.Run(command, cwd, time.Duration(timeoutMs)*time.Millisecond)
	reply := map[string]any{
		"type":       "result",
		"id":         id,
		"ok":         true,
		"exitCode":   result.ExitCode,
		"stdout":     result.Stdout,
		"stderr":     result.Stderr,
		"truncated":  result.Truncated,
		"timedOut":   result.TimedOut,
		"durationMs": result.DurationMs,
		"mode":       "ksu",
	}
	if err := client.send(reply); err != nil {
		log.Printf("exec reply: %v", err)
	}
}

func handleScreen(s *session, message map[string]any) {
	id := stringField(message, "id")
	action := stringField(message, "action")
	reply := map[string]any{"type": "screen-result", "id": id}
	switch action {
	case "start":
		pkg := stringField(message, "packageName")
		shortSide := intField(message, "shortSide")
		if shortSide == 0 {
			shortSide = intField(message, "previewShortSide")
		}
		fps := intField(message, "fps")
		if fps == 0 {
			fps = 60
		}
		quality := intField(message, "quality")
		if quality == 0 {
			quality = 65
		}
		status, err := s.screen.Start(pkg, shortSide, fps, quality)
		if err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			break
		}
		for key, value := range status {
			reply[key] = value
		}
		reply["ok"] = true
	case "stop":
		s.stopPush()
		s.screen.Stop()
		for key, value := range s.screen.Status() {
			reply[key] = value
		}
		reply["ok"] = true
	case "frame":
		after := int64Field(message, "after")
		if after == 0 {
			after = -1
		}
		frame, err := s.screen.Frame(after)
		if err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
			break
		}
		reply["ok"] = frame.OK
		reply["error"] = frame.Error
		reply["displayId"] = frame.DisplayID
		reply["width"] = frame.Width
		reply["height"] = frame.Height
		reply["sequence"] = frame.Sequence
		reply["state"] = frame.State
		reply["hasFrame"] = frame.Bytes != ""
		reply["busy"] = frame.Busy
		if frame.Bytes != "" {
			reply["bytes"] = frame.Bytes
		}
	case "input":
		err := s.screen.Input(
			stringField(message, "input"),
			floatField(message, "x"), floatField(message, "y"),
			floatField(message, "x2"), floatField(message, "y2"),
			intPtrField(message, "durationMs"),
			stringField(message, "key"), stringField(message, "text"),
		)
		if err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
		} else {
			reply["ok"] = true
		}
	case "watch":
		enabled, _ := message["enabled"].(bool)
		if enabled {
			s.startPush(s.screen.FPS())
		} else {
			s.stopPush()
		}
		reply["ok"] = true
		reply["watch"] = enabled
	case "sync":
		if err := s.screen.Sync(); err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
		} else {
			reply["ok"] = true
		}
	default:
		reply["ok"] = false
		reply["error"] = "unknownScreenAction"
	}
	if err := s.client.send(reply); err != nil {
		log.Printf("screen reply: %v", err)
	}
}

func saveConfig(path string, cfg Config) error {
	cfg.Endpoint = strings.TrimSpace(cfg.Endpoint)
	cfg.Token = strings.TrimSpace(cfg.Token)
	if cfg.Name == "" {
		cfg.Name = "ksu"
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func loadConfig(path string) (Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Config{}, err
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return Config{}, err
	}
	cfg.Endpoint = strings.TrimSpace(cfg.Endpoint)
	cfg.Token = strings.TrimSpace(cfg.Token)
	if cfg.Endpoint == "" {
		return cfg, errors.New("endpoint is empty")
	}
	if cfg.Token == "" {
		return cfg, errors.New("token is empty")
	}
	if cfg.Name == "" {
		cfg.Name = "ksu"
	}
	return cfg, nil
}

func normalizeEndpoint(raw, token string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("endpoint is empty")
	}
	if !strings.Contains(raw, "://") {
		raw = "ws://" + raw
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	switch parsed.Scheme {
	case "http":
		parsed.Scheme = "ws"
	case "https":
		parsed.Scheme = "wss"
	case "ws", "wss":
	default:
		return "", fmt.Errorf("unsupported scheme %q", parsed.Scheme)
	}
	if parsed.Host == "" {
		return "", errors.New("endpoint host is empty")
	}
	if parsed.Path == "" || parsed.Path == "/" {
		parsed.Path = "/dsh-go/phone"
	}
	if token != "" {
		query := parsed.Query()
		query.Set("token", token)
		parsed.RawQuery = query.Encode()
	}
	return parsed.String(), nil
}

func safeEndpoint(endpoint string) string {
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return endpoint
	}
	parsed.RawQuery = ""
	return parsed.String()
}

func deviceInfo() map[string]any {
	id := prop("ro.serialno")
	if id == "" || id == "unknown" {
		id = androidID()
	}
	if id == "" {
		id = "ksu"
	}
	return map[string]any{
		"id":         id,
		"name":       propOr("ro.product.model", "Android"),
		"model":      propOr("ro.product.model", "Android"),
		"android":    fmt.Sprintf("Android %s (SDK %s)", propOr("ro.build.version.release", "?"), propOr("ro.build.version.sdk", "?")),
		"appVersion": version,
	}
}

// linkInfo describes this link's role. The module bridge is the root-only channel: it advertises
// `root` and keeps the module-side duties (/data/adb, adbd, system_server screen helper) while the
// App bridge carries the ordinary feature set. Both self-describe so the computer can route.
func linkInfo(endpoint string) map[string]any {
	return map[string]any{
		"tier":            "root",
		"preference":      "ksu",
		"suInstalled":     true,
		"privilegedReady": false,
		"backend":         "ksu",
		"channel":         "ksu",
		"scope":           "root",
		// screen 不再由本模块提供：App 1.8.2 把 app_process 入口从 ScreenHelperMain 换成了
		// PrivilegedDisplayMain，握手从 JSON 行改成二进制帧 + Binder Bundle，旧 helper 起不来。
		// 虚拟屏交给 DSH Go App 的通道，模块这边只报它真能做的事。
		"capabilities":     []string{"root", "exec", "applist", "appicon", "tunnel", "adb"},
		"endpoint":         safeEndpoint(endpoint),
		"virtualScreen":    true,
		"screenCapability": "virtual-display",
	}
}

func prop(name string) string {
	out, err := exec.Command("/system/bin/getprop", name).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func propOr(name, fallback string) string {
	value := prop(name)
	if value == "" {
		return fallback
	}
	return value
}

func androidID() string {
	out, err := exec.Command("/system/bin/settings", "get", "secure", "android_id").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func stringFieldDefault(message map[string]any, key, fallback string) string {
	if value, ok := message[key].(string); ok && value != "" {
		return value
	}
	return fallback
}

func stringField(message map[string]any, key string) string {
	value, _ := message[key].(string)
	return value
}

func intField(message map[string]any, key string) int {
	switch value := message[key].(type) {
	case float64:
		return int(value)
	case int:
		return value
	case json.Number:
		n, _ := value.Int64()
		return int(n)
	}
	return 0
}

func int64Field(message map[string]any, key string) int64 {
	switch value := message[key].(type) {
	case float64:
		return int64(value)
	case int64:
		return value
	case json.Number:
		n, _ := value.Int64()
		return n
	}
	return 0
}

func intPtrField(message map[string]any, key string) *int {
	if _, ok := message[key]; !ok {
		return nil
	}
	value := intField(message, key)
	return &value
}

func floatField(message map[string]any, key string) *float64 {
	value, ok := message[key].(float64)
	if !ok {
		return nil
	}
	return &value
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func setupLog() {
	log.SetFlags(log.Ldate | log.Ltime | log.Lmicroseconds)
	path := envOr("DSH_KSU_LOG", "/data/adb/dsh-phone/bridge.log")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		log.SetOutput(os.Stderr)
		return
	}
	if info, err := os.Stat(path); err == nil && info.Size() > 2<<20 {
		_ = os.Rename(path, path+".1")
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		log.SetOutput(os.Stderr)
		return
	}
	log.SetOutput(file)
}

// upload is the in-flight chunked push. Only one runs at a time: the desktop
// side is the single writer and a second begin simply replaces the first.
type uploadState struct {
	mu   sync.Mutex
	file *os.File
	tmp  string
	dest string
	mode uint32
	n    int64
}

var upload uploadState

func uploadBegin(dir, dest string, mode uint32) error {
	upload.mu.Lock()
	defer upload.mu.Unlock()
	upload.resetLocked()
	tmpDir := filepath.Join(dir, "tmp")
	if err := os.MkdirAll(tmpDir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(tmpDir, "upload-*.bin")
	if err != nil {
		return err
	}
	upload.file, upload.tmp, upload.dest, upload.mode, upload.n = f, f.Name(), dest, mode, 0
	return nil
}

func (u *uploadState) resetLocked() {
	if u.file != nil {
		_ = u.file.Close()
		_ = os.Remove(u.tmp)
	}
	u.file, u.tmp, u.dest, u.mode, u.n = nil, "", "", 0, 0
}

func uploadWrite(chunk []byte) (int64, error) {
	upload.mu.Lock()
	defer upload.mu.Unlock()
	if upload.file == nil {
		return 0, errors.New("没有进行中的上传：先发 push-begin")
	}
	if _, err := upload.file.Write(chunk); err != nil {
		return upload.n, err
	}
	upload.n += int64(len(chunk))
	return upload.n, nil
}

func uploadFinish(conn *adbclient.Conn) (int64, error) {
	upload.mu.Lock()
	defer upload.mu.Unlock()
	if upload.file == nil {
		return 0, errors.New("没有进行中的上传：先发 push-begin")
	}
	if err := upload.file.Close(); err != nil {
		upload.resetLocked()
		return 0, err
	}
	local, dest, mode := upload.tmp, upload.dest, upload.mode
	upload.file, upload.tmp, upload.dest, upload.mode, upload.n = nil, "", "", 0, 0
	sent, err := conn.PushFile(dest, local, mode)
	_ = os.Remove(local)
	return sent, err
}
