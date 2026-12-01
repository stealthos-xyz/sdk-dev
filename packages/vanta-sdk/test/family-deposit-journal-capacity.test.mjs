import test from 'node:test';
import assert from 'node:assert/strict';
import {createFamilyDepositJournal} from '../fresh/family-deposit-journal.mjs';
const id=n=>'0x'+n.toString(16).padStart(64,'0');
const session={subjectId:'user',sessionId:'session',maximumSessionDebitAtomic:'300'};
const record=n=>({preparedId:id(n),quoteNonce:id(n+10000),amountAtomic:'1',deadline:Math.floor(Date.now()/1000)+3600,session,transaction:{data:'0x1234'},transactionDigest:id(n+20000),preparedAtBlock:1,plan:{quote:{partnerFeeCap:'0',nonce:id(n+10000),epoch:1},rowStart:32,outputs:[id(n),id(n+1),id(n+2)],ownedNote:{amount_units:'1',secret:'private'},encryptedOutputs:['0x1234','0x5678','0x90ab']}});
function fixture(){let rows=[];const store={scope:'vanta-host-v1/wallet/doge/current',read:async()=>structuredClone(rows),transact:async(_ns,update)=>{const change=update(structuredClone(rows));rows=structuredClone(change.next);return change.result;}};return createFamilyDepositJournal({store,networkId:'doge',generationId:'current',pool:'pool'});}
test('more than 256 lifetime deposits retain history, nonce uniqueness and debit accounting',async()=>{
 const journal=fixture();
 for(let n=1;n<=256;n++){await journal.reserve(record(n));await journal.arm(id(n),session);await journal.mark(id(n),'finalized',id(n+30000));}
 const first=await journal.read(id(1));
 assert.equal(first.phase,'finalized');assert.equal(first.transactionHash,id(30001));assert.equal(first.transactionDigest,id(20001));assert.equal(first.plan.ownedNote.amount_units,'1');assert.equal(first.transaction,undefined);assert.equal(first.plan.ownedNote.secret,undefined);
 await journal.reserve(record(257));await journal.arm(id(257),session);
 assert.equal((await journal.list()).length,257);
 await assert.rejects(journal.reserve({...record(258),quoteNonce:record(1).quoteNonce}),/already reserved/);
 await assert.rejects(journal.arm(id(1),session),/one submission/);
 await assert.rejects(journal.mark(id(1),'broadcast-uncertain'),/undo finality/);
 await journal.reserve({...record(259),amountAtomic:'44'});
 await assert.rejects(journal.arm(id(259),session),/session budget/);
});
test('active cap preserves uncertain rows; terminal entries free active capacity',async()=>{
 const journal=fixture();
 for(let n=1;n<=256;n++)await journal.reserve(record(n));
 await journal.arm(id(1),session);await journal.mark(id(1),'broadcast-uncertain',id(30001));
 await assert.rejects(journal.reserve(record(257)),/journal is full/);
 await journal.mark(id(2),'expired-unused');
 await journal.reserve(record(257));
 const uncertain=await journal.read(id(1));assert.equal(uncertain.phase,'broadcast-uncertain');assert.equal(uncertain.transaction.data,'0x1234');assert.equal(uncertain.plan.ownedNote.secret,'private');
 await journal.markReconciled(await journal.read(id(2)),'broadcast-uncertain');
 assert.equal((await journal.list()).length,257);
 await assert.rejects(journal.reserve(record(258)),/journal is full/);
 for(const n of [1,2])await journal.markReconciled(await journal.read(id(n)),'expired-unused',undefined,{number:9,hash:id(9)});
 await journal.reserve(record(258));
});

test('reconciliation can reopen a formerly finalized record without rearming its nonce',async()=>{
 const journal=fixture(),r=record(1);await journal.reserve(r);await journal.arm(r.preparedId,session);
 await journal.markReconciled(await journal.read(r.preparedId),'finalized',id(30001),{number:8,hash:id(8)});
 const finalized=await journal.read(r.preparedId);assert.equal(finalized.phase,'finalized');
 await journal.markReconciled(finalized,'broadcast-uncertain');
 const pending=await journal.read(r.preparedId);assert.equal(pending.phase,'broadcast-uncertain');assert.equal(pending.everFinalized,true);
 assert.equal(pending.transactionHash,id(30001));assert.equal(pending.receiptAnchor,undefined);
 await assert.rejects(journal.markReconciled(finalized,'finalized',id(30001)),/changed/);
 await assert.rejects(journal.arm(r.preparedId,session),/one submission/);
});
