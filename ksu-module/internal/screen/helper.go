package screen

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"dsh-go-ksu/internal/execx"
)

const (
	defaultWidth  = 720
	defaultHeight = 1600
)

type Frame struct {
	OK          bool   `json:"ok"`
	Error       string `json:"error"`
	DisplayID   int    `json:"displayId"`
	Width       int    `json:"width"`
	Height      int    `json:"height"`
	Sequence    int64  `json:"sequence"`
	State       string `json:"state"`
	HasFrame    bool   `json:"hasFrame"`
	Busy        bool   `json:"busy"`
	Bytes       string `json:"bytes"`
	PackageName string `json:"packageName"`
	Media       string `json:"media"`
	FPS         int    `json:"fps"`
	Bitrate     int    `json:"bitrate"`
	Req         *int64 `json:"req"`
}

// VideoFrame is one encoded access unit read from the helper's stdout.
type VideoFrame struct {
	Key           bool
	Width, Height int
	PtsUs         int64
	Seq           int64
	Data          []byte // Annex-B H.264
}

type videoHeader struct {
	Op    string `json:"op"`
	Seq   int64  `json:"seq"`
	PtsUs int64  `json:"ptsUs"`
	Key   bool   `json:"key"`
	Len   int    `json:"len"`
	W     int    `json:"w"`
	H     int    `json:"h"`
}

type Manager struct {
	mu      sync.Mutex
	writeMu sync.Mutex

	pendingMu sync.Mutex
	nextReq   int64
	pending   map[int64]chan []byte
	closed    chan struct{}
	readerErr error

	dex       string
	cmd       *exec.Cmd
	stdin     io.WriteCloser
	active    bool
	displayID int
	width     int
	height    int
	sequence  int64
	pkg       string
	fps       int

	sinkMu    sync.RWMutex
	videoSink func(VideoFrame)
}

func NewManager(dex string) *Manager {
	return &Manager{dex: dex, fps: 60}
}

// SetVideoSink registers the consumer for encoded video frames. The sink is
// called from the helper stdout reader goroutine and must not block.
func (m *Manager) SetVideoSink(fn func(VideoFrame)) {
	m.sinkMu.Lock()
	m.videoSink = fn
	m.sinkMu.Unlock()
}

func (m *Manager) Active() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.active
}

func (m *Manager) FPS() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.fps <= 0 {
		return 60
	}
	return m.fps
}

func (m *Manager) Status() map[string]any {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.statusLocked()
}

func (m *Manager) statusLocked() map[string]any {
	state := "inactive"
	if m.active {
		state = "active"
	}
	return map[string]any{
		"ok":          true,
		"active":      m.active,
		"displayId":   m.displayID,
		"width":       m.width,
		"height":      m.height,
		"packageName": m.pkg,
		"sequence":    m.sequence,
		"state":       state,
		"media":       "h264",
		"fps":         m.fps,
	}
}

func bitrateFor(shortSide int) int {
	switch {
	case shortSide <= 540:
		return 4_000_000
	case shortSide <= 720:
		return 8_000_000
	default:
		return 12_000_000
	}
}

func (m *Manager) Start(pkg string, shortSide, fps, quality int) (map[string]any, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if pkg == "" {
		pkg = "com.android.settings"
	}
	if shortSide < 360 {
		shortSide = 360
	}
	if shortSide > 1080 {
		shortSide = 1080
	}
	if fps < 15 {
		fps = 60
	}
	if fps > 60 {
		fps = 60
	}
	if quality < 40 {
		quality = 40
	}
	if quality > 90 {
		quality = 90
	}
	if m.active {
		m.stopLocked()
	}
	if err := m.ensureHelperLocked(); err != nil {
		return nil, err
	}
	resp, err := m.request(map[string]any{
		"op":        "start",
		"pkg":       pkg,
		"shortSide": shortSide,
		"fps":       fps,
		"quality":   quality,
		"bitrate":   bitrateFor(shortSide),
	}, 25*time.Second)
	if err != nil {
		m.killHelperLocked()
		return nil, err
	}
	if !resp.OK {
		msg := resp.Error
		if msg == "" {
			msg = "screen helper refused to start"
		}
		m.killHelperLocked()
		return nil, errors.New(msg)
	}
	m.active = true
	m.displayID = resp.DisplayID
	m.width = resp.Width
	m.height = resp.Height
	m.sequence = resp.Sequence
	m.pkg = pkg
	m.fps = fps
	return m.statusLocked(), nil
}

