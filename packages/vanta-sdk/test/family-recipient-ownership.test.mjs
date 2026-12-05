import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {hexlify,keccak256,toBeHex} from 'ethers';
import {createVantaFreshPrivateWallet,restoreVantaFreshPrivateWallet} from '../fresh/wallet-runtime.mjs';
import {encodeVantaFamilyReceivingAddress as encode,decodeVantaFamilyReceivingAddress as decode,requireFamilyRecipientForPool} from '../fresh/family-normal-address.mjs';
import {createFamilySpendFence} from '../fresh/family-spend-fence.mjs';
import {createFamilyDepositJournal} from '../fresh/family-deposit-journal.mjs';
import {depositPoolAbi,depositTransactionDigest} from '../fresh/family-deposit-wire.mjs';
import {VANTA_POLICY_REGISTRY_ABI as policy} from '../fresh/partner-policy-kzg.mjs';
import * as f from './family-normal-host-fixture.mjs';

for(const [file,names] of Object.entries({
 'family-network':['getCompiledFamilyEvmRelease','verifyCompiledFamilyOperationRuntime','isFamilyWithdrawalOnlyContext'],
 'family-proof-runtime':['createVantaFamilyProofRuntime'],
 'family-enhanced-funding-runtime':['createVantaEnhancedFundingRuntime'],
 'family-partner-registry':['createVantaFamilyPartnerRegistry'],
 'family-note-delivery':['createFamilyNoteDelivery'],
 'family-note-recovery':['recoverFamilyCanonicalNotes'],
 'family-operation-review':['prepareFamilyOperationFeeReview']
})){
 const path='../fresh/'+file+'.mjs';
 mock.module(path,{namedExports:{...await import(path),...Object.fromEntries(names.map(name=>[name,f[name]]))}});
}
const fundingResources='../fresh/family-funding-resources.mjs';
mock.module(fundingResources,{namedExports:{...await import(fundingResources),selectVantaFamilyFundingResources:()=>f.state.resources}});
const proofResources='../fresh/family-proof-resources.mjs';
mock.module(proofResources,{namedExports:{...await import(proofResources),getCompiledVantaFamilyProofResources:f.getCompiledVantaFamilyProofResources}});
const {createVantaFamilyPrivateSendHost}=await import('../fresh/family-normal-host.mjs');
const {createVantaFamilyDepositHost}=await import('../fresh/family-deposit-host.mjs');

async function otherWalletRecipient(){
 const {wallet,recoveryPhrase}=await createVantaFreshPrivateWallet();
 const restored=await restoreVantaFreshPrivateWallet(recoveryPhrase);
 try{
  const original=await wallet.publicReceivingIdentity(),keys=await restored.publicReceivingIdentity();
  assert.equal(original.masterPublicKey,keys.masterPublicKey);
  assert.deepEqual(original.viewingPublicKey,keys.viewingPublicKey);
  return {...f.row().review.recipient,masterPublicKey:toBeHex(keys.masterPublicKey,32),viewingPublicKey:hexlify(keys.viewingPublicKey)};
 }finally{wallet.dispose();restored.dispose();}
}

test('external receiving addresses round-trip and must match the selected release and pool',async()=>{
 f.setup();
 const recipient=await otherWalletRecipient(),resources=f.state.resources;
 assert.deepEqual(requireFamilyRecipientForPool(decode(encode(recipient)),resources),recipient);
 for(const key of ['chainId','familyTag','genesisHash','generationId','setupId','pool','asset']){
  const different=key==='chainId'?1:['pool','asset'].includes(key)?f.A(55):f.W(55);
  assert.throws(()=>requireFamilyRecipientForPool({...recipient,[key]:different},resources),/different/);
 }
 assert.throws(()=>requireFamilyRecipientForPool({...recipient,viewingPublicKey:'0x1234'},resources),/Invalid/);
});

test('private transfer reviews and submits the saved payment to another wallet',async()=>{
 const {options,store,namespace}=f.setup(),s=f.state,item=f.row(),recipient=await otherWalletRecipient();
 s.gasReserve='1';
 s.inventory={complete:true,publicCommitments:[],epochs:[{epoch:0}],notes:[{epoch:0,row:32,status:'spendable',nullifier:f.W(101),opening:{amount_units:'10000'}}]};
 let approvals=0;
 options.approvePrivateSend=async review=>{assert.deepEqual(review.recipient,recipient);approvals++;return true;};
 const host=await createVantaFamilyPrivateSendHost(options);
 try{
  assert.notEqual((await host.receivingAddress()).masterPublicKey,recipient.masterPublicKey);
  const quote=await host.quote({recipient,amountAtomic:'100',partnerHandle:'demo.stealth'});
  assert.deepEqual(quote.recipient,recipient);
  item.review.recipient=recipient;
  await store.transact(namespace,()=>({next:[item],result:undefined}));
  await createFamilySpendFence({store,pool:item.pool}).reserve({id:item.id,nullifiers:item.nullifiers});
  await host.execute({preparedId:item.id});
  assert.equal(approvals,1);assert.equal(s.submissions,1);assert.equal(s.submitted.data,item.calldata);
 }finally{host.dispose();}
});

