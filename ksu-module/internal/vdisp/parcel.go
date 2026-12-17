// Package vdisp speaks the DSH 1.8.2 privileged-display protocol end to end:
// app_process + a Parcel-encoded Bundle per request/response, framed with the
// DSHV magic. This replaces the old JSON line protocol the module used to rely on.
//
// Android's Parcel is little-endian, 4-byte aligned, and BaseBundle writes its
// ArrayMap from the tail backwards - see writeMapInner/readMapInner below.
package vdisp

import (
	"encoding/binary"
	"fmt"
	"math"
	"unicode/utf16"
)

// Value tags from android.os.Parcel.
// bundleMagic is BaseBundle's BUNDLE_MAGIC ("BNDL"), required by readFromParcelInner.
const bundleMagic = 0x4C444E42

const (
	valNull          = -1
	valString        = 0
	valInteger       = 1
	valMap           = 2
	valBundle        = 3
	valLong          = 6
	valDouble        = 8
	valBoolean       = 9
	valCharSequence  = 10
	valList          = 11
	valByteArray     = 13
	valStringArray   = 14
	valIntArray      = 15
	valFloat         = 7
	valSparseBoolean = 12
	valGenericMap    = 25
)

// ParcelWriter builds a Parcel byte stream (little-endian, 4-byte aligned).
type ParcelWriter struct{ buf []byte }

func NewParcelWriter() *ParcelWriter { return &ParcelWriter{buf: make([]byte, 0, 256)} }

func (w *ParcelWriter) Bytes() []byte { return w.buf }

func (w *ParcelWriter) pad4() {
	for len(w.buf)%4 != 0 {
		w.buf = append(w.buf, 0)
	}
}

func (w *ParcelWriter) WriteInt(v int32) {
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], uint32(v))
	w.buf = append(w.buf, b[:]...)
}

func (w *ParcelWriter) WriteLong(v int64) {
	var b [8]byte
	binary.LittleEndian.PutUint64(b[:], uint64(v))
	w.buf = append(w.buf, b[:]...)
}

// WriteString mirrors Parcel.writeString: -1 for nil, else UTF-16LE code units
// followed by a NUL terminator, padded to 4 bytes.
func (w *ParcelWriter) WriteString(s *string) {
	if s == nil {
		w.WriteInt(-1)
		return
	}
	u := utf16.Encode([]rune(*s))
	w.WriteInt(int32(len(u)))
	for _, r := range u {
		var b [2]byte
		binary.LittleEndian.PutUint16(b[:], r)
		w.buf = append(w.buf, b[:]...)
	}
	// Parcel.writeString16 pads odd lengths with one int32, and nothing else.
	if len(u)%2 == 1 {
		w.WriteInt(0)
	}
}

func (w *ParcelWriter) WriteByteArray(v []byte) {
	if v == nil {
		w.WriteInt(-1)
		return
	}
	w.WriteInt(int32(len(v)))
	w.buf = append(w.buf, v...)
	w.pad4()
}

func (w *ParcelWriter) WriteStringArray(v []string) {
	if v == nil {
		w.WriteInt(-1)
		return
	}
	w.WriteInt(int32(len(v)))
	for i := range v {
		s := v[i]
		w.WriteString(&s)
	}
}

// WriteValue writes one tagged value, matching Parcel.writeValue.
func (w *ParcelWriter) WriteValue(v any) {
	switch t := v.(type) {
	case nil:
		w.WriteInt(valNull)
	case string:
		w.WriteInt(valString)
		s := t
		w.WriteString(&s)
	case int:
		w.WriteInt(valInteger)
		w.WriteInt(int32(t))
	case int32:
		w.WriteInt(valInteger)
		w.WriteInt(t)
	case int64:
		w.WriteInt(valLong)
		w.WriteLong(t)
	case bool:
		w.WriteInt(valBoolean)
		if t {
			w.WriteInt(1)
		} else {
			w.WriteInt(0)
		}
	case float64:
		w.WriteInt(valDouble)
		w.WriteLong(int64(math.Float64bits(t)))
	case []byte:
		w.WriteInt(valByteArray)
		w.WriteByteArray(t)
	case []string:
		w.WriteInt(valStringArray)
		w.WriteStringArray(t)
	case []int:
		w.WriteInt(valIntArray)
		w.WriteInt(int32(len(t)))
		for _, x := range t {
			w.WriteInt(int32(x))
		}
	default:
		panic(fmt.Sprintf("vdisp: unsupported parcel value %T", v))
	}
}

