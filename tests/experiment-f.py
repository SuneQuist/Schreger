"""Optional regression for the supplied G2 Pop recordings. No rendering required.

Run python tests/experiment-f.py EXTRACTED_RC38_LAB EXTRACTED_EXPERIMENT_F
after npm ci, with Python 3, NumPy and SciPy installed. Use trusted folders only:
this runs the original Python and Node scripts in addition to the RC39 validator.
"""
import csv
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

VALIDATOR = Path(__file__).resolve().parents[1] / "scripts" / "validate-g2.cjs"
ALTERNATIVES = ("RC38-harmonics.wav", "RC38-max-correlation.wav")
BANDS = {
    "start_ms": "onset_ms",
    "0-10ms_5-20k": "impact_delta_dB",
    "10-25ms_2-5k": "developing_delta_dB",
    "25-40ms_5-20k": "late_high_delta_dB",
    "0-40ms_5-20k": "attack_high_delta_dB",
    "40-80ms_5-20k": "early_ring_delta_dB",
    "80-180ms_5-20k": "sustain_high_delta_dB",
    "80-180ms_2500-3000": "peak2500_3000_delta_dB",
    "80-180ms_3000-3300": "peak3000_3300_delta_dB",
    "80-140ms_151-248": "H2_mid_delta_dB",
    "160-210ms_151-248": "H2_late_delta_dB",
    "25/40/2000/5000": "late_mid_delta_dB",
    "0/40/2000/5000": "attack_mid_delta_dB",
    "40/80/3000/3300": "early_peak3000_3300_delta_dB",
    "80/180/3500/4000": "peak3500_4000_delta_dB",
    "treble_decay": "decay_delta_dB",
}


def table(path, count):
    """Key each row by take, onset threshold and optional frequency band."""
    rows = {}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            clip = re.sub(r"^(original|baseline|extra-[0-9]+)/", "", row["clip"])
            gate = row.get("gate_pct", row.get("onset_pct", 1))
            key = clip, float(gate), row.get("band_hz")
            if key in rows:
                raise AssertionError(f"Duplicate row in {path.name} for {key}")
            rows[key] = row
    if len(rows) != count:
        raise AssertionError(f"Expected {count} rows in {path.name}, got {len(rows)}")
    return rows


def compare(expected, actual, fields):
    for src, dst in fields.items():
        a, b = expected[src], actual[dst]
        # Both exports round to seven decimal places. Allow one last-place unit.
        if a == b or (a != "" and b != "" and math.isclose(
                float(a), float(b), abs_tol=1.00001e-7, rel_tol=0)):
            continue
        raise AssertionError(f"{expected['clip']} at {expected.get('gate_pct', 1)}% "
                             f"{src} expected {a}, got {b} in {dst}")


def regenerated(source, work, name, count):
    frozen = table(source / name, count)
    result = table(work / name, count)
    for key, row in frozen.items():
        actual = result[key]
        if row.keys() != actual.keys() or row["clip"] != actual["clip"]:
            raise AssertionError(f"Changed columns or clip name in {name} for {key}")
        compare(row, actual, {k: k for k in row if k != "clip"})
    return frozen


def check_rc39(out, timing, scores, bands):
    summary = table(out / "summary.csv", 50)
    thresholds = table(out / "thresholds.csv", 150)
    curves = table(out / "curves.csv", 600)
    for key, row in timing.items():
        clip, gate, _ = key
        s, t = summary[clip, 1, None], thresholds[key]
        compare(row, t, {"mid_half_ms": "mid_t50_ms", "high_half_ms": "high_t50_ms",
                         "mid_minus_high_ms": "mid_minus_high_ms", "mid_first20_pct": "mid_first20_pct",
                         "full_first20_pct": "full_first20_pct", "r_independent_10ms": "independent_10ms_r"})
        compare(row, curves[clip, gate, "5000-20000"], {"high_first20_pct": "first20_pct"})
        compare(row, s, {"first_nonzero": "first_nonzero_frame"})
        for frame, name in (("take_frame", clip), ("A_frame", "A.wav")):
            if int(row[frame]) != round(48 * float(thresholds[name, gate, None]["onset_ms"])):
                raise AssertionError(f"Wrong {frame} for {clip} at {gate}%")
        if clip != "A.wav":
            # The later window in measure.py is always A[378:858] vs take[292:772].
            # Several finalists first reach 1% at 293. Check both clocks separately.
            compare(row, s, {"r_common": "common_legacy_10ms_r", "r_common_from292": "fixed_audible_10ms_r",
                             "r_below550_from292": "fixed_low_10ms_r", "r_above550_from292": "fixed_above550_10ms_r",
                             "r_high_from292": "fixed_high_10ms_r", "r_first480_to_RC38": "first480_r_vs_RC38"})
            if (int(s["fixed_a_frame"]), int(s["fixed_b_frame"])) != (378, 292):
                raise AssertionError(f"Fixed comparison window moved for {clip}")
    for key, row in scores.items():
        s = summary[key]
        compare(row, s, {"fixed_error": "RC36_error", "correlation": "own_whole_r",
                         "brightness_Hz": "brightness_Hz", "above1k_pct": "above_1k_pct",
                         "rise_ms": "rise_ms", "decay_dB": "treble_decay_dB", "noise": "noise_error"})
        if round(48 * float(row["lag_ms"])) != int(s["own_lag_frames"]):
            raise AssertionError(f"Wrong full-note lag for {row['clip']}")
    for key, row in bands.items():
        compare(row, thresholds[key], BANDS)


def identical(actual, expected):
    if actual.read_bytes() != expected.read_bytes():
        raise AssertionError(f"Audio bytes differ between {actual} and {expected}")


def run(lab, source, work):
    identical(source / "A.wav", lab / "original/A.wav")
    identical(source / "G2-RC38.wav", lab / "G2-RC38.wav")
    # Start with only the RC38 render, with no reference or edited audio present.
    for name in ("G2-RC38.wav", "reproduce.py"):
        shutil.copyfile(source / name, work / name)
    subprocess.run([sys.executable, "reproduce.py"], cwd=work, check=True)
    rebuilt = work / "regenerated"
    edits = sorted(rebuilt.rglob("*.wav"))
    if len(edits) != 8:
        raise AssertionError("Expected Experiment F and seven controls")
    for wav in edits:
        identical(wav, source / wav.relative_to(rebuilt))
    print("All eight WAVs matched byte for byte.", flush=True)
    for name in ("A.wav", "G2-RC37.wav", "G2-RC38.wav", "E-offline.wav", *ALTERNATIVES, "measure.py", "rescore.cjs"):
        shutil.copyfile(source / name, rebuilt / name)
    subprocess.run([sys.executable, "measure.py", lab], cwd=rebuilt, check=True)
    subprocess.run(["node", "rescore.cjs", lab], cwd=rebuilt, check=True)
    timing = regenerated(source, rebuilt, "Timing.csv", 150)
    scores = regenerated(source, rebuilt, "Scores.csv", 14)
    bands = regenerated(source, rebuilt, "Band-errors-dB.csv", 42)
    out = work / "rc39"
    subprocess.run(["node", VALIDATOR, lab, out, "F-offline.wav", *ALTERNATIVES, "Controls"],
                   cwd=rebuilt, check=True)
    check_rc39(out, timing, scores, bands)
    print("Experiment F passed for 50 clips at three onsets, 14 scores and 42 band comparisons.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    with tempfile.TemporaryDirectory(prefix="schreger-f-") as directory:
        run(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), Path(directory))
