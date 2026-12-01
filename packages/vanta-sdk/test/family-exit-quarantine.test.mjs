/** Actual delivery/recovery and emergency-exit preparation with synthetic
 * canonical events, disposable keys and a stub native engine. No RPC traffic,
 * real custody proofs, wallet prompts, or transaction broadcasts. */
import {test,mock} from 'node:test';
import assert from 'node:assert/strict';
import {Interface,keccak256} from 'ethers';
import {x25519} from '@noble/curves/ed25519';
import {createFamilyNoteDelivery,familyNoteTokenHash} from '../fresh/family-note-delivery.mjs';
import {recoverFamilyCanonicalNotes} from '../fresh/family-note-recovery.mjs';
import {familyExitAbi} from '../fresh/family-exit-wire.mjs';
import * as network from '../fresh/family-network.mjs';
import * as funding from '../fresh/family-enhanced-funding-runtime.mjs';

const word=n=>'0x'+BigInt(n).toString(16).padStart(64,'0');
const addr=n=>'0x'+BigInt(n).toString(16).padStart(40,'0');
const domain={schema:'vanta-family-note-domain-v1',safeForFunds:false,chainId:6281971,
 familyTag:'0x0d7e28190dad8c216f3b244bf15b182aebe3698b85e928461c3b148b4439c445',
 genesisHash:word(100),generationId:word(2),setupId:word(3),pool:addr(101),asset:addr(0),
 poolCodehash:keccak256('0x6000'),nativeGlueSha256:'11'.repeat(32),nativeWasmSha256:'22'.repeat(32)};
const flags={chain_id:domain.chainId,family_tag:domain.familyTag,research_only:true,safe_for_funds:false};
const note=(amountAtomic,commitment=word(5))=>({...flags,schema:'vanta-family-note-opening-v1',npk:word(11),commitment,random:word(13),
 token_hash:familyNoteTokenHash(domain),amount_units:amountAtomic,nonspendable:false});
const engine={glueSha256:domain.nativeGlueSha256,wasmSha256:domain.nativeWasmSha256,
 createVantaFamilyOwnedNote:r=>JSON.stringify(note(r.amount_units)),createVantaFamilyRecipientNote:r=>JSON.stringify(note(r.amount_units)),
 verifyVantaFamilyRecipientNote:r=>JSON.stringify({...flags,schema:'vanta-family-recipient-note-verified-v1',master_public_key:r.recipient_master_public_key,commitment:r.commitment,nonspendable:false}),
 verifyVantaFamilyOwnedNote:r=>JSON.stringify({...flags,schema:'vanta-family-owned-note-verified-v1',master_public_key:word(14),commitment:r.commitment,nonspendable:false,nullifier:word(7)})};
const resources={chainId:domain.chainId,familyTag:domain.familyTag,genesisHash:domain.genesisHash,generationId:domain.generationId,
 deployment:{setupId:domain.setupId,pool:domain.pool,asset:domain.asset,poolCodehash:domain.poolCodehash,assetSymbol:'DOGE',assetDecimals:18,deploymentBlock:0},
 profiles:{normal8:{runtime:{glue:{sha256:domain.nativeGlueSha256},wasm:{sha256:domain.nativeWasmSha256}}}}};
