import test from 'node:test';
import assert from 'node:assert/strict';
import {keccak256,toBeHex,verifyTypedData,ZeroAddress} from 'ethers';
import {createSwapRecovery} from '../fresh/family-swap-recovery.mjs';
import {derivePrivateSwapOutputSigner,privateSwapOutputAbi as abi,privateSwapOutputDomain} from '../fresh/family-private-swap-output-wire.mjs';

test('public recovery signs only an owned, mature, unspent credit on the pinned chain',async()=>{
 const address=n=>toBeHex(n,20),word=n=>toBeHex(n,32),code='0x6000',codehash=keccak256(code);
 const scope={networkId:'eip155:6281971',genesisHash:word(1),generationId:word(2),setupId:word(3),
  gateway:address(5),gatewayCodehash:codehash,escrowImplementation:address(6),escrowCodehash:codehash};
 const pool={pool:address(7),asset:ZeroAddress,poolCodehash:codehash,deploymentBlock:1};
 const wallet={privateWalletKeys:async()=>({masterSeed:new Uint8Array(32).fill(17)})},salt=word(9),creditId=word(10);
 const signer=await derivePrivateSwapOutputSigner(wallet,scope,{pool:pool.pool,salt});
 let claimed=false,owner=signer.owner,timestamp=200,genesis=scope.genesisHash;
 const provider={getCode:async()=>code,getNetwork:async()=>({chainId:6281971n}),
  getBlock:async n=>n===0?{hash:genesis}:{number:n==='latest'?100:n,hash:word(n==='latest'?100:n),timestamp},
  call:async({data})=>{
   const name=abi.parseTransaction({data}).name;
   const outputs={escrowImplementation:[scope.escrowImplementation],poolCodeHash:[codehash],credits:[pool.pool,owner,salt,40n,claimed],publicWithdrawalAvailableAt:[200n]};
   return abi.encodeFunctionResult(name,outputs[name]);
  }};
 const recovery=createSwapRecovery({walletController:{requireWallet:()=>wallet},scope,provider,pool});
 const input={creditId,amount:'40',recipient:address(11),gasPayer:address(12)};
 const tx=await recovery.authorize(input),args=abi.decodeFunctionData('withdrawPublic',tx.data);
 assert.equal(tx.to,scope.gateway);assert.equal(args.creditId,creditId);
 const types={PublicSwapWithdrawal:[['creditId','bytes32'],['asset','address'],['amount','uint128'],['recipient','address'],['gasPayer','address'],['deadline','uint64']].map(([name,type])=>({name,type}))};
 assert.equal(verifyTypedData(privateSwapOutputDomain(scope),types,{...input,asset:pool.asset,deadline:args.deadline},args.signature).toLowerCase(),owner);
 await assert.rejects(recovery.authorize({...input,amount:'41'}),/unavailable/);
 timestamp--;await assert.rejects(recovery.authorize(input),/unavailable/);
 timestamp++;claimed=true;await assert.rejects(recovery.authorize(input),/unavailable/);
 claimed=false;owner=address(99);await assert.rejects(recovery.authorize(input),/unavailable/);
 genesis=word(19);await assert.rejects(recovery.authorize(input),/network/);
});
