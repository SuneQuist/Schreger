import { isFretted, type Family } from './families';
import type { Contour } from './contour';
import type { NoteColour } from './note-colour';
import type { ReferenceGuidance } from './reference-guidance';

export type Mechanism = 'material'|'sustained'|'impact'|'sample';

/** Physical quantities are in seconds, semitones, strings and frets.
 * Effort, continuity and residual are bounded musical estimates, not
 * measurements of the audio thread's changing oscillator state. */
export interface Movement {
  family:Family;
  mechanism:Mechanism;
  key:number;
  length:number;
  interval:number;
  accent:number;
  effort:number;
  entry:boolean;
  end:boolean;
  crest:boolean;
  chord:number;
  rank:number;
  alternate:boolean;
  repeat:number;
  carry:number;
  join:number;
  crossing:boolean;
  reach:number;
  breath:number;
  bow:number;
  kick:boolean;
  muted:boolean;
  light:boolean;
  hands:number;
  slow:boolean;
  expressive:boolean;
  controlled:boolean;
  precise:boolean;
  reference?:ReferenceGuidance;
}
export interface TouchShape { reason:string; contour?:Contour; noteColour?:NoteColour }

const bound=(x:number,limit=1)=>Math.min(limit,Math.max(-limit,x));
const tenth=(x:number)=>Math.round(10*x)/10;

/** SoundFont layer selection stays with the written MIDI velocity. This
 * shapes the sampled contact, the early body and, when explicitly active,
 * the physical exciter. No added voices and no displaced note events. */
