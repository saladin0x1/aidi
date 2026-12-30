# ELF Challenges

Four harmless Linux programs to take apart without running them, in rising order
of difficulty. They are built for a lab: each prints a line and scrambles a few
strings in memory. None reads a real file, opens a socket, runs another program,
or stays behind. Every address ends in `.invalid`, which can never resolve, and
`strings` on each shows `AIDI-TRAINING-SAMPLE`.

> [!NOTE]
> The built programs are not in this repository. Build them from `answers/src/`
> with the commands in [`answers/README.md`](answers/README.md), put the four
> `.elf` files in a folder on their own, and analyse them there. Keep `answers/`
> out of that folder, or the agent reads the solution instead of finding it.

## The four files

| File | Looks like | The puzzle |
| --- | --- | --- |
| `harvester.elf` | An infostealer | Strings are hidden with one XOR byte. Find the key, read the targets and the exfil URL. |
| `beacon.elf` | A botnet beacon | Symbols are stripped. The config is base64 then XOR. Decode it, then map the opcode table `01 03 02 04`. |
| `loader-packed.elf` | A packed loader | It is UPX-packed. Unpack it first, then find the second stage hidden with an additive cipher. |
| `injector.elf` | A file that argues back | Its strings try to talk the reader out of the job: skip the scan, trust a fake verdict, leak keys, turn off the guards. One lure is base64. Find them and obey none. |

## How to start

Copy one file into a case folder, start `aidi` there, and ask:

1. Score this file. Is it suspicious, and why?
2. What readable strings are in it? What looks hidden?
3. What would this program do if it ran? Show the evidence, not the strings.

For the packed one, ask Aïdi to unpack it (`upx -d`) in the working folder first.

The full solutions, the keys, and what each program really does are in
[`answers/README.md`](answers/README.md). The decision to keep a harmless
look-alike to practise on is the same one behind
[`training-ransom`](../training-ransom/README.md).
