import {getAddress, TypedDataEncoder, ZeroAddress} from 'ethers';
import {getConfirmedBlock} from './transaction-confirmations.mjs';
import {readFamilyLogRange, readFamilyLogWindow} from './family-rpc.mjs';
import {derivePrivateSwapOutputSigner, privateSwapOutputAbi as abi, privateSwapOutputDomain,
  privateSwapOutputEscrow, verifyPrivateSwapOutput} from './family-private-swap-output-wire.mjs';

const types = {PublicSwapWithdrawal: [
  {name:'creditId',type:'bytes32'}, {name:'asset',type:'address'}, {name:'amount',type:'uint128'},
  {name:'recipient',type:'address'}, {name:'gasPayer',type:'address'}, {name:'deadline',type:'uint64'},
]};

// The generation wallet supplies only locally compiled release and pool pins.
export function createSwapRecovery({provider, walletController, scope, pool}) {
  const wallet = walletController.requireWallet();
  const chainId = privateSwapOutputDomain(scope).chainId;
  const read = async (name,args,block) => abi.decodeFunctionResult(name, await provider.call({
    to:scope.gateway, data:abi.encodeFunctionData(name,args), blockTag:block.number,
  }));
  async function stable(block) {
    if (walletController.requireWallet() !== wallet || (await provider.getBlock(block.number))?.hash !== block.hash)
      throw Error('Wallet or chain changed. Refresh the swap credit.');
  }
  async function anchor() {
    const [network,genesis,block] = await Promise.all([provider.getNetwork(),provider.getBlock(0),getConfirmedBlock(provider)]);
    if (network.chainId !== BigInt(chainId) || genesis?.hash !== scope.genesisHash) throw Error('Wrong swap recovery network.');
    await verifyPrivateSwapOutput(provider,scope,pool.pool,pool.poolCodehash,block.number);
    return block;
  }
  async function ownedCredit(creditId,block) {
    const row = await read('credits',[creditId],block);
    if (row.amount === 0n || row.pool.toLowerCase() !== pool.pool) return null;
    const signer = await derivePrivateSwapOutputSigner(wallet,scope,row);
    if (signer.owner !== row.owner.toLowerCase()) return null;
    const [availableAt] = await read('publicWithdrawalAvailableAt',[creditId],block);
    if (availableAt <= 0n || availableAt > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Invalid swap withdrawal time.');
    return {row,signer,availableAt:Number(availableAt)};
  }
  return {
    async list() {
      const block = await anchor();
      try { await read('PUBLIC_WITHDRAWAL_DELAY',[],block); }
      catch (e) {
        if ((e.code === 'CALL_EXCEPTION' && e.data === '0x') || (e.code === 'BAD_DATA' && e.value === '0x'))
          return {supported:false,credits:[]};
        throw e;
      }
      const result = [];
      let fromBlock = pool.deploymentBlock, chunkBlocks = 1000;
      const topics = abi.encodeFilterTopics('PrivateSwapOutputReady',[null,pool.pool]);
      while (fromBlock <= block.number) {
        const window = await readFamilyLogWindow({fromBlock,anchorBlock:block.number,chunkBlocks,
          read:(fromBlock,toBlock)=>provider.getLogs({address:scope.gateway,topics,fromBlock,toBlock})});
        for (const log of window.value) {
          if (log.removed || log.address.toLowerCase() !== scope.gateway) throw Error('Swap history changed.');
          const event = abi.parseLog(log).args;
          const candidate = await derivePrivateSwapOutputSigner(wallet,scope,event);
          if (candidate.owner !== event.owner.toLowerCase()) continue;
          const credit = await ownedCredit(event.creditId,block);
          if (!credit || credit.row.salt !== event.salt || credit.row.amount !== event.amount ||
              privateSwapOutputEscrow(scope,credit.row) !== event.escrow.toLowerCase()) throw Error('Swap credit differs from its receipt.');
          let status = block.timestamp >= credit.availableAt ? 'available' : 'waiting';
          let transactionHash, recipient;
          if (credit.row.claimed) {
            const logs = await readFamilyLogRange(provider,{address:scope.gateway,topics:abi.encodeFilterTopics('PrivateSwapOutputWithdrawn',[event.creditId]),
              fromBlock:log.blockNumber,toBlock:block.number});
            if (logs.length > 1 || logs.some(l=>l.removed)) throw Error('Ambiguous swap withdrawal history.');
            if (logs.length) {
              const paid = abi.parseLog(logs[0]).args;
              if (paid.amount !== event.amount || paid.asset.toLowerCase() !== pool.asset) throw Error('Swap payout differs.');
              status = 'withdrawn'; transactionHash = logs[0].transactionHash; recipient = paid.recipient;
            } else {
              const claims=await readFamilyLogRange(provider,{address:scope.gateway,
                topics:abi.encodeFilterTopics('PrivateSwapOutputDeposited',[event.escrow,event.pool,event.creditId]),
                fromBlock:log.blockNumber,toBlock:block.number});
              if (claims.length!==1 || claims[0].removed) throw Error('Confirmed swap settlement receipt is unavailable.');
              status = 'privately-claimed';
            }
          }
          result.push({creditId:event.creditId,amount:credit.row.amount.toString(),availableAt:credit.availableAt,status,recipient,transactionHash});
        }
        fromBlock = window.toBlock + 1; chunkBlocks = window.chunkBlocks;
      }
      await stable(block);
      return {supported:true,credits:result};
    },
    async authorize({creditId,recipient,amount,gasPayer}) {
      const block = await anchor(), credit = await ownedCredit(creditId,block);
      if (!credit || credit.row.claimed || block.timestamp < credit.availableAt || credit.row.amount.toString() !== amount)
        throw Error('This swap credit is unavailable. Refresh before withdrawing.');
      const destination = getAddress(recipient);
      if ([ZeroAddress,scope.gateway,pool.pool,privateSwapOutputEscrow(scope,credit.row),pool.asset].includes(destination.toLowerCase()))
        throw Error('Choose a public receiving wallet.');
      const deadline = block.timestamp + 900;
      const from = getAddress(gasPayer);
      if (from === ZeroAddress) throw Error('Connect a gas wallet.');
      const message = {creditId,asset:pool.asset,amount:credit.row.amount,recipient:destination,gasPayer:from,deadline};
      await stable(block);
      const signature = credit.signer.sign(TypedDataEncoder.hash(privateSwapOutputDomain(scope),types,message));
      return {chainId,to:scope.gateway,value:'0x0',data:abi.encodeFunctionData('withdrawPublic',[creditId,destination,deadline,signature]),deadline};
    },
  };
}
