// MyDoge native WebViews permit only one wallet request at a time.
// Share the queue across SDK clients using the same selected provider; never
// retry an approval or select a different provider behind the host's back.
const tails = new WeakMap();
const address = /^0x[0-9a-f]{40}$/iu;
const quantity = /^0x[0-9a-f]+$/iu;
const contextError = () => Object.assign(Error('Wallet account or network changed. Reconnect the selected wallet.'), {code: 4901});

export function createSerialWalletProvider(provider, networkId) {
  if (!provider || typeof provider.request !== 'function' || !/^eip155:[1-9][0-9]*$/u.test(networkId))
    throw TypeError('A selected EIP-1193 provider and EVM network are required.');
  const chainId = BigInt(networkId.slice(7));
  let revision = 0, disposed = false;
  const checkLive = started => {
    if (disposed || started !== revision) throw contextError();
  };
  async function assertContext(request, started) {
    const tx = request.params?.[0];
    const signer = request.method === 'personal_sign' ? request.params?.[1] : tx?.from;
    if (typeof signer !== 'string' || !address.test(signer) ||
        (request.method !== 'personal_sign' && tx?.chainId !== undefined &&
         (typeof tx.chainId !== 'string' || !quantity.test(tx.chainId) || BigInt(tx.chainId) !== chainId)))
      throw contextError();
    const accounts = await provider.request({method: 'eth_accounts'});
    checkLive(started);
    const chain = await provider.request({method: 'eth_chainId'});
    checkLive(started);
    if (!Array.isArray(accounts) || typeof accounts[0] !== 'string' ||
        accounts[0].toLowerCase() !== signer.toLowerCase() ||
        typeof chain !== 'string' || !quantity.test(chain) || BigInt(chain) !== chainId)
      throw contextError();
  }
  return Object.freeze({
    request(request) {
      const started = revision;
      const pending = (tails.get(provider) ?? Promise.resolve()).then(async () => {
        checkLive(started);
        const broadcast = request.method === 'eth_sendTransaction' || request.method === 'wallet_sendCalls';
        if (broadcast || request.method === 'personal_sign') await assertContext(request, started);
        checkLive(started);
        const result = await provider.request(request);
        // A known broadcast result must remain available for reconciliation.
        if (!broadcast) checkLive(started);
        return result;
      });
      tails.set(provider, pending.catch(() => {}));
      return pending;
    },
    ...(typeof provider.on === 'function' ? {on: provider.on.bind(provider)} : {}),
    ...(typeof provider.removeListener === 'function' ? {removeListener: provider.removeListener.bind(provider)} : {}),
    invalidate() { revision++; },
    dispose() { disposed = true; revision++; },
  });
}
