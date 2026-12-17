package main

import (
	"fmt"
	"net"
	"sync"
	"time"
)

// TCP/UDP-over-ws tunnel: JSON control frames + binary data frames.
// Binary frame layout: [1 byte idLen][idLen bytes id][payload]
//
// Data can arrive before the phone-side dial to the target finishes — adb sends
// its CNXN packet the instant the forwarded socket connects, and the very first
// frames used to be dropped because the connection was only registered after the
// dial returned ("adb devices" showed the phone as offline, raw test sockets
// received nothing). Entries are therefore reserved before dialing and writes
// are queued until the connection is attached.
type tunnelHub struct {
	client *wsClient
	mu     sync.Mutex
	conns  map[string]*tunnelEntry
}

type tunnelEntry struct {
	queue    chan []byte
	mu       sync.Mutex
	conn     net.Conn
	closed   bool
	datagram bool
}

func newTunnelHub(client *wsClient) *tunnelHub {
	return &tunnelHub{client: client, conns: map[string]*tunnelEntry{}}
}

func encodeTunnelFrame(id string, payload []byte) []byte {
	frame := make([]byte, 0, 1+len(id)+len(payload))
	frame = append(frame, byte(len(id)))
	frame = append(frame, id...)
	return append(frame, payload...)
}

func decodeTunnelFrame(data []byte) (string, []byte, bool) {
	if len(data) < 1 {
		return "", nil, false
	}
	n := int(data[0])
	if n == 0 || len(data) < 1+n {
		return "", nil, false
	}
	return string(data[1 : 1+n]), data[1+n:], true
}

func (h *tunnelHub) open(id, proto, host string, port int, timeoutMs int64) {
	if timeoutMs <= 0 {
		timeoutMs = 8000
	}
	if proto != "udp" {
		proto = "tcp"
	}
	entry := &tunnelEntry{queue: make(chan []byte, 512), datagram: proto == "udp"}
	h.mu.Lock()
	if previous := h.conns[id]; previous != nil {
		previous.shutdown()
	}
	h.conns[id] = entry
	h.mu.Unlock()
	go h.dialAndServe(id, proto, entry, host, port, timeoutMs)
}

func (h *tunnelHub) dialAndServe(id, proto string, entry *tunnelEntry, host string, port int, timeoutMs int64) {
	addr := net.JoinHostPort(host, fmt.Sprint(port))
	conn, err := net.DialTimeout(proto, addr, time.Duration(timeoutMs)*time.Millisecond)
	if err != nil {
		_ = h.client.send(map[string]any{"type": "tunnel", "id": id, "op": "open", "ok": false, "proto": proto, "error": err.Error()})
		h.close(id)
		return
	}
	entry.attach(conn)
	if err := h.client.send(map[string]any{"type": "tunnel", "id": id, "op": "open", "ok": true, "proto": proto, "peer": addr}); err != nil {
		h.close(id)
		return
	}
	go h.pump(id, entry)
}

func (h *tunnelHub) pump(id string, entry *tunnelEntry) {
	size := 32 * 1024
	if entry.datagram {
		size = 65535
	}
	buf := make([]byte, size)
	for {
		n, err := entry.read(buf)
		if n > 0 {
			if werr := h.client.sendBinary(encodeTunnelFrame(id, buf[:n])); werr != nil {
				break
			}
		}
		if err != nil {
			break
		}
	}
	h.close(id)
	_ = h.client.send(map[string]any{"type": "tunnel", "id": id, "op": "closed"})
}

func firstByte(b []byte) int {
	if len(b) == 0 {
		return -1
	}
	return int(b[0])
}

func (h *tunnelHub) write(id string, payload []byte) bool {
	h.mu.Lock()
	entry := h.conns[id]
	h.mu.Unlock()
	if entry == nil || len(payload) == 0 {
		return false
	}
	entry.enqueue(payload)
	return true
}

func (h *tunnelHub) close(id string) {
	h.mu.Lock()
	entry := h.conns[id]
	delete(h.conns, id)
	h.mu.Unlock()
	if entry != nil {
		entry.shutdown()
	}
}

func (h *tunnelHub) closeAll() {
	h.mu.Lock()
	entries := make([]*tunnelEntry, 0, len(h.conns))
	for _, entry := range h.conns {
		entries = append(entries, entry)
	}
	h.mu.Unlock()
	for _, entry := range entries {
		entry.shutdown()
	}
}

// attach binds the dialed connection and flushes queued writes in order.
func (e *tunnelEntry) attach(conn net.Conn) {
	e.mu.Lock()
	e.conn = conn
	e.mu.Unlock()
	go func() {
		for chunk := range e.queue {
			e.mu.Lock()
			conn := e.conn
			closed := e.closed
			e.mu.Unlock()
			if closed || conn == nil {
				return
			}
			if _, err := conn.Write(chunk); err != nil {
				return
			}
		}
	}()
}

func (e *tunnelEntry) enqueue(payload []byte) {
	// Hold the lock across the send so shutdown cannot close the channel
	// between the closed check and the send (that would panic).
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return
	}
	select {
	case e.queue <- payload:
	default:
		// Queue full: the peer is not draining; drop instead of blocking the
		// websocket read loop for every other session.
	}
}

func (e *tunnelEntry) read(buf []byte) (int, error) {
	e.mu.Lock()
	conn := e.conn
	e.mu.Unlock()
	if conn == nil {
		return 0, net.ErrClosed
	}
	return conn.Read(buf)
}

func (e *tunnelEntry) shutdown() {
	e.mu.Lock()
	if e.closed {
		e.mu.Unlock()
		return
	}
	e.closed = true
	conn := e.conn
	e.conn = nil
	e.mu.Unlock()
	if conn != nil {
		_ = conn.Close()
	}
	close(e.queue)
}
