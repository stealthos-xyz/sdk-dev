import test from 'node:test';
import assert from 'node:assert/strict';
import {createSerialWalletProvider} from '../browser/serial-wallet-provider.mjs';

const owner = '0x' + '11'.repeat(20);
const other = '0x' + '22'.repeat(20);
const chainId = '0x5fdaf3';
const networkId = 'eip155:6281971';
const hash = '0x' + 'ab'.repeat(32);
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise, resolve}; };
function fixture() {
  let active = 0;
  const native = {
    account: owner, chain: chainId, calls: [], gate: null, rejected: null, listeners: new Map(),
    async request(input) {
      assert.equal(this, native);
      assert.equal(active++, 0, 'native bridge cannot overlap requests');
      this.calls.push(input.method);
      try {
        if (this.gate && input.method === 'eth_accounts') await this.gate.promise;
        if (input.method === 'eth_accounts') return [this.account];
        if (input.method === 'eth_chainId') return this.chain;
        if (this.rejected) throw this.rejected;
        return hash;
      } finally { active--; }
    },
    on(name, listener) { assert.equal(this, native); this.listeners.set(name, listener); },
    removeListener(name, listener) { assert.equal(this, native); if(this.listeners.get(name) === listener) this.listeners.delete(name); },
  };
  return native;
}
const sign = {method: 'personal_sign', params: ['0x1234', owner]};
const tx = {method: 'eth_sendTransaction', params: [{from: owner, to: other, chainId, value: '0x1'}]};
const batch = {method: 'wallet_sendCalls', params: [{from: owner, chainId, calls: []}]};

test('native MyDoge bridge serializes all requests across clients and preserves results', async () => {
  const native = fixture();
  const a = createSerialWalletProvider(native, networkId), b = createSerialWalletProvider(native, networkId);
  const results = await Promise.all([a.request({method: 'eth_accounts'}), b.request({method: 'eth_chainId'}), a.request(sign), b.request(tx), a.request(batch)]);
  assert.deepEqual(results, [[owner], chainId, hash, hash, hash]);
  assert.deepEqual(native.calls, ['eth_accounts','eth_chainId','eth_accounts','eth_chainId','personal_sign','eth_accounts','eth_chainId','eth_sendTransaction','eth_accounts','eth_chainId','wallet_sendCalls']);
});
test('missing native account events cannot authorize a different wallet or chain', async () => {
  const native = fixture(), adapter = createSerialWalletProvider(native, networkId);
  native.account = other;
  await assert.rejects(adapter.request(sign), {code: 4901});
  native.account = owner; native.chain = '0x1';
  await assert.rejects(adapter.request(tx), {code: 4901});
  native.chain = chainId;
  await assert.rejects(adapter.request({method:'wallet_sendCalls', params:[{from:owner,chainId:'0x1'}]}), {code:4901});
  assert.ok(!native.calls.some(method => ['personal_sign','eth_sendTransaction','wallet_sendCalls'].includes(method)));
  assert.equal(await adapter.request(tx), hash);
});
test('lock/dispose invalidates queued approvals; rejection is not retried', async () => {
  const native = fixture(), adapter = createSerialWalletProvider(native, networkId);
  native.gate = deferred();
  const pendingRead = adapter.request({method:'eth_accounts'});
  const pendingSign = adapter.request(sign);
  const pendingTx = adapter.request(tx);
  await Promise.resolve();
  adapter.invalidate();
  native.gate.resolve();
  await Promise.all([pendingRead,pendingSign,pendingTx].map(p => assert.rejects(p,{code:4901})));
  assert.deepEqual(native.calls,['eth_accounts']);
  native.gate = null;
  native.rejected = Object.assign(Error('native rejection'),{code:4001});
  await assert.rejects(adapter.request(tx), error => error === native.rejected);
  assert.equal(native.calls.filter(method => method === 'eth_sendTransaction').length, 1);
  native.rejected = null;
  assert.equal(await adapter.request(tx),hash);
  adapter.dispose();
  await assert.rejects(adapter.request(sign),{code:4901});
});
test('wallet lifecycle listeners are forwarded with their original receiver', () => {
  const native = fixture(), adapter = createSerialWalletProvider(native, networkId);
  const listener = () => adapter.invalidate();
  adapter.on('accountsChanged',listener);
  assert.equal(native.listeners.get('accountsChanged'),listener);
  adapter.removeListener('accountsChanged',listener);
  assert.equal(native.listeners.size,0);
});
