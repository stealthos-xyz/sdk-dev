import {Interface,toBeHex} from 'ethers';
import {getConfirmedBlock} from './transaction-confirmations.mjs';
import {readFamilyLogRange} from './family-rpc.mjs';
import {createVantaEnhancedFundingRuntime} from './family-enhanced-funding-runtime.mjs';
import {createVantaFamilyEnhancedComponents} from './family-enhanced-components.mjs';
import {createFamilyNoteDelivery} from './family-note-delivery.mjs';
import {enhancedCoder,enhancedField,enhancedFundingProofType,enhancedHashEnvelopes,enhancedPoolAbi} from './family-enhanced-wire.mjs';
import {scheduledRecoverySecrets,scheduledRecoveryWitnessParts} from './family-scheduled-recovery.mjs';
import {createEnhancedPublicTrees} from './family-enhanced-recovery-trees.mjs';

const treeAbi=new Interface([
 'event EnhancedReservation(uint64 indexed index,uint256 commitment)',
 'event EnhancedClaimNullifier(uint64 indexed index,uint256 nullifier)',
 'event EnhancedRootCheckpoint(uint64 indexed epoch,uint256 reservationRoot,uint256 spentNullifierRoot)',
 'function enhancedClaimRoots() view returns(uint256,uint256,uint64)',
 'function enhancedTreeCounts() view returns(uint64,uint64)',
]);
const word=n=>toBeHex(n,32);
const check=(ok,message)=>{if(!ok)throw Error(message);};
async function treeSnapshot(provider,pool,deploymentBlock,anchor){
 const trees=await createEnhancedPublicTrees(),epoch=Math.floor(anchor.timestamp/60);
 const topics=['EnhancedReservation','EnhancedClaimNullifier','EnhancedRootCheckpoint'].map(n=>treeAbi.getEvent(n).topicHash);
 const logs=await readFamilyLogRange(provider,{address:pool,fromBlock:deploymentBlock,toBlock:anchor.number,topics:[topics]});
 let snapshot;
 for(const log of logs.sort((a,b)=>a.blockNumber-b.blockNumber||a.index-b.index)){
  check(!log.removed&&log.address.toLowerCase()===pool,'Schedule tree history changed.');
  const {name,args}=treeAbi.parseLog(log);
  if(name==='EnhancedReservation')trees.reservations.append(args.commitment,Number(args.index));
  else if(name==='EnhancedClaimNullifier')trees.spentClaims.append(args.nullifier,Number(args.index));
  else if(Number(args.epoch)===epoch){
   check(!snapshot&&trees.reservations.root()===word(args.reservationRoot)&&trees.spentClaims.root()===word(args.spentNullifierRoot),'Schedule checkpoint differs.');
   snapshot=[trees.reservations.count,trees.spentClaims.count];
  }
 }
 const read=async name=>treeAbi.decodeFunctionResult(name,await provider.call({to:pool,data:treeAbi.encodeFunctionData(name),blockTag:anchor.number}));
 const [roots,counts,canonical]=await Promise.all([read('enhancedClaimRoots'),read('enhancedTreeCounts'),provider.getBlock(anchor.number)]);
 const [reserved,spent]=snapshot??[trees.reservations.count,trees.spentClaims.count];
 const reservationRoot=trees.reservations.root(reserved),spentNullifierRoot=trees.spentClaims.root(spent);
 check(canonical?.hash===anchor.hash&&roots[2]===BigInt(epoch)&&word(roots[0])===reservationRoot&&word(roots[1])===spentNullifierRoot&&
  counts[0]===BigInt(trees.reservations.count)&&counts[1]+1n===BigInt(trees.spentClaims.count),'Cannot verify the scheduled payout checkpoint.');
 return {checkpoint:{reservationRoot,spentNullifierRoot,checkpointEpoch:String(epoch),executionEpoch:String(epoch)},
  paths(summary){const predecessors=[...summary.predecessorNullifiers];while(predecessors.length<2)predecessors.push(word(0));
   return {reservationPath:trees.reservations.path(summary.reservationCommitment,reserved),
    predecessorPaths:predecessors.map(n=>trees.spentClaims.path(n,spent))};}};
}

