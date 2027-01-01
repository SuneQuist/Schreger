import { quickActions, readActions, type NoteActions } from './articulation';
import type { Expression } from './expression';
import { isFretted, type Family } from './families';
import type { Movement } from './family-touch';
import type { InstrumentRegion } from './instrument-profile';
import { isSustained } from './sustained';

export interface GestureContext {
  velocity:number;
  nextInterval?:number;
  beforeGap:number;
  afterGap:number;
  // Connections require an unambiguous single voice, not just close ticks.
  single:boolean;
  canLink:boolean;
  sameCourse:boolean;
  fretted:boolean;
  open:boolean;
  trackName:string;
  preset:string;
  signature?:string;
  region?:InstrumentRegion;
  articulation:boolean;
  expression:boolean;
  amount:number;
}
export interface SuggestedGesture { actions:NoteActions; reason:string; swell?:number }
const limit=(v:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,v));
const round=(x:number)=>Math.round(x*10)/10;
const tonic:Record<string,number>={Cb:11,Gb:6,Db:1,Ab:8,Eb:3,Bb:10,F:5,C:0,G:7,D:2,A:9,E:4,B:11,'F#':6,'C#':1};
const baseDepth:Partial<Record<Family,number>>={bowed:10,flute:6,brass:4,reed:6,voice:8,freeReed:0,electric:5,acoustic:4,nylon:4,bass:3};

