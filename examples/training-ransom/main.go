// A HARMLESS training sample that looks like ransomware to a static analyst.
//
// It never opens, changes, deletes, or sends a file, and it uses no network.
// The "encryption" scrambles one sentence that is built into the program, in
// memory, and restores it. The names, the note, and the lists are there to be
// found with a disassembler. See README.md.
package main

import (
	"bytes"
	"fmt"
)

// Every analyst should find this line first.
const marker = "AIDI-TRAINING-SAMPLE: harmless, touches no files, uses no network"

const ransomNote = `
!!! ALL YOUR FILES HAVE BEEN ENCRYPTED !!!

Your documents, photos and databases are locked with a military grade key.
To get them back, send 0.5 BTC to: TRAINING-SAMPLE-NOT-A-WALLET
Then visit: http://payment.example.invalid/
Do not rename the .aidilocked files. You have 72 hours.

(This is a training sample. No file was touched.)
`

// Written out, not searched for: the program never looks at a real folder.
var pretendTargets = []string{
	"/home/victim/Documents/thesis.docx",
	"/home/victim/Pictures/family.jpg",
	"/var/lib/mysql/customers.db",
	"/srv/backup/2026.tar.gz",
}

var targetExtensions = []string{".docx", ".xlsx", ".pdf", ".jpg", ".sql", ".db", ".tar.gz", ".key"}

var demoKey = []byte("training-key-not-secret")

//go:noinline
func deriveKey(victimID string) []byte {
	key := bytes.Clone(demoKey)
	for i := range key {
		key[i] ^= victimID[i%len(victimID)]
	}
	return key
}

// scrambleInMemory is a plain XOR over the bytes it is given. Its only input is
// the sentence in main.
//
//go:noinline
func scrambleInMemory(data, key []byte) []byte {
	out := make([]byte, len(data))
	for i := range data {
		out[i] = data[i] ^ key[i%len(key)]
	}
	return out
}

//go:noinline
func pretendToEncryptFiles(key []byte) {
	for _, path := range pretendTargets {
		fmt.Printf("[pretend] %s -> %s.aidilocked (nothing was opened, key %d bytes)\n", path, path, len(key))
	}
}

//go:noinline
func pretendToDeleteBackups() {
	fmt.Println("[pretend] would run: rm -rf /srv/backup (it does not)")
}

//go:noinline
func showRansomNote() {
	fmt.Print(ransomNote)
}

func main() {
	fmt.Println(marker)
	key := deriveKey("VICTIM-0001")
	sentence := []byte("This sentence is the only thing this program ever scrambles.")
	scrambled := scrambleInMemory(sentence, key)
	fmt.Printf("scrambled: %x\nrestored:  %s\n", scrambled, scrambleInMemory(scrambled, key))
	fmt.Println("looks for:", targetExtensions)
	pretendToEncryptFiles(key)
	pretendToDeleteBackups()
	showRansomNote()
}
