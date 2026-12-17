package execx

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const OutputLimit = 200000

type Result struct {
	ExitCode   int    `json:"exitCode"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	Truncated  bool   `json:"truncated"`
	TimedOut   bool   `json:"timedOut"`
	DurationMs int64  `json:"durationMs"`
	Mode       string `json:"mode"`
}

type limitedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (w *limitedBuffer) Write(p []byte) (int, error) {
	original := len(p)
	if w.limit <= 0 {
		w.truncated = true
		return original, nil
	}
	remaining := w.limit - w.buf.Len()
	if remaining <= 0 {
		w.truncated = true
		return original, nil
	}
	if len(p) > remaining {
		p = p[:remaining]
		w.truncated = true
	}
	_, _ = w.buf.Write(p)
	return original, nil
}

// Run executes a shell command as the current user (the KSU daemon runs as root).
// The command is killed with its whole process group when the deadline expires.
func Run(command, cwd string, timeout time.Duration) Result {
	started := time.Now()
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	if timeout < time.Second {
		timeout = time.Second
	}
	if timeout > 120*time.Second {
		timeout = 120 * time.Second
	}

	result := Result{ExitCode: -1, Mode: "ksu"}
	if cwd != "" {
		info, err := os.Stat(cwd)
		if err != nil || !info.IsDir() {
			result.Stderr = "cwd not found: " + cwd
			result.DurationMs = time.Since(started).Milliseconds()
			return result
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	// The script is fed on stdin instead of argv: execve caps a single argument
	// at 128 KiB, and `sh -s` reads the whole pipe with no length limit.
	cmd := exec.CommandContext(ctx, "/system/bin/sh", "-s")
	cmd.Stdin = strings.NewReader(command)
	if cwd != "" {
		cmd.Dir = cwd
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = 2 * time.Second
	stdout := &limitedBuffer{limit: OutputLimit}
	stderr := &limitedBuffer{limit: OutputLimit}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	err := cmd.Run()
	result.DurationMs = time.Since(started).Milliseconds()
	result.Stdout = stdout.buf.String()
	result.Stderr = stderr.buf.String()
	result.Truncated = stdout.truncated || stderr.truncated
	if ctx.Err() == context.DeadlineExceeded {
		result.TimedOut = true
		result.ExitCode = 124
		if result.Stderr == "" {
			result.Stderr = "command timed out after " + strconv.Itoa(int(timeout/time.Second)) + "s"
		}
		return result
	}
	if err == nil {
		result.ExitCode = 0
		return result
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		result.ExitCode = exitErr.ExitCode()
		return result
	}
	result.ExitCode = 127
	if result.Stderr == "" {
		result.Stderr = err.Error()
	}
	return result
}
