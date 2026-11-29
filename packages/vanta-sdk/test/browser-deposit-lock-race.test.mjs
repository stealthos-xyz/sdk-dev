/** Exercise the emitted browser broker's exact deposit-submit branch. The
 * delayed provider/authorization calls are controlled and never broadcast. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {getAddress,toBeHex} from 'ethers';
import {depositTransactionDigest} from '../fresh/family-deposit-wire.mjs';
const source=await readFile(new URL('../browser/app-wallet.mjs',import.meta.url),'utf8');
const start=source.indexOf('} else if (data.kind === "depositSubmit"');
const end=source.indexOf('} else if (data.kind === "walletSignConsent"',start);
assert.ok(start>=0&&end>start,'Expected actual packaged deposit broker branch');
const body=source.slice(source.indexOf('{',start),end+1);
const wallet='0x'+'11'.repeat(20),pool='0x'+'22'.repeat(20),hash='0x'+'33'.repeat(32);
function fixture(){
 const chainId=6281971,preparedId='test-deposit',deadline=Math.floor(Date.now()/1000)+60;
 const tx={chainId,from:wallet,to:pool,data:'0x1234',value:'0'};
 const digest=depositTransactionDigest(tx),messages=[],calls=[];
 const state={revision:1,selected:async()=>wallet,authorization:async()=>'test-session',onLock:null};
 const current={wallet,expiresAt:deadline},target={postMessage:value=>messages.push(value)};
 const env={chainId,activeDepositId:preparedId,depositApproved:true,depositSubmissionAttempted:false,depositContext:{},
  depositReviews:new Map([[preparedId,{pool,deadline,transactionDigest:digest}]]),data:{kind:'depositSubmit',id:1,value:{...tx,preparedId,transactionDigest:digest}},
  getAddress3:getAddress,depositTransactionDigest,toBeHex,current,target,session:current,port:target,revision:1,active:1,disposed:false,sessionBearer:'test-session',
  unavailable:()=>Error('Wallet locked'),selected:()=>state.selected(),authorization:()=>state.authorization(),DEPOSIT_SUBMISSION_REJECTED:'rejected',
  depositWalletSubmissionCode:()=>undefined,publicDepositFailure:e=>e,depositFailure:e=>e,uncertainDepositSubmission:e=>e,
  input:{provider:{request:async value=>{calls.push(value);return hash;}}}};
 const run=new Function(...Object.keys(env),'state','let result;state.onLock=()=>{revision++;session=null;port=null;activeDepositId=null;depositApproved=false;};return (async()=>{'+body+';return result;})();');
 return {state,calls,messages,run:()=>run(...Object.values(env),state)};
}
for(const stage of ['selected','authorization'])test('locking during '+stage+' prevents any wallet transaction prompt',async()=>{
 const f=fixture(),gate=Promise.withResolvers(),entered=Promise.withResolvers();
 f.state[stage]=async()=>{entered.resolve();await gate.promise;return stage==='selected'?wallet:'test-session';};
 const pending=f.run();await entered.promise;f.state.onLock();gate.resolve();
 assert.equal(await pending,undefined);assert.equal(f.calls.length,0);
});
test('a still-authorized deposit requests the exact reviewed transaction once',async()=>{
 const f=fixture();assert.deepEqual(await f.run(),{transactionHash:hash});
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].method,'eth_sendTransaction');assert.equal(f.calls[0].params[0].to,pool);
});
