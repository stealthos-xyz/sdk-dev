import assert from 'node:assert/strict';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {assertSignedChikyuSdkPublication} from './sdk-publication-signature.mjs';
const root=resolve(import.meta.dirname,'..');
const read=name=>readFile(join(root,name),'utf8');
const versions=(await readdir(join(root,'releases'))).filter(v=>/^\d+\.\d+\.\d+$/.test(v)).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
const version=versions.at(-1),publication=JSON.parse(await read('releases/'+version+'/publication.json'));
assert.equal(publication.version,version);const digest=assertSignedChikyuSdkPublication(publication);
const url=new URL(publication.sdkPackage.path,publication.artifactBaseUrl).href;
const installs=['README.md','docs/PARTNER_IMPLEMENTATION_GUIDE.md','docs/PARTNER_INTEGRATION.md','examples/react/package.json','examples/vanilla-js/package.json'];
const references=['docs/QUICKSTART.md','docs/CONFIGURATION.md','docs/API_REFERENCE.md','docs/index.html','docs/DEVELOPER_EXPERIENCE.md','docs/ARCHITECTURE.md','docs/RELEASE_PROCESS.md','examples/react/README.md','examples/vanilla-js/README.md'];
if(process.argv.includes('--live')){
 const response=await fetch('https://stealthos.xyz/ceremony/dogeos/kzg-live-001/api/release/current',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)});
 assert.equal(response.status,200);assert.equal(assertSignedChikyuSdkPublication(await response.json()),digest,'Repository publication does not match the live release');
}
if(process.argv.includes('--write')){
 const readme=await read('README.md'),previousVersion=/Current signed partner release: (\d+\.\d+\.\d+)/u.exec(readme)?.[1];
 assert.ok(previousVersion,'README current release missing');
 const previous=JSON.parse(await read('releases/'+previousVersion+'/publication.json'));assertSignedChikyuSdkPublication(previous);
 for(const name of [...installs,...references]){
  const content=await read(name),next=content.replaceAll(previousVersion,version).replaceAll(previous.sdkPackage.sha256,publication.sdkPackage.sha256).replaceAll(previous.sdkPackage.bytes.toLocaleString('en-US'),publication.sdkPackage.bytes.toLocaleString('en-US'));
  if(next!==content)await writeFile(join(root,name),next);
 }
}
for(const name of installs){
 const content=await read(name);
 if(name.endsWith('package.json'))assert.equal(JSON.parse(content).dependencies['@stealthos/vanta-sdk'],url,name);
 else {assert.ok(content.includes(version),name+' version');assert.ok(content.includes(url),name+' archive');}
}
for(const name of references)assert.ok((await read(name)).includes(version),name+' version');
console.log('Partner documentation and example archive pins match signed SDK '+version);
