package main

import (
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// handleFileOffer downloads a file offered by the plugin and writes it to the
// requested phone path. It mirrors the App channel's file-offer/file-result
// protocol (the plugin only sends downloadUrl to this module channel).
func handleFileOffer(client *wsClient, message map[string]any) {
	id := stringField(message, "id")
	if id == "" {
		return
	}
	result := func(ok bool, path string, size int64, errMsg string) {
		payload := map[string]any{"type": "file-result", "id": id, "ok": ok, "path": path, "bytes": size, "error": errMsg}
		if err := client.send(payload); err != nil {
			log.Printf("file-offer %s: send result: %v", id, err)
		}
	}

	rawName := stringField(message, "name")
	name := safePhoneName(filepath.Base(strings.ReplaceAll(rawName, "\\", "/")))
	if name == "" || name == "." || name == "/" {
		name = "download.bin"
	}
	dest := strings.TrimSpace(stringField(message, "dest"))
	if dest == "" {
		dest = "/sdcard/Download/DSH-Go/" + name
	}
	dest = strings.ReplaceAll(dest, "\\", "/")
	if !strings.HasPrefix(dest, "/") {
		dest = "/sdcard/" + strings.TrimLeft(dest, "/")
	}
	if strings.HasSuffix(dest, "/") {
		dest += name
	} else if st, err := os.Stat(dest); err == nil && st.IsDir() {
		dest = filepath.Join(dest, name)
	}

	rawURL := strings.TrimSpace(stringField(message, "downloadUrl"))
	if rawURL == "" {
		rawURL = strings.TrimSpace(stringField(message, "url"))
	}
	if rawURL == "" || strings.HasPrefix(rawURL, "/") {
		result(false, "", 0, "download-url-missing")
		return
	}

	dir := filepath.Dir(dest)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		result(false, "", 0, "mkdir: "+err.Error())
		return
	}
	tmp := filepath.Join(dir, fmt.Sprintf(".%s.%s.part", filepath.Base(dest), id))
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		result(false, "", 0, "open: "+err.Error())
		return
	}
	cleanup := func() {
		_ = out.Close()
		_ = os.Remove(tmp)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Hour)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		cleanup()
		result(false, "", 0, "request: "+err.Error())
		return
	}
	req.Header.Set("Accept-Encoding", "identity")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		cleanup()
		result(false, "", 0, "download: "+err.Error())
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		cleanup()
		result(false, "", 0, fmt.Sprintf("HTTP %d", resp.StatusCode))
		return
	}
	n, copyErr := io.Copy(out, resp.Body)
	closeErr := out.Close()
	if copyErr != nil {
		_ = os.Remove(tmp)
		result(false, "", 0, "write: "+copyErr.Error())
		return
	}
	if closeErr != nil {
		_ = os.Remove(tmp)
		result(false, "", 0, "close: "+closeErr.Error())
		return
	}
	if err := os.Rename(tmp, dest); err != nil {
		_ = os.Remove(tmp)
		result(false, "", 0, "rename: "+err.Error())
		return
	}
	_ = os.Chmod(dest, 0o644)
	_ = os.Chown(dest, 1023, 1023)
	// Best-effort media visibility so file managers see the new file promptly.
	_ = exec.Command("am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE", "-d", "file://"+dest).Run()
	log.Printf("file-offer %s: saved %s (%d bytes)", id, dest, n)
	result(true, dest, n, "")
}

func safePhoneName(name string) string {
	name = strings.ReplaceAll(name, "\\", "/")
	name = filepath.Base(name)
	name = strings.TrimSpace(name)
	var b strings.Builder
	for _, r := range name {
		if r < 0x20 || strings.ContainsRune("\\/:*?\"<>|", r) {
			b.WriteRune('_')
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}
