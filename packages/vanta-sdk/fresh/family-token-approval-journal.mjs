/** Durable public-token approval guard. No private keys, notes, credentials or
 * bearer tokens are persisted. Quote and wallet-session lifetimes are irrelevant. */
import {Interface,getAddress,hexlify,randomBytes} from 'ethers';
import {createFreshIndexedDbDepositStore} from './funded-indexeddb-store.mjs';
const abi=new Interface(['function approve(address,uint256) returns(bool)']);
const hash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/u.test(value);
const quantity=value=>typeof value==='string'&&/^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/u.test(value);
const amount=value=>typeof value==='string'&&/^[1-9][0-9]{0,77}$/u.test(value)&&BigInt(value)<(1n<<256n);
const fail=()=>{throw Error('Invalid or changed durable token approval. Check your wallet activity before continuing.');};
export async function createFamilyTokenApprovalJournal({chainId,genesisHash,wallet,token,spender,store}){
 if(!Number.isSafeInteger(chainId)||chainId<=0||!hash(genesisHash))fail();
 const addresses=[wallet,token,spender].map(value=>getAddress(value).toLowerCase());
 if(addresses.some(value=>BigInt(value)===0n))fail();
 const namespace=['family-public-token-approval-v1',chainId,genesisHash,...addresses].join('/');
 const database=store??await createFreshIndexedDbDepositStore();
 const check=rows=>{
  if(!Array.isArray(rows)||rows.length>1)fail();
  const record=rows[0];if(!record)return null;
  if(!hash(record.id)||!amount(record.amountAtomic)||(record.tagged!==undefined&&(record.tagged!==true||record.mode||!record.startBlock))||
   record.data!==abi.encodeFunctionData('approve',[addresses[2],record.amountAtomic])+(record.tagged?record.id.slice(2):'')||
   (record.transactionHash!==undefined&&!hash(record.transactionHash))||
   (record.mode!==undefined&&record.mode!=='calls')||
   (record.nonce!==undefined&&(!record.transactionHash||record.mode||!quantity(record.nonce)))||
   (record.startBlock!==undefined&&!quantity(record.startBlock))||
   (record.phase!==undefined&&(!quantity(record.startBlock)||!['reserved','submitting'].includes(record.phase)))||
   (record.phase==='reserved'&&record.transactionHash!==undefined))fail();
  return record;
 };
 const matches=(current,expected)=>current&&current.id===expected.id&&current.transactionHash===expected.transactionHash&&
  current.data===expected.data&&current.nonce===expected.nonce&&current.mode===expected.mode&&
  current.phase===expected.phase&&current.startBlock===expected.startBlock;
 return Object.freeze({
  read:async()=>check(await database.read(namespace)),
  async reserve(amountAtomic,mode,startBlock,attemptId){
   if(!amount(amountAtomic)||(mode!==undefined&&mode!=='calls')||(startBlock!==undefined&&!quantity(startBlock)))fail();
   if(attemptId!==undefined&&(!hash(attemptId)||mode||!startBlock))fail();
   const candidate={id:attemptId??hexlify(randomBytes(32)),amountAtomic,data:abi.encodeFunctionData('approve',[addresses[2],amountAtomic])+(attemptId?attemptId.slice(2):''),
    ...(attemptId?{tagged:true}:{}),
    ...(mode?{mode}:{}),...(startBlock===undefined?{}:{startBlock,phase:'reserved'})};
   return database.transact(namespace,rows=>{
    const existing=check(rows);return existing?{next:rows,result:{record:existing,created:false}}:{next:[candidate],result:{record:candidate,created:true}};
   });
  },
  async begin(expected){
   return database.transact(namespace,rows=>{
    const current=check(rows);if(!matches(current,expected)||current.phase!=='reserved')fail();
    const next={...current,phase:'submitting'};return {next:[next],result:next};
   });
  },
  async observeNonce(expected,nonce){
   if(expected.mode||!expected.transactionHash||!quantity(nonce))fail();
   return database.transact(namespace,rows=>{
    const current=check(rows);if(!matches(current,expected)||(current.nonce!==undefined&&current.nonce!==nonce))fail();
    const next={...current,nonce};return {next:[next],result:next};
   });
  },
  async attach(expected,transactionHash){
   if(!hash(transactionHash))fail();
   return database.transact(namespace,rows=>{
    const current=check(rows);if(!matches(current,expected)||current.transactionHash||current.phase==='reserved')fail();
    const next={...current,transactionHash};return {next:[next],result:next};
   });
  },
  async clear(expected){
   return database.transact(namespace,rows=>{
    const current=check(rows);if(!matches(current,expected))fail();
    return {next:[],result:undefined};
   });
  },
  close(){if(!store)database.close();}
 });
}
