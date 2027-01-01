"""Generate a local file player for the six prerecorded comparisons."""
from pathlib import Path
import json,sys
folder=Path(sys.argv[1])
import csv
timeline={}
rows=[]
for file in sorted((folder/'Projects').glob('*.music.json')):
    name=file.name.split('.')[0]
    project=json.loads(file.read_text())
    source=project['tracks'][0]
    events=json.loads((folder/'Data'/(name+'.json')).read_text())['events']
    played={e['id']:e for e in events if e['on']}
    assert len(played)==len(source['notes'])
    timeline[name]=[]
    for note in source['notes']:
        hit=played[note['id']]
        a=hit.get('actions') or {}
        v=a.get('expression') or {}
        label=v.get('attack') or a.get('strike','')
        if a.get('transition','normal')!='normal':
            label+=' · '+a['transition']
        why=note.get('rebuilt',{}).get('reason','')
        if name.endswith('Original'):
            why='Original score with Natural playback'
        length=note['duration']*60/project['bpm']/960
        data=[note['key'],hit['time'],round(length,5),hit['velocity'],label,why]
        timeline[name].append(data)
        rows.append([name,note['id'],*data,note.get('swell',''),json.dumps(a,ensure_ascii=False)])
assert len(timeline)==12
with (folder/'Data/Notes.csv').open('w',newline='') as f:
    out=csv.writer(f)
    out.writerow(['Take','Note ID','MIDI key','Onset seconds','Score length seconds','Attack velocity','Entrance','Reason','Swell dB','Adjust note actions'])
    out.writerows(rows)
for key in timeline:
    assert (folder/('Audio/'+key+'.wav')).is_file() and (folder/('Projects/'+key+'.music.json')).is_file()
