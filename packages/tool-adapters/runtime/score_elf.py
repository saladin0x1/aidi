"""Scores one Linux program with a trained XGBoost model (ADR 0013).

Reads the file from standard input and the model from the path in argv[1], and
prints one JSON line. It never runs the file. It uses only Python's standard
library, so it needs no packages: XGBoost trains the model, and here its trees
are walked by hand. `scripts/train-elf-classifier.py` checks that both agree.

The markers F1 to F6 say why a step is the way it is.

The features are EMBER2024's feature version 3 for files that are not Windows
programs. `TEXT_PATTERNS` and the arithmetic follow its `features.py`
(github.com/FutureComputing4AI/EMBER2024, Apache-2.0).
"""

import hashlib
import json
import math
import re
import struct
import sys
from collections import Counter

MAX_BYTES = 100 * 1024 * 1024  # F1: EMBER2024 has no larger files, so the model never saw one.
WINDOW, STEP = 2048, 1024
REASONS = 6

# F2: copied as they are, with their mistakes ("KHLM"). The model learned from
# these exact patterns, so a corrected one would change what a number means.
MAC = r"\b(?:[0-9A-Fa-f]{2}[:-]){5}(?:[0-9A-Fa-f]{2})\b"
EXACT_PATTERNS = {
    "url": r"\b(?:http|https|ftp):\/\/[a-zA-Z0-9-._~:?#[\]@!$&'()*+,;=]+",
    "ipv4_addr": r"\b(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\b",
    "ipv6_addr": r"\b(?:[A-Fa-f0-9]{1,4}:){7}[A-Fa-f0-9]{1,4}\b|\b(?:[A-Fa-f0-9]{1,4}:){1,7}:\b"
    r"|\b:[A-Fa-f0-9]{1,4}(?::[A-Fa-f0-9]{1,4}){1,6}\b",
    "mac_addr": MAC,
    "email_addr": MAC,
    "btc_wallet": "[13][a-km-zA-HJ-NP-Z1-9]{25,34}",
    "file_path": r"\bC:/",
    "dos_msg": "!This program ",
    "registry_key": r"\b(?:KHEY_|KHLM|HKCU)",
    "Invoke-Expression": "Invoke-Expression",
    "Invoke-Command": "Invoke-Command",
    "Start-process": "Start-process",
    "base64string": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",
    "crypt": "crypt",
    **{name: name for name in ("/dev/", "/proc/", "/bin/", "/usr/", "/tmp/", "/URI", "/FlateDecode", "/EmbeddedFile")},
}
ANY_CASE_PATTERNS = {
    ".click(": ".click",
    "onlick": "onclick",
    "get": "GET /",
    "post": "POST /",
    "http": "HTTP/",
    "ftp": "ftp:",
    "useragent": "User-Agent",
    **{
        name: name
        for name in (
            "html javascript <script powershell http:// https:// cookie internet download connect base64 encode decode "
            "cache certificate clipboard command create debug delete desktop directory disk environment enum exit file "
            "hostname install hidden keyboard memory module mutex password privilege process remote resource security "
            "service shell snapshot system thread token wallet window"
        ).split()
    },
}
TEXT_PATTERNS = {
    **{name: re.compile(pattern) for name, pattern in EXACT_PATTERNS.items()},
    **{name: re.compile(pattern, re.IGNORECASE) for name, pattern in ANY_CASE_PATTERNS.items()},
}
TEXT_NAMES = sorted(TEXT_PATTERNS)


class Refused(Exception):
    """The input cannot be scored. The message is shown to the user."""


def f32(value):
    """F3: XGBoost compares 32-bit numbers. 64-bit ones can take another branch."""
    return struct.unpack("f", struct.pack("f", value))[0]


def entropy_bits(counts, total):
    return -sum(n / total * math.log2(n / total) for n in counts if n)


def describe(data):
    """What EMBER2024 records about a file, in its own record format."""
    byte_entropy = [0] * 256
    starts = range(0, len(data) - WINDOW + 1, STEP) if len(data) >= WINDOW else (0,)
    for start in starts:
        nibbles = [0] * 16
        for value, n in Counter(data[start : start + WINDOW]).items():
            nibbles[value >> 4] += n
        row = min(15, int(entropy_bits(nibbles, WINDOW) * 2 * 2))
        for column, n in enumerate(nibbles):
            byte_entropy[row * 16 + column] += n

    texts = [match.decode("ascii") for match in re.findall(rb"[\x20-\x7f]{5,}", data)]
    letters = Counter("".join(texts))
    printable = [letters[chr(code)] for code in range(0x20, 0x80)]
    matches = {}
    for name, pattern in TEXT_PATTERNS.items():
        n = sum(1 for text in texts if pattern.search(text))
        if n:
            matches[name] = n
    values = Counter(data)
    return {
        "histogram": [values[value] for value in range(256)],
        "byteentropy": byte_entropy,
        "strings": {
            "numstrings": len(texts),
            "avlength": sum(map(len, texts)) / len(texts) if texts else 0,
            "printabledist": printable,
            "printables": sum(printable),
            "entropy": entropy_bits(printable, sum(printable)) if texts else 0,
            "string_counts": matches,
        },
        "general": {"size": len(data), "entropy": entropy_bits(values.values(), len(data)), "is_pe": 0, "start_bytes": list(data[:4])},
    }