export async function createScheduledRecoveryHost({walletController,provider,verificationProvider,artifactBaseUrl,asset,fetcher,signal,releaseContext}){
 const wallet=walletController.requireWallet();
 const funding=await createVantaEnhancedFundingRuntime({artifactBaseUrl,asset,fetcher,signal,releaseContext});
 let components;
 try {
  const resources=funding.resources,pool=resources.deployment,native=resources.profiles.normal8.runtime;
  const domain={schema:'vanta-family-note-domain-v1',safeForFunds:false,chainId:resources.chainId,familyTag:resources.familyTag,
   genesisHash:resources.genesisHash,generationId:resources.generationId,setupId:pool.setupId,pool:pool.pool,asset:pool.asset,
   poolCodehash:pool.poolCodehash,nativeGlueSha256:native.glue.sha256,nativeWasmSha256:native.wasm.sha256};
  const delivery=createFamilyNoteDelivery({domain,engine:await funding.noteEngine()});
  components=await createVantaFamilyEnhancedComponents({provider,verificationProvider,artifactBaseUrl,fetcher,signal,releaseContext,pool:pool.pool});
  const live=()=>{signal?.throwIfAborted();check(walletController.requireWallet()===wallet,'Unlock the original wallet.');};
  const anchor=async()=>{live();const [network,genesis,block]=await Promise.all([provider.getNetwork(),provider.getBlock(0),getConfirmedBlock(provider)]);
   check(network.chainId===BigInt(domain.chainId)&&genesis?.hash===domain.genesisHash,'Wrong schedule recovery network.');return block;};
  const spentAt=async(n,number)=>enhancedPoolAbi.decodeFunctionResult('nullifierSpent',await provider.call({to:pool.pool,
   data:enhancedPoolAbi.encodeFunctionData('nullifierSpent',[n]),blockTag:number}))[0];

  async function open(log,block){
   const [tx,receipt,at]=await Promise.all([provider.getTransaction(log.transactionHash),provider.getTransactionReceipt(log.transactionHash),provider.getBlock(log.blockNumber)]);
   check(!log.removed&&at?.hash===log.blockHash&&tx?.blockHash===log.blockHash&&
    receipt?.status===1&&receipt.blockHash===log.blockHash&&receipt.logs.some(l=>l.index===log.index&&l.data===log.data&&
     l.address.toLowerCase()===pool.pool&&l.topics.join()===log.topics.join()),'Scheduled authorization receipt changed.');
   // Only the SDK's direct authorizations carry its recoverable envelopes.
   if(tx.to?.toLowerCase()!==pool.pool)return null;
   const parsed=enhancedPoolAbi.parseTransaction({data:tx.data});
   if(parsed?.name!=='authorizeEnhanced')return null;
   const [h,encoded]=parsed.args,[proof]=enhancedCoder.decode([enhancedFundingProofType(Number(h.width))],encoded);
   const commitments=proof.action.outputs,envelopes=proof.encryptedOutputs;
   check(enhancedHashEnvelopes(envelopes)===h.envelopesHash,'Schedule note binding differs.');
   const [opening,change]=await Promise.all([0,4].map(i=>{
    if(envelopes[i].length!==1660||!envelopes[i].startsWith('0x01'))return null;
    return delivery.decrypt({wallet,envelope:envelopes[i],commitment:word(commitments[i])});
   }));
   if(!opening&&!change)return null;
   check(opening&&change,'Incomplete owned schedule outputs.');
   if(!opening.scheduleFragment&&!change.scheduleFragment)return {legacy:true,transactionHash:log.transactionHash};
   check(opening.scheduleFragment&&change.scheduleFragment,'Incomplete encrypted schedule.');
   const {recipient,feePolicyHash,maximumWindowEpochs,minimumDelayEpochs,windowEnd,...privateTerms}=
    scheduledRecoveryWitnessParts([opening.scheduleFragment,change.scheduleFragment]);
   const witness={schema:'vanta-enhanced-authorization-witness-v1',familyTag:domain.familyTag,
    context:{chainId:String(domain.chainId),pool:domain.pool,asset:domain.asset,genesisHash:domain.genesisHash,generationId:domain.generationId,
     recipient,feePolicyHash,feeTermsHash:enhancedField(h.feeTermsHash),nonce:h.nonce,width:String(h.width),
     authorizationEpoch:String(h.authorizationEpoch),maximumWindowEpochs,minimumDelayEpochs,windowEnd},
    ...privateTerms,...await scheduledRecoverySecrets(wallet,domain,h.nonce,commitments[4])};
   const prepared=await components.prepareAuthorization({witness});
   check([h.reservationCommitment,h.authorizationDigest,h.amountHash,h.scopeDigest].every((v,i)=>BigInt(prepared.publicSignals[i])===v)&&
    treeAbi.parseLog(log).args.commitment===h.reservationCommitment,'Restored schedule differs from the on-chain authorization.');
   const capabilities=prepared.claimCapabilities.claims.map(c=>c.capability);
   const summaries=await components.inspectClaims({capabilities});
   const claims=await Promise.all(summaries.map(async(summary,i)=>{
    check(summary.slot===i&&summary.recipient.toLowerCase()===recipient&&summary.amountAtomic===privateTerms.legs[i].amountAtomic&&
     summary.reservationCommitment===word(h.reservationCommitment),'Restored claim terms differ.');
    const spent=await spentAt(summary.nullifier,block.number);
    if(spent){
     const matches=await readFamilyLogRange(provider,{address:pool.pool,fromBlock:log.blockNumber,toBlock:block.number,
      topics:enhancedPoolAbi.encodeFilterTopics('EnhancedClaimSettled',[summary.nullifier,summary.recipient])});
     check(matches.length===1&&!matches[0].removed&&enhancedPoolAbi.parseLog(matches[0]).args.amount===BigInt(summary.amountAtomic)&&
      (await provider.getBlock(matches[0].blockNumber))?.hash===matches[0].blockHash,'Cannot confirm the scheduled payment receipt.');
    }
    return {summary,capability:capabilities[i],spent};
   }));
   return {claims};
  }
  async function recover(transactionHash){
   const block=await anchor(),topic=treeAbi.getEvent('EnhancedReservation').topicHash;
   let logs;
   if(transactionHash){
    const receipt=await provider.getTransactionReceipt(transactionHash);
    check(receipt&&receipt.blockNumber<=block.number,'Scheduled authorization is unconfirmed.');
    logs=receipt.logs.filter(l=>l.address.toLowerCase()===pool.pool&&l.topics[0]===topic);
    check(logs.length===1,'Scheduled authorization receipt is unavailable.');
   }else logs=await readFamilyLogRange(provider,{address:pool.pool,fromBlock:pool.deploymentBlock,toBlock:block.number,topics:[topic]});
   const records=[];
   for(const log of logs){
    try{const record=await open(log,block);if(record)records.push({...record,transactionHash:log.transactionHash});}
    catch(error){
     if(transactionHash)throw error;
     records.push({unverified:true,transactionHash:log.transactionHash});
    }
   }
   live();check((await provider.getBlock(block.number))?.hash===block.hash,'Scheduled authorization chain changed.');
   return records;
  }
  return {
   async list(){return (await recover()).flatMap(r=>r.legacy||r.unverified?[r]:
    r.claims.map(({summary,spent})=>({transactionHash:r.transactionHash,slot:summary.slot,recipient:summary.recipient,
     amount:summary.amountAtomic,spent,notBeforeEpoch:summary.notBeforeEpoch})));},
   async prepare({transactionHash,slot,recipient,amount}){
    check(/^0x[0-9a-f]{64}$/i.test(transactionHash)&&[0,1,2].includes(slot),'Select a scheduled payment.');
    const [record]=await recover(transactionHash),claim=record?.claims?.[slot];
    check(claim&&!claim.spent&&claim.summary.recipient.toLowerCase()===getAddressLower(recipient)&&claim.summary.amountAtomic===amount,'Scheduled payment changed or already settled.');
    const block=await provider.getBlock('latest'),epoch=Math.floor(block.timestamp/60),summary=claim.summary;
    check(epoch>=Number(summary.notBeforeEpoch)&&(epoch<=Number(summary.notAfterEpoch)||epoch>Number(summary.windowEnd)),
     'This payment is outside its execution window. Recovery opens after the full schedule.');
    const state=await treeSnapshot(provider,pool.pool,pool.deploymentBlock,block);
    const refresh={schema:'vanta-enhanced-claim-refresh-v1',safeForFunds:false,expected:{recipient:summary.recipient,amountAtomic:amount,nullifier:summary.nullifier},
     checkpoint:state.checkpoint,...state.paths(summary)};
    const prepared=await components.prepareClaim({capability:claim.capability,refresh});
    const result=await components.proveClaim({claim:prepared});
    const terms=[state.checkpoint.reservationRoot,state.checkpoint.spentNullifierRoot,summary.nullifier,summary.recipient,amount,epoch,epoch>Number(summary.windowEnd)];
    check(terms.every((v,i)=>BigInt(v)===BigInt(result.publicSignals[i])),'Claim proof differs from the reviewed payment.');
    const proof=enhancedCoder.encode(['uint256[2]','uint256[2][2]','uint256[2]'],[result.proof.a,result.proof.b,result.proof.c]);
    live();return {chainId:domain.chainId,to:pool.pool,value:'0x0',data:enhancedPoolAbi.encodeFunctionData('executeEnhancedClaim',[terms,proof]),deadline:(epoch+1)*60-1};
   },dispose(){components.dispose();funding.dispose();},
  };
 }catch(error){components?.dispose();funding.dispose();throw error;}
}
const getAddressLower=value=>typeof value==='string'?value.toLowerCase():'';
