/** A bounded, single-use cache of bootstrapped PUBLIC workers.
 * Workers are never returned after a proof, even after success. This avoids
 * relying on WASM allocator zeroization for reuse of private proof state. */
export function createFamilyProofWarmPool(){
 const CAPACITY=4,BOOT_TIMEOUT_MS=20000;
 let idle=[],leased=0,revision=0,task=null;
 const stopWarm=()=>{revision++;task=null;};
 const clear=()=>{stopWarm();for(const item of idle)item.worker.terminate();idle=[];};
 const prune=()=>{idle=idle.filter(item=>{if(item.worker.isUsable())return true;item.worker.terminate();return false;});};
 const ready=async worker=>{
  let timer;
  try{await Promise.race([worker.whenReady(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Public proof worker warmup timed out')),BOOT_TIMEOUT_MS);})]);}
  finally{clearTimeout(timer);}
 };
 return Object.freeze({clear,factory(key,create){
  if(typeof key!=='string'||!key||typeof create!=='function')throw Error('Invalid proof warmup factory');
  const take=()=>{
   stopWarm();prune();
   if(idle.some(item=>item.key!==key))clear();
   // Actual proving owns its four distinct workers. Warmup never runs while a
   // lease exists. A mismatched pin cannot acquire a cached worker.
   const worker=idle.shift()?.worker??create();leased++;
   let closed=false;
   return Object.freeze({
    postMessage:(...args)=>worker.postMessage(...args),
    addEventListener:(...args)=>worker.addEventListener(...args),
    removeEventListener:(...args)=>worker.removeEventListener(...args),
    terminate(){if(closed)return;closed=true;try{worker.terminate();}finally{leased--;}}
   });
  };
  take.warm=signal=>{
   if(signal?.aborted||leased)return Promise.resolve(false);
   prune();
   if(task?.key===key)return task.pending;
   if(task||idle.some(item=>item.key!==key))clear();
   const selected={key,revision,pending:null};
   const abort=()=>{if(task===selected)clear();};
   signal?.addEventListener('abort',abort,{once:true});
   // Sequential bootstrap avoids four simultaneous WASM allocation spikes.
   selected.pending=(async()=>{
    while(selected.revision===revision&&!signal?.aborted&&!leased&&idle.length<CAPACITY){
     const worker=create(),item={key,worker};idle.push(item);
     try{await ready(worker);}
     catch(error){
      const index=idle.indexOf(item);
      if(index>=0){idle.splice(index,1);worker.terminate();}
      if(selected.revision!==revision||signal?.aborted)return false;
      throw error;
     }
    }
    return selected.revision===revision&&!signal?.aborted&&!leased&&idle.length===CAPACITY;
   })().finally(()=>{signal?.removeEventListener('abort',abort);if(task===selected)task=null;});
   task=selected;
   return selected.pending;
  };
  return Object.freeze(take);
 }});
}
