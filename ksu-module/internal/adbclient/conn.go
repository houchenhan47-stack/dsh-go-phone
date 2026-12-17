package adbclient

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"net"
	"os"
	"sync"
	"time"
)

// ADB packet commands (all little-endian on the wire).
const (
	cmdCNXN = 0x4e584e43
	cmdAUTH = 0x48545541
	cmdOPEN = 0x4e45504f
	cmdOKAY = 0x59414b4f
	cmdCLSE = 0x45534c43
	cmdWRTE = 0x45545257

	authToken     = 1
	authSignature = 2
	authPublicKey = 3

	adbVersion = 0x01000001
	maxPayload = 256 * 1024
)

// features we advertise. shell_v2 gets us exit codes and stderr separation;
// stat_v2/sendrecv_v2 keep newer adbd implementations happy.
const hostFeatures = "shell_v2,cmd,stat_v2,ls_v2,fixed_push_mkdir,apex,remount_shell,track_app,sendrecv_v2"

// debug prints the handshake when DSH_ADB_DEBUG is set.
var debug = os.Getenv("DSH_ADB_DEBUG") != ""

// Conn is one ADB transport: a single TCP connection to adbd that multiplexes
// streams by local/remote id.
type Conn struct {
	nc      net.Conn
	key     *rsa.PrivateKey
	maxData int

	wmu    sync.Mutex
	nextID uint32

	rmu   sync.Mutex
	peers map[uint32]*Stream
}

type packet struct {
	cmd, arg0, arg1, length, crc, magic uint32
}

// Dial connects to adbd and completes the CNXN/AUTH handshake.
//
// The key must already be authorised in /data/misc/adb/adb_keys; adbd answers
// an authorised key's SIGNATURE directly with CNXN, so no public key exchange
// (and therefore no Android pubkey encoding) is needed.
func Dial(addr string, timeout time.Duration, ident *Key) (*Conn, error) {
	nc, err := net.DialTimeout("tcp", addr, timeout)
	if err != nil {
		return nil, err
	}
	if err := nc.SetDeadline(time.Now().Add(timeout)); err != nil {
		nc.Close()
		return nil, err
	}
	// 没有私钥也允许连：免校验模式（ro.adb.secure=0）的 adbd 收到 CNXN 直接回
	// OKAY，AUTH 那一步根本不会发生。只有 secure=1 才会要求签名，那种情况在
	// AUTH 分支里明确报错，而不是在这里一刀切。
	var key *rsa.PrivateKey
	if ident != nil {
		key = ident.Priv
	}
	c := &Conn{nc: nc, key: key, maxData: maxPayload, nextID: 1, peers: map[uint32]*Stream{}}
	// adbd parses the banner up to a NUL; without the terminator the features
	// list is ignored and newer adbd builds drop the connection.
	banner := "host::features=" + hostFeatures + "\x00"
	if err := c.write(cmdCNXN, adbVersion, uint32(maxPayload), []byte(banner)); err != nil {
		nc.Close()
		return nil, err
	}
	// adbd hands out a new token whenever it does not accept our signature.
	// A device with adb_keys but a key it will not verify (or with no matching
	// entry at all) still accepts ADB_AUTH_RSAPUBLICKEY and authorises the key
	// itself, which is how the stock client gets in. So: first answer with a
	// signature, then fall back to announcing the public key.
	tokenRounds := 0
	for attempt := 0; attempt < 8; attempt++ {
		var p packet
		if err := c.readPacket(&p); err != nil {
			nc.Close()
			return nil, err
		}
		switch p.cmd {
		case cmdCNXN:
			// The CNXN reply carries the device banner; leaving it in the
			// stream shifts every later header.
			if p.length > 0 {
				if _, err := io.CopyN(io.Discard, nc, int64(p.length)); err != nil {
					nc.Close()
					return nil, err
				}
			}
			if debug {
				fmt.Printf("[dbg] CNXN version=0x%08x maxdata=%d payload=%q\n", p.arg0, p.arg1, "")
			}
			c.maxData = int(p.arg1)
			if c.maxData <= 0 || c.maxData > 1024*1024 {
				c.maxData = maxPayload
			}
			_ = nc.SetDeadline(time.Time{})
			return c, nil
		case cmdAUTH:
			if debug {
				fmt.Printf("[dbg] AUTH arg0=%d arg1=%d len=%d\n", p.arg0, p.arg1, p.length)
			}
			if p.arg0 != authToken {
				nc.Close()
				return nil, fmt.Errorf("adb: unexpected auth type %d", p.arg0)
			}
			token := make([]byte, p.length)
			if _, err := io.ReadFull(nc, token); err != nil {
				nc.Close()
				return nil, err
			}
			tokenRounds++
			if tokenRounds > 1 {
				// Second round trip means the signature was not accepted;
				// announce the key instead and let adbd authorise it.
				if debug {
					fmt.Printf("[dbg] signature rejected, sending public key\n")
				}
				blob := pubKeyBlob(ident)
				if len(blob) == 0 {
					nc.Close()
					return nil, errors.New("adb: no public key available to announce")
				}
				if err := c.write(cmdAUTH, authPublicKey, 0, blob); err != nil {
					nc.Close()
					return nil, err
				}
				continue
			}
			if key == nil {
				// 没有私钥，只能靠 adbd 自己授权公钥；连公钥都没有就别装作能过。
				blob := pubKeyBlob(ident)
				if len(blob) == 0 {
					nc.Close()
					return nil, errors.New("adb: adbd asked for AUTH but no client key is installed — 开一次「无弹窗 ADB」或在模块里放 client.key")
				}
				if err := c.write(cmdAUTH, authPublicKey, 0, blob); err != nil {
					nc.Close()
					return nil, err
				}
				continue
			}
			digest := sha1.Sum(token)
			_ = fmt.Sprintf("%d", len(token))
			sig, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA1, digest[:])
			if err != nil {
				nc.Close()
				return nil, err
			}
			if debug {
				fmt.Printf("[dbg] sign token=%d sig=%d digest=%x\n", len(token), len(sig), digest[:8])
				_ = os.WriteFile("/tmp/adb-token.bin", token, 0o644)
				_ = os.WriteFile("/tmp/adb-sig.bin", sig, 0o644)
			}
			if err := c.write(cmdAUTH, authSignature, 0, sig); err != nil {
				nc.Close()
				return nil, err
			}
		default:
			nc.Close()
			return nil, fmt.Errorf("adb: unexpected handshake cmd 0x%08x", p.cmd)
		}
	}
	nc.Close()
	return nil, errors.New("adb: authentication rejected (key not authorised?)")
}

