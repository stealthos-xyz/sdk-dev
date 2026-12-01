// Older rows without a receipt checkpoint are verified through their original reconciliation path.
export async function journalAnchorCurrent(saved,head,provider,verificationProvider){
 if(!Number.isSafeInteger(saved?.number)||saved.number<0||saved.number>head.number||!/^0x[0-9a-f]{64}$/u.test(saved.hash??''))return false;
 const blocks=await Promise.all([provider,verificationProvider].map(p=>p.getBlock(saved.number)));
 return blocks.every(block=>block?.number===saved.number&&block.hash===saved.hash);
}

// A different host (including an emergency exit) may be the first operation
// after a reorg. Check prior live authorizations that spent the selected notes.
export async function checkPriorSpendEvidence({store,pool,generationId,nullifiers,head,provider,verificationProvider,fences}){
 const prefixes=['family-private-sends-v1','family-public-withdrawals-v1','family-routed-v1/4','family-routed-v1/5','family-recovery-exits-v1'];
 const histories=await Promise.all(prefixes.map(prefix=>store.read(prefix+'/'+pool)));
 for(const rows of histories)for(const row of rows){
  if(row.pool!==pool||row.generationId!==generationId||!row.q||row.q.deadline<head.timestamp||
    !(['expired-unused','finalized','failed-finalized'].includes(row.phase)||row.phase==='failed'&&row.settled)||
    !(row.calldata||row.packetHash)||!row.nullifiers.some(n=>nullifiers.includes(n)))continue;
  if(await journalAnchorCurrent(row.receiptAnchor,head,provider,verificationProvider))continue;
  await fences.guardRecovery(row.id,row.nullifiers);
  throw Error('A previous payment using these notes needs reconciliation after a chain change.');
 }
}