test('reorged private send reopens for observation only and restores its input barrier',async()=>{
 const {options,store,namespace}=f.setup(),item=f.row(),s=f.state;
 item.phase='submitting';item.transactionHash=s.hash;
 await store.transact(namespace,()=>({next:[item],result:undefined}));
 const host=await createVantaFamilyPrivateSendHost(options),fences=createFamilySpendFence({store,pool:item.pool});
 try{
  f.recordSuccess(item);
  assert.equal((await host.reconcile({preparedId:item.id})).phase,'finalized');
  assert.equal((await store.read(namespace))[0].packetHash,item.calldataHash);
  s.blockHash=f.W(555);s.receipts.clear();s.transactions.clear();s.logs=[];s.used=false;s.spent=false;
  assert.equal((await host.list())[0].phase,'submitting');
  assert.equal((await fences.reservations())[0].armed,true);assert.equal(s.submissions,0);
  f.recordSuccess(item);
  assert.equal((await host.reconcile({preparedId:item.id})).phase,'finalized');
  assert.equal((await fences.reservations()).length,0);
 }finally{host.dispose();}
});

test('a different operation cannot dispatch using a still-live reorged exit reservation',async()=>{
 const {options,store,namespace}=f.setup(),item=f.row(),s=f.state;
 const prior={...item,id:'exit_'+f.W(42).slice(2),phase:'finalized',receiptAnchor:{number:10,hash:f.W(42)}};
 await store.transact('family-recovery-exits-v1/'+item.pool,()=>({next:[prior],result:null}));
 await store.transact(namespace,()=>({next:[item],result:null}));
 const fences=createFamilySpendFence({store,pool:item.pool});await fences.reserve(item);
 const host=await createVantaFamilyPrivateSendHost(options);
 try{
  await assert.rejects(host.execute({preparedId:item.id}),/reconciliation/);
  assert.equal(s.submissions,0);assert.deepEqual((await fences.reservations()).map(r=>[r.id,r.armed]),[[prior.id,true]]);
 }finally{host.dispose();}
});
test('a confirmed non-submission can resume the original external payment only in its reviewed pool',async()=>{
 for(const samePool of [true,false]){
  const {options,store,namespace}=f.setup(),item=f.row(),recipient=await otherWalletRecipient();
  item.phase='submitting';
  item.review.recipient=samePool?recipient:{...recipient,pool:f.A(95)};
  await store.transact(namespace,()=>({next:[item],result:undefined}));
  const calls=[];
  options.fetcher=async(url,request)=>{
   const action=new URL(url).pathname.split('/').at(-1);
   assert.deepEqual(JSON.parse(request.body),{prequoteToken:item.prequoteToken,calldata:item.calldata});
   calls.push(action);
   if(action==='status')return Response.json({state:'not-submitted',transactionHash:null});
   assert.equal(action,'submit');return Response.json({transactionHash:f.state.hash});
  };
  const host=await createVantaFamilyPrivateSendHost(options);
  try{
   await host.reconcile({preparedId:item.id});
   assert.deepEqual(calls,samePool?['status','submit']:['status']);
  }finally{host.dispose();}
 }
});

