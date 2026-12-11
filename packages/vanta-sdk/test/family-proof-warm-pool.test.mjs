import test from 'node:test';
import assert from 'node:assert/strict';
import {createFamilyProofWarmPool} from '../fresh/family-proof-warm-pool.mjs';
function fixture(){
 let created=0,terminated=0;const records=[];
 function create(){
  const id=++created;let closed=false;
  const worker={id,whenReady:()=>Promise.resolve(),isUsable:()=>!closed,
   postMessage(){assert.equal(closed,false);},addEventListener(){},removeEventListener(){},
   terminate(){if(!closed){closed=true;terminated++;}}};records.push(worker);return worker;
 }
 return {create,records,created:()=>created,terminated:()=>terminated};
}
test('four bootstrapped workers are shared across hosts with identical pins, then destroyed, never recycled',async()=>{
 const p=createFamilyProofWarmPool(),f=fixture(),a=p.factory('same-pins',f.create),b=p.factory('same-pins',f.create);
 assert.equal(await a.warm(),true);assert.equal(f.created(),4);
 assert.equal(await b.warm(),true);assert.equal(f.created(),4);
 const leases=Array.from({length:4},()=>b());assert.equal(new Set(leases).size,4);
 assert.equal(f.created(),4);assert.equal(await a.warm(),false);
 leases.forEach(w=>{w.terminate();w.terminate();});
 assert.equal(f.terminated(),4);
 assert.equal(await a.warm(),true);assert.equal(f.created(),8);
 p.clear();assert.equal(f.terminated(),8);
});
test('different signed profile never consumes incompatible warm workers',async()=>{
 const p=createFamilyProofWarmPool(),f=fixture(),a=p.factory('8',f.create),b=p.factory('32',f.create);
 await a.warm();const other=b();assert.equal(f.created(),5);assert.equal(f.terminated(),4);
 other.terminate();p.clear();assert.equal(f.terminated(),5);
});
test('taking a pending warm worker cancels further idle allocations and aborted warm requests do nothing',async()=>{
 const p=createFamilyProofWarmPool(),f=fixture(),c=new AbortController();
 let finish;const pending=new Promise(r=>{finish=r;});
 const a=p.factory('8',()=>{const w=f.create();return {...w,whenReady:()=>pending};});
 const warm=a.warm(c.signal),lease=a();finish();assert.equal(await warm,false);assert.equal(f.created(),1);
 lease.terminate();c.abort();assert.equal(await a.warm(c.signal),false);p.clear();
});
test('failed public bootstrap is discarded, not returned as a ready worker',async()=>{
 const p=createFamilyProofWarmPool(),f=fixture();
 const a=p.factory('8',()=>({...f.create(),whenReady:()=>Promise.reject(Error('fixture'))}));
 await assert.rejects(a.warm(),/fixture/);assert.equal(f.terminated(),1);p.clear();
});

test('aborted in-flight warmup terminates public-only idle workers',async()=>{
 const p=createFamilyProofWarmPool(),f=fixture(),c=new AbortController();
 let finish;const pending=new Promise(r=>{finish=r;});
 const a=p.factory('8',()=>({...f.create(),whenReady:()=>pending}));
 const warm=a.warm(c.signal);c.abort();finish();
 assert.equal(await warm,false);assert.equal(f.terminated(),1);
});
