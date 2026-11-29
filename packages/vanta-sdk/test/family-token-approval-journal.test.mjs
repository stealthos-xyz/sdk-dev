import test from 'node:test';
import assert from 'node:assert/strict';
import {createFamilyTokenApprovalJournal} from '../fresh/family-token-approval-journal.mjs';
const addr=n=>'0x'+n.toString(16).padStart(40,'0'),hash=n=>'0x'+n.toString(16).padStart(64,'0');
const fixture=()=>{
 const records=new Map();let queue=Promise.resolve();
 const store={read:async key=>structuredClone(records.get(key)??[]),transact:(key,fn)=>{
  const result=queue.then(()=>{const change=fn(structuredClone(records.get(key)??[]));records.set(key,structuredClone(change.next));return change.result;});
  queue=result.catch(()=>{});return result;
 }};
 const input={chainId:6281971,genesisHash:hash(1),wallet:addr(2),token:addr(3),spender:addr(4),store};
 return {open:(change={})=>createFamilyTokenApprovalJournal({...input,...change})};
};
test('pending approvals are scoped across quotes, locks, reloads and competing tabs',async()=>{
 const f=fixture(),a=await f.open(),b=await f.open();
 const reservations=await Promise.all([a.reserve('10'),b.reserve('20')]);
 assert.equal(reservations.filter(r=>r.created).length,1);
 const pending=reservations.find(r=>r.created).record;
 assert.deepEqual(await b.read(),pending);
 await a.attach(pending,hash(9));
 const restarted=await f.open(),again=await restarted.reserve('30');
 assert.equal(again.created,false);assert.equal(again.record.amountAtomic,pending.amountAtomic);
 assert.equal(again.record.transactionHash,hash(9));
 await assert.rejects(a.clear(pending),/changed/);
 const differentToken=await f.open({token:addr(5)});assert.equal((await differentToken.reserve('30')).created,true);
 const differentChain=await f.open({chainId:84532});assert.equal((await differentChain.reserve('30')).created,true);
 await restarted.clear(again.record);assert.equal((await restarted.reserve('30')).created,true);
});
test('an uncertain approval without a transaction hash cannot be silently rearmed',async()=>{
 const f=fixture(),a=await f.open(),reservation=await a.reserve('15');
 const b=await f.open();assert.equal((await b.reserve('16')).created,false);
 assert.equal((await b.read()).transactionHash,undefined);
 await assert.rejects(b.attach(reservation.record,'invalid'),/Invalid/);
});
