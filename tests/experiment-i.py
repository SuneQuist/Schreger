"""Optional archive regression for the supplied G2 Pop study.

Run python tests/experiment-i.py EXTRACTED_RC38_LAB EXTRACTED_EXPERIMENT_I
with Python 3, NumPy, SciPy and Node 24. Use only trusted extracted folders.
The offline diagnostic runs in temporary storage with take 12 as its sole WAV.
The frozen lab meter is called separately after the byte comparison.
"""
import csv
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

EDITS = {'Audio/15-Experiment-I.wav', *('Controls/'+k+'.wav' for k in (
    'Timing-only', 'Lower-only', 'Texture-only', 'Without-timing', 'Without-lower',
    'Without-front', 'Without-tone', 'Without-valley', 'Without-texture'))}


def close(actual, expected, label):
    if abs(float(actual) - float(expected)) > 1e-7:
        raise AssertionError((label, actual, expected))


def check(lab, archive):
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        (directory/'Audio').mkdir()
        for name in ('reproduce.py', 'Audio/12-RC41.wav'):
            shutil.copyfile(archive/name, directory/name)
        subprocess.run([sys.executable, '-B', 'reproduce.py'], cwd=directory, check=True)
        generated = directory/'regenerated'
        names = {p.relative_to(generated).as_posix() for p in generated.rglob('*.wav')}
        if names != EDITS:
            raise AssertionError(f'Unexpected set of regenerated WAVs: {names ^ EDITS}')
        for name in names:
            if (generated/name).read_bytes() != (archive/name).read_bytes():
                raise AssertionError('Changed PCM or header in '+name)
        print('Reproduced I and its nine controls byte for byte from take 12.', flush=True)
        with (archive/'Measurements/Summary.csv').open(encoding='utf-8-sig', newline='') as f:
            expected = {r['clip']:r for r in csv.DictReader(f)}
        names = [name for name in sorted(EDITS)] + ['Audio/12-RC41.wav']
        files = [str(generated/name if name in EDITS else directory/name) for name in names]
        output = subprocess.check_output(['node', lab/'analysis/rescore.cjs', *files])
        rows = json.loads(output)
        if [r['file'] for r in rows] != files:
            raise AssertionError('Frozen scorer omitted or reordered a WAV')
        for s in rows:
            name = Path(s['file']).name
            for field, column in [('score','fixed_error'), ('correlation','r'),
                                  ('centroidHz','brightness'), ('above1kPercent','above1k_pct')]:
                close(s[field], expected[name][column], (name, column))
            for k in ('noise', 'envelope'):
                close(s['components'][k], expected[name][k], (name, k))
        print('Verified frozen error, whole-note correlation, centroid, share above 1 kHz, '
              'noise and envelope on all ten edits and take 12.')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    check(*(Path(x).resolve() for x in sys.argv[1:]))
