"""Instrument phrase comparisons. Requires NumPy, SciPy, ffmpeg and the raw WAV exports.
Run python tests/rc642-measure.py raw-dir Listening. Pass --prepare to cache baseline levels first.
"""
import csv, json, subprocess, hashlib, sys, re, math
from pathlib import Path
import numpy as np
from scipy.io import wavfile

raw,out=map(Path,sys.argv[1:3])
read=lambda f:json.loads(f.read_text())
digest=lambda f:hashlib.sha256(f.read_bytes()).hexdigest()
cache=raw/'rc642-loudness.json'
levels_by_hash=read(cache) if cache.exists() else {}
def csv_rows(file,rows):
    with (out/'Data'/file).open('w',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows([{k:round(float(v),5) if isinstance(v,(float,np.floating)) else v for k,v in row.items()} for row in rows])
def levels(file):
    sha=digest(file)
    if sha not in levels_by_hash:
        proc=subprocess.run(['ffmpeg','-hide_banner','-nostats','-threads','1','-i',str(file),'-af','loudnorm=print_format=json','-f','null','-'],
                          capture_output=True,text=True,check=True)
        stats=json.loads(re.search(r'\{[^{}]*"input_i"[^{}]*\}',proc.stderr).group(0))
        levels_by_hash[sha]=[float(stats['input_i']),float(stats['input_tp'])]
        cache.write_text(json.dumps(levels_by_hash,indent=2))
    return levels_by_hash[sha]
def load(path):
    rate,audio=wavfile.read(path)
    assert rate==48000 and audio.dtype==np.int16 and audio.shape[1]==2 and len(audio)>=rate*9.9
    return audio.astype('float64') / 32768
def stats(x):
    rms=db(np.mean(x*x))
    return float(rms)
def db(energy):
    return 10*np.log10(np.maximum(energy,1e-14))
def window(x,a,b):
    return x[round(48000*a):round(48000*b)]
def spec(x):
    n=2048
    block=np.lib.stride_tricks.sliding_window_view(x, n, axis=0)[::n//2]
    power=np.mean(abs(np.fft.rfft(block*np.hanning(n),axis=-1))**2,axis=(0,1))
    w=power/power.sum()
    hz=np.fft.rfftfreq(n,1/48000)
    return w,(w*hz).sum(),100*w[hz>=1000].sum()
def pitch_movement(x,t,gate,key):
    # Local narrow-band phase velocity, leading 60 ms excluded. Use a single strong harmonic
    # chosen from 1–3; the pitch readout is illustrative and cannot establish performed technique.
    if gate<1:return []
    y=window(x,t,t+gate).mean(axis=1)
    f0=440*2**((key-69)/12)
    stride=480; frame=2400
    win=np.hanning(frame)
    frames=np.lib.stride_tricks.sliding_window_view(y,frame)[::stride]
    start=np.arange(len(frames))*stride/48000
    power=np.sum((frames*win)**2,axis=1)
    partials=np.array([f0,2*f0,3*f0])
    kernel=np.exp((-2j*np.pi/48000)*np.outer(np.arange(frame),partials))
    projected=frames*win@kernel
    index=np.argmax(np.mean(abs(projected)**2,axis=0))
    hz=partials[index]
    z=projected[:,index]*np.exp(-2j*np.pi*hz*start)
    drift=np.angle(z[1:]*np.conj(z[:-1]))/(2*np.pi*stride/48000)
    cents=1200*np.log2(np.maximum(1+drift/hz,1e-4))
    times=start[:-1]+(frame+stride)/96000
    good=(power[:-1]>max(power)*.001)&(abs(cents)<80)&(times>.06)
    return [(v,hz,c) for v,c,ok in zip(times,cents,good) if ok]
levels_raw={f.stem:levels(f) for f in sorted(raw.glob('*-0*.wav'))}
target=min(-23.0,math.floor(min(i-tp-1.6 for i,tp in levels_raw.values())*10)/10)
print(len(levels_raw),'takes, target',target,'LUFS',flush=True)
rows=[]; events=[]; contours=[]; summary={}; comparisons=[];player={};paired=[]
for name,(loud,peak) in levels_raw.items():
    feat=read(out/'Data'/(name+'.json'))
    assert digest(raw/(name+'.wav'))==feat['sha256'] and not feat['errors']
    part,label=name.split('-',1)
    base=read(out/'Projects'/(part+'-01-Natural.music.json'))['tracks'][0]
    take=read(out/'Projects'/(name+'.music.json'))['tracks'][0]
    notes={n['id']:n for n in base['notes']}
    assert base['instrument']==take['instrument'] and base['intelligence']['profile']==take['intelligence']['profile']
    assert all([notes[n['id']][k] for k in ('start','duration','key')]==[n[k] for k in ('start','duration','key')] for n in take['notes'])
    entered={n['id']:n for n in take['notes']}
    proposed={n['id']:n for n in feat['rows']}
    live={}; scheduled={}
    for e in feat['events']:
        pair=(e['voice'],e['key'])
        if e['on']:
            assert pair not in live
            live[pair]=e
        else:
            attack=live.pop(pair)
            assert e['time']>attack['time']
            scheduled[attack['note']]=(attack,e['time']-attack['time'])
    assert not live and set(scheduled)==set(notes)
    src=load(raw/(name+'.wav'));dest=out/'Audio'/(name+'.wav')
    if feat.get('bypass'):
        bypass=raw/(part+'-bypass.wav')
        assert digest(bypass)==feat['bypass']
        dry=load(bypass)
        assert np.any(src!=dry),name+' identical action bypass'
        w0,h0,b0=spec(window(dry,0,8))
        _,h1,b1=spec(window(src,0,8))
        paired.append(dict(part=part,delta_vs_bypass_dB=stats(src-dry)-stats(dry),
            gain_change_dB=stats(src)-stats(dry),centroid_change_Hz=h1-h0,above_1kHz_change_pp=b1-b0,
            changed_samples=np.count_nonzero(src!=dry)))
    delta=target-loud
    for _ in range(3):
        fixed=np.rint(src*32768*10**(delta/20))
        assert np.max(np.abs(fixed))<32767
        wavfile.write(dest,48000,fixed.astype(np.int16))
        match,tp=levels(dest)
        if abs(match-target)<=.04:break
        delta+=target-match
    assert abs(match-target)<=.11 and tp<-1.,(name,match,tp)
    y=load(dest)
    signal=window(y,0,8)
    w,center,bright=spec(signal)
    onsets=sorted(set(e['time'] for e,d in scheduled.values()))
    first=[stats(window(y,t,t+.1)) for t in onsets]
    longest=max((d,k) for k,(e,d) in scheduled.items() if sum(a['time']==e['time'] for a,_ in scheduled.values())==1)
    gate,id0=longest
    start=scheduled[id0][0]['time']
    # Previous tails can still contribute even when the longest note starts alone.
    measurements=pitch_movement(y,start,gate,notes[id0]['key']) if part in ('Flute','Violin','Brass') else []
    if measurements:
        for t,h,c in measurements:contours.append(dict(take=name,note=id0,seconds=t,partial_Hz=h,offset_cents=c))
    all_movement=[c for t,h,c in measurements]
    def spread(vals):
        return (np.percentile(vals,95)-np.percentile(vals,5)) if len(vals)>=12 else ''
    scheduled_vel=[e['velocity'] for e,d in scheduled.values()]
    rows.append(dict(take=name,bank_program=base['instrument']['program'],preset=base['instrument']['name'],
        notes=len(notes),onsets=len(onsets),unmatched=0,
        raw_LUFS=loud,raw_dBTP=peak,raw_full_scale_samples=int(np.sum(abs(src)>=32767/32768)),
        gain_dB=delta,matched_LUFS=match,matched_dBTP=tp,seconds=len(y)/48000,
        played_velocity_changes=sum(e['velocity']!=notes[k]['velocity'] for k,(e,d) in scheduled.items()),
        written_velocity_changes=sum(entered[k]['velocity']!=v['velocity'] for k,v in notes.items()),
        attack_min=min(scheduled_vel),attack_max=max(scheduled_vel),
        action_notes=sum('actions' in e for e,d in scheduled.values()),swells=sum(bool(e.get('swell')) for e,d in scheduled.values()),
        active_model_notes=sum(e['model'] for e,d in scheduled.values()),replaced_samples=sum(e['replaced'] for e,d in scheduled.values()),
        attack_100ms_SD_dB=np.std(first),centroid_Hz=center,above_1kHz_pct=bright,held_note=id0,
        held_pitch_P95_P05_cents=spread(all_movement),held_early_P95_P05_cents=spread([c for t,h,c in measurements if t<gate*.33]),
        held_middle_P95_P05_cents=spread([c for t,h,c in measurements if gate*.33<=t<gate*.67]),
        held_late_P95_P05_cents=spread([c for t,h,c in measurements if t>=gate*.67]),
        plan_median_ms=np.median(feat['planTimes']),plan_max_ms=max(feat['planTimes']),render_wall_ms=feat['ms'],sha256=digest(dest)))
    # These are descriptive timbre and contour comparisons. No metric is used as a realism score.
    summary[name]=(w,np.array(first),np.array(scheduled_vel),y,center)
    player[name]=[]
    for k,n in notes.items():
        e,length=scheduled[k]
        assert e['key']==n['key'] and abs(e['time']-n['start']/1920)<1e-6 and abs(length-n['duration']/1920)<1e-6,(name,k,e['time'],length)
        a=e.get('actions') or {}; exp=a.get('expression') or {}
        decision=proposed.get(k,{})
        vel=e['velocity']
        text=e.get('label','')
        reason=decision.get('reason') or ('Unchanged' if not text else entered[k].get('inferredAction',''))
        g=e.get('gesture') or {}
        events.append(dict(take=name,note=k,midi_key=n['key'],onset_seconds=e['time'],gate_seconds=length,
            source_velocity=n['velocity'],editable_velocity=entered[k]['velocity'],heard_velocity=vel,label=text,
            entrance=exp.get('attack',a.get('strike','')),transition='legato' if exp.get('legato') else a.get('transition',''),
            mute=a.get('mute',''),release=exp.get('release',''),release_ms=exp.get('releaseMs',''),vibrato_cents=exp.get('vibrato',''),
            tremolo=exp.get('tremolo',''),onset_ms=exp.get('onset',''),span_ms=exp.get('span',''),rate_Hz=exp.get('rate',''),
            swell_dB=e.get('swell',''),phase_cycles=g.get('phase',''),carry=g.get('carry',''),from_key=g.get('from',''),why=reason))
        player[name].append([n['key'],round(e['time'],5),round(length,5),vel,text,reason])
    print(name,round(match,2),rows[-1]['action_notes'],'actions,',round(center),'Hz',flush=True)
if '--prepare' in sys.argv:sys.exit(0)
assert len(rows)==30
for part in ['Violin','Flute','Brass','Bass','Guitar','Piano']:
    for a,b in [('01-Natural','02-Expressive'),('01-Natural','03-Velocity'),('01-Natural','04-Gestures'),('01-Natural','05-Complete'),
                ('03-Velocity','05-Complete'),('04-Gestures','05-Complete')]:
        w1,atk1,v1,y1,h1=summary[part+'-'+a]
        w2,atk2,v2,y2,h2=summary[part+'-'+b]
        assert y1.shape==y2.shape
        # Compare spectra at 1/3 octave resolution, to avoid measuring vibrato as loss of identity.
        freq=np.fft.rfftfreq(2048,1/48000)
        edges=20*2**(np.arange(32)/3)
        octave=lambda w:np.histogram(freq,bins=edges,weights=w)[0]
        u,v=octave(w1),octave(w2)
        comparisons.append(dict(part=part,source=a,target=b,
            third_octave_cosine=float(np.dot(u,v)/np.linalg.norm(u)/np.linalg.norm(v)),
            mean_abs_100ms_attack_level_change_dB=np.mean(abs(atk1-atk2)),centroid_change_Hz=h2-h1,
            changed_velocities=int(sum(v1!=v2)),peak_abs_velocity_change=max(abs(v1-v2)),delta_RMS_dBFS=stats(y2-y1)))
if paired:
    assert len(paired)==6
    csv_rows('Gesture-bypass.csv',paired)
csv_rows('Audio.csv',rows)
csv_rows('Notes.csv',events)
csv_rows('Changes.csv',comparisons)
if contours:csv_rows('Pitch.csv',contours)
(out/'Data'/'timeline.json').write_text(json.dumps(player,ensure_ascii=False,indent=1))