def features(record):
    """The 696 numbers the model reads, with a name for each."""
    general, strings = record["general"], record["strings"]
    numbers = [
        ("file size", general["size"]),
        ("randomness of the whole file", general["entropy"]),
        ("is a Windows program", general["is_pe"]),
    ]
    numbers += [("first four bytes", value) for value in general["start_bytes"]]
    total = f32(sum(record["histogram"]))
    numbers += [(f"share of byte 0x{i:02x}", f32(n) / total) for i, n in enumerate(record["histogram"])]
    total = f32(sum(record["byteentropy"]))
    numbers += [("randomness of parts of the file", f32(n) / total) for n in record["byteentropy"]]
    numbers += [
        ("number of texts", strings["numstrings"]),
        ("average text length", strings["avlength"]),
        ("amount of text", strings["printables"]),
    ]
    divisor = float(strings["printables"]) or 1.0
    numbers += [("letters used in texts", n / divisor) for n in strings["printabledist"]]
    numbers.append(("randomness of the texts", strings["entropy"]))
    numbers += [(f'texts with "{name}"', strings["string_counts"].get(name, 0)) for name in TEXT_NAMES]
    return [name for name, _ in numbers], [f32(value) for _, value in numbers]


def record_from(data):
    """F4: a file of the case is hostile. Only two shapes are accepted, and nothing is guessed."""
    if not data:
        raise Refused("the file is empty")
    if len(data) > MAX_BYTES:
        raise Refused(f"the file is larger than {MAX_BYTES // 1024**2} MiB, and the model was never trained on one")
    if data[:4] == b"\x7fELF":
        if len(data) < 52:
            raise Refused("the file starts like a Linux program but is too short to be one")
        return "file", describe(data)
    if data[:1] == b"{":
        # F5: facts EMBER2024 published about a file. They let a demo or a test use
        # real malware without having the malware.
        try:
            record = json.loads(data)
            if record["file_type"] != "ELF":
                raise Refused("the EMBER2024 record is not about a Linux program")
            shapes = (record["histogram"], 256), (record["byteentropy"], 256), (record["strings"]["printabledist"], 96)
            if any(len(row) != length for row, length in shapes) or len(record["general"]["start_bytes"]) != 4:
                raise ValueError("wrong length")
            if not all(math.isfinite(value) for value in features(record)[1]):
                raise ValueError("not a number")
        except (ArithmeticError, AttributeError, KeyError, RecursionError, TypeError, ValueError, struct.error):
            raise Refused("the file is neither a Linux program (ELF) nor an EMBER2024 record") from None
        return "ember-record", record
    raise Refused("the file is not a Linux program (ELF), and the model knows no other kind")


def load_model(path):
    with open(path, encoding="utf-8") as file:
        learner = json.load(file)["learner"]
    base = float(learner["learner_model_param"]["base_score"].strip("[]"))
    return math.log(base / (1 - base)), learner["gradient_booster"]["model"]["trees"]


def score(model, names, values):
    """Adds up the leaves the file lands in, and what each question changed on the way."""
    margin, trees = model
    changed = Counter()
    for tree in trees:
        left, right, question = tree["left_children"], tree["right_children"], tree["split_indices"]
        limit, weight = tree["split_conditions"], tree["sum_hessian"]
        # F6: the value expected at each question, so that every step can be explained
        # and the steps add up to the score. Children always come after their parent.
        expected = list(limit)
        for node in range(len(left) - 1, -1, -1):
            if left[node] != -1:
                a, b = left[node], right[node]
                expected[node] = (expected[a] * weight[a] + expected[b] * weight[b]) / ((weight[a] + weight[b]) or 1.0)
        node = 0
        margin += expected[0]
        while left[node] != -1:
            index = question[node]
            after = left[node] if values[index] < f32(limit[node]) else right[node]
            changed[names[index]] += expected[after] - expected[node]
            node = after
        margin += expected[node] - expected[0]
    reasons = [{"what": name, "effect": round(effect, 3)} for name, effect in changed.items() if abs(effect) >= 0.005]
    reasons.sort(key=lambda reason: -abs(reason["effect"]))
    return 1 / (1 + math.exp(-max(-700.0, min(700.0, margin)))), reasons[:REASONS]


def main():
    data = sys.stdin.buffer.read(MAX_BYTES + 1)
    result = {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    try:
        source, record = record_from(data)
        value, reasons = score(load_model(sys.argv[1]), *features(record))
        result |= {"ok": True, "source": source, "score": round(value, 6), "reasons": reasons}
    except Refused as refusal:
        result |= {"ok": False, "reason": str(refusal)}
    print(json.dumps(result))


if __name__ == "__main__":
    main()
