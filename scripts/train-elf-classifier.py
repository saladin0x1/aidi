"""Trains the Linux malware classifier of ADR 0013 with XGBoost on EMBER2024.

    python3 scripts/train-elf-classifier.py <data folder> <output folder>

Needs xgboost, scikit-learn, and numpy. It downloads nothing. Put these files
from https://huggingface.co/datasets/joyce8/EMBER2024 (Apache-2.0, 118 MB) in
the data folder: ELF_train.zip, ELF_test.zip, challenge.zip. They hold facts
about files, not the files, so there is no malware in them.

The markers T1 to T5 say why a step is the way it is.
"""

import hashlib
import importlib.util
import json
import multiprocessing
import pathlib
import sys
import zipfile

import numpy as np

DATA = {
    "ELF_train": "dd22c65c1a4b6b1c0680717814c74c1569256cf4ef6e7629c1b2b94b8e11afe3",
    "ELF_test": "c86fa72164d7ac5d47ac4798d27b65978402f39f8cad0b2186b01ba55d528bfe",
    "challenge": "dd215997b10596e4397d2b305d54afe9678e91e3051918262f0172b36e40baf1",
}
LAST_WEEKS = 6
FALSE_ALARMS = 0.01
SETTINGS = {
    "n_estimators": 1200,
    "learning_rate": 0.07,
    "tree_method": "hist",
    "grow_policy": "lossguide",
    "max_leaves": 64,
    "max_depth": 0,
    "min_child_weight": 5,
    "subsample": 0.8,
    "colsample_bytree": 0.5,
    "early_stopping_rounds": 60,
    "eval_metric": "logloss",
    "random_state": 1,
    "n_jobs": 4,
}

# T1: the numbers come from the scorer itself, so that training and scoring cannot drift apart.
RUNNER = pathlib.Path(__file__).resolve().parent.parent / "packages/tool-adapters/runtime/score_elf.py"
_spec = importlib.util.spec_from_file_location("score_elf", RUNNER)
score_elf = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(score_elf)


def convert(line):
    record = json.loads(line)
    if record["file_type"] != "ELF":
        return None
    values = np.array(score_elf.features(record)[1], dtype=np.float32)
    return record["sha256"], (values, record["label"], record["week_id"])


def load(pool, folder, name):
    path = folder / f"{name}.zip"
    if hashlib.sha256(path.read_bytes()).hexdigest() != DATA[name]:
        sys.exit(f"{path} is not the file this model was trained on")
    lines = []
    with zipfile.ZipFile(path) as archive:
        for entry in archive.infolist():
            lines += archive.read(entry).splitlines()
    # T2: the published Linux files hold every record twice. Copies would count double.
    unique = dict(row for row in pool.imap(convert, lines, chunksize=200) if row)
    values, labels, weeks = zip(*unique.values())
    print(f"{name}: {len(lines)} records, {len(unique)} different Linux files, {sum(labels)} of them malware")
    return np.array(values), np.array(labels), np.array(weeks), set(unique)


def main():
    import xgboost
    from sklearn.metrics import average_precision_score, roc_auc_score

    folder, output = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    with multiprocessing.get_context("spawn").Pool(4) as pool:
        x, y, week, seen = load(pool, folder, "ELF_train")
        test_x, test_y, _, test_files = load(pool, folder, "ELF_test")
        hard_x, _, _, hard_files = load(pool, folder, "challenge")
    if seen & (test_files | hard_files):
        sys.exit("a test file is also in the training data")

    # T3: the newest training weeks choose the number of trees and the alarm level.
    # The test is used once, below, so its numbers are not fitted to it.
    held = week > week.max() - LAST_WEEKS
    model = xgboost.XGBClassifier(**SETTINGS)
    model.fit(x[~held], y[~held], eval_set=[(x[held], y[held])], verbose=False)
    booster = model.get_booster()[: model.best_iteration + 1]

    def predict(values):
        return booster.predict(xgboost.DMatrix(values))

    # T4: the level is where 1 in 100 harmless files would raise an alarm. 0.5 would raise more.
    level = float(np.quantile(predict(x[held])[y[held] == 0], 1 - FALSE_ALARMS))
    scores, hard = predict(test_x), predict(hard_x)
    harmless = scores[test_y == 0]
    hard_labels = np.r_[np.zeros(len(harmless)), np.ones(len(hard))]

    output.mkdir(parents=True, exist_ok=True)
    booster.save_model(output / "model.json")

    # T5: Aïdi walks the trees without XGBoost, so prove here that both give the same score.
    walked = score_elf.load_model(output / "model.json")
    names = score_elf.features(json.loads(first_record(folder)))[0]
    ours = [score_elf.score(walked, names, [float(value) for value in row])[0] for row in test_x[:1000]]
    difference = float(np.abs(np.array(ours) - scores[:1000]).max())
    if difference > 1e-5:
        sys.exit(f"the scorer and XGBoost disagree by {difference}")

    card = {
        "schemaVersion": 1,
        "name": "elf-malware",
        "algorithm": f"XGBoost {xgboost.__version__}, {model.best_iteration + 1} trees",
        "modelSha256": hashlib.sha256((output / "model.json").read_bytes()).hexdigest(),
        "data": "EMBER2024, Linux files (Apache-2.0)",
        "dataSha256": DATA,
        "collected": {"training": "2023-09-24 to 2024-09-21", "test": "2024-09-22 to 2024-12-14"},
        "files": {"training": int((~held).sum()), "alarmLevel": int(held.sum()), "test": len(test_y), "evasive": len(hard)},
        "settings": SETTINGS,
        "alarmLevel": round(level, 6),
        "test": {
            "caught": round(float(np.mean(scores[test_y == 1] >= level)), 4),
            "falseAlarms": round(float(np.mean(harmless >= level)), 4),
            "evasiveCaught": round(float(np.mean(hard >= level)), 4),
            "rocAuc": round(float(roc_auc_score(test_y, scores)), 4),
            "prAuc": round(float(average_precision_score(test_y, scores)), 4),
            "evasivePrAuc": round(float(average_precision_score(hard_labels, np.r_[harmless, hard])), 4),
        },
        "scorerDifference": difference,
    }
    (output / "card.json").write_text(json.dumps(card, indent="\t") + "\n", encoding="utf-8")
    print(json.dumps(card, indent=2))


def first_record(folder):
    with zipfile.ZipFile(folder / "ELF_test.zip") as archive:
        return archive.read(archive.infolist()[0]).splitlines()[0]


if __name__ == "__main__":
    main()
