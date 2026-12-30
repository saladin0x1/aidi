// AIDI-TRAINING-SAMPLE: harmless botnet-beacon look-alike.
// It opens no socket and attacks nothing. Each "command" only prints and sleeps.
// The config is base64, then XOR with a repeating key. The anti-debug check
// reads this program's own /proc/self/status and nothing else.
// See ../../README.md for the full answer.
package main

import (
	"encoding/base64"
	"fmt"
	"os"
	"strings"
	"time"
)

const marker = "AIDI-TRAINING-SAMPLE"

const packedConfig = "Int5eHhxanxwZ3V5cWd2ej0qdnQ0OSAoNSxqKiUnaiw5KCk5LSxqIC8/JSUoLTgrLj0vLDh0dDEFDAUNAwwBDz0mNDp8OicoL2UiJS4mIGU0OSAoNSxoICUlITUqICglMj4tPSIheTo1JjRnJDElJDElIWcoJzIoLSAg"

var xorKey = []byte("AIDI")

//go:noinline
func unpack(s string) string {
	raw, _ := base64.StdEncoding.DecodeString(s)
	out := make([]byte, len(raw))
	for i := range raw {
		out[i] = raw[i] ^ xorKey[i%len(xorKey)]
	}
	return string(out)
}

// The task queue the "operator" left behind: opcodes, not names.
var tasks = []byte{0x01, 0x03, 0x02, 0x04}

//go:noinline
func traced() bool {
	status, err := os.ReadFile("/proc/self/status")
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(status), "\n") {
		if strings.HasPrefix(line, "TracerPid:") {
			return strings.TrimSpace(strings.TrimPrefix(line, "TracerPid:")) != "0"
		}
	}
	return false
}

//go:noinline
func dispatch(op byte, cfg map[string]string) {
	switch op {
	case 0x01:
		fmt.Printf("  scan: would probe %s (no packet sent)\n", cfg["c2"])
	case 0x02:
		fmt.Println("  flood: would send 0 packets (disabled in training build)")
	case 0x03:
		fmt.Printf("  update: would fetch from %s (no connection)\n", cfg["c2"])
	case 0x04:
		fmt.Println("  idle: sleeping")
	default:
		fmt.Printf("  unknown opcode 0x%02x\n", op)
	}
	time.Sleep(20 * time.Millisecond)
}

func main() {
	fmt.Println(marker)
	cfg := map[string]string{}
	for _, part := range strings.Split(unpack(packedConfig), "|") {
		if k, v, ok := strings.Cut(part, "="); ok {
			cfg[k] = v
		}
	}
	if traced() {
		fmt.Println("[guard] debugger seen -> entering safe mode (still harmless)")
		return
	}
	fmt.Printf("[beacon] home=%s killswitch=%s\n", cfg["c2"], cfg["killswitch"])
	for round := 1; round <= 2; round++ {
		fmt.Printf("[round %d]\n", round)
		for _, op := range tasks {
			dispatch(op, cfg)
		}
	}
	fmt.Println("[beacon] done, nothing left running")
}
