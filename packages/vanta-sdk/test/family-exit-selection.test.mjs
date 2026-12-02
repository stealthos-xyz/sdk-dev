import {mock, test} from 'node:test';
import assert from 'node:assert/strict';
import {AbiCoder, ZeroAddress, keccak256, toBeHex} from 'ethers';
import {getCompiledFamilyEvmRelease} from '../fresh/family-network.mjs';
import {getCompiledVantaFamilyProofResources} from '../fresh/family-proof-resources.mjs';
import {selectVantaFamilyFundingResources} from '../fresh/family-funding-resources.mjs';
import {familyExitAbi} from '../fresh/family-exit-wire.mjs';

const release = getCompiledFamilyEvmRelease();
const resources = selectVantaFamilyFundingResources(release, getCompiledVantaFamilyProofResources(release), 'native');
const recipient = toBeHex(200, 20);
const word = n => toBeHex(n, 32);

mock.module('../fresh/family-enhanced-funding-runtime.mjs', {namedExports: {
  createVantaEnhancedFundingRuntime: async () => ({resources, noteEngine: async () => ({}), dispose() {}}),
}});
mock.module('../fresh/family-note-delivery.mjs', {namedExports: {createFamilyNoteDelivery: () => ({})}});
mock.module('../fresh/family-note-recovery.mjs', {namedExports: {
  recoverFamilyCanonicalNotes: async ({provider}) => provider.inventory,
}});
const {createVantaFamilyExitHost} = await import('../fresh/family-exit-host.mjs');

async function checkSelection({amounts, sourceEpoch, fenced = [], fixedPartnerFee = 0, expected, error}) {
  const fees = {
    exitProtocolFeeBps: 15, minimumProtocolFee: 0, exitPartnerFeeBps: 0, fixedPartnerExitFee: fixedPartnerFee,
    protocolFeeRecipient: recipient, partnerFeeRecipient: fixedPartnerFee ? recipient : ZeroAddress,
    feePolicyHash: word(7), exitFeePolicyHash: word(7),
  };
  let nextNullifier = 1;
  const inventory = {
    complete: true,
    epochs: amounts.map((_, epoch) => ({epoch, rows: 64, x: '12', y: '13', checkpoint: '19'})),
    notes: amounts.flatMap((group, epoch) => group.map(amount => ({
      epoch, status: 'spendable', nullifier: word(nextNullifier++), opening: {amount_units: String(amount)},
    }))),
  };
  const provider = {
    inventory,
    async getBlock(tag) {
      const number = tag === 'latest' ? resources.deployment.deploymentBlock + 5 : tag;
      return {number, hash: word(number + 1), parentHash: word(number), timestamp: 1700000000 + number};
    },
    async call(tx) {
      const {name} = familyExitAbi.parseTransaction(tx);
      const values = name === 'sourceSnapshot' ? [64, 12, 13, 19, false] : [fees[name]];
      return familyExitAbi.encodeFunctionResult(name, values);
    },
  };
  const stop = new Error('Captured the exit quote before proving');
  let saved;
  const store = {
    scope: 'test/' + release.pins.networkId + '/' + release.pins.generationId,
    async read(key) {
      if (key.startsWith('family-spend-fences-v1/') && fenced.length)
        return [{id: 'pending', armed: true, nullifiers: fenced.map(word)}];
      return [];
    },
    async transact(key, update) {
      assert.ok(key.startsWith('family-recovery-exits-v1/'));
      [saved] = update([]).next;
      throw stop;
    },
  };
  const wallet = {};
  const host = await createVantaFamilyExitHost({
    walletController: {requireWallet: () => wallet}, provider, verificationProvider: {...provider}, store,
    approveExit: assert.fail, submitTransaction: assert.fail,
  });
  try {
    await assert.rejects(host.prepare({recipient, sourceEpoch}), error ?? (reason => reason === stop));
    if (error) {
      assert.equal(saved, undefined);
    } else {
      assert.deepEqual([saved.q.sourceEpoch, saved.gross, saved.q.payout, saved.nullifiers.length], expected);
    }
  } finally {
    host.dispose();
  }
}

test('default recovery skips an older epoch consumed by rounded fees', () =>
  checkSelection({amounts: [[1], [1000]], expected: [1, '1000', '998', 1]}));
test('default recovery keeps the first payable epoch and its full batch', () =>
  checkSelection({amounts: [[1, 2], [1000]], expected: [0, '3', '2', 2]}));
