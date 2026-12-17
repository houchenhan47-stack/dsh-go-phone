package adbclient

import (
	"os"
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
)

// ShellResult is what a shell command produced over the real ADB shell stream.
type ShellResult struct {
	ExitCode   int
	Stdout     string
	Stderr     string
	TimedOut   bool
	DurationMs int64
	Mode       string // "shell_v2" or "shell_v1"
}

// Shell runs a command through adbd's shell service.
//
// Preference order: `shell,v2,raw:` (exit code + stderr), then plain `shell:`
// for older adbd builds. The command is passed verbatim to the device shell;
// nothing is interpreted on this side.
func (c *Conn) Shell(command string, timeout time.Duration) ShellResult {
	start := time.Now()
	res := ShellResult{Mode: "shell_v2"}
	done := make(chan struct{})
	var stream *Stream
	var err error
	go func() {
		stream, err = c.Open("shell,v2,raw:" + command)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(timeout):
		res.TimedOut = true
		res.Mode = "timeout"
		res.DurationMs = time.Since(start).Milliseconds()
		return res
	}
	if err != nil || stream == nil {
		// Older adbd: retry without the v2 protocol.
		s1, err1 := c.Open("shell:" + command)
		if err1 != nil {
			res.Mode = "error"
			res.Stdout = ""
			res.Stderr = "adb shell: " + errString(err1)
			res.ExitCode = 1
			res.DurationMs = time.Since(start).Milliseconds()
			return res
		}
		defer s1.Close()
		res.Mode = "shell_v1"
		out, readErr := readAllWithDeadline(s1, timeout)
		res.Stdout = string(out)
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			res.Stderr = errString(readErr)
			res.ExitCode = 1
		}
		res.DurationMs = time.Since(start).Milliseconds()
		return res
	}
	defer stream.Close()

	type chunk struct {
		kind byte
		data []byte
	}
	frames := make(chan chunk, 16)
	go func() {
		defer close(frames)
		head := make([]byte, 5)
		for {
			if _, rerr := io.ReadFull(stream, head); rerr != nil {
				return
			}
			n := binary.LittleEndian.Uint32(head[1:])
			if n > 1<<20 {
				return
			}
			payload := make([]byte, n)
			if n > 0 {
				if _, rerr := io.ReadFull(stream, payload); rerr != nil {
					return
				}
			}
			frames <- chunk{kind: head[0], data: payload}
		}
	}()

	var stdout, stderr strings.Builder
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case <-timer.C:
			res.TimedOut = true
			res.Stdout = stdout.String()
			res.Stderr = stderr.String()
			res.DurationMs = time.Since(start).Milliseconds()
			return res
		case f, ok := <-frames:
			if !ok {
				res.Stdout = stdout.String()
				res.Stderr = stderr.String()
				res.DurationMs = time.Since(start).Milliseconds()
				return res
			}
			switch f.kind {
			case 1:
				stdout.Write(f.data)
			case 2:
				stderr.Write(f.data)
			case 3:
				if len(f.data) > 0 {
					res.ExitCode = int(f.data[0])
				}
				res.Stdout = stdout.String()
				res.Stderr = stderr.String()
				res.DurationMs = time.Since(start).Milliseconds()
				return res
			}
		}
	}
}

