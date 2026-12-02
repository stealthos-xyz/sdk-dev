import test from 'node:test';
import assert from 'node:assert/strict';
import {Interface,toQuantity} from 'ethers';
import {createFamilyTokenApprovalJournal} from '../fresh/family-token-approval-journal.mjs';
import {reconcileTokenApproval} from '../fresh/family-token-approval-recovery.mjs';

const word=n=>'0x'+n.toString(16).padStart(64,'0');
const addr=n=>'0x'+n.toString(16).padStart(40,'0');
const chainId=6281971,wallet=addr(2),token=addr(3),spender=addr(4),genesisHash=word(1);
const abi=new Interface(['function approve(address,uint256)','function allowance(address,address) returns(uint256)','event Approval(address indexed owner,address indexed spender,uint256 value)']);
function fixture({calls=true,tagged=false}={}){
 let rows=[],queue=Promise.resolve();
 const store={read:async()=>structuredClone(rows),transact:(_,update)=>{
  const result=queue.then(()=>{const {next,result}=update(structuredClone(rows));rows=structuredClone(next);return result;});
  queue=result.catch(()=>{});return result;
 }};
 const f={sends:0,status:100,allowance:0n,head:10,transactions:new Map(),receipts:new Map(),locked:false,
  afterSubmit:()=>{},wait:async()=>{throw Error('interrupt');}};
 const open=()=>createFamilyTokenApprovalJournal({chainId,wallet,token,spender,genesisHash,store});
 const rpc=async(method,params)=>{
  const [arg]=params;
  switch(method){
   case 'eth_chainId':return toQuantity(chainId);
   case 'eth_blockNumber':return toQuantity(f.head);
   case 'eth_call':return arg.data.startsWith(abi.getFunction('approve').selector)?
    '0x'+(tagged?'1':'0').padStart(64,'0'):abi.encodeFunctionResult('allowance',[f.allowance]);
   case 'eth_getLogs':return [...f.receipts.values()].flatMap(r=>r.logs);
   case 'eth_getTransactionReceipt':return f.receipts.get(arg)??null;
   case 'eth_getTransactionByHash':return f.transactions.get(arg)??null;
   case 'eth_getTransactionCount':return toQuantity([...f.transactions.values()].some(tx=>tx.blockNumber&&BigInt(tx.blockNumber)<=BigInt(params[1]))?2:1);
   case 'eth_getBlockByNumber':{
    const txs=[...f.transactions.values()].filter(tx=>tx.blockNumber===arg);
    return {number:arg,hash:BigInt(arg)===0n?genesisHash:word(100+Number(arg)),transactions:params[1]?txs:txs.map(tx=>tx.hash)};
   }
   default:throw Error(method);
  }
 };
 const walletRpc=async(method,[arg])=>{
  if(method==='wallet_getCapabilities')return calls?{[toQuantity(chainId)]:{}}:{};
  if(method==='wallet_getCallsStatus'){
   if(arg!==f.id||f.statusUnavailable)throw Object.assign(Error('Unknown ID'),{code:5730});
   return {id:f.id,version:'2.0.0',chainId:toQuantity(chainId),status:f.status,
    receipts:[200,500].includes(f.status)?[{transactionHash:word(7)}]:[],...f.statusOverride};
  }
  assert.equal(method,calls?'wallet_sendCalls':'eth_sendTransaction');
  f.sends++;
  assert.equal(arg.chainId,toQuantity(chainId));assert.equal(arg.from,wallet);
  if(calls){assert.equal(arg.calls.length,1);f.id=arg.id;}
  const call=calls?arg.calls[0]:arg;
  assert.equal(call.to,token);assert.equal(call.value,'0x0');
  const base=abi.encodeFunctionData('approve',[spender,10]);
  assert.equal(tagged?call.data.slice(0,base.length):call.data,base);
  if(tagged){assert.match(call.data.slice(base.length),/^[a-f0-9]{64}$/);f.approvalData=call.data;}
  await f.afterSubmit();
  return calls?{id:f.id}:word(7);
 };
 f.tx=(id=7,{mined=true,other=false,revert=false}={})=>{
  const hash=word(id),blockHash=word(109),blockNumber='0x9';
  const tx={hash,from:wallet,to:other?wallet:token,chainId:toQuantity(chainId),nonce:'0x1',value:'0x0',
   input:other?'0x':f.approvalData??abi.encodeFunctionData('approve',[spender,10]),...(mined?{blockHash,blockNumber}:{})};
  f.transactions.set(hash,tx);
  if(mined){
   const event=abi.encodeEventLog('Approval',[wallet,spender,10]);
   f.receipts.set(hash,{transactionHash:hash,blockHash,blockNumber,status:revert?'0x0':'0x1',
    logs:other||revert?[]:[{transactionHash:hash,blockHash,address:token,...event}]});
  }
 };
 f.run=async(amountAtomic='10',approvalTransactionHash)=>{
  const current=()=>{if(f.locked)throw Error('locked');};
  return reconcileTokenApproval({journal:await open(),rpc,walletRpc,wallet,token,spender,chainId,genesisHash,amountAtomic,approvalTransactionHash,
   deadline:Date.now()/1000+60,assertCurrent:async()=>current(),assertCurrentSync:current,wait:()=>f.wait()});
 };
 f.read=async()=>(await open()).read();
 f.open=open;
 return f;
}

