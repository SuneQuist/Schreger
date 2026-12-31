// Run with the extracted RC63 study directory as the sole argument.
// Never overwrite a local bank, including one created during preflight.
import {constants} from 'node:fs';
import {copyFile,lstat,mkdir,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const banks=[
 ['generaluser.sf2','9575028c7a1f589f5770fccc8cff2734566af40cd26ed836944e9a5152688cfe'],
 ['musescore-general.sf3','5b85b6c2c61d10b2b91cddd41efcce7b25cd31c8271d511c73afafbef20b6fa3']
];
if(process.argv.length!==3)throw Error('Supply the path to the extracted RC63 study.');
const folder=fileURLToPath(new URL('../public/soundfonts/',import.meta.url));
const pending=[];
async function verify(file,digest){
 if(!(await lstat(file)).isFile()||createHash('sha256').update(await readFile(file)).digest('hex')!==digest)
   throw Error('Unexpected bank. Preserved '+file);
}
for(const [name,digest] of banks){
 const source=path.resolve(process.argv[2],'Inputs','SoundFonts',name),target=path.join(folder,name);
 await verify(source,digest);
 try{await verify(target,digest);console.log('Verified existing',name);}
 catch(e){if(e.code!=='ENOENT')throw e;pending.push({source,target,digest});}
}
await mkdir(folder,{recursive:true});
for(const {source,target,digest} of pending){
 await copyFile(source,target,constants.COPYFILE_EXCL);
 await verify(target,digest);
 console.log('Restored',path.basename(target));
}
