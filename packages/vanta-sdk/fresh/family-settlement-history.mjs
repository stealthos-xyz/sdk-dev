import {keccak256} from 'ethers';

// Keep large retired proof packets outside the CAS index. The immutable packet
// is committed first. A crash can leave an unused packet, never a dangling index.
export function createSettlementHistory(store,namespace,retired){
 const packetKey=hash=>namespace+'/packet/'+hash;
 async function expand(row){
  if(!Object.hasOwn(row,'packetHash'))return row;
  const {packetHash,...summary}=row;
  if(!/^0x[0-9a-f]{64}$/u.test(packetHash)||packetHash!==row.calldataHash||row.calldata!==undefined)
   throw Error('Invalid settlement history packet reference.');
  const [packet]=await store.read(packetKey(packetHash));
  if(typeof packet!=='string'||keccak256(packet)!==packetHash)throw Error('Saved settlement packet is unavailable.');
  return {...summary,calldata:packet};
 }
 async function read(){return Promise.all((await store.read(namespace)).map(expand));}
 async function update(change){
  const conflict=Symbol();
  for(let attempt=0;attempt<8;attempt++){
   const snapshot=await store.read(namespace),original=JSON.stringify(snapshot);
   const packets=new Set(snapshot.filter(row=>row.packetHash).map(row=>row.packetHash));
   const rows=await Promise.all(snapshot.map(expand)),{next,result}=change(rows);
   const index=[];
   for(const row of next){
    if(!row.calldata||!retired(row)){index.push(row);continue;}
    const {calldata,...summary}=row,hash=row.calldataHash;
    if(keccak256(calldata)!==hash)throw Error('Saved settlement packet digest differs.');
    if(!packets.has(hash)){
     await store.transact(packetKey(hash),old=>{
      if(old.length&&(old.length!==1||old[0]!==calldata))throw Error('Conflicting settlement packet.');
      return {next:[calldata],result:null};
     });
     packets.add(hash);
    }
    index.push({...summary,packetHash:hash});
   }
   try{return await store.transact(namespace,current=>{
    if(JSON.stringify(current)!==original)throw conflict;
    return {next:index,result};
   });}catch(error){if(error!==conflict)throw error;}
  }
  throw Error('Concurrent settlement history update. Reconcile again.');
 }
 return {read,update};
}