test('a public wallet reviews and submits a payment link without a private wallet',async()=>{
 const {options,store}=f.setup(),s=f.state,d=s.resources.deployment,registry=f.A(92),code='0x6000';
 const recipient=await otherWalletRecipient(),encoded=encode(recipient),payer=options.walletAddress;
 s.release.lock.contracts=[{name:'partner-registry',address:registry,codehash:keccak256(code)},{name:'pool',address:d.pool,codehash:keccak256(code)}];
 const transaction={chainId:s.resources.chainId,from:payer,to:d.pool,data:'0x1234',value:'0x64'};
 const provider={getBlock:options.provider.getBlock,getCode:async()=>code,async call(tx){
  if(tx.data===transaction.data)return '0x';
  if(tx.to===registry){
   const name=policy.parseTransaction(tx).name;
   const results={activePoolForAsset:[d.pool],operationPartnerId:[f.W(99)],partnerSlot:[true,1],partnerAt:[[f.W(99),1,2,0,0,100,3,true,1]]};
   return policy.encodeFunctionResult(name,results[name]);
  }
  const name=depositPoolAbi.parseTransaction(tx).name;
  return depositPoolAbi.encodeFunctionResult(name,name==='currentSource'?[0,32,1,2,30]:[false]);
 }};
 const session={permissions:['deposit'],subjectId:'payer',sessionId:'payment',maximumDebitAtomic:'100',maximumSessionDebitAtomic:'100',expiresAt:Math.floor(Date.now()/1000)+600};
 let approvals=0,submits=0;
 const host=await createVantaFamilyDepositHost({store,provider,verificationProvider:{...provider},walletAddress:payer,paymentRecipient:recipient,
  artifactBaseUrl:'https://example.invalid/',relayerUrl:'https://example.invalid',getSession:()=>session,
  approveDeposit:async review=>{assert.equal(review.recipient,encoded);approvals++;return true;},
  submitTransaction:async tx=>{assert.equal(tx.transactionDigest,depositTransactionDigest(transaction));submits++;return {transactionHash:f.W(9)};}});
 try{
  const quote=await host.quoteDeposit({amountAtomic:'100',partnerHandle:'demo.stealth'});
  assert.equal(quote.recipient,encoded);assert.equal(quote.netAmountAtomic,'100');
  const journal=createFamilyDepositJournal({store,networkId:s.release.pins.networkId,generationId:s.resources.generationId,pool:d.pool});
  const record={preparedId:f.W(41),quoteNonce:f.W(42),session,paymentRecipient:encoded,amountAtomic:'100',deadline:session.expiresAt,
   transaction,transactionDigest:depositTransactionDigest(transaction),plan:{quote:{epoch:0,checkpoint:'30',nonce:f.W(42),partnerFeeCap:'0'},rowStart:32,ownedNote:{amount_units:'100'}}};
  const wrong=await journal.reserve({...record,preparedId:f.W(43),quoteNonce:f.W(44),paymentRecipient:encode(f.row().review.recipient)});
  await assert.rejects(host.executeDeposit({preparedId:wrong.preparedId}));
  assert.equal(approvals,0);assert.equal(submits,0);
  await journal.reserve(record);
  const sent=await host.executeDeposit({preparedId:record.preparedId});
  assert.equal(approvals,1);assert.equal(submits,1);assert.equal(sent.transactionHash,f.W(9));
 }finally{host.dispose();}
});

test('a durably rejected packet stops retries and keeps inputs armed until verified expiry',async()=>{
 const {options,store,namespace}=f.setup(),item=f.row(),chain=f.state;
 const original=options.fetcher;let submits=0,statusReads=0;
 options.fetcher=async(url,input)=>{
  const op=new URL(url).pathname.split('/').pop();
  if(op==='submit'){submits++;return Response.json({state:'quote-stale',transactionHash:null,transactionDigest:item.calldataHash});}
  if(op==='status'){statusReads++;return Response.json({state:'not-submitted',transactionHash:null});}
  return original(url,input);
 };
 await store.transact(namespace,()=>({next:[item],result:null}));
 const fences=createFamilySpendFence({store,pool:item.pool});await fences.reserve(item);
 const host=await createVantaFamilyPrivateSendHost(options);
 try{
  await assert.rejects(host.execute({preparedId:item.id}),/Review a fresh quote/);
  assert.equal((await host.reconcile({preparedId:item.id})).quoteStale,true);
  assert.equal((await fences.reservations())[0].armed,true);
  chain.time=item.q.deadline+100;
  assert.equal((await host.reconcile({preparedId:item.id})).phase,'expired-unused');
  assert.equal((await fences.reservations()).length,0);
  assert.equal(submits,1);assert.equal(statusReads,0);
 }finally{host.dispose();}
});

test('an ambiguous resubmission is attempted once and a status outage still permits canonical recovery',async()=>{
 const {options,namespace,store}=f.setup(),item={...f.row(),phase:'submitting'},chain=f.state;
 let submits=0,offline=false;
 options.fetcher=async url=>{
  if(new URL(url).pathname.endsWith('/submit')){submits++;throw Error('Lost response');}
  if(offline)throw Error('Status unavailable');
  return Response.json({state:'not-submitted',transactionHash:null});
 };
 await store.transact(namespace,()=>({next:[item],result:null}));
 const host=await createVantaFamilyPrivateSendHost(options);
 try{
  await host.reconcile({preparedId:item.id});await host.reconcile({preparedId:item.id});
  assert.equal(submits,1);
  offline=true;chain.time=item.q.deadline+100;
  assert.equal((await host.reconcile({preparedId:item.id})).phase,'expired-unused');
 }finally{host.dispose();}
});

test('a stale response for different calldata cannot close an uncertain payment',async()=>{
 const {options,store,namespace}=f.setup(),item={...f.row(),phase:'submitting'};
 options.fetcher=async()=>Response.json({state:'quote-stale',transactionHash:null,transactionDigest:f.W(99)});
 await store.transact(namespace,()=>({next:[item],result:null}));
 const host=await createVantaFamilyPrivateSendHost(options);
 try{
  await assert.rejects(host.reconcile({preparedId:item.id}),/differs from the submitted packet/);
  const [saved]=await store.read(namespace);
  assert.equal(saved.recoveryOnly,undefined);assert.equal(saved.quoteStale,undefined);
 }finally{host.dispose();}
});