test('missing wallet response recovers by durable batch ID across lock, reload and a new quote',async()=>{
 const f=fixture();f.afterSubmit=()=>{f.locked=true;throw Object.assign(Error(),{code:4001});};
 await assert.rejects(f.run(),/locked/);assert.ok((await f.read()).id);
 f.locked=false;f.status=200;f.tx();f.allowance=10n;
 await assert.rejects(f.run('11'),/does not cover/);assert.equal(f.sends,1);assert.equal(await f.read(),null);
});
test('a second tab polls the same pending approval and never sends',async()=>{
 const f=fixture();const both=await Promise.allSettled([f.run(),f.run()]);
 assert.ok(both.every(r=>r.status==='rejected'));assert.equal(f.sends,1);
 f.tx();f.status=200;f.allowance=10n;
 assert.deepEqual(await f.run(),{transactionHash:word(7)});assert.equal(f.sends,1);
});
test('genuine offchain rejection or drop releases only the submitting wallet’s terminal batch',async()=>{
 const f=fixture();f.afterSubmit=()=>{throw Object.assign(Error(),{code:4001});};
 await assert.rejects(f.run(),/interrupt/);assert.ok(await f.read());
 f.status=400;f.statusOverride={id:word(91)};
 await assert.rejects(f.run(),/inconsistent/);assert.ok(await f.read());
 delete f.statusOverride;await assert.rejects(f.run(),/never included/);
 assert.equal(await f.read(),null);assert.equal(f.sends,1);
});
test('batch confirmation requires canonical hash, event, exact spender, amount and two confirmations',async()=>{
 const f=fixture();await assert.rejects(f.run(),/interrupt/);f.tx();f.status=200;f.allowance=10n;
 f.head=9;await assert.rejects(f.run(),/interrupt/);f.head=10;
 const receipt=f.receipts.get(word(7)),event=receipt.logs[0];
 for(const field of ['blockHash','transactionHash']){
  const previous=receipt[field];receipt[field]=word(999);
  await assert.rejects(f.run(),/inconsistent/);receipt[field]=previous;
 }
 for(const bad of [{address:addr(99)},{topics:abi.encodeEventLog('Approval',[wallet,addr(9),10]).topics},
  {data:abi.encodeEventLog('Approval',[wallet,spender,11]).data},{removed:true}]){
  receipt.logs=[{...event,...bad}];await assert.rejects(f.run(),/inconsistent/);
 }
 receipt.logs=[event];assert.deepEqual(await f.run(),{transactionHash:word(7)});assert.equal(f.sends,1);
});
test('a direct wallet error carrying a matching broadcast hash reconciles despite 4001',async()=>{
 for(const evidence of [{data:{transactionHash:word(7)}},{response:{transaction:{hash:word(7)}}},{cause:{txHash:word(7)}}]){
  const f=fixture({calls:false});f.head=8;f.afterSubmit=()=>{f.head=10;f.tx();f.allowance=10n;throw Object.assign(Error(),{code:4001,...evidence});};
  assert.deepEqual(await f.run(),{transactionHash:word(7)});assert.ok(await f.read());assert.equal(f.sends,1);
 }
});
test('conflicting wallet hash hints retain the original approval guard',async()=>{
 const f=fixture({calls:false});f.head=8;
 f.afterSubmit=()=>{f.head=10;f.tx();f.allowance=10n;throw {transactionHash:word(7),receipt:{hash:word(9)}};};
 await assert.rejects(f.run(),{code:'TOKEN_APPROVAL_RECOVERY_REQUIRED'});
 assert.deepEqual(await f.run(),{transactionHash:null});
 assert.ok(await f.read());assert.equal(f.sends,1);
});
test('known sender nonce supports a mined speedup or a different confirmed replacement',async()=>{
 for(const other of [false,true]){
  const f=fixture({calls:false});f.afterSubmit=()=>f.tx(7,{mined:false});
  await assert.rejects(f.run(),/interrupt/);assert.equal((await f.read()).nonce,'0x1');
  f.transactions.clear();f.tx(8,{other});f.allowance=other?0n:10n;
  if(other)await assert.rejects(f.run(),/replaced/);
  else assert.deepEqual(await f.run(),{transactionHash:word(8)});
  assert.equal(await f.read(),null);assert.equal(f.sends,1);
 }
});
test('unknown direct broadcast and unrelated error hash both retain the guard',async()=>{
 for(const hint of [undefined,word(9)]){
  const f=fixture({calls:false});f.afterSubmit=()=>{f.tx(9,{other:true});throw Object.assign(Error(),{code:4001,transactionHash:hint});};
  await assert.rejects(f.run(),{code:'TOKEN_APPROVAL_RECOVERY_REQUIRED'});
  await assert.rejects(f.run('20'),{code:'TOKEN_APPROVAL_RECOVERY_REQUIRED'});
  assert.equal(f.sends,1);assert.equal((await f.read()).transactionHash,undefined);
 }
});
test('a reverted onchain approval retains the guard until its canonical receipt confirms',async()=>{
 const f=fixture();f.afterSubmit=()=>{f.status=500;f.tx(7,{revert:true});f.head=9;};
 await assert.rejects(f.run(),/interrupt/);assert.ok(await f.read());f.head=10;
 await assert.rejects(f.run(),/approval failed/);assert.equal(await f.read(),null);
});
test('a direct hashless approval can use its exact confirmed hash from wallet activity',async()=>{
 const f=fixture({calls:false});f.head=8;f.afterSubmit=()=>{throw Error('connection interrupted');};
 await assert.rejects(f.run(),/uncertain/);
 f.head=10;f.tx(8,{other:true});f.tx(9);f.allowance=10n;
 await assert.rejects(f.run('10',word(8)),{code:'TOKEN_APPROVAL_RECOVERY_REQUIRED'});
 f.head=9;await assert.rejects(f.run('10',word(9)),/two confirmations/);
 f.head=10;assert.deepEqual(await f.run('10',word(9)),{transactionHash:word(9)});
 assert.ok(await f.read());assert.equal(f.sends,1);
 assert.deepEqual(await f.run('10'),{transactionHash:null});assert.ok(await f.read());
 f.allowance=0n;await assert.rejects(f.run('10'),{code:'TOKEN_APPROVAL_RECOVERY_REQUIRED'});assert.equal(f.sends,1);
});
test('stale exact approval history cannot clear a newer hashless attempt',async()=>{
 const f=fixture({calls:false});f.afterSubmit=()=>{throw Error('connection interrupted');};
 await assert.rejects(f.run(),/uncertain/);
 f.tx();f.allowance=10n;
 await assert.rejects(f.run('10',word(7)),{code:'TOKEN_APPROVAL_RECOVERY_REQUIRED'});assert.ok(await f.read());
});
test('a tagged direct approval survives a lost response and retires only its own mined attempt',async()=>{
 const f=fixture({calls:false,tagged:true});f.head=8;
 f.afterSubmit=()=>{throw Error('response lost');};
 await assert.rejects(f.run(),{code:'TOKEN_APPROVAL_RECOVERY_REQUIRED'});
 const savedData=f.approvalData;
 f.head=10;f.tx(8);f.transactions.get(word(8)).input=abi.encodeFunctionData('approve',[spender,10]);
 await assert.rejects(f.run('10',word(8)),{code:'TOKEN_APPROVAL_RECOVERY_REQUIRED'});
 f.tx(9);f.allowance=10n;
 assert.deepEqual(await f.run(),{transactionHash:word(9)});assert.equal(await f.read(),null);
 f.allowance=0n;await assert.rejects(f.run(),{code:'TOKEN_APPROVAL_RECOVERY_REQUIRED'});
 assert.equal(f.sends,2);assert.notEqual(f.approvalData,savedData);
});
test('a legacy hashless journal can use confirmed allowance without rearming an unknown attempt',async()=>{
 const f=fixture({calls:false}),j=await f.open();
 await j.reserve('10');f.tx();f.allowance=10n;
 assert.deepEqual(await f.run('10',word(7)),{transactionHash:word(7)});
 assert.ok(await f.read());assert.equal(f.sends,0);
 await assert.rejects(f.run('11',word(7)),/does not cover/);
});
test('an interrupted pre-prompt reservation is recoverable without resending any approval',async()=>{
 const f=fixture({calls:false}),j=await f.open();
 await j.reserve('11',undefined,'0x8');
 await assert.rejects(f.run(),/before its approval prompt/);
 assert.equal(await f.read(),null);assert.equal(f.sends,0);
 await j.reserve('10',undefined,'0x8');
 f.afterSubmit=()=>f.tx();f.allowance=10n;
 assert.deepEqual(await f.run(),{transactionHash:word(7)});assert.equal(f.sends,1);
});
test('known batch hash survives loss of wallet status and rejects contradictory terminal evidence',async()=>{
 const f=fixture();await assert.rejects(f.run(),/interrupt/);
 f.tx();f.head=9;f.status=200;f.allowance=10n;
 await assert.rejects(f.run(),/interrupt/);assert.equal((await f.read()).transactionHash,word(7));
 f.status=400;await assert.rejects(f.run(),/inconsistent/);assert.ok(await f.read());
 f.head=10;f.statusUnavailable=true;
 assert.deepEqual(await f.run(),{transactionHash:word(7)});assert.equal(f.sends,1);
});
