// Bundle the same Worker URLs as the Enhance panel, independently of the
// Studio shell. A source overlay can retain Vite's default IIFE format.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'vite';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const entry=resolve(root,'src/audio/smoke-entry.ts');
for(const format of ['iife','es']){
  test('String workers bundle independently with '+format+' output',async()=>{
    const result=await build({
      root,configFile:false,publicDir:false,logLevel:'error',
      ...(format==='es' ? {worker:{format}} : {}),
      plugins:[{
        name:'schreger-test-entry',
        resolveId(id){if(id===entry)return entry;},
        load(id){
          if(id===entry)return [
            "import zones from './string-zone-worker.ts?worker&url';",
            "import checks from './string-check-worker.ts?worker&url';",
            "globalThis.stringJobs=[zones,checks];"
          ].join('\n');
        }
      }],
      build:{write:false,minify:false,target:'es2022',rollupOptions:{input:entry}}
    });
    const output=[result].flat().flatMap(bundle=>bundle.output);
    const workerFiles=output.filter(x=>x.type==='asset'&&x.fileName.endsWith('.js'));
    for(const job of ['zone','check']){
      const matches=workerFiles.filter(x=>x.fileName.includes('string-'+job+'-worker-'));
      assert.equal(matches.length,1,job+' worker should have one output file');
    }
    assert.equal(workerFiles.length,2,'Unexpected shared or lazy worker chunk');
  });
}
