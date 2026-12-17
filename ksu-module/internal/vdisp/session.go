package vdisp

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// MainClass is the app_process entry that exists in DSH Go 1.8.2's dex.
const MainClass = "io.github.ccch1mneyyy.dsh_app.phone.background.PrivilegedDisplayMain"

// Session is one app_process child speaking the Bundle-over-frames protocol.
type Session struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stdout *bufio.Reader
	// Stderr keeps everything the helper printed (READY line plus any stack trace).
	Stderr *bytes.Buffer

	mu   sync.Mutex
	dead bool
}

// Start launches the helper with the given dex/APK on the classpath and waits
// for its READY line plus the DSHV magic.
func Start(classPath string, timeout time.Duration) (*Session, error) {
	cmd := exec.Command("app_process", "/system/bin", MainClass)
	cmd.Env = append(os.Environ(), "CLASSPATH="+classPath)
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	errp, err := cmd.StderrPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	errBuf := &bytes.Buffer{}
	s := &Session{cmd: cmd, stdin: in, stdout: bufio.NewReaderSize(out, 1<<16), Stderr: errBuf}

	ready := make(chan error, 1)
	go func() {
		br := bufio.NewReaderSize(errp, 1<<14)
		signalled := false
		for {
			line, err := br.ReadString('\n')
			if line != "" {
				errBuf.WriteString(line)
				if !signalled && strings.Contains(line, "DSH_VDISPLAY_READY") {
					signalled = true
					ready <- nil
				}
			}
			if err != nil {
				if !signalled {
					ready <- fmt.Errorf("vdisp: helper exited before ready: %w", err)
				}
				return
			}
		}
	}()
	select {
	case err := <-ready:
		if err != nil {
			_ = cmd.Process.Kill()
			return nil, err
		}
	case <-time.After(timeout):
		_ = cmd.Process.Kill()
		return nil, fmt.Errorf("vdisp: helper not ready in %s", timeout)
	}
	if err := SyncToMagic(s.stdout); err != nil {
		_ = cmd.Process.Kill()
		return nil, fmt.Errorf("vdisp: no magic: %w", err)
	}
	return s, nil
}

// StdinForTest exposes the helper stdin for protocol experiments.
func (s *Session) StdinForTest() io.Writer { return s.stdin }

// Call sends one request Bundle and returns the response Bundle.
func (s *Session) Call(req map[string]any, timeout time.Duration) (map[string]any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.dead {
		return nil, fmt.Errorf("vdisp: session closed")
	}
	w := NewParcelWriter()
	w.WriteBundle(req)
	if err := WriteFrame(s.stdin, w.Bytes()); err != nil {
		s.dead = true
		return nil, err
	}
	type result struct {
		b   map[string]any
		err error
	}
	ch := make(chan result, 1)
	go func() {
		payload, err := ReadFrame(s.stdout)
		if err != nil {
			ch <- result{nil, err}
			return
		}
		ch <- result{NewParcelReader(payload).ReadBundle(), nil}
	}()
	select {
	case r := <-ch:
		if r.err != nil {
			s.dead = true
		}
		return r.b, r.err
	case <-time.After(timeout):
		s.dead = true
		return nil, fmt.Errorf("vdisp: call timeout %s", timeout)
	}
}

// Close asks the helper to destroy its display and reaps the process.
func (s *Session) Close() {
	s.mu.Lock()
	dead := s.dead
	s.dead = true
	s.mu.Unlock()
	if !dead {
		w := NewParcelWriter()
		w.WriteBundle(map[string]any{"op": "destroy"})
		_ = WriteFrame(s.stdin, w.Bytes())
		time.Sleep(200 * time.Millisecond)
	}
	_ = s.stdin.Close()
	if s.cmd.Process != nil {
		done := make(chan struct{})
		go func() { _, _ = s.cmd.Process.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			_ = s.cmd.Process.Kill()
		}
	}
}