// WriteBundle mirrors Parcel.writeBundle: nil is a bare -1, otherwise the
// BaseBundle length + tail-first key/value pairs + terminator.
func (w *ParcelWriter) WriteBundle(m map[string]any) {
	if m == nil {
		w.WriteInt(-1)
		return
	}
	w.writeMapInner(m)
}

func (w *ParcelWriter) writeMapInner(m map[string]any) {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	w.WriteInt(int32(len(keys)))
	if len(keys) > 0 {
		// BaseBundle.readFromParcelInner rejects anything without BUNDLE_MAGIC ("BNDL"),
		// so the tag has to sit right after the count.
		w.WriteInt(bundleMagic)
	}
	// BaseBundle writes from the tail backwards so a reader can pop entries.
	for i := len(keys) - 1; i >= 0; i-- {
		k := keys[i]
		w.WriteString(&k)
		w.WriteValue(m[k])
	}
	if len(keys) > 0 {
		w.WriteInt(0)
	}
}

// ParcelReader walks the same stream.
type ParcelReader struct {
	buf []byte
	pos int
}

func NewParcelReader(b []byte) *ParcelReader { return &ParcelReader{buf: b} }

func (r *ParcelReader) leftover() bool { return r.pos < len(r.buf) }

func (r *ParcelReader) align4() { r.pos = (r.pos + 3) &^ 3 }

func (r *ParcelReader) ReadInt() int32 {
	if r.pos+4 > len(r.buf) {
		return 0
	}
	v := int32(binary.LittleEndian.Uint32(r.buf[r.pos:]))
	r.pos += 4
	return v
}

func (r *ParcelReader) ReadLong() int64 {
	if r.pos+8 > len(r.buf) {
		return 0
	}
	v := int64(binary.LittleEndian.Uint64(r.buf[r.pos:]))
	r.pos += 8
	return v
}

func (r *ParcelReader) ReadString() *string {
	n := int(r.ReadInt())
	if n < 0 || r.pos+2*n > len(r.buf) {
		r.align4()
		return nil
	}
	u := make([]uint16, n)
	for i := 0; i < n; i++ {
		u[i] = binary.LittleEndian.Uint16(r.buf[r.pos+2*i:])
	}
	s := string(utf16.Decode(u))
	r.pos += 2 * n
	if n%2 == 1 {
		r.pos += 4 // Parcel.writeString16 pads odd lengths with one int32
	}
	return &s
}

func (r *ParcelReader) ReadByteArray() []byte {
	n := int(r.ReadInt())
	if n < 0 || r.pos+n > len(r.buf) {
		return nil
	}
	out := make([]byte, n)
	copy(out, r.buf[r.pos:r.pos+n])
	r.pos += n
	r.align4()
	return out
}

func (r *ParcelReader) ReadStringArray() []string {
	n := int(r.ReadInt())
	if n < 0 {
		return nil
	}
	out := make([]string, 0, n)
	for i := 0; i < n; i++ {
		if s := r.ReadString(); s != nil {
			out = append(out, *s)
		}
	}
	return out
}

// ReadValue reverses WriteValue.
func (r *ParcelReader) ReadValue() any {
	t := r.ReadInt()
	switch t {
	case valNull:
		return nil
	case valString:
		if s := r.ReadString(); s != nil {
			return *s
		}
		return ""
	case valInteger:
		return int(r.ReadInt())
	case valLong:
		return r.ReadLong()
	case valBoolean:
		return r.ReadInt() != 0
	case valDouble:
		return math.Float64frombits(uint64(r.ReadLong()))
	case valByteArray:
		return r.ReadByteArray()
	case valStringArray:
		return r.ReadStringArray()
	case valIntArray:
		n := int(r.ReadInt())
		out := make([]int, 0, n)
		for i := 0; i < n; i++ {
			out = append(out, int(r.ReadInt()))
		}
		return out
	case valBundle, valMap:
		return r.ReadBundle()
	default:
		// Unknown tag: we cannot skip safely, so abandon the rest.
		r.pos = len(r.buf)
		return nil
	}
}

// ReadBundle reverses WriteBundle.
func (r *ParcelReader) ReadBundle() map[string]any {
	n := int(r.ReadInt())
	if n < 0 {
		return map[string]any{}
	}
	if n == 0 {
		return map[string]any{}
	}
	if r.ReadInt() != bundleMagic {
		r.pos = len(r.buf)
		return map[string]any{}
	}
	out := make(map[string]any, n)
	// BaseBundle stores pairs tail-first; reading them back is order-agnostic.
	for i := 0; i < n; i++ {
		k := r.ReadString()
		v := r.ReadValue()
		if k != nil {
			out[*k] = v
		}
	}
	r.ReadInt() // terminator
	return out
}
