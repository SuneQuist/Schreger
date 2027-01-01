// Run node tests/string-worker-browser.mjs [dist] from the Studio root.
// Test production module workers, including the default Vite IIFE build.
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {serveFile,testPolicy} from '../scripts/serve-local.mjs';

const root=resolve(process.argv[2]||'dist');
const assets=await readdir(resolve(root,'assets'));
const cache=await readFile(resolve(root,'sw.js'),'utf8');
const worker=job=>{
  const names=assets.filter(f=>f.startsWith('string-'+job+'-worker-') && f.endsWith('.js'));
  assert.equal(names.length,1);
  assert.ok(cache.includes(names[0]),names[0]+' should be available offline');
  return '/assets/'+names[0];
};
const zones=worker('zone'),checks=worker('check');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const server=createServer((req,res)=>serveFile(req,res,root,testPolicy));
try{
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const page=await browser.newPage({serviceWorkers:'block'});
  await page.goto('http://127.0.0.1:'+server.address().port+'/privacy.txt');
  const banks=(await readdir(resolve(root,'soundfonts'))).filter(f=>['generaluser.sf2','musescore-general.sf3'].includes(f));
  assert.ok(banks.includes('generaluser.sf2'));
  const result=await page.evaluate(async({zones,checks,banks})=>{
    async function job(url,data){
      const worker=new Worker(url,{type:'module'});
      let timer;
      try{
        return await new Promise((ok,fail)=>{
          timer=setTimeout(()=>fail(new Error('Timed out '+url)),60000);
          worker.onmessage=e=>ok(e.data);
          worker.onerror=event=>fail(new Error(event.message));
          worker.postMessage(data);
        });
      }finally{clearTimeout(timer);worker.terminate();}
    }
    const rate=48000,signal=Float32Array.from({length:rate*3},(_,i)=>.06*Math.sin(440*Math.PI*i/rate));
    function shape(gain){
      const left=signal.map((v,i)=>i>rate*.05&&i<rate*.84?v*gain:v);
      return {rate,left,right:left.slice()};
    }
    const sample=shape(1);
    const phrase=await job(checks,{type:'phrase',sample,plain:shape(.8),candidate:shape(.98),parts:[{key:45,start:0,duration:.9}]});
    const probes=await job(checks,{type:'probes',sample,model:sample,keys:[45]});
    const ranges={};
    for(const file of banks){
      const bank=await (await fetch('/soundfonts/'+file)).blob();
      const hash=await crypto.subtle.digest('SHA-256',await bank.arrayBuffer());
      const digest=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
      ranges[file]=await job(zones,{type:'zones',bank,digest,rate,patch:{bankMSB:0,bankLSB:0,program:36,isDrum:false},
        notes:[{key:43,velocity:100},{key:45,velocity:80}]});
    }
    return {ranges,phrase:phrase?.type==='phrase'&&!!phrase.results[0],probes:probes?.type==='probes'&&probes.results.length===1};
  },{zones,checks,banks});
  assert.equal(result.phrase,true);
  assert.equal(result.probes,true);
  for(const name of banks){
    const ranges=result.ranges[name];
    assert.equal(ranges.length,2);
    for(const [i,v] of [100,80].entries())assert.ok(ranges[i].low<=v&&ranges[i].high>=v);
  }
  console.log('PASS',zones,checks,JSON.stringify(result));
}finally{await browser.close();server.close();}