func (m *Manager) Frame(after int64) (Frame, error) {
	m.mu.Lock()
	active := m.active
	m.mu.Unlock()
	if !active {
		return Frame{OK: false, Error: "screenNotStarted"}, nil
	}
	resp, err := m.request(map[string]any{"op": "frame", "after": after}, 10*time.Second)
	if err != nil {
		return Frame{OK: false, Error: err.Error()}, err
	}
	if resp.OK && resp.Width > 0 && resp.Height > 0 {
		m.mu.Lock()
		m.width = resp.Width
		m.height = resp.Height
		if resp.Sequence > m.sequence {
			m.sequence = resp.Sequence
		}
		m.mu.Unlock()
	}
	return resp, nil
}

// Sync asks the encoder for an IDR frame so a newly attached viewer can start
// decoding without waiting for the two-second keyframe interval.
func (m *Manager) Sync() error {
	m.mu.Lock()
	active := m.active
	m.mu.Unlock()
	if !active {
		return errors.New("screenNotStarted")
	}
	_, err := m.request(map[string]any{"op": "sync"}, 3*time.Second)
	return err
}

// Touch forwards a raw pointer event to the helper (fire-and-forget).
func (m *Manager) Touch(input string, x, y float64) error {
	switch input {
	case "down", "move", "up", "cancel":
	default:
		return errors.New("invalidTouch")
	}
	m.mu.Lock()
	active := m.active
	m.mu.Unlock()
	if !active {
		return errors.New("screenNotStarted")
	}
	if x < 0 {
		x = 0
	}
	if x > 1 {
		x = 1
	}
	if y < 0 {
		y = 0
	}
	if y > 1 {
		y = 1
	}
	return m.writeJSON(map[string]any{"op": "input", "input": input, "x": x, "y": y})
}

func (m *Manager) Stop() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.stopLocked()
}

func (m *Manager) stopLocked() {
	if m.cmd != nil && m.stdin != nil {
		if _, err := m.request(map[string]any{"op": "stop"}, 6*time.Second); err != nil {
			log.Printf("screen stop: %v", err)
		}
	}
	m.closeStdin()
	if m.cmd != nil && m.cmd.Process != nil {
		done := make(chan struct{})
		go func(cmd *exec.Cmd) {
			_ = cmd.Wait()
			close(done)
		}(m.cmd)
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			_ = syscall.Kill(-m.cmd.Process.Pid, syscall.SIGKILL)
			<-done
		}
	}
	m.resetLocked()
}

func (m *Manager) resetLocked() {
	m.cmd = nil
	m.active = false
	m.displayID = 0
	m.width = 0
	m.height = 0
	m.sequence = 0
	m.pkg = ""
	m.pendingMu.Lock()
	m.closed = nil
	m.readerErr = nil
	m.pendingMu.Unlock()
}