page="""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Schreger · Phrase comparison</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#e8e9ed;background:#17171a;font:16px/1.5 system-ui,sans-serif;color-scheme:dark}
main{width:min(920px,100%);margin:auto;padding:clamp(12px,4vw,36px)}header,.row,.foot{display:flex;gap:12px;flex-wrap:wrap;justify-content:space-between;align-items:center}
h1{font-size:clamp(24px,4vw,34px);line-height:1.15;letter-spacing:-.03em;margin:4px 0 8px}p{margin:0}
small,.sub{color:#bec0ce;font-size:14px}small{display:block}.tag{font-weight:650;letter-spacing:.13em;text-transform:uppercase;color:#b9b2f3;font-size:12px}
button,select{font:inherit;color:inherit;line-height:1.2;min-height:44px;background:#28282f;border:1px solid #494950;padding:10px 12px;border-radius:8px;cursor:pointer}
select{min-width:154px}button:hover,select:hover{border-color:#b9b2f3}button[aria-pressed=true],#play{background:#d6d1ff;border-color:#d6d1ff;color:#201d36}
:focus-visible{outline:3px solid #90e7d2;outline-offset:3px}#takes{margin:24px 0 12px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
#takes button{font-weight:600;text-align:left}#takes button span{font-size:12px;font-weight:450;display:block;margin-bottom:6px}
#about{min-height:3em;font-size:15px}section{margin:16px 0;background:#202025;border:1px solid #373740;padding:16px;border-radius:14px}
#play{min-width:82px;font-weight:600}output{font-variant-numeric:tabular-nums}input{cursor:pointer;accent-color:#c3b9ff;width:100%;margin:4px 0 10px;height:24px}
#roll{position:relative;margin:15px 0 5px;height:144px;background:repeating-linear-gradient(to right,#484852 0px,#484852 1px,transparent 1px,transparent 20%);border-bottom:1px solid #414149}
#roll span{position:absolute;height:8px;background:#948ebc;border-radius:3px;box-shadow:0 0 0 1px #222228}
#roll span.now{background:#94eed1;z-index:2}#line{position:absolute;left:0;top:0;bottom:0;border-left:2px solid #f1eee3;z-index:3}
#notes{font-variant-numeric:tabular-nums;min-height:72px}#notes p{font-size:15px;border-top:1px solid #393943;padding:8px 0}
#notes b{color:#98e6cf}a{color:#c3b9ff;text-underline-offset:3px}.foot{margin:16px 0}.guide{margin-top:24px;border-top:1px solid #3c3d44;padding-top:14px}
@media(max-width:680px){#takes{grid-template-columns:repeat(2,minmax(0,1fr));margin-top:15px}#takes button{font-size:14px;padding:8px 6px}#about{min-height:4.5em}section{padding:10px}#roll{height:108px}}
@media(max-width:360px){#takes{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-height:500px){main{padding:10px}h1{font-size:21px}#roll{height:74px}#takes{grid-template-columns:repeat(2,minmax(0,1fr));margin-top:10px}#takes button:last-child{grid-column:auto}#about{min-height:0}section{margin-top:6px}}
</style>
<main>
<header><div><div class="tag">Schreger · Listening study</div><h1>Humanize · Before and after</h1></div>
<label>Instrument &nbsp;<select id="part"><option>Flute</option><option>Violin</option><option value="Brass">Brass · Trumpet</option><option value="Bass">Finger bass</option><option value="Guitar">Nylon guitar</option><option>Piano</option></select></label></header>
<p class="sub">GeneralUser GS · 120 BPM · 4 bars · level matched within each pair</p>
<div id="takes" role="group" aria-label="Select take"></div><p id="about"></p>
<section aria-label="Audio player">
<div class="row"><div><button id="play">Play</button> <button id="reset">Restart</button></div><output id="clock" aria-live="off">0.0 / 10 s</output></div>
<div id="roll" aria-hidden="true"></div>
<input type="range" min="0" max="10" value="0" step=".01" id="seek" aria-label="Playback position in seconds">
<div id="notes"></div><p role="alert" id="error"></p>
</section>
<p id="guide"></p>
<div class="foot"><a id="wav" download>WAV recording</a><a id="project" download>Editable project</a><a href="Data/Notes.csv" download>All note decisions</a></div>
<div class="guide sub">Switch takes while listening to compare the same point. Restart to hear a full entrance. The final two seconds capture the tail. Bars show written pitch and duration. Velocity is the value sent to the preset. The audio files share a level within each pair. The projects retain their own playback levels.</div>
</main>
<script>
const data=TIMELINE_JSON;
const names=['01-Original','02-Automatic'];
const releases=['64.3 · Input','64.3 · Humanize'];
const notes=[
 'The original score plays with its existing Natural interpretation and GeneralUser preset.',
 'Automatic at 85% with the suggested dynamics, gestures and sustained expression. SoundFont and timing stay fixed.'
];
const tips={Flute:'Compare the first three connected notes with the fresh breath at 4 s. Follow the long closing note from 5.88 s.',Violin:'Listen for the bow linking the climb and the pitch settling into the held note at 2 s.',Brass:'Compare the separated trumpet attacks with the held high note at 2 s and the long release at 6 s.',Bass:'Compare the short repeated notes, the rising pair at 4 s and how the closing note decays.',Guitar:'Listen for changes in string contact between the single notes and the chords at 2 and 6 s.',Piano:'Compare the voicing within each chord, then listen to how the upper line emerges at 2.75 s.'};
const el=id=>document.getElementById(id);
let part=el('part').value,which=1,active='',list=[],bars=[],buttons=[],line,audio;
const pitch=n=>['C','C♯','D','E♭','E','F','F♯','G','A♭','A','B♭','B'][n%12]+(Math.floor(n/12)-1);
function show(t){
 el('clock').value=t.toFixed(1)+' / 10 s';el('seek').value=t;
 line.style.left=10*t+'%';
 const indices=[];
 list.forEach(([,start,duration],i)=>{const on=start<=t&&t<start+duration;bars[i].classList.toggle('now',on);if(on)indices.push(i)});
 const next=indices.join(',')|| (t>=8?'tail':'gap');
 if(next===active)return;
 active=next;el('notes').replaceChildren();
 if(!indices.length){el('notes').textContent=t>=8?'Release tail':'Phrase break';return;}
 for(const i of indices){
  const [key,start,duration,v,label,why]=list[i];
  const p=document.createElement('p'),b=document.createElement('b'),small=document.createElement('small');
  b.textContent=pitch(key)+' · '+v;
  small.textContent=why||'No further performance adjustment';
  p.append(b,'   '+(label||'Preset attack'),small);el('notes').append(p);
 }
}
function draw(){
 const pitches=list.map(n=>n[0]),low=Math.min(...pitches),span=Math.max(...pitches)-low||1;
 bars=list.map(([key,start,len])=>{
  const bar=document.createElement('span');
  bar.style.cssText='left:'+10*start+'%;width:'+Math.max(.5,10*len-.2)+'%;bottom:'+(4+83*(key-low)/span)+'%';
  return bar;
 });
 line=document.createElement('i');line.id='line';el('roll').replaceChildren(...bars,line);
}
function play(){
 const a=audio;
 a.play().catch(()=>{if(a===audio)el('error').textContent='Playback failed. Extract the full Listening folder and open Compare.html in a browser.'});
}
function select(i,reset=false){
 const t=reset||!audio||audio.ended?0:audio.currentTime,playing=audio&&!audio.paused;
 if(audio){audio.onpause=null;audio.pause()}
 which=i;active='';part=el('part').value;
 const id=part+'-'+names[i];
 el('wav').href='Audio/'+id+'.wav';el('project').href='Projects/'+id+'.music.json';
 el('guide').textContent=tips[part];el('about').textContent=notes[i]+(i===1?(['Piano','Violin'].includes(part)?' Original tone retained.':' Measured tone adjustment included.'):'');
 el('error').textContent='';el('play').textContent='Play';
 buttons.forEach((b,j)=>b.setAttribute('aria-pressed',String(j===i)));
 list=data[id];draw();show(t);
 const a=audio=new Audio(el('wav').href);a.preload='auto';
 a.onerror=()=>{if(a===audio)el('error').textContent='WAV unavailable. Keep Audio beside Compare.html.'};
 a.onplaying=()=>{if(a===audio)el('play').textContent='Pause'};
 a.onpause=()=>{if(a===audio)el('play').textContent='Play'};
 a.onended=()=>{if(a===audio)show(10)};
 if(t)a.currentTime=t;
 if(playing)play();
}
buttons=names.map((n,i)=>{
 const b=document.createElement('button'),v=document.createElement('span');
 v.textContent='RC'+releases[i];b.append(v,n.split('-')[1]);b.onclick=()=>select(i);el('takes').append(b);return b;
});
el('part').onchange=()=>select(which,true);
el('play').onclick=()=>audio.paused?play():audio.pause();
el('reset').onclick=()=>{audio.currentTime=0;show(0);play()};
el('seek').oninput=e=>{audio.currentTime=+e.target.value;show(+e.target.value)};
function tick(){if(!audio.paused&&audio.readyState>=2)show(audio.currentTime);requestAnimationFrame(tick)}
select(which);tick();
</script></html>"""
(folder/'Compare.html').write_text(page.replace('TIMELINE_JSON',json.dumps(timeline,ensure_ascii=False,separators=(',',':')).replace('<','\\u003c')))
