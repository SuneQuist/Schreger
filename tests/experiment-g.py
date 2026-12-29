"""Optional RC40 regression using the two supplied, extracted G2 labs.

Run python tests/experiment-g.py EXTRACTED_RC38_LAB EXTRACTED_G [RC40.wav]
after npm ci, using Node 24, Python 3, NumPy and SciPy. Use trusted folders.
The frozen lab scorer and the independent meter run locally. Neither needs
a SoundFont. This fixture's strip is a check, never a search target.
"""
from pathlib import Path
import csv
import runpy
import subprocess
import sys
import tempfile

scripts = Path(__file__).resolve().parents[1] / 'scripts'


def rows(file):
    with file.open(encoding='utf-8-sig', newline='') as stream:
        return list(csv.DictReader(stream))


def require(condition, detail):
    if not condition:
        raise AssertionError(detail)


def check(lab, g, take=None):
    with tempfile.TemporaryDirectory() as work:
        tables = Path(work) / 'tables'
        extra = [take] if take else []
        with (Path(work) / 'peaks.csv').open('w') as stream:
            subprocess.run(['node', scripts/'peak-check.cjs', g, *extra], stdout=stream, check=True)
        subprocess.run(['node', scripts/'validate-g2.cjs', lab, tables,
                        g/'Audio', g/'Controls', g/'Deep', *extra], check=True)
        expected = {(Path(r['clip']).name, r['gate_pct']): r
                    for r in rows(g/'Analysis/Attack-and-band-errors.csv')}
        names = {'0-550': 'low', '2000-5000': 'mid', '5000-20000': 'high'}
        checked = set()
        for row in rows(tables/'curves.csv'):
            key = Path(row['clip']).name, row['onset_pct']
            if not row['clip'].startswith('extra-') or key not in expected or row['band_hz'] not in names:
                continue
            band = names[row['band_hz']]
            wanted = float(expected[key][band+'_first10_pct'])
            require(abs(float(row['first10_pct'])-wanted) < .001, (key, band, wanted, row))
            checked.add((*key, band))
        require(len(checked) == 180, len(checked))
        by_name = {Path(r['clip']).name: r for r in rows(tables/'summary.csv')
                   if r['clip'].startswith('extra-')}
        for r in rows(g/'Analysis/Scores.csv'):
            v = by_name[Path(r['clip']).name]
            for a, b in [('fixed_error','RC36_error'), ('whole_r','own_whole_r')]:
                require(abs(float(r[a])-float(v[b])) < .00001, (r['clip'], a, r[a], v[b]))
        require(float(by_name['07-Experiment-G.wav']['RC36_error']) >
                float(by_name['04-without-late-ring.wav']['RC36_error']), 'Frozen ranking changed')
        print('Verified G, controls and RC39 finalists, 180 attack fractions and both rankings.')
        if take:
            meter = runpy.run_path(str(g/'analyze.py'))
            x = meter['read'](take)
            x *= .1 / (x*x).mean()**.5
            z = meter['ref']
            z = z * (.1 / (z*z).mean()**.5)
            for gate in (1, 5, 10):
                m, a = [meter['metrics'](v, meter['onset'](v, gate), gate) for v in (x, z)]
                require(m['central_pct'] < 20, (gate, m))
                require(abs(m['level_3000_3300_dbfs']-a['level_3000_3300_dbfs']) < 1, (gate, m))
                for window in ('45_108','100_165','140_215'):
                    peak = 'peak_'+window+'_hz'
                    require(abs(m[peak]-a[peak]) < 30, (gate, window, m[peak], a[peak]))
            threshold = next(r for r in rows(tables/'thresholds.csv') if
                             Path(r['clip']).name == take.name and r['onset_pct'] == '10')
            r10 = float(threshold['independent_10ms_r'])
            require(r10 >= float(expected[('05-RC39-revised.wav','10')]['r10ms'])-1e-6, r10)
            require(float(by_name[take.name]['rise_ms']) == 5, 'Rise changed')
            print('Verified the native G2 take at all three anchors, rise and signed 10% correlation.')


if __name__ == '__main__':
    check(*(Path(x).resolve() for x in sys.argv[1:]))