// Both live interpretation and the review worker use this musical decision.
// All time and depth values are existing Adjust note units. No model is
// enabled here. The renderer can realize the same action on the preset alone.
export function phraseGesture(x:Movement,c:GestureContext):SuggestedGesture|undefined{
  const f=x.family,strings=isFretted(f),held=isSustained(f)&&f!=='synth',keys=f==='piano'||f==='keys';
  if(!(held||keys||strings)||!c.articulation&&!c.expression||c.amount<=0||x.length<.05)return;
  if(held&&/pizz|pluck|spiccato|staccato|orchestral hit/i.test(c.preset))return;
  const guide=x.reference,confidence=guide?.confidence??0;
  const connection=(guide?.connection??0)*confidence;
  const scale=c.amount*(x.expressive?1.32:1);
  const ms=Math.min(30000,Math.round(x.length*1000));
  const step=Math.abs(x.interval),upcoming=c.nextInterval;
  const root=c.signature&&Object.hasOwn(tonic,c.signature)?tonic[c.signature]:undefined;
  const degree=root===undefined?-1:(x.key-root+120)%12;
  const settling=x.end||!!step&&step<=2&&(degree===0||degree===7)&&
    (upcoming===undefined||Math.abs(upcoming)<=2||c.afterGap>.08);
  const tension=x.crest||step>=4&&!x.entry||!!upcoming&&Math.abs(upcoming)===1&&(degree===11||degree===5);
  const drive=limit(.46*x.effort+.25*x.accent+(c.velocity-78)/140+
    (guide?.attack??0)*confidence*.18+(tension?.22:0)-(settling?.13:0),-.9,1);
  const connected=c.single&&c.canLink&&!x.entry&&step>0&&step<=7&&
    c.beforeGap>=-.035&&c.beforeGap<=.031+.009*connection&&x.join>.48-.14*connection;
  const slow=c.region&&c.region.confidence>=.65&&c.region.attackMs>55;
  const marked=x.crest||drive>.53||step>5;
  const motion=c.region&&c.region.confidence>=.65?
    (c.region.pitchSpan>=32||c.region.decayDb< -24?0:c.region.motion>.26||c.region.pitchSpan>=18?.45:1):1;
  const a=quickActions(),e:Expression={};
  let reason='',swell:number|undefined;
  if(held){
    // Breathing and bow changes are opportunities, not a periodic retrigger.
    // Wait for a separation, a leap or an accented repeated note.
    const bow=f==='bowed',bellows=f==='freeReed',voice=f==='voice';
    const breath=x.entry||c.beforeGap>.095||step>7||(!bow&&x.breath>.86&&(step>3||c.beforeGap>.018));
    const turn=bow&&x.bow<.18&&x.accent>.4;
    const join=connected&&!breath&&!turn&&c.articulation;
    e.family=f;
    e.attack=bow?'Bow':voice?(breath?'Aspirate':'Vowel'):bellows?(marked?'Accent':'Bellows'):
      breath||join&&!marked?'Breath':'Tongue';
    if(c.articulation){
      if(join)e.legato=true;
      reason=bow?(turn?'Change bow on the beat':join?'Carry the bow through the interval':x.entry?'Begin a new bow':'Separate bow stroke'):
        bellows?(marked?'Bellows accent':'Continue the bellows'):
        voice?(breath?'Breathe before the entrance':'Join the vowel'):
        breath?'Fresh breath at the entrance':join?(marked?'Emphasize the peak on one breath':'Connect on one breath'):
        'Tongue the separate attack';
      if((x.end||c.afterGap>.09)&&ms>=220&&c.amount>=.35){
        e.release='gradual';
        e.releaseMs=Math.round(limit((bow?190:114)*(.86+.32*scale)+Math.min(ms,1400)*.05,70,315));
        reason+=bow?' and lift gradually':' and ease the release';
      }
    }
    if(c.expression&&ms>=390&&c.single&&motion&&!(x.entry&&ms<620)){
      const depth=baseDepth[f]??0;
      // Retain a common rate along connected notes. Leave both attack and
      // release room, including a short relaxation at a cadence.
      const tremolo=bow&&ms>=780&&!/tremolo/i.test(c.preset)&&
        (/\btremol[oa]\b/i.test(c.trackName)||x.expressive&&x.repeat>=2&&tension);
      const onset=Math.round(limit((join?65:slow?235:155)+(x.entry?55:0)-(marked?22:0),38,ms*.43));
      if(depth&&ms-onset>=185){
        const intensity=limit(.84+.29*drive+(x.crest?.22:0)+(join?.07:0)-(settling?.1:0)+
          (guide?.dynamics??0)*confidence*.13,.43,1.3);
        if(tremolo)e.tremolo=round(limit(13*intensity*scale*motion,0,24));
        else e.vibrato=round(limit(depth*intensity*scale*motion,0,19));
        e.rate=tremolo?8.2:round((bow?5.5:f==='brass'?4.7:5.1)+(x.expressive?.3:0));
        e.onset=onset;e.span=Math.min(30000,ms-onset-(settling?28:0));e.curve='smooth';
        reason+=(reason?' · ':'')+(tremolo?'Develop bow tremolo':settling?'Relax the vibrato':x.crest?'Develop vibrato at the crest':'Ease into vibrato');
      }
    }
    if(c.expression&&ms>=370&&(!c.region||c.region.decayDb>=-24)){
      swell=round(limit((bow?1.24:.96)*scale*limit((ms-220)/690,.22,1)*
        (1+.27*drive+(x.crest?.26:0))*(motion<1?.6:1),0,2.7));
      if(swell<.3)swell=undefined;
      else reason||=bow?'Develop bow pressure':bellows?'Shape the bellows':'Develop breath support';
    }
    if(!c.articulation&&!e.tremolo&&!e.vibrato)return;
  }else if(keys){
    if(!c.articulation)return;
    const soft=x.chord>1&&x.rank<.85&&x.rank>.1||!marked&&
      (c.velocity<59||x.end&&drive<.24||x.repeat>0&&x.alternate&&drive<.13);
    if(!soft&&!marked&&!x.entry&&x.chord===1)return;
    e.family=f;e.attack=soft?'Soft hammer':'Hammer';
    reason=soft?(x.chord>1?'Lighten the inner voice':'Soften the returning hammer'):x.crest?'Project the melodic peak':'Support the leading attack';
    if(x.end&&ms>520&&c.afterGap>.16&&c.amount>.48){
      e.release='gradual';e.releaseMs=Math.min(390,Math.round(ms*.27));
      reason+=' and lift the damper gently';
    }
  }else{
    if(!c.fretted)return;
    const bass=f==='bass',picked=/pick|plectrum/i.test(c.preset)||!bass&&f!=='nylon'&&!/finger/i.test(c.preset);
    a.strike=picked?'pick':'finger';
    if(c.articulation){
      reason=x.muted?'Restart after damping':bass&&x.kick?'Place the pluck with the kick':
        x.repeat?'Alternate repeated contacts':x.crossing?'Rearticulate on the new string':
        picked?'Pick the phrase attack':'Start with a fingertip';
      // A bend must lead to the next written pitch. Limit slides to an
      // actual fretted course, with style evidence, a quiet destination
      // and no incoming rest. Never use a loud attack as a slap trigger.
      const style=c.trackName+' '+c.preset;
      if(x.expressive&&scale>.72&&c.single&&!c.open&&f==='electric'&&upcoming!==undefined&&
          (upcoming===1||upcoming===2)&&ms>=560&&Math.abs(c.afterGap)<.025&&
          /blues|bend|lead guitar/i.test(style)&&drive>.12){
        a.transition='bend';a.bend=upcoming;
        e.onset=Math.round(ms*.68);e.span=Math.round(ms*.3);e.curve='smooth';
        reason='Bend toward the next written pitch';
      }else if(x.expressive&&scale>.72&&connected&&!c.open&&c.sameCourse&&step>=2&&step<=5&&
        ms>=145&&c.velocity<=99&&drive<.52&&connection>-.3&&
        (/slide|portamento|fretless|blues/i.test(style)||connection>.55)){
        a.transition='slide';e.span=Math.round(limit(ms*.24,46,99));e.curve='smooth';
        reason='Slide into a softer same-string arrival';
      }else if(ms>=125&&c.articulation&&c.amount>=.35&&
        (c.afterGap>=.07&&!x.end||x.repeat>0&&ms<=310&&x.alternate||/muted|palm mute/i.test(c.preset))){
        a.mute='light';e.delay=Math.round(ms*.68);e.fade=Math.round(ms*.24);
        e.pressure=Math.round(limit((bass?56:42)*scale,10,78));e.curve='smooth';
        e.release='finger';reason='Damp before the next contact';
      }else if(x.end&&ms>450&&c.amount>.38){
        e.release='gradual';e.releaseMs=Math.round(limit(ms*.27,115,340));reason='Let the last pluck decay';
      }
    }
    if(c.expression&&!c.open&&ms>560&&a.transition==='normal'&&a.mute==='none'&&c.single&&
        (x.crest||x.end||marked)&&motion&&(!bass||x.expressive)){
      e.vibrato=round((baseDepth[f]??3)*scale*motion);e.rate=4.8;
      e.onset=Math.min(Math.round(ms*.32),240);e.span=ms-e.onset;e.curve='smooth';
      reason+=(reason?' · ':'')+'Settle the fretting hand before vibrato';
    }
    if(!reason)return;
  }
  if(Object.keys(e).length)a.expression=e;
  return {actions:a,reason,...(swell&&{swell})};
}

// Persist only bounded, validated Adjust note gestures for automatic pins.
// Manual controls retain their full existing ranges in readActions.
export function readInferred(raw:unknown,family?:Family):NoteActions|undefined{
  try{
    const a=readActions(raw),e=a.expression;
    if(family&&(isFretted(family)?!!e?.family:e?.family!==family))return;
    if(a.mute!=='none'&&a.mute!=='light'||a.strike==='tap'||(e?.vibrato??0)>20||
      (e?.tremolo??0)>24||e?.growl||e?.harmonic||Math.abs(a.bend)>2||
      (e?.rate??5)>10||e?.release==='choke'||e?.release==='ring')return;
    return a;
  }catch{return;}
}
