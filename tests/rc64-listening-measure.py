"""Measure browser exports and make constant-gain loudness-matched PCM comparisons.
Requires Python 3, NumPy, SciPy and FFmpeg.  No processing is taken from loudnorm.
    python tests/rc64-listening-measure.py raw-dir Listening
"""
import csv, json, subprocess, hashlib, sys, re
from pathlib import Path
import numpy as np
from scipy.io import wavfile

raw, out = map(Path, sys.argv[1:3])
read = lambda file: json.loads((out / file).read_text())
def csv_rows(file, rows):
    with open(out / file,'w', newline='') as f:
        writer=csv.DictWriter(f, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows([{k:round(float(v),4) if isinstance(v,(float,np.floating)) else v for k,v in row.items()} for row in rows])
def levels(file):
    # Read FFmpeg's input measurements. The processed output is discarded.
    proc=subprocess.run(['ffmpeg','-hide_banner','-nostats','-threads','1','-i',str(file),'-af','loudnorm=print_format=json','-f','null','-'],
                          capture_output=True,text=True,check=True)
    stats=json.loads(re.search(r'\{[^{}]*"input_i"[^{}]*\}',proc.stderr).group(0))
    return {k:float(stats['input_'+k]) for k in ('i','tp','lra')}
def hash_file(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()
def load(path):
    rate, audio=wavfile.read(path)
    assert rate==48000 and audio.dtype==np.int16 and audio.shape[1]==2 and len(audio)>=rate*10
    return audio.astype('float64') / 32768
def db(energy):
    return 10*np.log10(np.maximum(energy,1e-14))
def window(x,a,b):
    return x[round(48000*a):round(48000*b)]
def power(audio):
    return db((audio**2).mean())
def spectrum(x):
    # Stereo power averaged over 2048-sample Hann windows with 50% overlap.
    n=2048
    block=np.lib.stride_tricks.sliding_window_view(x, n, axis=0)[::n//2]
    spec=np.mean(abs(np.fft.rfft(block*np.hanning(n),axis=-1))**2,axis=(0,1))
    w=spec/spec.sum()
    hz=np.fft.rfftfreq(n,1/48000)
    return (w*hz).sum(), 100*w[hz>=1000].sum(),100*w[hz<180].sum()
def grouped(rows,attr):
    d={}
    for r in rows:d.setdefault(r[attr],[]).append(r)
    return d

takes={}
meta={}
for f in sorted(raw.glob('*.wav')):
    key=f.stem
    bank,label=key.split('-',1)
    data_file=out/'Data'/(key+'.json')
    if not data_file.exists():continue
    report=read('Data/'+key+'.json')
    assert report['sha256']==hash_file(f),key
    assert not report['errors']
    original=levels(f)
    takes[key]=original
    meta[key]=report
assert takes
target=min(-23.0, np.floor(min(x['i']-x['tp']-1.6 for x in takes.values())*10)/10)
print('Target',target,'LUFS')
audio_rows=[]; event_rows=[]; piano_rows=[]; sustained=[]; stems=[]; keys=[]
for key,level in takes.items():
    bank,label=key.split('-',1)
    stage='baseline' if int(label[:2])<=3 else 'candidate'
    zone=read('Data/'+stage+'-zones-'+bank+'.json')['takes'][label]
    source=read('Projects/'+bank+'-02-Natural.music.json')
    variant=read('Projects/'+key+'.music.json')
    notes={n['id']:n for t in source['tracks'] for n in t['notes']}
    current={n['id']:n for t in variant['tracks'] for n in t['notes']}
    assert set(current)==set(notes)==set(e['id'] for e in zone)
    for id,n in notes.items():
        assert all(current[id][k]==n[k] for k in ['key','start','duration','velocity'])
    report=meta[key]
    live={};gate={}
    for e in report['events']:
        pair=(e['voice'],e['key'])
        if e['on']:
            assert pair not in live
            live[pair]=e
        else:
            start=live.pop(pair)
            assert e['time']>start['time']
            gate[start['note']]=e['time']-start['time']
    assert not live and set(gate)==set(notes)
    x=load(raw/(key+'.wav'))
    destination=out/'Audio'/(key+'.wav')
    delta=target-level['i']
    for attempt in range(3):
        fixed=np.rint(x*32768*10**(delta/20))
        assert np.max(np.abs(fixed))<32767
        wavfile.write(destination,48000,fixed.astype(np.int16))
        match=levels(destination)
        if abs(match['i']-target)<=.04: break
        delta+=target-match['i']
    assert abs(match['i']-target)<.11 and match['tp']<-1.0,key
    y=load(destination)
    # First note is alone for 1.875 seconds. Anchor windows to its planned onset.
    t0=zone[0]['time']
    windows=[(.12,.32),(.68,.92),(1.32,1.52)]
    start,mid,late=[power(window(y,t0+a,t0+b)) for a,b in windows]
    for ms in range(0,1690,20):
        sustained.append(dict(take=key,ms_from_violin_onset=ms,rms_dBFS=power(window(y,t0+ms/1000,t0+(ms+20)/1000))))
    s=window(y,2,10)
    short=db((s.reshape(-1,4800,2)**2).mean(axis=(1,2)))
    center,upper,lower=spectrum(s)
    audio_rows.append(dict(take=key,raw_LUFS=level['i'],raw_dBTP=level['tp'],raw_ceiling_samples=int(np.sum(abs(x)>=32767/32768)),
        fixed_gain_dB=delta,matched_LUFS=match['i'],matched_dBTP=match['tp'],seconds=len(y)/48000,
        ensemble_P90_minus_P10_dB=np.percentile(short,90)-np.percentile(short,10),ensemble_centroid_Hz=center,
        above_1kHz_pct=upper,below_180Hz_pct=lower,violin_mid_minus_start_dB=mid-start,violin_late_minus_mid_dB=late-mid,
        render_wall_ms=report['ms'],sha256=hash_file(destination)))
    keys.append(dict(take=key,number_on=len(zone),number_off=len(gate),unmatched=len(live),
        velocity_edits=sum(a['from']!=a['to'] for a in zone),outside_original_zone=sum(a['zoneChanged'] for a in zone),
        changed_sample_set=sum(a['sampleSetChanged'] for a in zone),changed_written_entries=0,
        changed_gate=sum(abs(gate[a['id']]-notes[a['id']]['duration']/1920)>.0001 for a in zone),
        moved_onset=sum(abs(a['time']-notes[a['id']]['start']/1920)>.0001 for a in zone)))
    for track,rows in grouped(zone,'track').items():
        v=[a['to'] for a in rows]
        shifts=[1000*(a['time']-notes[a['id']]['start']/1920) for a in rows]
        dry=[a['attackDb'] for a in rows]
        event_rows.append(dict(take=key,track=track,attacks=len(rows),min_velocity=min(v),max_velocity=max(v),mean_velocity=np.mean(v),
            distinct_velocities=len(set(v)),velocity_126_127=sum(i>=126 for i in v),velocity_127=v.count(127),
            mean_abs_shift_ms=np.mean(np.abs(shifts)),max_abs_shift_ms=np.max(np.abs(shifts)),
            changed_velocity_regions=sum(a['zoneChanged'] for a in rows),changed_sample_sets=sum(a['sampleSetChanged'] for a in rows),
            dry_attack_median_dBFS=np.median(dry),dry_attack_P90_minus_P10_dB=np.percentile(dry,90)-np.percentile(dry,10)))
        if track=='piano':
            chords={}
            for a in rows:chords.setdefault(notes[a['id']]['start'],[]).append(a)
            for onset,group in chords.items():
                if len(group)<3:continue
                chord=sorted(group,key=lambda a:a['key'])
                piano_rows.append(dict(take=key,beat=onset/960+1,low=chord[0]['to'],top=chord[-1]['to'],
                    inner=np.mean([a['to'] for a in chord[1:-1]]),top_minus_inner=chord[-1]['to']-np.mean([a['to'] for a in chord[1:-1]]),
                    dry_top_minus_inner_dB=chord[-1]['attackDb']-np.mean([a['attackDb'] for a in chord[1:-1]])))
    if 'balance' in report:
        for t in report['balance']['rows']:
            stems.append(dict(bank=bank,track=t['id'],role=t['role'],before_stem_LUFS=t['level']['lufs'],
                fader_from=t['from'],fader_to=t['to'],fader_dB=20*np.log10(t['to']/t['from']),reason=t['reason']))
    print(key,'LUFS',match['i'],'dBTP',match['tp'],'mid-start',round(mid-start,2),'late-mid',round(late-mid,2))
for filename,rows in [('Audio.csv',audio_rows),('Notes.csv',event_rows),('Validation.csv',keys),
        ('Chords.csv',piano_rows),('Violin.csv',sustained),('Faders.csv',stems)]:
    if rows:csv_rows('Data/'+filename,rows)
