import {mock, test} from 'node:test';
import assert from 'node:assert/strict';
import {ZeroAddress, toBeHex} from 'ethers';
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