export function familyTouch(x:Movement):TouchShape {
  const {family:f,mechanism,entry,end,repeat,carry,join,alternate,chord,rank,interval,reference}=x;
  const wind=f==='brass'||f==='reed'||f==='flute'||f==='freeReed'||f==='voice';
  const string=isFretted(f);
  const piano=f==='piano'||f==='keys';
  const percussion=f==='drums'||f==='metal';
  const direction=alternate?-1:1;
  const expression=reference?.confidence??0;
  const touch=expression*(reference?.attack??0);
  const connected=expression*(reference?.connection??0)*join;
  const contrast=1+.38*expression*(reference?.dynamics??0);
  const effort=x.effort*contrast;
  let attack=effort+.55*touch-.45*connected, body=.38*effort+.22*connected, edge=.55*effort+.6*touch;
  let reason=entry?'Phrase entrance':x.crest?'Melodic high point':end?'Phrase ending':'Phrase movement';
  const offsets:Record<string,number>={};
  if(string){
    const bass=f==='bass', pick=f==='electric'||f==='acoustic';
    // Damp repeated contacts on a ringing course. Muted strings have
    // already spent that energy. Crossing strings resets the contact.
    const recoil=direction*(pick?.32:.21);
    const stretch=Math.min(1,x.reach/6);
    const lead=alternate?1-rank:rank;
    if(chord>1){
      // A sweep changes the contact and brightness in pitch order. Do not
      // stagger note-ons or create delays on a written block chord.
      const sweep=pick?.5-lead:rank-.5;
      attack+=.84*sweep; edge+=.62*sweep; body+=.35*(rank-.5);
      reason=pick?(alternate?'Upstroke balance':'Downstroke balance'):'Fingerpicked chord';
    }else{
      attack+=recoil-.55*carry+.24*Number(x.crossing)-.22*stretch;
      edge+=recoil-.46*carry+.25*stretch;
      body-=.17*carry;
      if(x.muted)reason='Fresh attack after damping';
      else if(repeat)reason=pick?'Alternate pick on a ringing string':'Alternating fingers on a repeated note';
      else if(x.crossing)reason='New string contact';
      else if(stretch>.6)reason='Position change';
      else if(x.kick&&bass)reason='Bass and kick together';
      else if(join>.72)reason='Light connected pluck';
      if(join>.72&&!repeat&&!x.crossing){ attack-=.54*join; edge-=.34*join; }
      if(x.kick&&bass)attack+=.35;
    }
    if(f==='nylon')edge*=.64;
    offsets['articulation.position']=direction*2.7+stretch;
    offsets['articulation.contact']=2*edge+stretch;
    offsets['articulation.damping']=2*carry+(end?1:0);
    offsets['articulation.strength']=2.4*attack;
  }else if(piano){
    if(chord>1){
      const voice=rank===1?.86:rank===0?.12:-.52;
      attack+=voice; body+=voice*.78; edge+=voice*.62;
      reason=rank===1?'Upper voice of a chord':rank===0?'Chord foundation':'Lighter inner voice';
    }else if(repeat){
      attack+=.26*direction-.48*carry; edge+=.22*direction-.38*carry;
      reason='Repeated key recovery';
    }else if(join>.55){
      attack-=.39*join; edge-=.35*join;
      reason='Connected key change';
    }else if(Math.abs(interval)>=7)reason='Hand position change';
    if(f==='keys')edge+=.24*effort;
    offsets.hardness=2.8*edge;
    offsets.damping=2*carry-join;
    offsets['impact.resonance']=chord>1?1.5:join;
  }else if(f==='bowed'){
    const retake=entry||!join||x.bow<.12||!!repeat;
    const pressure=(retake?.26:-.4*join)+.16*direction;
    attack+=pressure; edge+=pressure;
    body+=retake?-.12:.29*join;
    if(end)body-=.38;
    reason=retake?'Renewed bow contact':end?'Release the bow':'Continue the bow';
    offsets['sustain.drive']=3*(pressure+effort);
    offsets['sustain.motion']=x.length>.48?3:-1;
    offsets['sustain.noise']=retake?1:-2;
    offsets['sustain.shape']=retake?1:-3;
  }else if(wind){
    const free=f==='freeReed';
    const slur=repeat?0:join;
    const register=bound((x.key-(f==='flute'?74:62))/24);
    const pressure=effort+(f==='brass'?.42:.2)*register-x.breath*.32;
    attack+=.2*pressure-.72*slur+(entry?.18:0);
    edge+=.46*pressure-.58*slur;
    body+=.33*pressure+(end?-.4:.18*slur);
    reason=free?(slur?'Sustained bellows':'New bellows pressure'):
      (entry?'Fresh breath':end?'Easing breath':slur>.5?'Continue the breath':'Renewed attack');
    offsets['sustain.drive']=3*pressure;
    offsets.colour=2*edge;
    offsets['sustain.noise']=free?0:entry?1:-2*slur;
    offsets['sustain.motion']=x.length>.5?2:0;
  }else if(percussion){
    const pedal=f==='drums'&&[35,36,44].includes(x.key);
    const metal=f==='metal'||[42,46,49,51,52,53,55,57,59].includes(x.key);
    const rebound=pedal?0:direction*(metal?.38:.5);
    // Keep imported ghost strokes quiet and preserve deliberate flams.
    attack+=rebound-(metal?.64:.3)*carry;
    edge+=rebound-.4*carry;
    body-=metal?.3*carry:0;
    reason=pedal?'Pedal pulse':x.light?'Light stroke':metal&&carry>.2?'Ringing metal':
      repeat?'Stick rebound':x.accent>.6?'Beat accent':'Alternating hand contact';
    offsets.hardness=2.4*edge;
    offsets['impact.position']=pedal?0:direction*2.2;
    offsets.damping=metal?2*carry:0;
  }else return {reason:'Keep written sound'};
  // Preserve explicit dynamics, slow samples, busy kit chords and voices
  // near silence. At natural strength no global gain lift is applied.
  const scale=(x.expressive?1.13:.76)*(x.controlled?.62:1)*(x.precise?.68:1)*
    (x.light?.48:1)*(percussion&&x.hands>2?.4:1);
  const limit=x.expressive?1.8:1.15;
  const contour:Contour={};
  function put(k:string,v:number) {
    const value=tenth(bound(v*scale,limit));
    if(value)contour[k]=value;
  }
  put('sampleAttack',attack*(x.slow?.55:1));
  put('strike',edge*(x.slow?.35:1));
  if(x.length>.09)put('sampleSustain',bound(body,.85));
  if(mechanism!=='sample'){
    put('modelAttack',.7*attack);
    if(x.length>.09)put('modelSustain',.7*bound(body,.85));
  }
  const physical:Record<string,number>={};
  if(mechanism!=='sample')for(const [k,v] of Object.entries(offsets)){
    const value=Math.round(bound(v*scale,5));
    if(value)physical[k]=value;
  }
  const noteColour=Object.keys(physical).length?{profile:f+':'+mechanism,offsets:physical}:undefined;
  return {reason,...(Object.keys(contour).length&&{contour}),...(noteColour&&{noteColour})};
}
