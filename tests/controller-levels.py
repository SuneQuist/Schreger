"""Measure eight original exports. Write level-matched copies, leaving exports untouched.
Usage: python tests/controller-levels.py /path/to/Controller-audio
Requires Python 3, FFmpeg, NumPy and SciPy.
"""
from pathlib import Path
import csv, hashlib, json, re, subprocess, sys
import numpy as np
from scipy.io import wavfile

folder=Path(sys.argv[1])
output=folder/'Matched'
output.mkdir(exist_ok=True)
def levels(file):
    probe=subprocess.run(['ffmpeg','-hide_banner','-nostats','-threads','1','-i',str(file),
                          '-af','loudnorm=print_format=json','-f','null','-'],
                          capture_output=True,text=True,check=True)
    stats=json.loads(re.search(r'\{[^{}]*"input_i"[^{}]*\}',probe.stderr).group(0))
    return float(stats['input_i']),float(stats['input_tp'])
def sha(file):return hashlib.sha256(file.read_bytes()).hexdigest()
raw={f:levels(f) for f in sorted(folder.glob('*.wav'))}
assert len(raw)==8
target=min(-23.,min(loudness-peak-2 for loudness,peak in raw.values()))
rows=[]
for f,(loudness,peak) in raw.items():
    rate,signal=wavfile.read(f)
    assert rate==48000 and signal.shape==(rate*18,2) and signal.dtype==np.int16
    gain=target-loudness
    adjusted=np.rint(signal.astype(float)*10**(gain/20))
    assert 0<np.max(abs(adjusted))<32767
    path=output/f.name
    wavfile.write(path,rate,adjusted.astype(np.int16))
    matched,tp=levels(path)
    assert abs(matched-target)<.15 and tp<0
    # Compare like pitches, excluding the release tail. Each attack is 250 ms apart.
    x=adjusted[:63*12000].reshape(63,12000,2)[:,:4800,:]/32768
    db=10*np.log10(np.mean(x*x,axis=(1,2)))
    std=np.mean([np.std(db[k::4]) for k in range(4)])
    print(f.name,'raw',loudness,'matched',matched,'peak',tp,'within-key attack SD',round(std,3))
    rows.append([f.stem,loudness,peak,round(gain,4),matched,tp,round(std,4),sha(f),sha(path)])
with (folder/'Levels.csv').open('w',newline='') as h:
    csv.writer(h).writerows([['Take','Raw LUFS','Raw dBTP','Gain dB','Matched LUFS','Matched dBTP','Mean within-key 100ms RMS SD dB','Raw SHA256','Matched SHA256'],*rows])