const release={pins:{networkId:'eip155:6281971',generationId:domain.generationId},lock:{contracts:[]}};
mock.module('../fresh/family-network.mjs',{namedExports:{...network,getCompiledFamilyEvmRelease:()=>release,verifyCompiledFamilyRecoveryRuntime:async()=>{}}});
mock.module('../fresh/family-enhanced-funding-runtime.mjs',{namedExports:{...funding,createVantaEnhancedFundingRuntime:async()=>({resources,noteEngine:async()=>engine,dispose(){}})}});
const {createVantaFamilyExitHost}=await import('../fresh/family-exit-host.mjs');
const abi=new Interface(['function releaseSetupId() view returns(bytes32)','function releaseGenerationId() view returns(bytes32)','function releaseFamilyTag() view returns(bytes32)','function releaseChainId() view returns(uint256)','function releaseGenesisHash() view returns(bytes32)','function asset() view returns(address)','function activeGeneration() view returns(uint64,uint64,uint256)','function sourceSnapshot(uint64) view returns(uint64,uint256,uint256,uint256,bool)','event CanonicalKzgRow(uint64 indexed epoch,uint64 indexed row,uint256 indexed commitment)','event CanonicalEncryptedNote(uint64 indexed epoch,uint64 indexed row,uint256 indexed commitment,bytes32 envelopeHash,bytes encryptedEnvelope)']);
function makeWallet(){
 const viewingPrivateKey=crypto.getRandomValues(new Uint8Array(32)),viewingPublicKey=x25519.getPublicKey(viewingPrivateKey);
 return {privateWalletKeys:async()=>({viewingPrivateKey,viewingPublicKey,masterPublicKey:14n,spendingPublicKey:[17n,18n],spendSecretScalar:19n,nullifyingKey:20n})};
}
async function fixture(mode){
 const wallet=makeWallet(),delivery=createFamilyNoteDelivery({domain,engine}),recipient=await delivery.walletRecipient(wallet);
 const valid=await delivery.createOwnedNote({wallet,amountAtomic:'7'});
 const other=mode==='miss'?await delivery.walletRecipient(makeWallet()):recipient;
 const second=mode==='malformed'?'0x01'+'00'.repeat(63):await delivery.encrypt({recipient:other,note:note('9',word(6))});
 const envelopes=[await delivery.encrypt({recipient,note:valid}),second],logs=[];
 for(let i=0;i<2;i++){
  const row=32+i,commitment=BigInt(5+i),envelope=envelopes[i];
  for(const [name,args] of [['CanonicalKzgRow',[0,row,commitment]],['CanonicalEncryptedNote',[0,row,commitment,keccak256(envelope),envelope]]]){
   logs.push({...abi.encodeEventLog(abi.getEvent(name),args),address:domain.pool,blockNumber:4,blockHash:word(104),transactionHash:word(55+i),index:logs.length});
  }
 }
 const values={releaseSetupId:[domain.setupId],releaseGenerationId:[domain.generationId],releaseFamilyTag:[domain.familyTag],releaseChainId:[domain.chainId],releaseGenesisHash:[domain.genesisHash],asset:[domain.asset],activeGeneration:[0,34,19],sourceSnapshot:[34,12,13,19,false]};
 let feeReads=0,writes=0,submissions=0,approvals=0;
 const make=()=>({getNetwork:async()=>({chainId:6281971n}),getCode:async()=>'0x6000',getBlock:async n=>{
  const h=n==='latest'?11:n;return {number:h,hash:word(h+100),parentHash:word(h+99),timestamp:1000+h};
 },call:async tx=>{
  const name=tx.data.slice(0,10)===familyExitAbi.getFunction('exitProtocolFeeBps').selector?'exitProtocolFeeBps':abi.parseTransaction(tx)?.name;
  if(name==='exitProtocolFeeBps'){feeReads++;throw Error('FIXTURE_EXIT_FEE_BOUNDARY');}
  return abi.encodeFunctionResult(name,values[name]);
 },getLogs:async filter=>structuredClone(logs.filter(log=>log.blockNumber>=filter.fromBlock&&log.blockNumber<=filter.toBlock))});
 const provider=make(),verificationProvider=make();
 const store={scope:'vanta-host-v1/wallet/eip155:6281971/'+domain.generationId,read:async()=>[],transact:async()=>{writes++;throw Error('No journal write expected before fee check');}};
 const exit=await createVantaFamilyExitHost({walletController:{requireWallet:()=>wallet},store,provider,verificationProvider,
  approveExit:async()=>{approvals++;throw Error('No approval permitted');},submitTransaction:async()=>{submissions++;throw Error('No transaction permitted');}});
 return {exit,provider,verificationProvider,delivery,wallet,counts:()=>({feeReads,writes,submissions,approvals})};
}
for(const mode of ['miss','malformed'])test('actual emergency exit reaches fee checks with a valid note and '+mode+' delivery',async()=>{
 const f=await fixture(mode);
 try{
  const inv=await recoverFamilyCanonicalNotes({provider:f.provider,verificationProvider:f.verificationProvider,delivery:f.delivery,wallet:f.wallet,deploymentBlock:0});
  assert.equal(inv.complete,true);assert.equal(inv.deliveryComplete,mode==='miss');
  assert.equal(inv.verifiedSpendableAtomic,'7');assert.equal(inv.notes.length,1);assert.equal(inv.publicRows,2);
  assert.equal(inv.quarantined.length,mode==='malformed'?1:0);
  const summary=await f.exit.recoverNotes();
  assert.equal(summary.balanceAtomic,'7');assert.equal(summary.sources[0].count,1);
  await assert.rejects(f.exit.prepare({recipient:addr(200)}),/FIXTURE_EXIT_FEE_BOUNDARY/);
  assert.ok(f.counts().feeReads>0);assert.deepEqual({...f.counts(),feeReads:0},{feeReads:0,writes:0,submissions:0,approvals:0});
 }finally{f.exit.dispose();}
});
test('duplicate spending authority and contradictory canonical history still block emergency preparation',async()=>{
 for(const mode of ['duplicate','disagreement']){
  const f=await fixture(mode==='duplicate'?'duplicate':'malformed');
  try{
   if(mode==='disagreement')f.verificationProvider.getLogs=async()=>[];
   await assert.rejects(f.exit.prepare({recipient:addr(200)}));
   assert.deepEqual(f.counts(),{feeReads:0,writes:0,submissions:0,approvals:0});
  }finally{f.exit.dispose();}
 }
});