func (m *Manager) Input(gesture string, x, y, x2, y2 *float64, durationMs *int, key, text string) error {
	m.mu.Lock()
	if !m.active || m.displayID <= 0 {
		m.mu.Unlock()
		return errors.New("screenNotStarted")
	}
	displayID := m.displayID
	width, height := m.width, m.height
	m.mu.Unlock()

	if width <= 0 {
		width = defaultWidth
	}
	if height <= 0 {
		height = defaultHeight
	}
	px := func(v *float64, max int) int {
		if v == nil {
			return 0
		}
		value := *v
		if value < 0 {
			value = 0
		}
		if value > 1 {
			value = 1
		}
		return int(value * float64(max-1))
	}
	duration := 300
	if durationMs != nil {
		duration = *durationMs
		if duration < 50 {
			duration = 50
		}
		if duration > 5000 {
			duration = 5000
		}
	}

	var command string
	switch gesture {
	case "tap":
		command = fmt.Sprintf("input -d %d tap %d %d", displayID, px(x, width), px(y, height))
	case "long":
		x1, y1 := px(x, width), px(y, height)
		command = fmt.Sprintf("input -d %d swipe %d %d %d %d %d", displayID, x1, y1, x1, y1, maxInt(duration, 650))
	case "swipe":
		command = fmt.Sprintf("input -d %d swipe %d %d %d %d %d", displayID,
			px(x, width), px(y, height), px(x2, width), px(y2, height), duration)
	case "key":
		if !validKey(key) {
			return errors.New("invalidKey")
		}
		command = fmt.Sprintf("input -d %d keyevent %s", displayID, key)
	case "text":
		if text == "" {
			return errors.New("emptyText")
		}
		command = fmt.Sprintf("input -d %d text %s", displayID, shellQuote(text))
	case "back":
		command = fmt.Sprintf("input -d %d keyevent 4", displayID)
	case "home":
		command = fmt.Sprintf("input -d %d keyevent 3", displayID)
	case "recents":
		command = fmt.Sprintf("input -d %d keyevent 187", displayID)
	default:
		return errors.New("invalidAction")
	}
	result := execx.Run(command, "", 8*time.Second)
	if result.TimedOut {
		return errors.New("inputTimedOut")
	}
	if result.ExitCode != 0 {
		message := strings.TrimSpace(result.Stderr)
		if message == "" {
			message = "input failed (" + strconv.Itoa(result.ExitCode) + ")"
		}
		return errors.New(message)
	}
	return nil
}

// request sends one control payload and waits for the reply with the matching req id.
func (m *Manager) request(payload map[string]any, timeout time.Duration) (Frame, error) {
	line, err := m.call(payload, timeout)
	if err != nil {
		return Frame{}, err
	}
	var frame Frame
	if err := json.Unmarshal(line, &frame); err != nil {
		return Frame{}, err
	}
	return frame, nil
}

func (m *Manager) call(payload map[string]any, timeout time.Duration) ([]byte, error) {
	m.pendingMu.Lock()
	closed := m.closed
	if closed == nil {
		m.pendingMu.Unlock()
		return nil, errors.New("helperNotRunning")
	}
	m.nextReq++
	req := m.nextReq
	if m.pending == nil {
		m.pending = make(map[int64]chan []byte)
	}
	ch := make(chan []byte, 1)
	m.pending[req] = ch
	m.pendingMu.Unlock()
	defer func() {
		m.pendingMu.Lock()
		delete(m.pending, req)
		m.pendingMu.Unlock()
	}()
	p := make(map[string]any, len(payload)+1)
	for k, v := range payload {
		p[k] = v
	}
	p["req"] = req
	if err := m.writeJSON(p); err != nil {
		return nil, err
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case line := <-ch:
		if line == nil {
			return nil, errors.New("helperClosed")
		}
		return line, nil
	case <-closed:
		m.pendingMu.Lock()
		rerr := m.readerErr
		m.pendingMu.Unlock()
		if rerr != nil {
			return nil, rerr
		}
		return nil, io.EOF
	case <-timer.C:
		log.Printf("screen: no reply within %s", timeout)
		return nil, errors.New("screen helper timed out")
	}
}