test('the chosen batch excludes reserved notes and covers both immutable fees', () =>
  checkSelection({amounts: [[1000, 4], [6]], fenced: [1], fixedPartnerFee: 3, expected: [1, '6', '2', 1]}));
test('an explicitly selected dust epoch never switches to a different epoch', () =>
  checkSelection({amounts: [[1], [1000]], sourceEpoch: 0, error: /immutable exit fees/}));
test('all-dust recovery rejects before journaling', () =>
  checkSelection({amounts: [[1], [1]], error: /immutable exit fees/}));

for (const knownHash of [true, false]) test('exit recovery under a 512-block log limit, known hash: '+knownHash, async () => {
  const pool=resources.deployment.pool, start=resources.deployment.deploymentBlock;
  const head=start+1100, mined=head-2, txHash=word(99), nonce=word(10);
  const id='exit_'+nonce.slice(2), nullifiers=[word(8)], width=8;
  const q={chainId:resources.chainId,pool,asset:resources.deployment.asset,width,sourceEpoch:0,sourceCheckpoint:1,
    recipient,payout:'9',protocolFee:'1',partnerFee:'0',protocolFeeCap:'1',partnerFeeCap:'0',protocolRecipient:recipient,
    partnerRecipient:ZeroAddress,relayer:ZeroAddress,nullifiersHash:word(1),outputsHash:word(2),saltedAmountHash:1,
    nonce,deadline:7000,feePolicyHash:word(3)};
  const method=familyExitAbi.getFunction('settleNoAppendExit8'),type=method.inputs[1];
  const proof=type.walk(AbiCoder.defaultAbiCoder().getDefaultValue([type])[0],(_,value)=>value);
  const index=type.components[0].components.findIndex(p=>p.name==='nullifiers');
  proof[0][index][0]=8n;
  const calldata=familyExitAbi.encodeFunctionData(method,[q,proof,'0x']);
  const row={id,schema:'stealthos-family-recovery-exit-v1',networkId:release.pins.networkId,generationId:resources.generationId,
    pool,q,phase:'submitting',anchorBlock:start,gross:'10',calldata,calldataHash:keccak256(calldata),nullifiers};
  const fenceKey='family-spend-fences-v1/'+pool;
  const db=new Map([['family-recovery-exits-v1/'+pool,[row]],[fenceKey,[{id,armed:true,nullifiers}]]]);
  const store={scope:'test/'+release.pins.networkId+'/'+resources.generationId,read:async key=>db.get(key)??[],
    async transact(key,update){const {next,result}=update(await this.read(key));db.set(key,next);return result;}};
  const log={...familyExitAbi.encodeEventLog('PreAuditFullExit',[nonce,0,recipient,width,9,1,0,1]),
    address:pool,blockNumber:mined,blockHash:word(mined),transactionHash:txHash};
  const ranges=[];
  const provider={
    async getBlock(tag){const number=tag==='latest'?head:tag;return {number,hash:word(number),parentHash:word(number-1),timestamp:6000};},
    async call(tx){const {name}=familyExitAbi.parseTransaction(tx);assert.ok(['usedNonce','nullifierSpent'].includes(name));return familyExitAbi.encodeFunctionResult(name,[true]);},
    async getTransaction(hash){assert.equal(hash,txHash);return {hash,to:pool,value:0n,chainId:q.chainId,data:calldata};},
    async getTransactionReceipt(hash){assert.equal(hash,txHash);return {hash,status:1,blockHash:word(mined),blockNumber:mined,logs:[log]};},
    async getLogs({fromBlock,toBlock}){assert.equal(knownHash,false);ranges.push([fromBlock,toBlock]);
      if(toBlock-fromBlock+1>512)throw Object.assign(Error('Block range is too large'),{code:-32062});
      return fromBlock<=mined&&mined<=toBlock?[log]:[];},
  };
  const wallet={},host=await createVantaFamilyExitHost({walletController:{requireWallet:()=>wallet},provider,
    verificationProvider:{...provider},store,approveExit:assert.fail,submitTransaction:assert.fail});
  try{
    const status=await host.recover({preparedId:id,...(knownHash?{transactionHash:txHash}:{})});
    assert.equal(status.phase,'finalized');assert.equal(status.transactionHash,txHash);
    assert.deepEqual(db.get(fenceKey),[]);
    if(!knownHash)assert.ok(ranges.some(([lo,hi])=>lo===start&&hi===start+511));
  }finally{host.dispose();}
});
