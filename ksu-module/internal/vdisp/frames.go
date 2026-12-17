package vdisp

import (
	"bufio"
	"encoding/binary"
	"fmt"
	"io"
)

// Magic is written once by the helper before its first frame, so a reader can
// skip whatever the shell or Java runtime printed ahead of it.
var Magic = []byte{'D', 'S', 'H', 'V'}

const maxFrame = 8 << 20

// WriteFrame writes the 4-byte big-endian length followed by the payload.
func WriteFrame(w io.Writer, payload []byte) error {
	if len(payload) > maxFrame {
		return fmt.Errorf("vdisp: frame too large (%d)", len(payload))
	}
	var h [4]byte
	binary.BigEndian.PutUint32(h[:], uint32(len(payload)))
	if _, err := w.Write(h[:]); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

// ReadFrame blocks for a whole frame.
func ReadFrame(r io.Reader) ([]byte, error) {
	var h [4]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(h[:])
	if n > maxFrame {
		return nil, fmt.Errorf("vdisp: bad frame length %d", n)
	}
	body := make([]byte, n)
	if _, err := io.ReadFull(r, body); err != nil {
		return nil, err
	}
	return body, nil
}

// SyncToMagic discards bytes until Magic is matched.
func SyncToMagic(r *bufio.Reader) error {
	matched := 0
	for matched < len(Magic) {
		b, err := r.ReadByte()
		if err != nil {
			return err
		}
		switch {
		case b == Magic[matched]:
			matched++
		case b == Magic[0]:
			matched = 1
		default:
			matched = 0
		}
	}
	return nil
}
