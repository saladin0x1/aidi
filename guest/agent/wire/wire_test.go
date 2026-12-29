package wire

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"runtime"
	"testing"
)

func encode(t testing.TB, f Frame) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := Write(&out, f); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestRoundTrip(t *testing.T) {
	first := Frame{Type: Hello, ID: 7, Header: []byte(`{"min":1}`), Body: []byte{0, 1, 2}}
	last := Frame{Type: Heartbeat | Reply, ID: 1<<32 - 1, Header: []byte{}, Body: []byte{}}
	r := NewReader(bytes.NewReader(append(encode(t, first), encode(t, last)...)))
	for _, want := range []Frame{first, last} {
		got, err := r.Next()
		if err != nil || got.Type != want.Type || got.ID != want.ID || !bytes.Equal(got.Header, want.Header) || !bytes.Equal(got.Body, want.Body) {
			t.Fatalf("got %+v, %v; want %+v", got, err, want)
		}
	}
	if _, err := r.Next(); err != io.EOF {
		t.Fatalf("after the last frame: %v, want io.EOF", err)
	}
}

// The layout is a contract with the Swift side, so it is spelled out here.
func TestLayout(t *testing.T) {
	got := encode(t, Frame{Type: Hello, ID: 0x01020304, Header: []byte("{}"), Body: []byte("x")})
	want := []byte("AIDI\x01\x02\x00\x00\x01\x02\x03\x04\x00\x00\x00\x02\x00\x00\x00\x01{}x")
	if !bytes.Equal(got, want) {
		t.Fatalf("got  %x\nwant %x", got, want)
	}
}

func TestRefusesBadPrefix(t *testing.T) {
	good := encode(t, Frame{Type: Hello})
	for name, change := range map[string]func([]byte){
		"magic":          func(p []byte) { p[0] = 'a' },
		"layout":         func(p []byte) { p[4] = 2 },
		"reserved":       func(p []byte) { p[7] = 1 },
		"header too big": func(p []byte) { binary.BigEndian.PutUint32(p[12:], MaxHeader+1) },
		"body too big":   func(p []byte) { binary.BigEndian.PutUint32(p[16:], MaxBody+1) },
		"lengths that overflow when added": func(p []byte) {
			binary.BigEndian.PutUint32(p[12:], 1<<31)
			binary.BigEndian.PutUint32(p[16:], 1<<31)
		},
	} {
		bad := bytes.Clone(good)
		change(bad)
		if _, err := NewReader(bytes.NewReader(bad)).Next(); !errors.Is(err, ErrFrame) {
			t.Errorf("%s: got %v, want ErrFrame", name, err)
		}
	}
}

// W1. The limit must hold before the memory is reserved, not after.
func TestHugeLengthReservesNothing(t *testing.T) {
	p := encode(t, Frame{Type: Hello})
	binary.BigEndian.PutUint32(p[16:], 1<<32-1)
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	for range 100 {
		_, _ = NewReader(bytes.NewReader(p)).Next()
	}
	runtime.ReadMemStats(&after)
	if used := after.TotalAlloc - before.TotalAlloc; used > 4<<20 {
		t.Fatalf("100 refused frames reserved %d bytes", used)
	}
}

func TestCutShort(t *testing.T) {
	whole := encode(t, Frame{Type: Hello, Header: []byte("{}"), Body: []byte("body")})
	for n := 1; n < len(whole); n++ {
		if _, err := NewReader(bytes.NewReader(whole[:n])).Next(); err != io.ErrUnexpectedEOF {
			t.Fatalf("%d of %d bytes: %v, want io.ErrUnexpectedEOF", n, len(whole), err)
		}
	}
}

func TestSyncSkipsOldData(t *testing.T) {
	nonce := [NonceSize]byte{1, 2, 3, 15: 9}
	sync := encode(t, Frame{Type: Sync, Body: nonce[:]})
	old := encode(t, Frame{Type: Hello, ID: 3, Header: []byte("{}"), Body: bytes.Repeat([]byte("AIDI"), 50)})
	for name, before := range map[string][]byte{
		"nothing":              nil,
		"a whole old frame":    old,
		"half an old frame":    old[len(old)/2:],
		"the start of a sync":  sync[:PrefixSize-1],
		"a frame cut mid-body": old[:PrefixSize+30],
	} {
		next := encode(t, Frame{Type: Hello, ID: 1})
		r := NewReader(bytes.NewReader(bytes.Join([][]byte{before, sync, next}, nil)))
		if got, err := r.AwaitSync(); err != nil || got != nonce {
			t.Errorf("after %s: got %x, %v", name, got, err)
			continue
		}
		if f, err := r.Next(); err != nil || f.ID != 1 {
			t.Errorf("after %s: the next frame is %+v, %v", name, f, err)
		}
	}
}

// W2.
func TestSyncGivesUp(t *testing.T) {
	endless := io.LimitReader(zeros{}, 1<<40)
	if _, err := NewReader(endless).AwaitSync(); !errors.Is(err, ErrFrame) {
		t.Fatalf("got %v, want ErrFrame", err)
	}
}

type zeros struct{}

func (zeros) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}

// Any input either fails or gives frames that encode to the same bytes again.
func FuzzNext(f *testing.F) {
	f.Add(encode(f, Frame{Type: Hello, ID: 1, Header: []byte(`{"min":1,"max":1}`)}))
	f.Add(encode(f, Frame{Type: Error, ID: 2, Header: []byte("{}"), Body: []byte("body")}))
	f.Fuzz(func(t *testing.T, input []byte) {
		r := NewReader(bytes.NewReader(input))
		var again bytes.Buffer
		for {
			frame, err := r.Next()
			if err != nil {
				break
			}
			if err := Write(&again, frame); err != nil {
				t.Fatal(err)
			}
		}
		if !bytes.HasPrefix(input, again.Bytes()) {
			t.Fatalf("read frames that were not in the input")
		}
	})
}

// A sync is found exactly where its bytes first appear.
func FuzzAwaitSync(f *testing.F) {
	f.Add([]byte("old bytes"), []byte("0123456789abcdef"))
	f.Add([]byte("AIDI\x01\x01\x00\x00\x00"), []byte("AIDIAIDIAIDIAIDI"))
	f.Fuzz(func(t *testing.T, before, nonce []byte) {
		if len(nonce) != NonceSize || bytes.Contains(before, syncPrefix[:]) {
			t.Skip()
		}
		sync := encode(t, Frame{Type: Sync, Body: nonce})
		got, err := NewReader(bytes.NewReader(append(bytes.Clone(before), sync...))).AwaitSync()
		if err != nil || !bytes.Equal(got[:], nonce) {
			t.Fatalf("got %x, %v; want %x", got, err, nonce)
		}
	})
}
