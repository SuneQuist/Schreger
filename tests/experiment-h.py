"""Optional RC41 integration test for the supplied G2 recordings.

Run python tests/experiment-h.py EXTRACTED_RC38_LAB EXTRACTED_H
after npm ci with Node 24, Python 3, NumPy and SciPy. Use trusted folders.
This executes the supplied offline reproduction, Python meter and RC36
scorer locally. No SoundFont or pre-existing regenerated files are needed.
"""
from pathlib import Path
import csv
import runpy
import shutil
import subprocess
import sys
import tempfile

scripts = Path(__file__).resolve().parents[1] / 'scripts'
outputs = {'Audio/11-Experiment-H.wav', 'Controls/Attack-only.wav',
           'Controls/Body-only.wav', 'Controls/Upper-only.wav',
           'Controls/Without-attack.wav', 'Controls/Without-body.wav'}
originals = {'Audio/' + name + '.wav' for name in (
    '01-Reference', '04-Experiment-F', '05-RC39-revised', '07-Experiment-G',
    '08-RC40', '09-Attack', 'Mid-pulse-only', 'RC40-0-best-overall')}


def rows(file):
    with file.open(encoding='utf-8-sig', newline='') as stream:
        return list(csv.DictReader(stream))


def require(condition, detail):
    if not condition:
        raise AssertionError(detail)


def close(actual, expected, label, tol=1e-6):
    require(abs(float(actual) - float(expected)) < tol, (label, actual, expected))


def reproduce(h, work):
    # Isolate 08 before running the offline script. The other WAVs only
    # become available to the meter once reproduction has completed.
    (work/'Audio').mkdir()
    shutil.copyfile(h/'Audio/08-RC40.wav', work/'Audio/08-RC40.wav')
    shutil.copyfile(h/'reproduce.py', work/'reproduce.py')
    subprocess.run([sys.executable, '-B', 'reproduce.py'], cwd=work, check=True)
    generated = work/'regenerated'
    require({f.relative_to(generated).as_posix() for f in generated.rglob('*.wav')} == outputs,
            'Expected H and exactly five regenerated controls')
    for name in sorted(outputs):
        require((generated/name).read_bytes() == (h/name).read_bytes(), 'WAV bytes changed: '+name)
    print('Reproduced Experiment H and five controls byte for byte from 08.', flush=True)
    for name in originals:
        shutil.copyfile(h/name, generated/name)
    return generated


def check(lab, h):
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        captures = reproduce(h, work)
        tables = work/'tables'
        subprocess.run(['node', scripts/'validate-g2.cjs', lab, tables, captures], check=True)

        def measured(name):
            # The validator prefixes each extra input with its argument number and folder.
            for row in rows(tables/(name+'.csv')):
                if row['clip'].startswith('extra-1/'):
                    yield row['clip'].split('/', 2)[2], row

        summary = dict(measured('summary'))
        expected = {r['clip']: r for r in rows(h/'Measurements/Scores.csv')}
        require(summary.keys() == expected.keys() == originals | outputs, 'Incomplete H scores')
        for name, row in summary.items():
            for field, frozen in [('RC36_error', 'acoustic_error'), ('own_whole_r', 'whole_r'),
                                  ('brightness_Hz', 'brightness_hz'), ('above_1k_pct', 'above1k_pct'),
                                  ('rise_ms', 'rise_ms')]:
                close(row[field], expected[name][frozen], (name, field), 1e-5)
            # Scores.csv compares A to itself at zero lag. The validator
            # applies the archived -86-frame lag even to that identity pair.
            if name != 'Audio/01-Reference.wav':
                close(row['fixed_audible_10ms_r'], expected[name]['fixed_audible_r'], (name, 'fixed'))

        gates = (1, 5, 10)
        frozen = {(r['clip'], int(r['gate_pct'])): r for r in rows(h/'Measurements/Attack.csv')}
        thresholds = {(name, int(r['onset_pct'])): r for name, r in measured('thresholds')}
        curves = {(name, int(r['onset_pct']), r['band_hz']): r for name, r in measured('curves')}
        require(frozen.keys() == thresholds.keys() == {(name, p) for name in summary for p in gates},
                'Missing threshold measurements')
        meter = runpy.run_path(str(h/'analyze.py'))
        for name in sorted(summary):
            x = meter['read'](captures/name)
            bands = {'low': (0, 550), 'mid': (2000, 5000), 'high': (5000, 20000)}
            filtered = {k: meter['band'](x, lo, hi) for k, (lo, hi) in bands.items()}
            for gate in gates:
                key = name, gate
                at = meter['onset'](x, gate)
                close(at, frozen[key]['frame'], (key, 'frame'))
                close(float(thresholds[key]['onset_ms'])*48, at, (key, 'onset'), 1e-5)
                close(thresholds[key]['independent_10ms_r'], frozen[key]['window_r'], (key, 'signed r'))
                for band, (lo, hi) in bands.items():
                    curve = curves[name, gate, f'{lo}-{hi}']
                    for ms in (10, 20):
                        close(curve[f'first{ms}_pct'], frozen[key][f'{band}_{ms}ms_of40_pct'],
                              (key, band, ms), .001)
                    # Independently integrate the stereo samples in each slice.
                    # The archived table has cumulative 10 and 20 ms totals only.
                    energy = filtered[band][at:at+40*48]**2
                    for start, end, column in [(0, 5, 'first5_pct'), (5, 10, 'ms5_10_pct'),
                                               (10, 20, 'ms10_20_pct'), (20, 40, 'second20_pct')]:
                        share = 100*energy[start*48:end*48].sum()/energy.sum()
                        close(curve[column], share, (key, band, column), .001)
        print('Verified 14 frozen scores, 42 onset frames and signed correlations, '
              '126 band curves and 504 attack slices including 126 independent 5–10 ms checks.')


if __name__ == '__main__':
    check(*(Path(x).resolve() for x in sys.argv[1:]))
