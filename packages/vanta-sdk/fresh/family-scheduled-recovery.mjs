import {computeHmac,concat,dataSlice,getAddress,id,solidityPacked,toBeHex} from 'ethers';
import {ENHANCED_FIELD,enhancedCoder,enhancedField} from './family-enhanced-wire.mjs';

// Two encrypted, proof-bound owned note envelopes carry 145 bytes in total.
// Existing wallets parse the appended whitespace as an ordinary note opening.
export function scheduledRecoveryFragments({recipient,feePolicyHash,schedule,policy}){
  const packed=solidityPacked(['address','bytes32','uint64','uint64','uint64',
    ...schedule.claims.flatMap(()=>['uint120','uint64'])],[recipient,feePolicyHash,
    policy.windowEpochs,policy.minimumDelayEpochs,schedule.authorizationEpoch+schedule.windowEpochs,
    ...schedule.claims.flatMap(c=>[c.amountAtomic,c.releaseEpoch])]);
  if(packed.length!==2+145*2)throw Error('Invalid three-payment schedule.');
  return [dataSlice(packed,0,72),dataSlice(packed,72)];
}

export function scheduledRecoveryWitnessParts(fragments){
  const bytes=concat(fragments);
  if(bytes.length!==2+145*2)throw Error('Incomplete encrypted schedule.');
  let cursor=0;
  const take=size=>{const start=cursor;cursor+=size;return dataSlice(bytes,start,cursor);};
  const number=size=>BigInt(take(size)).toString();
  const recipient=getAddress(take(20)).toLowerCase(),feePolicyHash=take(32);
  const maximumWindowEpochs=number(8),minimumDelayEpochs=number(8),windowEnd=number(8);
  const legs=Array.from({length:3},()=>({amountAtomic:number(15),notBeforeEpoch:number(8)}));
  return {recipient,feePolicyHash,maximumWindowEpochs,minimumDelayEpochs,windowEnd,
    payoutAtomic:legs.reduce((sum,c)=>sum+BigInt(c.amountAtomic),0n).toString(),
    legs:legs.map((leg,i)=>({...leg,notAfterEpoch:i===2?windowEnd:(BigInt(legs[i+1].notBeforeEpoch)-1n).toString()}))};
}

export async function scheduledRecoverySecrets(wallet,domain,nonce,changeCommitment){
  const seed=new Uint8Array((await wallet.privateWalletKeys()).masterSeed??[]);
  if(seed.length!==32)throw Error('A private spending wallet is required.');
  const binding=enhancedCoder.encode(['bytes32','uint256','bytes32','bytes32','address','bytes32','uint256'],
    [id('STEALTHOS_SCHEDULE_CLAIM_KEYS_V1'),domain.chainId,domain.genesisHash,domain.generationId,domain.pool,nonce,changeCommitment]);
  try{
    const derive=index=>{
      for(let counter=0;counter<256;counter++){
        const candidate=BigInt(computeHmac('sha256',seed,concat([binding,toBeHex(index,1),toBeHex(counter,1)])));
        if(candidate>0n&&candidate<ENHANCED_FIELD)return enhancedField(candidate);
      }
      throw Error('Could not derive schedule authorization keys.');
    };
    return {amountSalt:derive(0),claimKey:derive(1),reservationSalt:derive(2)};
  }finally{seed.fill(0);}
}
