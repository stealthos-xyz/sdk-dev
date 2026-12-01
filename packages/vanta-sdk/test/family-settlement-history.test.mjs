import test from 'node:test';
import assert from 'node:assert/strict';
import {keccak256} from 'ethers';
import {createSettlementHistory} from '../fresh/family-settlement-history.mjs';
import {verifyNormalFeeRecipients} from '../fresh/family-normal-fee-recipients.mjs';
import {setup,row,state,W} from './family-normal-host-fixture.mjs';

test('each positive fee uses the full registered pair for the requested role and pool',async()=>{
 setup();const base=row().review.recipient,handles=['protocol.stealth','shop.stealth','relayer.stealth'];
 const routes=handles.map((_,i)=>({handleId:W(i+1),masterPublicKey:W(11+i),collectorSalt:W(100+i),receiverSalt:W(100+i),
  recipient:{...base,masterPublicKey:W(11+i),viewingPublicKey:W(40+i)}}));
 const resolve=async handle=>{const i=handles.indexOf(handle);assert.notEqual(i,-1);
  return {handleId:W(i+1),collectorMpk:BigInt(11+i),viewingPublicKey:W(40+i),receiverSalt:BigInt(100+i)};};
 const check=(routes,amounts=[1n,1n,1n])=>verifyNormalFeeRecipients({resources:state.resources,routes,amounts,partnerHandle:handles[1],resolve});
 await check(routes);
 for(let i=0;i<3;i++){
  for(const field of ['pool','viewingPublicKey','masterPublicKey','salt','handleId']){
   const changed=structuredClone(routes);
   if(field==='salt')changed[i][i===1?'receiverSalt':'collectorSalt']=W(999);
   else if(field==='handleId')changed[i].handleId=W(888);
   else changed[i].recipient[field]=field==='pool'?'0x'+'12'.repeat(20):W(999);
   await assert.rejects(check(changed));
  }
 }
 const zero=structuredClone(routes);zero[1]={};await check(zero,[1n,0n,1n]);
});

test('a retired packet survives interruption before index commit and concurrent appends',async()=>{
 const {store}=setup(),ns='packet-history',data='0x1234',hash=keccak256(data),item={id:'one',phase:'active',calldata:data,calldataHash:hash};
 await store.transact(ns,()=>({next:[item],result:null}));
 let interrupt=true;
 const wrapped={read:store.read,transact:async(k,cb)=>{if(k===ns&&interrupt){interrupt=false;throw Error('interrupted');}return store.transact(k,cb);}};
 const history=createSettlementHistory(wrapped,ns,r=>r.phase==='final');
 const finalize=()=>history.update(rows=>({next:rows.map(r=>({...r,phase:'final'})),result:null}));
 await assert.rejects(finalize(),/interrupted/);assert.deepEqual(await history.read(),[item]);
 await finalize();assert.equal((await store.read(ns))[0].calldata,undefined);assert.equal((await history.read())[0].calldata,data);
 await Promise.all(['two','three'].map(id=>history.update(rows=>({next:[...rows,{...item,id}],result:null}))));
 assert.deepEqual((await history.read()).map(r=>r.id).sort(),['one','three','two']);
 await store.transact(ns+'/packet/'+hash,()=>({next:['0x12'],result:null}));await assert.rejects(history.read(),/packet/);
});
