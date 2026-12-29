// Package wire reads and writes the messages between the Aïdi host and the
// guest agent (ADR 0006, decision 10).
//
// The same bytes travel over vsock and virtio-serial. A virtio-serial port is
// one byte stream that may still hold bytes of an earlier session, so a session
// starts by finding a sync frame in whatever comes first.
//
// A frame is a fixed prefix, a small JSON header, and raw bytes. Numbers are
// big-endian:
//
//	offset  size  field
//	0       4     magic, "AIDI"
//	4       1     layout version, 1
//	5       1     type
//	6       2     reserved, 0
//	8       4     request id, echoed in the reply
//	12      4     header length, at most MaxHeader
//	16      4     body length, at most MaxBody
//	20            header, then body
//
// Either side may be hostile. The markers W1 to W5 say what each check is for.
package wire

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

const (
	Layout     = 1
	PrefixSize = 20
	NonceSize  = 16

	// W1: hard limits, checked before any memory is reserved. Without them, one
	// prefix could ask for 8 GiB (compare CVE-2018-12617 in the QEMU agent).
	MaxHeader = 16 << 10
	MaxBody   = 1 << 20

	// W2: how much old data a sync may skip, so that a peer that never sends one
	// cannot keep the reader busy forever.
	MaxSkipped = 4 << 20
)

// Type says what a frame is. A reply has the type of its request plus Reply.
type Type uint8

const (
	Sync      Type = 0x01
	Hello     Type = 0x02
	Heartbeat Type = 0x03
	Reply     Type = 0x80
	Error     Type = 0xFF
)

type Frame struct {
	Type   Type
	ID     uint32
	Header []byte
	Body   []byte
}

// ErrFrame marks bytes that are not a valid frame. The stream cannot be trusted
// after it: close the session instead of guessing where the next frame starts.
var ErrFrame = errors.New("invalid frame")

var magic = [4]byte{'A', 'I', 'D', 'I'}

// W3: a sync prefix is always the same 20 bytes, so it can be found in the
// middle of old data by comparing, without trusting any length in that data.
var syncPrefix = prefix(Frame{Type: Sync, Body: make([]byte, NonceSize)})

func prefix(f Frame) [PrefixSize]byte {
	var p [PrefixSize]byte
	copy(p[:], magic[:])
	p[4] = Layout
	p[5] = byte(f.Type)
	binary.BigEndian.PutUint32(p[8:], f.ID)
	binary.BigEndian.PutUint32(p[12:], uint32(len(f.Header)))
	binary.BigEndian.PutUint32(p[16:], uint32(len(f.Body)))
	return p
}

// Write sends one frame in a single call, so that frames never interleave.
func Write(w io.Writer, f Frame) error {
	if len(f.Header) > MaxHeader || len(f.Body) > MaxBody {
		return fmt.Errorf("%w: %d header and %d body bytes are over the limit", ErrFrame, len(f.Header), len(f.Body))
	}
	p := prefix(f)
	_, err := w.Write(bytes.Join([][]byte{p[:], f.Header, f.Body}, nil))
	return err
}

// Reader reads frames from a stream.
type Reader struct {
	in *bufio.Reader
}

func NewReader(r io.Reader) *Reader {
	return &Reader{in: bufio.NewReader(r)}
}

// Next reads one frame. It returns io.EOF only between frames; a stream that
// ends inside one gives io.ErrUnexpectedEOF.
func (r *Reader) Next() (Frame, error) {
	var p [PrefixSize]byte
	if _, err := io.ReadFull(r.in, p[:]); err != nil {
		return Frame{}, err
	}
	// W4: every field has one valid form. Reserved bytes are refused, not
	// ignored, so that a later version can give them a meaning safely.
	if [4]byte(p[:4]) != magic || p[4] != Layout || p[6] != 0 || p[7] != 0 {
		return Frame{}, fmt.Errorf("%w: bad prefix", ErrFrame)
	}
	header, body := binary.BigEndian.Uint32(p[12:]), binary.BigEndian.Uint32(p[16:])
	if header > MaxHeader || body > MaxBody {
		return Frame{}, fmt.Errorf("%w: %d header and %d body bytes are over the limit", ErrFrame, header, body)
	}
	data := make([]byte, header+body)
	if _, err := io.ReadFull(r.in, data); err != nil {
		// W5: a frame that is cut short is an error, never a shorter frame.
		if errors.Is(err, io.EOF) {
			err = io.ErrUnexpectedEOF
		}
		return Frame{}, err
	}
	return Frame{Type: Type(p[5]), ID: binary.BigEndian.Uint32(p[8:]), Header: data[:header:header], Body: data[header:]}, nil
}

// AwaitSync skips everything up to the next sync frame and returns its nonce.
func (r *Reader) AwaitSync() ([NonceSize]byte, error) {
	var nonce [NonceSize]byte
	var window [PrefixSize]byte
	for read := 0; read < MaxSkipped+PrefixSize; read++ {
		b, err := r.in.ReadByte()
		if err != nil {
			return nonce, err
		}
		copy(window[:], window[1:])
		window[PrefixSize-1] = b
		if window == syncPrefix {
			_, err := io.ReadFull(r.in, nonce[:])
			return nonce, err
		}
	}
	return nonce, fmt.Errorf("%w: no sync in %d bytes", ErrFrame, MaxSkipped)
}