func (m *Manager) writeJSON(payload map[string]any) error {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	if m.stdin == nil {
		return errors.New("helperNotRunning")
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	data = append(data, '\n')
	if len(data) > 400 {
		log.Printf("screen: -> %.400s...", strings.TrimSpace(string(data)))
	} else {
		log.Printf("screen: -> %s", strings.TrimSpace(string(data)))
	}
	_, err = m.stdin.Write(data)
	if err != nil {
		log.Printf("screen: write failed: %v", err)
	}
	return err
}

func (m *Manager) closeStdin() {
	m.writeMu.Lock()
	if m.stdin != nil {
		_ = m.stdin.Close()
		m.stdin = nil
	}
	m.writeMu.Unlock()
}

func (m *Manager) dispatch(line []byte) {
	var env struct {
		Req *int64 `json:"req"`
	}
	id := int64(0)
	if json.Unmarshal(line, &env) == nil && env.Req != nil {
		id = *env.Req
	}
	m.pendingMu.Lock()
	ch := m.pending[id]
	m.pendingMu.Unlock()
	if len(line) > 400 {
		log.Printf("screen: <- %.400s...", strings.TrimSpace(string(line)))
	} else {
		log.Printf("screen: <- %s", strings.TrimSpace(string(line)))
	}
	if ch != nil {
		select {
		case ch <- line:
		default:
		}
	}
}

func (m *Manager) readLoop(r *bufio.Reader, closed chan struct{}) {
	var finalErr error
	defer func() {
		m.pendingMu.Lock()
		if m.closed == closed {
			m.readerErr = finalErr
		}
		m.pendingMu.Unlock()
		close(closed)
	}()
	for {
		line, err := r.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := bytes.TrimSpace(line)
			if bytes.HasPrefix(trimmed, []byte("{")) && bytes.Contains(trimmed, []byte(`"op":"video"`)) {
				var vh videoHeader
				if json.Unmarshal(trimmed, &vh) == nil && vh.Op == "video" && vh.Len > 0 && vh.Len < 32<<20 {
					data := make([]byte, vh.Len)
					if _, rerr := io.ReadFull(r, data); rerr != nil {
						finalErr = rerr
						return
					}
					m.sinkMu.RLock()
					sink := m.videoSink
					m.sinkMu.RUnlock()
					if sink != nil {
						sink(VideoFrame{
							Key: vh.Key, Width: vh.W, Height: vh.H,
							PtsUs: vh.PtsUs, Seq: vh.Seq, Data: data,
						})
					}
					if err != nil {
						finalErr = err
						return
					}
					continue
				}
			}
			m.dispatch(line)
		}
		if err != nil {
			finalErr = err
			return
		}
	}
}

func (m *Manager) ensureHelperLocked() error {
	if m.cmd != nil && m.cmd.Process != nil && m.cmd.ProcessState == nil {
		return nil
	}
	if _, err := os.Stat(m.dex); err != nil {
		return fmt.Errorf("screen helper dex missing: %w", err)
	}
	inner := "CLASSPATH=" + m.dex +
		" ANDROID_ROOT=/system ANDROID_DATA=/data HOME=/data/local/tmp" +
		" exec /system/bin/app_process /system/bin dshvd.DshVdMain"
	cmd := exec.Command("/system/bin/sh", "-c", inner)
	cmd.Env = os.Environ()
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if f, ferr := os.OpenFile("/data/adb/dsh-phone/screen-helper.err",
		os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644); ferr == nil {
		cmd.Stderr = f
		defer f.Close()
	} else {
		cmd.Stderr = os.Stderr
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return err
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return err
	}
	m.cmd = cmd
	m.writeMu.Lock()
	m.stdin = stdin
	m.writeMu.Unlock()
	closed := make(chan struct{})
	ready := make(chan []byte, 1)
	m.pendingMu.Lock()
	m.closed = closed
	m.readerErr = nil
	m.pending = map[int64]chan []byte{0: ready}
	m.pendingMu.Unlock()
	go m.readLoop(bufio.NewReaderSize(stdoutPipe, 1<<20), closed)
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	select {
	case line := <-ready:
		var handshake map[string]any
		if err := json.Unmarshal(line, &handshake); err != nil || handshake["ready"] != true {
			m.killHelperLocked()
			return errors.New("screen helper handshake failed")
		}
	case <-closed:
		m.killHelperLocked()
		return errors.New("screen helper exited before ready")
	case <-timer.C:
		m.killHelperLocked()
		return errors.New("screen helper did not become ready")
	}
	return nil
}

func (m *Manager) killHelperLocked() {
	m.closeStdin()
	if m.cmd != nil && m.cmd.Process != nil {
		_ = syscall.Kill(-m.cmd.Process.Pid, syscall.SIGKILL)
		_, _ = m.cmd.Process.Wait()
	}
	m.resetLocked()
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\\''") + "'"
}

func validKey(value string) bool {
	if value == "" || len(value) > 64 {
		return false
	}
	for _, ch := range value {
		if (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' {
			continue
		}
		return false
	}
	return true
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
