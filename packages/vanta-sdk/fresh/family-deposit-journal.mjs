/** Encrypted host-store barrier. A signed/uncertain deposit is never retried
 * automatically, including a crash or lost wallet response after submission. */
import {keccak256} from 'ethers';
const terminal=new Set(["finalized","expired-unused","failed"]);
const allowed=new Set(["prepared","broadcast-uncertain",...terminal]);
const MAX_ACTIVE=256;
// Old wallets used the same failure labels before and after provider dispatch.
// Only the current bridge can positively record a refusal before dispatch.
export function preDispatchRejection(row){
 return row.phase==='failed'&&row.failure==='submission-rejected'&&row.rejectedBeforeDispatch===true&&
  !row.transactionHash&&!row.everFinalized;
}
export function depositReviewPhase(row){
 if(row.phase==='failed'&&['insufficient-funds','user-rejected','submission-rejected'].includes(row.failure)&&
    !preDispatchRejection(row)&&!row.receiptAnchor)return 'broadcast-uncertain';
 return row.phase;
}
// Retain terminal review/history, nonce and ID tombstones, and session debit
// accounting. Discard only material no longer needed for reconciliation.
function compact(row){
 if(!terminal.has(row.phase)||!row.transaction||typeof row.plan?.quote?.partnerFeeCap!=="string"||typeof row.plan?.ownedNote?.amount_units!=="string")return row;
 const {transaction,plan,session,...rest}=row;
 // Keep public receipt commitments, not private note openings or proof calldata.
 const evidence=Array.isArray(plan.outputs)&&plan.outputs.length>=3&&
  Array.isArray(plan.encryptedOutputs)&&plan.encryptedOutputs.length>=3&&
  Number.isSafeInteger(Number(plan.rowStart))&&Number.isSafeInteger(Number(plan.quote.epoch))&&
  String(plan.quote.nonce).toLowerCase()===row.quoteNonce?{
   epoch:Number(plan.quote.epoch),rowStart:Number(plan.rowStart),quoteNonce:row.quoteNonce,
   outputs:plan.outputs.slice(0,3).map(String),
   envelopeHashes:plan.encryptedOutputs.slice(0,3).map(value=>keccak256(value))
  }:undefined;
 if(!evidence&&!preDispatchRejection(row))return row;
 return {...rest,...(evidence?{receiptEvidence:evidence}:{}),session:{subjectId:session.subjectId,sessionId:session.sessionId},
  plan:{quote:{partnerFeeCap:plan.quote.partnerFeeCap},ownedNote:{amount_units:plan.ownedNote.amount_units}}};
}
const id=v=>{if(typeof v!=="string"||!/^0x[0-9a-f]{64}$/u.test(v))throw Error("Invalid deposit journal identifier.");return v;};
export function createFamilyDepositJournal({store,networkId,generationId,pool}){
 if(typeof store?.read!=="function"||typeof store?.transact!=="function"||
   !store.scope?.startsWith("vanta-host-v1/")||!store.scope.endsWith("/"+networkId+"/"+generationId))
  throw Error("Current encrypted scoped deposit store required.");
 const namespace="family-kzg-deposits-v1/"+pool;
 const check=rows=>{if(!Array.isArray(rows)||new Set(rows.map(r=>r.preparedId)).size!==rows.length)throw Error("Invalid deposit journal.");
  for(const r of rows){id(r.preparedId);id(r.quoteNonce);if(r.schema!=="vanta-family-kzg-deposit-v1"||
   r.networkId!==networkId||r.generationId!==generationId||r.pool!==pool||!allowed.has(r.phase))throw Error("Deposit journal scope mismatch.");}return rows;};
 const mutate=work=>store.transact(namespace,rows=>{
  const change=work(check(rows));return {...change,next:change.next.map(compact)};
 });
 const read=async preparedId=>{const r=check(await store.read(namespace)).find(r=>r.preparedId===id(preparedId));
  if(!r)throw Error("Deposit preparation is absent.");return r;};
 return Object.freeze({
  read,
  list:async()=>check(await store.read(namespace)),
  async reserve(record){id(record.preparedId);id(record.quoteNonce);
   await mutate(rows=>{if(rows.some(r=>r.preparedId===record.preparedId||r.quoteNonce===record.quoteNonce))throw Error("Deposit quote already reserved.");
     if(rows.filter(r=>!terminal.has(depositReviewPhase(r))&&!r.everFinalized).length>=MAX_ACTIVE)throw Error("Pending deposit journal is full. Reconcile existing deposits before preparing another.");
    const next=[...rows,{...record,schema:"vanta-family-kzg-deposit-v1",networkId,generationId,pool,phase:"prepared",transactionHash:null}];check(next);
    return {next,result:undefined};});
   const got=await read(record.preparedId);if(JSON.stringify(got.plan)!==JSON.stringify(record.plan))throw Error("Deposit reservation readback differs.");return got;},
  async arm(preparedId,session,verifyCheckpoint){
   const released=new Set(),scope=row=>row.session.subjectId===session.subjectId&&row.session.sessionId===session.sessionId;
   const needsEvidence=row=>['expired-unused','failed'].includes(row.phase)&&!preDispatchRejection(row);
   const key=row=>JSON.stringify([row.preparedId,row.phase,row.receiptAnchor?.number,row.receiptAnchor?.hash]);
   if(verifyCheckpoint){
    for(const row of check(await store.read(namespace))){
     if(scope(row)&&needsEvidence(row)&&row.receiptAnchor&&await verifyCheckpoint(row.receiptAnchor))released.add(key(row));
    }
   }
   return mutate(rows=>{
   const r=rows.find(row=>row.preparedId===id(preparedId));
   if(!r||r.phase!=="prepared"||r.session.subjectId!==session.subjectId||r.session.sessionId!==session.sessionId||
      r.deadline<=Math.floor(Date.now()/1000))throw Error("Deposit is not eligible for one submission.");
   const spent=rows.filter(row=>row.session.subjectId===session.subjectId&&row.session.sessionId===session.sessionId&&
    (["broadcast-uncertain","finalized"].includes(row.phase)||row.everFinalized===true||needsEvidence(row)&&!released.has(key(row)))).reduce((n,row)=>n+BigInt(row.amountAtomic),0n);
   if(spent+BigInt(r.amountAtomic)>BigInt(session.maximumSessionDebitAtomic))throw Error("Deposit session budget exceeded.");
   const next=rows.map(row=>row===r?{...r,phase:"broadcast-uncertain"}:row);return {next,result:undefined};});},
  recordPreDispatchRejection(preparedId){
   return mutate(rows=>{
    const row=rows.find(item=>item.preparedId===id(preparedId));
    if(row?.phase!=='broadcast-uncertain'||row.transactionHash||row.everFinalized)return {next:rows,result:undefined};
    return {next:rows.map(item=>item===row?{...item,phase:'failed',failure:'submission-rejected',rejectedBeforeDispatch:true}:item),result:undefined};
   });
  },
  // Canonical reconciliation can revise history but must never rearm an intent.
  async markReconciled(expected,phase,transactionHash,receiptAnchor){
   if(!['finalized','expired-unused','failed','broadcast-uncertain'].includes(phase))throw Error('Invalid reconciled deposit phase.');
   if(transactionHash!==undefined)id(transactionHash);
   if(receiptAnchor!==undefined&&(!Number.isSafeInteger(receiptAnchor.number)||receiptAnchor.number<0||!/^0x[0-9a-f]{64}$/u.test(receiptAnchor.hash)))throw Error('Invalid receipt anchor.');
   return mutate(rows=>{
    const row=rows.find(item=>item.preparedId===id(expected.preparedId));
    if(!row||row.phase!==expected.phase||row.transactionHash!==expected.transactionHash||
       row.receiptAnchor?.hash!==expected.receiptAnchor?.hash||row.receiptAnchor?.number!==expected.receiptAnchor?.number)throw Error('Deposit status changed; reconcile again.');
    const {receiptAnchor:previousAnchor,failure:previousFailure,...rest}=row;
    const next={...rest,phase,...(transactionHash?{transactionHash}:{}),
     ...(receiptAnchor?{receiptAnchor}:{}),
     ...(row.everFinalized||row.phase==='finalized'||phase==='finalized'?{everFinalized:true}:{})};
    return {next:rows.map(item=>item===row?next:item),result:undefined};
   });
  },
  async mark(preparedId,phase,transactionHash){if(!["finalized","expired-unused","failed","broadcast-uncertain"].includes(phase))throw Error("Invalid deposit result phase.");
   if(transactionHash!==undefined)id(transactionHash);
   return mutate(rows=>{const r=rows.find(row=>row.preparedId===id(preparedId));if(!r||terminal.has(r.phase)&&(phase!==r.phase||transactionHash!==undefined&&transactionHash!==r.transactionHash))throw Error("Deposit result would undo finality.");
    return {next:rows.map(row=>row===r?{...r,phase,...(transactionHash?{transactionHash}:{})}:row),result:undefined};});}
 });
}
