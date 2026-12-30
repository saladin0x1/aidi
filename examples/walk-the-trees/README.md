# Walk the Trees

Four files on their way through Aïdi's malware model, one question at a time.

> [!NOTE]
> No malware runs here, and none is in this folder. The three `.ember.json` files
> hold facts that EMBER2024 published about real malware: its size, how often each
> byte occurs, and how many of its texts contain certain words.

| File | What it is | Score | Flagged? | Right? |
| --- | --- | --- | --- | --- |
| `mirai.ember.json` | Mirai, a botnet | 99.8% | Yes | Yes |
| `xmrig.ember.json` | XMRig, a coin miner | 99.8% | Yes | Yes |
| `lockbit.ember.json` | LockBit, ransomware | 11.0% | No | **No, missed** |
| [`training-ransom.elf`](../training-ransom/README.md) | Our harmless look-alike of ransomware | 35.5% | No | Yes |

The model had never seen any of them: the malware is from the test files.

## The whole scan, start to finish

Before any tree votes, the file becomes 696 numbers. This animation follows a
small, harmless `Hello` program of 15,960 bytes from its raw bytes to a score,
and ends by putting it next to Mirai on the same 201 trees.

<video src="https://github.com/saladin0x1/aidi/raw/main/examples/walk-the-trees/images/scan.mp4" width="680" controls muted autoplay loop playsinline poster="images/scan-poster.png">
  <img src="images/scan-poster.png" width="680" alt="A small Hello program is scanned into 696 numbers, then scored by the 201 trees. It ends at 66.4 percent, below the 93.2 percent alarm, not flagged, next to Mirai at 99.8 percent.">
</video>

> If the video does not play in your viewer, open
> [`images/scan.mp4`](images/scan.mp4) directly.

The 696 numbers come in four groups:

| Group | Numbers | What it reads |
| --- | --- | --- |
| General | 7 | Size, overall randomness, and the first bytes |
| Bytes | 256 | How often each byte value from 0 to 255 occurs |
| Randomness | 256 | How random each 2,048-byte window is |
| Texts | 177 | Counts, lengths, letters, and words such as `/bin/` |

Then the 201 trees vote. Hello ends at 66.4%, below the 93.2% alarm, so it is not
flagged: `+0.68` points, 107 trees a little more suspicious and 94 a little more
harmless. Mirai, a real botnet, climbs to 99.8% on the very same trees. The rest
of this page walks those trees by hand.

## One tree

A file is turned into 696 numbers. Every box asks about one of them, and the answer
decides the way down. At the end is a leaf with points: plus means more like malware,
minus means more like a harmless file.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/one-walk-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="images/one-walk-light.svg">
  <img src="images/one-walk-light.svg" width="800" alt="Mirai's way through tree 1: seven questions, each with Mirai's answer, down to a leaf worth +0.135 points. The branches it did not take are grey.">
</picture>

## Two files in the same tree

The coin miner and LockBit give the same answers four times. Then the tree asks for
`/proc/`, the folder where Linux describes running programs and the processor. The
miner has 11 texts with it and LockBit has none. One answer, and one goes towards
malware and the other away from it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/parting-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="images/parting-light.svg">
  <img src="images/parting-light.svg" width="800" alt="The coin miner and LockBit in tree 2. They part at question 5, a text with /proc/. LockBit ends at -0.102 points and the miner at +0.106.">
</picture>

## All 201 trees

No tree decides alone. The points of all 201 leaves are added up, and the sum becomes
a score from 0% to 100%.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/together-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="images/together-light.svg">
  <img src="images/together-light.svg" width="800" alt="The score of the four files after each tree. Mirai and the coin miner climb above the alarm level of 93.2% and end at 99.8%. LockBit falls to 11.0%, below the harmless Training Ransom at 35.5%.">
</picture>

| | Trees for malware | Trees against | Sum of points | Score |
| --- | --- | --- | --- | --- |
| Mirai | 150 trees, +7.61 | 51 trees, -1.21 | +6.40 | 99.8% |
| Coin miner | 161 trees, +7.36 | 40 trees, -1.10 | +6.27 | 99.8% |
| LockBit | 87 trees, +2.73 | 114 trees, -4.83 | -2.10 | 11.0% |
| Training Ransom | 98 trees, +3.02 | 103 trees, -3.61 | -0.60 | 35.5% |

**LockBit is the example to remember.** The model gives real ransomware a lower score
than our harmless look-alike. It is weak on ransomware in general: of the 10 such files in
the test it flagged 2. It learned from 11,500 malware files, and only 64 of them were
ransomware, while 8,123 were Mirai or Gafgyt. A low score never means "clean".

## What the trees ask

All 201 trees together hold 9,258 questions about 671 of the 696 numbers:

| About | Questions | Example |
| --- | --- | --- |
| How often a byte occurs | 3,412 | Is byte `0x40` at least 0.31% of the file? |
| Which letters its texts use | 2,418 | Is `/` at least 0.88% of the letters? |
| How random its parts are | 1,874 | Is there a byte from `0x60` to `0x6f` in a part that is not very random? |
| Words in its texts | 1,322 | Is there a text with `/proc/`? |
| How many texts, and how long | 155 | Are they at least 9.92 characters long on average? |
| Size and randomness of the whole file | 77 | Is it at least 327,544 bytes? |

The word asked for most is `/bin/`, 82 times. The number that helped most in training
is the share of `/`: 22 of the 201 trees start with it.

## Try it

```sh
cd examples/walk-the-trees
python3 walk.py mirai.ember.json        # the first 2 trees and the result
python3 walk.py lockbit.ember.json 201  # every question of every tree
python3 walk.py <a Linux program>       # reads the file, never runs it
```

It needs nothing but Python and uses Aïdi's own scorer and model. If its sum ever
differs from the scorer's, it stops with an error. You can also copy the
`.ember.json` files into a case folder and ask `aidi` to score them.

## How the files were chosen

Mirai is the record that Aïdi's tests use. The miner is the middle one of the 21
XMRig files in the test, by score. LockBit was chosen because the model gets it wrong.
Names such as "LockBit" are the labels in EMBER2024.

[How the model was trained](../../docs/research/elf-malware-classifier.md) has the
settings, the results, and the limits.
