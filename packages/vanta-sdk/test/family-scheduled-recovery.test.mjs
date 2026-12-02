import test from 'node:test';
import assert from 'node:assert/strict';
import {toBeHex} from 'ethers';
import {scheduledRecoveryFragments,scheduledRecoveryWitnessParts,scheduledRecoverySecrets} from '../fresh/family-scheduled-recovery.mjs';
const word=n=>toBeHex(n,32),recipient=toBeHex(10,20),feePolicyHash=word(47);
test('encrypted schedule fragments preserve three full-width amounts, recipient and timing',()=>{
 const units=[(2n**119n).toString(),'44667778888999','1'];
 const schedule={authorizationEpoch:9700000,windowEpochs:390,claims:units.map((amountAtomic,i)=>({amountAtomic,releaseEpoch:9700010+i*17}))};
 const policy={windowEpochs:400,minimumDelayEpochs:5};
 const fragments=scheduledRecoveryFragments({recipient,feePolicyHash,schedule,policy});
 assert.ok(fragments.every(v=>v.length<=162));
 const parts=scheduledRecoveryWitnessParts(fragments);
 assert.deepEqual(parts,{recipient,feePolicyHash,maximumWindowEpochs:'400',minimumDelayEpochs:'5',windowEnd:'9700390',
  payoutAtomic:units.reduce((s,v)=>s+BigInt(v),0n).toString(),legs:units.map((amountAtomic,i)=>({amountAtomic,
   notBeforeEpoch:String(9700010+i*17),notAfterEpoch:['9700026','9700043','9700390'][i]}))});
 assert.throws(()=>scheduledRecoveryWitnessParts([fragments[0]]));
});
test('a fresh wallet with the same spending seed rederives only the original schedule keys',async()=>{
 const wallet=n=>({privateWalletKeys:async()=>({masterSeed:new Uint8Array(32).fill(n)})});
 const domain={chainId:6281971,genesisHash:word(1),generationId:word(2),pool:recipient};
 const derive=(n,change,nonce=word(11))=>scheduledRecoverySecrets(wallet(n),domain,nonce,word(change));
 const keys=await derive(1,5);
 assert.equal(new Set(Object.values(keys)).size,3);
 assert.deepEqual(await derive(1,5),keys);
 assert.notDeepEqual(await derive(2,5),keys);
 assert.notDeepEqual(await derive(1,6),keys);
 assert.notDeepEqual(await derive(1,5,word(12)),keys);
});
