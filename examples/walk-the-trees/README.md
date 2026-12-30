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

Before any tree votes, the file is turned into 696 numbers. This animation
follows a small, harmless `Hello` program of 15,960 bytes through every step,
from the raw bytes to the score.

<img src="images/scan.gif" width="680" alt="A small Hello program is scanned into 696 numbers in five steps: read into 16 slots, count every byte value, slide a window to measure randomness, fill 177 text boxes, then 201 trees vote. It ends at 66 percent, below the 93.2 percent alarm, not flagged.">

| Step | What happens | Numbers |
| --- | --- | --- |
| 1. Read the file | Drawn as 16 slots. Most of it is zeros; the real content sits in a few. Its size, overall randomness, and first bytes are read here | 7 |
| 2. Count every byte | One box for each value from 0 to 255 | 256 |
| 3. Slide the window | Look at 2,048 bytes, move 1,024, and measure how random each part is | 256 |
| 4. Fill the text boxes | How many texts, how long, which letters, and which words such as `/bin/` | 177 |
| 5. The 201 trees vote | The 696 numbers go in, each tree adds points up or down, one score comes out | - |

This Hello ends at 66%, below the 93.2% alarm, so it is not flagged. That 66% is
`+0.68` points: 107 trees found it a little more suspicious, 94 a little more
harmless. The rest of this page walks those trees by hand.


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
