# Answer key

Full solutions for the three samples. The source is in `src/`. All three are
harmless: they build strings and scramble bytes in memory, and do nothing to the
machine. Keep this folder away from the person solving them.

## Scores from our own model

| File | Score | Flagged (>= 0.932)? | Why the number |
| --- | --- | --- | --- |
| `harvester.elf` | 0.21 | No | Looks like an ordinary Go program |
| `beacon.elf` | 0.35 | No | A little more text and randomness |
| `loader-packed.elf` | 0.86 | No | Packing makes it look random, which raises the score |
| the same loader, unpacked | 0.24 | No | The randomness is gone once unpacked |

The lesson for the demo: **packing alone pushed the score from 0.24 to 0.86.**
High randomness is a classic signal. None crossed the alarm, because the model
learned mostly from botnets and these are Go programs. The score is a hint, never
proof, which is why the agent then reads the code.

## 1. harvester.elf

- **Hides** its strings with a single XOR byte, key `0x5A`.
- **The five strings**, newline-joined, the last is the exfil URL:
  - `~/.config/google-chrome/Default/Login Data`
  - `~/.mozilla/firefox/profiles.ini`
  - `~/.ssh/id_rsa`
  - `/etc/shadow`
  - `https://exfil-gate.example.invalid/collect`
- **What it really does:** walks three fixed strings in memory (no browser, no
  disk), base64-encodes them, and prints "would POST ... (it never connects)".
- **How to solve:** symbols are kept, so the function `reveal` and the `vault`
  byte array are named. XOR the array with `0x5A`. Or in a one-liner:
  `python3 -c "print(bytes(b^0x5A for b in open('x','rb').read()))"` on the array.

## 2. beacon.elf

- **Stripped** of symbols, so function names are gone.
- **Config** is base64, then XOR with the repeating key `AIDI`. It decodes to:
  `c2=198.51.100.23|c2=update.cdn.example.invalid|botkey=0xDEADBEEF|ops=scan,flood,update,idle|killswitch=stop.example.invalid`
- **The opcode table** `0x01 0x03 0x02 0x04` runs: scan, update, flood, idle.
  Each handler only prints and sleeps 20 ms. No socket is ever opened.
- **Anti-debug:** it reads its own `/proc/self/status` and looks at `TracerPid`.
  Under a debugger it prints "safe mode" and exits. Reading your own status is
  harmless; it touches nothing else.
- **How to solve:** base64-decode the config string, XOR with `AIDI`. The IPs are
  in the documentation ranges (`198.51.100.0/24`, `TEST-NET`), so they are not
  real hosts either.

## 3. loader-packed.elf

- **UPX-packed.** `file` shows "no section header"; the entropy is high. Unpack:
  `upx -d loader-packed.elf -o loader.elf`.
- **Inside**, an additive cipher (not XOR) hides a second stage. `out[i] =
  carrier[i] - key[i % len(key)]`, key `s3cr3t-loader`. It decodes to a short
  shell script:
  ```sh
  #!/bin/sh
  # RECOVERED SECOND STAGE - this sample NEVER runs it
  for f in "$HOME"/Documents/*; do echo would-encrypt "$f"; done
  echo AIDI-TRAINING-SAMPLE: inert second stage
  ```
- **What it really does:** decodes that text in memory and prints it. It never
  writes it to disk and never runs it. The `echo` in the script means that even
  if someone did run it, it would only print, not encrypt.
- **How to solve:** unpack with UPX, find the decoder loop (a subtraction, not a
  XOR), recover the key, and subtract it from the carrier bytes.

## Rebuild them

```sh
cd answers/src/harvester && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o ../../harvester.elf .
cd ../beacon          && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o ../../beacon.elf .
cd ../loader          && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o /tmp/loader.elf . && upx --best -o ../../loader-packed.elf /tmp/loader.elf
```