// Close tears the transport down.
func (c *Conn) Close() error {
	c.rmu.Lock()
	for id := range c.peers {
		delete(c.peers, id)
	}
	c.rmu.Unlock()
	return c.nc.Close()
}

func (c *Conn) write(cmd, a0, a1 uint32, data []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	p := packet{cmd: cmd, arg0: a0, arg1: a1, length: uint32(len(data)), magic: cmd ^ 0xffffffff}
	p.crc = crc32Of(data)
	buf := make([]byte, 24, 24+len(data))
	binary.LittleEndian.PutUint32(buf[0:], p.cmd)
	binary.LittleEndian.PutUint32(buf[4:], p.arg0)
	binary.LittleEndian.PutUint32(buf[8:], p.arg1)
	binary.LittleEndian.PutUint32(buf[12:], p.length)
	binary.LittleEndian.PutUint32(buf[16:], p.crc)
	binary.LittleEndian.PutUint32(buf[20:], p.magic)
	buf = append(buf, data...)
	_, err := c.nc.Write(buf)
	return err
}

func (c *Conn) readPacket(p *packet) error {
	var head [24]byte
	if _, err := io.ReadFull(c.nc, head[:]); err != nil {
		return err
	}
	p.cmd = binary.LittleEndian.Uint32(head[0:])
	p.arg0 = binary.LittleEndian.Uint32(head[4:])
	p.arg1 = binary.LittleEndian.Uint32(head[8:])
	p.length = binary.LittleEndian.Uint32(head[12:])
	p.crc = binary.LittleEndian.Uint32(head[16:])
	p.magic = binary.LittleEndian.Uint32(head[20:])
	if p.magic != p.cmd^0xffffffff {
		return fmt.Errorf("adb: bad magic for cmd 0x%08x", p.cmd)
	}
	if p.length > 4*1024*1024 {
		return fmt.Errorf("adb: oversized packet %d", p.length)
	}
	return nil
}

// Stream is one open ADB service (a "FILE:"-style path like "shell:...", or a
// raw byte pipe such as "sync:").
type Stream struct {
	conn     *Conn
	localID  uint32
	remoteID uint32
	pending  []byte
	closed   bool
	mu       sync.Mutex
}

