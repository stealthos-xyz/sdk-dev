/** Durable public-token approval guard. No private keys, notes, credentials or
 * bearer tokens are persisted. Quote and wallet-session lifetimes are irrelevant. */
import {Interface,getAddress,hexlify,randomBytes} from 'ethers';
import {createFreshIndexedDbDepositStore} from './funded-indexeddb-store.mjs';
const abi=new Interface(['function approve(address,uint256) returns(bool)']);
const hash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/u.test(value);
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
  if(!hash(record.id)||!amount(record.amountAtomic)||record.data!==abi.encodeFunctionData('approve',[addresses[2],record.amountAtomic])||
   (record.transactionHash!==undefined&&!hash(record.transactionHash)))fail();
  return record;
 };
 const matches=(current,expected)=>current&&current.id===expected.id&&current.transactionHash===expected.transactionHash&&current.data===expected.data;
 return Object.freeze({
  read:async()=>check(await database.read(namespace)),
  async reserve(amountAtomic){
   if(!amount(amountAtomic))fail();
   const candidate={id:hexlify(randomBytes(32)),amountAtomic,data:abi.encodeFunctionData('approve',[addresses[2],amountAtomic])};
   return database.transact(namespace,rows=>{
    const existing=check(rows);return existing?{next:rows,result:{record:existing,created:false}}:{next:[candidate],result:{record:candidate,created:true}};
   });
  },
  async attach(expected,transactionHash){
   if(!hash(transactionHash))fail();
   return database.transact(namespace,rows=>{
    const current=check(rows);if(!matches(current,expected)||current.transactionHash)fail();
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
