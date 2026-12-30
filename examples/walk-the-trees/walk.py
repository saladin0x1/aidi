"""Shows how Aïdi's malware model reaches its score, one question at a time.

    python3 walk.py <Linux program or EMBER2024 record> [how many trees to show]

It reads the file and never runs it. It needs only Python's standard library.
The markers W1 to W3 say why a step is the way it is.
"""

import importlib.util
import json
import math
import pathlib
import sys

PACKAGE = pathlib.Path(__file__).resolve().parents[2] / "packages/tool-adapters"
MODEL = PACKAGE / "models/elf-malware"

# W1: the numbers and the model come from Aïdi's own scorer, so this shows the real thing, not a copy of it.
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("score_elf", PACKAGE / "runtime/score_elf.py")
score_elf = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(score_elf)


def percent(points):
    return 100 / (1 + math.exp(-points))


def share(value, limit):
    """Both as percentages, with enough digits to see which one is larger."""
    for digits in range(2, 8):
        pair = f"{value:.{digits}%}", f"{limit:.{digits}%}"
        if pair[0] != pair[1]:
            break
    return pair


def question(index, value, limit):
    """Question `index` of the model in words, and the file's answer. The order is that of score_elf.features()."""
    if index >= 619:
        name, least = score_elf.TEXT_NAMES[index - 619], math.ceil(limit)
        return (f'a text with "{name}"?' if least == 1 else f'at least {least} texts with "{name}"?'), f"{value:.0f}"
    if 522 <= index < 618:
        mine, least = share(value, limit)
        return f'"{chr(0x20 + index - 522)}" at least {least} of the letters in texts?', mine
    if 263 <= index < 519:
        row, column = divmod(index - 263, 16)
        mine, least = share(value, limit)
        amount = "any" if limit < 0.00005 else f"at least {least}"
        return f"{amount} bytes 0x{column:x}0-0x{column:x}f in parts of randomness {row / 2:g} to {row / 2 + 0.5:g}?", mine
    if 7 <= index < 263:
        mine, least = share(value, limit)
        return f"byte 0x{index - 7:02x} at least {least} of the file?", mine
    if index in (0, 519, 521):
        what = {0: "file size in bytes", 519: "number of texts", 521: "characters in texts"}[index]
        return f"{what} at least {limit:,.0f}?", f"{value:,.0f}"
    what = {1: "randomness of the file", 520: "average text length", 618: "randomness of the texts"}
    return f"{what.get(index, 'first bytes')} at least {limit:.2f}?", f"{value:.2f}"


def walk(tree, values):
    """The questions this file is asked in one tree, and the points on the leaf where it lands."""
    node, steps = 0, []
    while tree["left_children"][node] != -1:
        index, limit = tree["split_indices"][node], score_elf.f32(tree["split_conditions"][node])
        yes = values[index] >= limit
        steps.append((*question(index, values[index], limit), "yes" if yes else "no"))
        node = tree["right_children" if yes else "left_children"][node]
    return steps, tree["split_conditions"][node]


def main():
    path, shown = pathlib.Path(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else 2
    try:
        _, record = score_elf.record_from(path.read_bytes())
    except score_elf.Refused as refusal:
        sys.exit(f"Stopped at the door: {refusal}.")
    names, values = score_elf.features(record)
    points, trees = model = score_elf.load_model(MODEL / "model.json")
    alarm = 100 * json.loads((MODEL / "card.json").read_text(encoding="utf-8"))["alarmLevel"]

    texts = record["strings"]
    print(f"{path.name}: {record['general']['size']:,} bytes, {texts['numstrings']:,} texts, {len(values)} numbers\n")
    leaves, totals, asked = [], [], 0
    for number, tree in enumerate(trees, 1):
        steps, leaf = walk(tree, values)
        points += leaf
        asked += len(steps)
        leaves.append(leaf)
        totals.append(points)
        if number <= shown:
            print(f"Tree {number}")
            for step, (text, mine, answer) in enumerate(steps, 1):
                print(f"{step:3}  {text:<66}{mine:>9}  {answer}")
            print(f"     leaf {leaf:+.3f}, total {points:+.3f} = {percent(points):.1f}%\n")

    # W2: a walk that does not end at Aïdi's own score would be a nice story and wrong.
    if abs(percent(points) / 100 - score_elf.score(model, names, values)[0]) > 1e-9:
        sys.exit("this walk and Aïdi's scorer disagree")

    print("After tree   Points   Score")
    for number in (1, 2, 3, 10, 25, 50, 100, 150, len(trees)):
        print(f"{number:10} {totals[number - 1]:+8.2f} {percent(totals[number - 1]):6.1f}%")
    up, down = [leaf for leaf in leaves if leaf > 0], [leaf for leaf in leaves if leaf <= 0]
    print(f"\n{len(up)} trees added {sum(up):.2f}, {len(down)} took away {-sum(down):.2f}, after {asked:,} questions")
    # W3: "not flagged" and never "clean": a low score does not prove that a file is harmless.
    print(f"Alarm from {alarm:.1f}%: {'FLAGGED' if percent(points) >= alarm else 'not flagged'}")


if __name__ == "__main__":
    main()