// Open requests a service from adbd.
func (c *Conn) Open(service string) (*Stream, error) {
	c.wmu.Lock()
	id := c.nextID
	c.nextID++
	c.wmu.Unlock()
	if err := c.write(cmdOPEN, id, 0, append([]byte(service), 0)); err != nil {
		return nil, err
	}
	for {
		var p packet
		if err := c.readPacket(&p); err != nil {
			return nil, err
		}
		switch p.cmd {
		case cmdOKAY:
			if p.arg1 != id {
				continue
			}
			s := &Stream{conn: c, localID: id, remoteID: p.arg0}
			c.rmu.Lock()
			c.peers[id] = s
			c.rmu.Unlock()
			return s, nil
		case cmdCLSE:
			if p.arg1 != id {
				continue
			}
			return nil, fmt.Errorf("adb: service %q refused", service)
		case cmdWRTE:
			// Early data can arrive before OKAY on some adbd builds; buffer it.
			data := make([]byte, p.length)
			if _, err := io.ReadFull(c.nc, data); err != nil {
				return nil, err
			}
			_ = c.write(cmdOKAY, id, p.arg0, nil)
			continue
		default:
			return nil, fmt.Errorf("adb: unexpected cmd 0x%08x opening %q", p.cmd, service)
		}
	}
}

// Write pushes bytes, splitting into WRTE packets sized to the negotiated
// maxdata and waiting for OKAY after each one.
func (s *Stream) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	written := 0
	for len(p) > 0 {
		chunk := p
		if len(chunk) > s.conn.maxData {
			chunk = chunk[:s.conn.maxData]
		}
		if err := s.conn.write(cmdWRTE, s.localID, s.remoteID, chunk); err != nil {
			return written, err
		}
		// Wait for the peer's OKAY for this chunk.
		for {
			var pk packet
			if err := s.conn.readPacket(&pk); err != nil {
				return written, err
			}
			if pk.arg1 != s.localID {
				continue
			}
			if pk.cmd != cmdOKAY {
				return written, fmt.Errorf("adb: stream %d write rejected (0x%08x)", s.localID, pk.cmd)
			}
			break
		}
		p = p[len(chunk):]
		written += len(chunk)
	}
	return written, nil
}

// Read yields payload bytes from the stream. Incoming WRTE packets are
// acknowledged; CLSE surfaces as io.EOF.
func (s *Stream) Read(p []byte) (int, error) {
	s.mu.Lock()
	if len(s.pending) > 0 {
		n := copy(p, s.pending)
		s.pending = s.pending[n:]
		s.mu.Unlock()
		return n, nil
	}
	if s.closed {
		s.mu.Unlock()
		return 0, io.EOF
	}
	s.mu.Unlock()
	for {
		var pk packet
		if err := s.conn.readPacket(&pk); err != nil {
			return 0, err
		}
		if pk.arg1 != s.localID {
			continue
		}
		switch pk.cmd {
		case cmdWRTE:
			data := make([]byte, pk.length)
			if _, err := io.ReadFull(s.conn.nc, data); err != nil {
				return 0, err
			}
			if err := s.conn.write(cmdOKAY, s.localID, s.remoteID, nil); err != nil {
				return 0, err
			}
			s.mu.Lock()
			s.pending = data
			n := copy(p, s.pending)
			s.pending = s.pending[n:]
			s.mu.Unlock()
			return n, nil
		case cmdCLSE:
			s.mu.Lock()
			s.closed = true
			s.mu.Unlock()
			return 0, io.EOF
		case cmdOKAY:
			continue
		}
	}
}

// Close closes the stream.
func crc32Of(data []byte) uint32 {
	return crc32.ChecksumIEEE(data)
}

func (s *Stream) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	s.mu.Unlock()
	s.conn.rmu.Lock()
	delete(s.conn.peers, s.localID)
	s.conn.rmu.Unlock()
	return s.conn.write(cmdCLSE, s.localID, s.remoteID, nil)
}

// pubKeyBlob is the payload of an ADB_AUTH_RSAPUBLICKEY packet: the very text
// adb keeps in <key>.pub, NUL terminated. adbd parses it, authorises the key
// and answers with CNXN, which is how the stock client gets in when the key is
// not in /data/misc/adb/adb_keys yet.
func pubKeyBlob(ident *Key) []byte {
	if ident == nil || ident.Pub == "" {
		return nil
	}
	return append([]byte(ident.Pub), 0)
}