func readAllWithDeadline(s *Stream, timeout time.Duration) ([]byte, error) {
	type res struct {
		data []byte
		err  error
	}
	ch := make(chan res, 1)
	go func() {
		var buf []byte
		tmp := make([]byte, 32*1024)
		for {
			n, err := s.Read(tmp)
			if n > 0 {
				buf = append(buf, tmp[:n]...)
			}
			if err != nil {
				ch <- res{buf, err}
				return
			}
		}
	}()
	select {
	case r := <-ch:
		return r.data, r.err
	case <-time.After(timeout):
		return nil, errors.New("adb shell timeout")
	}
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// Pull copies a file from the device using the ADB sync protocol (the same
// channel `adb pull` uses), streaming chunks back through onChunk.
func (c *Conn) Pull(remote string, onChunk func([]byte) error) (int64, error) {
	st, err := c.syncStat(remote)
	if err != nil {
		return 0, err
	}
	if st.size == 0 && st.mode == 0 {
		return 0, fmt.Errorf("adb pull: %s: no such file", remote)
	}
	if st.mode&0o170000 == 0o040000 {
		return 0, fmt.Errorf("adb pull: %s: is a directory", remote)
	}
	s, err := c.Open("sync:")
	if err != nil {
		return 0, err
	}
	defer s.Close()
	var total int64
	req := make([]byte, 8+len(remote))
	copy(req, "RECV")
	binary.LittleEndian.PutUint32(req[4:], uint32(len(remote)))
	copy(req[8:], remote)
	if _, err := s.Write(req); err != nil {
		return 0, err
	}
	head := make([]byte, 8)
	for {
		if _, err := io.ReadFull(s, head); err != nil {
			return total, err
		}
		id := string(head[:4])
		size := binary.LittleEndian.Uint32(head[4:])
		switch id {
		case "DATA":
			if size > 1<<20 {
				return total, fmt.Errorf("adb pull: absurd chunk %d", size)
			}
			buf := make([]byte, size)
			if _, err := io.ReadFull(s, buf); err != nil {
				return total, err
			}
			if err := onChunk(buf); err != nil {
				return total, err
			}
			total += int64(size)
		case "DONE":
			return total, nil
		case "FAIL":
			msg := make([]byte, size)
			if _, err := io.ReadFull(s, msg); err != nil {
				return total, err
			}
			return total, fmt.Errorf("adb pull: %s", strings.TrimSpace(string(msg)))
		default:
			return total, fmt.Errorf("adb pull: unexpected sync id %q", id)
		}
	}
}

type syncStat struct {
	mode uint32
	size uint32
}

func (c *Conn) syncStat(remote string) (syncStat, error) {
	s, err := c.Open("sync:")
	if err != nil {
		return syncStat{}, err
	}
	defer s.Close()
	req := make([]byte, 8+len(remote))
	copy(req, "STAT")
	binary.LittleEndian.PutUint32(req[4:], uint32(len(remote)))
	copy(req[8:], remote)
	if _, err := s.Write(req); err != nil {
		return syncStat{}, err
	}
	resp := make([]byte, 16)
	if _, err := io.ReadFull(s, resp); err != nil {
		return syncStat{}, err
	}
	if string(resp[:4]) != "STAT" {
		return syncStat{}, fmt.Errorf("adb stat: unexpected response %q", string(resp[:4]))
	}
	return syncStat{
		mode: binary.LittleEndian.Uint32(resp[4:]),
		size: binary.LittleEndian.Uint32(resp[8:]),
	}, nil
}

// Push writes local bytes to the device over the sync channel.
func (c *Conn) Push(remote string, data []byte, mode uint32) error {
	_, err := c.PushReader(remote, bytes.NewReader(data), mode)
	return err
}

// PushFile streams a local file to the device without holding it in memory,
// which is what makes pushing a 200 MB APK over the bridge practical.
func (c *Conn) PushFile(remote, local string, mode uint32) (int64, error) {
	f, err := os.Open(local)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	n, err := c.PushReader(remote, f, mode)
	return n, err
}

// PushReader sends everything readable from r in 64 KiB sync chunks.
func (c *Conn) PushReader(remote string, r io.Reader, mode uint32) (int64, error) {
	s, err := c.Open("sync:")
	if err != nil {
		return 0, err
	}
	defer s.Close()
	// adb sync parses the mode with %o — decimal would land as a nonsense mask.
	spec := remote + "," + strconv.FormatUint(uint64(mode), 8)
	req := make([]byte, 8+len(spec))
	copy(req, "SEND")
	binary.LittleEndian.PutUint32(req[4:], uint32(len(spec)))
	copy(req[8:], spec)
	if _, err := s.Write(req); err != nil {
		return 0, err
	}
	const chunkMax = 64 * 1024
	buf := make([]byte, 8+chunkMax)
	var sent int64
	for {
		n, rerr := io.ReadFull(r, buf[8:])
		if n > 0 {
			copy(buf, "DATA")
			binary.LittleEndian.PutUint32(buf[4:], uint32(n))
			if _, err := s.Write(buf[:8+n]); err != nil {
				return sent, err
			}
			sent += int64(n)
		}
		if rerr == io.EOF || rerr == io.ErrUnexpectedEOF {
			break
		}
		if rerr != nil {
			return sent, rerr
		}
	}
	done := make([]byte, 8)
	copy(done, "DONE")
	binary.LittleEndian.PutUint32(done[4:], uint32(mode))
	if _, err := s.Write(done); err != nil {
		return 0, err
	}
	resp := make([]byte, 8)
	if _, err := io.ReadFull(s, resp); err != nil {
		return 0, err
	}
	switch string(resp[:4]) {
	case "OKAY":
		return sent, nil
	case "FAIL":
		n := binary.LittleEndian.Uint32(resp[4:])
		msg := make([]byte, n)
		_, _ = io.ReadFull(s, msg)
		return sent, fmt.Errorf("adb push: %s", strings.TrimSpace(string(msg)))
	}
	return sent, fmt.Errorf("adb push: unexpected response %q", string(resp[:4]))
}
