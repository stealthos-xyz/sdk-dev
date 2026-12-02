import {Interface, getAddress, hexlify, randomBytes, toQuantity} from 'ethers';
import {SDK_TRANSACTION_CONFIRMATIONS} from './transaction-confirmations.mjs';
import {walletTransactionHashHint} from './family-deposit-errors.mjs';
import {readFamilyLogWindow} from './family-rpc.mjs';

const tokenAbi = new Interface([
  'function approve(address,uint256) returns(bool)',
  'function allowance(address,address) view returns(uint256)',
  'event Approval(address indexed owner,address indexed spender,uint256 value)',
]);
const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/iu.test(value);
const quantity = value => typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]*)$/iu.test(value);
const sameHash = (a,b) => hash(a) && hash(b) && a.toLowerCase() === b.toLowerCase();
const sameAddress = (a,b) => typeof a === 'string' && getAddress(a) === getAddress(b);
const uncertain = () => Error('Token approval outcome is uncertain. Check the submitting wallet and reopen this deposit. For a direct approval, you can supply the transaction hash from wallet activity.');
const recoveryRequired = (message = uncertain().message) =>
  Object.assign(Error(message), {code:'TOKEN_APPROVAL_RECOVERY_REQUIRED'});
const invalid = () => Error('The wallet or chain returned inconsistent token approval evidence.');

export function approvalRpc(url) {
  return async (method,params) => {
    const response = await fetch(url,{method:'POST',credentials:'omit',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),
      signal:AbortSignal.timeout(10000)});
    const body = await response.text();
    if (!response.ok || body.length > 4*1024*1024) throw invalid();
    const value = JSON.parse(body);
    if (value?.jsonrpc !== '2.0' || value.id !== 1) throw invalid();
    if (value.error) {
      if (method==='eth_getLogs' && typeof value.error.message==='string')
        throw Object.assign(Error(value.error.message.slice(0,256)),{code:value.error.code});
      throw invalid();
    }
    if (!Object.hasOwn(value,'result')) throw invalid();
    return value.result;
  };
}

// An explicit Unknown Bundle ID is a non-signing probe for the status API.
// Discover support before reserving. Never switch transports after submission.
async function callsAvailable(walletRpc,chainId,wallet) {
  let capabilities;
  try { capabilities = await walletRpc('wallet_getCapabilities',[wallet,[toQuantity(chainId)]]); }
  catch { return false; }
  if (!capabilities?.[toQuantity(chainId)]) return false;
  try { await walletRpc('wallet_getCallsStatus',[hexlify(randomBytes(32))]); }
  catch (error) { return error?.code === 5730; }
  return false;
}

async function callsEvidence(walletRpc,saved,chainId) {
  let status;
  try { status = await walletRpc('wallet_getCallsStatus',[saved.id]); }
  catch {
    if (saved.transactionHash) return {transactionHash:saved.transactionHash};
    throw uncertain();
  }
  if (status?.version !== '2.0.0' || status.id !== saved.id || !quantity(status.chainId) ||
      BigInt(status.chainId) !== BigInt(chainId)) throw invalid();
  if (status.status === 100) return {pending:true};
  if (status.status === 400 && (status.receipts === undefined || (Array.isArray(status.receipts) && !status.receipts.length))) return {rejected:true};
  if (![200,500].includes(status.status) || status.receipts?.length !== 1 ||
      !hash(status.receipts[0]?.transactionHash)) throw uncertain();
  return {transactionHash:status.receipts[0].transactionHash.toLowerCase(),success:status.status === 200};
}

// Search canonical account nonces only after seeing this nonce in the exact
// original transaction. A pre-prompt pending nonce is not a signed identity.
async function minedAtNonce(rpc,wallet,nonce,head) {
  const count = async block => {
    const value = await rpc('eth_getTransactionCount',[wallet,toQuantity(block)]);
    if (!quantity(value)) throw invalid();
    return BigInt(value);
  };
  if (await count(head) <= nonce) return null;
  let low = 0n, high = head;
  while (low < high) {
    const mid = (low+high)/2n;
    if (await count(mid) > nonce) high = mid;
    else low = mid+1n;
  }
  const block = await rpc('eth_getBlockByNumber',[toQuantity(low),true]);
  if (!quantity(block?.number) || BigInt(block.number) !== low || !hash(block.hash) || !Array.isArray(block.transactions)) throw invalid();
  const matches = block.transactions.filter(tx => sameAddress(tx?.from,wallet) && quantity(tx?.nonce) && BigInt(tx.nonce) === nonce);
  if (matches.length !== 1 || !sameHash(matches[0].blockHash,block.hash) || !hash(matches[0].hash)) throw invalid();
  return matches[0].hash.toLowerCase();
}

async function confirmedReceipt(rpc,txHash) {
  const receipt = await rpc('eth_getTransactionReceipt',[txHash]);
  if (!receipt) return null;
  if (!sameHash(receipt.transactionHash,txHash) || !quantity(receipt.blockNumber) ||
      !hash(receipt.blockHash) || !['0x0','0x1'].includes(receipt.status)) throw invalid();
  const [block,head] = await Promise.all([rpc('eth_getBlockByNumber',[receipt.blockNumber,false]),rpc('eth_blockNumber',[])]);
  if (!quantity(head) || !quantity(block?.number) || BigInt(block.number) !== BigInt(receipt.blockNumber) ||
      !sameHash(block.hash,receipt.blockHash) || !Array.isArray(block.transactions) ||
      !block.transactions.some(h => sameHash(h,txHash))) throw invalid();
  return BigInt(head)-BigInt(block.number)+1n >= BigInt(SDK_TRANSACTION_CONFIRMATIONS) ? receipt : null;
}

export async function reconcileTokenApproval({journal,rpc,walletRpc,wallet,token,spender,chainId,genesisHash,
    amountAtomic,approvalTransactionHash,assertCurrent,assertCurrentSync,deadline,wait = () => new Promise(resolve => setTimeout(resolve,1500))}) {
  const pin = async () => {
    const [chain,genesis] = await Promise.all([rpc('eth_chainId',[]),rpc('eth_getBlockByNumber',['0x0',false])]);
    if (!quantity(chain) || BigInt(chain) !== BigInt(chainId) || !sameHash(genesis?.hash,genesisHash)) throw invalid();
  };
  const allowance = async (block='latest') => {
    const data = tokenAbi.encodeFunctionData('allowance',[wallet,spender]);
    const result = await rpc('eth_call',[{to:token,data},block]);
    return tokenAbi.decodeFunctionResult('allowance',result)[0];
  };
  const confirmedAllowance = async () => {
    const head = await rpc('eth_blockNumber',[]);
    if (!quantity(head)) throw invalid();
    const confirmed = BigInt(head) - BigInt(SDK_TRANSACTION_CONFIRMATIONS) + 1n;
    if (confirmed < 0n) return false;
    const balances = await Promise.all([allowance(toQuantity(confirmed)),allowance()]);
    return balances.every(value => value >= BigInt(amountAtomic));
  };
  const exact = (tx,data) => sameAddress(tx?.from,wallet) && sameAddress(tx?.to,token) &&
    quantity(tx?.chainId) && BigInt(tx.chainId) === BigInt(chainId) && quantity(tx.value) &&
    BigInt(tx.value) === 0n && (tx.input ?? tx.data)?.toLowerCase() === data;
  await pin();
  await assertCurrent();
  let saved = await journal.read();
  const corroborate = async txHash => {
    const [tx,receipt] = await Promise.all([rpc('eth_getTransactionByHash',[txHash]),confirmedReceipt(rpc,txHash)]);
    if (!sameHash(tx?.hash,txHash) || !exact(tx,saved.data))
      throw recoveryRequired('That transaction does not match the saved token approval. Check your wallet activity.');
    if (!receipt) throw recoveryRequired('The approval transaction has yet to reach two confirmations. Check again when it confirms.');
    if (!sameHash(tx.blockHash,receipt.blockHash) ||
        (saved.startBlock !== undefined && BigInt(receipt.blockNumber) <= BigInt(saved.startBlock)))
      throw recoveryRequired('That transaction does not match the saved token approval. Check your wallet activity.');
    if (saved.tagged && receipt.status === '0x1') {
      const event=tokenAbi.encodeEventLog('Approval',[wallet,spender,BigInt(saved.amountAtomic)]);
      if (!receipt.logs?.some(log=>!log.removed && sameAddress(log.address,token) &&
          sameHash(log.transactionHash,txHash) && sameHash(log.blockHash,receipt.blockHash) &&
          log.data?.toLowerCase()===event.data && log.topics?.length===event.topics.length &&
          event.topics.every((v,i)=>sameHash(v,log.topics[i])))) throw invalid();
    }
    const sufficient = receipt.status === '0x1' && await confirmedAllowance();
    await assertCurrent();
    // Older approvals have identical calldata across prompts. Only a unique
    // attempt tag binds a caller-supplied hash to this durable record.
    if (saved.tagged) await journal.clear(saved);
    if (receipt.status !== '0x1') throw Error('Token approval failed.');
    if (!sufficient) throw Error('Previous token approval confirmed but does not cover this amount. Review and approve the new amount.');
    return {transactionHash:txHash};
  };
  if (approvalTransactionHash !== undefined) {
    if (!hash(approvalTransactionHash)) throw recoveryRequired('Enter the approval transaction hash from the submitting wallet.');
    if (!saved || saved.mode || saved.transactionHash || saved.phase === 'reserved') throw invalid();
    return corroborate(approvalTransactionHash.toLowerCase());
  }
  if (saved?.tagged && !saved.transactionHash && saved.phase === 'submitting') {
    const height=await rpc('eth_blockNumber',[]);
    if (!quantity(height)) throw invalid();
    const confirmed=Number(BigInt(height))-SDK_TRANSACTION_CONFIRMATIONS+1;
    const topics=tokenAbi.encodeFilterTopics('Approval',[wallet,spender]);
    let from=Number(BigInt(saved.startBlock))+1,chunkBlocks=1000;
    while (from<=confirmed) {
      await assertCurrent();
      if (Date.now()/1000>=deadline) throw recoveryRequired();
      const window=await readFamilyLogWindow({fromBlock:from,anchorBlock:confirmed,chunkBlocks,
        read:(a,b)=>rpc('eth_getLogs',[{address:token,topics,fromBlock:toQuantity(a),toBlock:toQuantity(b)}])});
      for (const log of window.value) {
        if (log.removed || !hash(log.transactionHash)) continue;
        const tx=await rpc('eth_getTransactionByHash',[log.transactionHash]);
        if (exact(tx,saved.data)) return corroborate(log.transactionHash);
      }
      from=window.toBlock+1;chunkBlocks=window.chunkBlocks;
    }
  }
  if (saved && !saved.mode && !saved.transactionHash && saved.phase !== 'reserved' && await confirmedAllowance()) {
    await assertCurrent(); return {transactionHash:null};
  }
  if (!saved) {
    if (await allowance() >= BigInt(amountAtomic)) { await assertCurrent(); return {transactionHash:null}; }
    const mode = await callsAvailable(walletRpc,chainId,wallet) ? 'calls' : undefined;
    const startBlock = await rpc('eth_blockNumber',[]);
    if (!quantity(startBlock)) throw invalid();
    let attemptId;
    if (!mode) {
      const id = hexlify(randomBytes(32));
      const data = tokenAbi.encodeFunctionData('approve',[spender,BigInt(amountAtomic)])+id.slice(2);
      // Solidity ERC-20s accept trailing calldata. Strict tokens and RPCs
      // without simulation retain the existing standard approval transport.
      try {
        const answer = await rpc('eth_call',[{from:wallet,to:token,value:'0x0',data},'latest']);
        if (answer === tokenAbi.encodeFunctionResult('approve',[true])) attemptId = id;
      } catch {}
    }
    saved = (await journal.reserve(amountAtomic,mode,toQuantity(startBlock),attemptId)).record;
  }
  if (saved.phase === 'reserved') {
    // Multiple tabs may see an unstarted record. The durable transition grants
    // only one tab the right to prompt the wallet.
    if (saved.amountAtomic !== amountAtomic) {
      await journal.clear(saved);
      throw Error('An earlier review expired before its approval prompt. Review the deposit again.');
    }
    await assertCurrent();
    saved = await journal.begin(saved);
    let invoked = false;
    try {
      await assertCurrent();
      assertCurrentSync();
      invoked = true;
      if (saved.mode === 'calls') {
        const result = await walletRpc('wallet_sendCalls',[{version:'2.0.0',chainId:toQuantity(chainId),from:wallet,
          id:saved.id,atomicRequired:false,calls:[{to:token,data:saved.data,value:'0x0'}]}]);
        if (result?.id !== saved.id) throw uncertain();
      } else {
        const result = await walletRpc('eth_sendTransaction',[{chainId:toQuantity(chainId),from:wallet,to:token,data:saved.data,value:'0x0'}]);
        if (!hash(result)) throw uncertain();
        saved = await journal.attach(saved,result.toLowerCase());
      }
    } catch (error) {
      if (!invoked) { await journal.clear(saved); throw error; }
      // An error-supplied hash can corroborate allowance without identifying this attempt.
      if (!saved.mode && !saved.transactionHash) {
        const hint = walletTransactionHashHint(error);
        if (hint) return corroborate(hint);
      }
      if (!saved.mode && !saved.transactionHash) throw recoveryRequired();
    }
  }
  while (Date.now()/1000 < deadline) {
    await assertCurrent();
    let txHash = saved.transactionHash, expectedSuccess;
    if (saved.mode === 'calls') {
      const evidence = await callsEvidence(walletRpc,saved,chainId);
      if (evidence.rejected) {
        if (saved.transactionHash) throw invalid();
        await assertCurrent();
        await journal.clear(saved);
        throw Error('The wallet confirmed that the approval was never included and will not be retried. Review the deposit again.');
      }
      if (evidence.pending) { await wait(); continue; }
      if (txHash && !sameHash(txHash,evidence.transactionHash)) throw invalid();
      if (!txHash) saved = await journal.attach(saved,evidence.transactionHash);
      txHash = evidence.transactionHash;
      expectedSuccess = evidence.success;
    }
    if (!txHash) throw recoveryRequired();
    let receipt = await confirmedReceipt(rpc,txHash);
    if (!saved.mode) {
      let tx = await rpc('eth_getTransactionByHash',[txHash]);
      if (tx) {
        if (!sameHash(tx.hash,txHash) || !exact(tx,saved.data) || !quantity(tx.nonce)) throw invalid();
        if (saved.nonce === undefined) saved = await journal.observeNonce(saved,toQuantity(tx.nonce));
        if (BigInt(saved.nonce) !== BigInt(tx.nonce)) throw invalid();
      }
      if (!receipt && saved.nonce !== undefined) {
        const head = await rpc('eth_blockNumber',[]);
        if (!quantity(head)) throw invalid();
        const mined = await minedAtNonce(rpc,wallet,BigInt(saved.nonce),BigInt(head));
        if (mined && !sameHash(mined,txHash)) {
          txHash = mined;
          receipt = await confirmedReceipt(rpc,txHash);
          tx = await rpc('eth_getTransactionByHash',[txHash]);
          if (!sameHash(tx?.hash,txHash) || !sameAddress(tx.from,wallet) ||
              !quantity(tx.chainId) || BigInt(tx.chainId) !== BigInt(chainId) ||
              !quantity(tx.nonce) || BigInt(tx.nonce) !== BigInt(saved.nonce)) throw invalid();
          if (receipt && sameHash(tx.blockHash,receipt.blockHash) && !exact(tx,saved.data)) {
            await assertCurrent();
            await journal.clear(saved);
            throw Error('The wallet replaced the approval with a different confirmed transaction. Review the deposit again.');
          }
        }
      }
      if (receipt && (!tx || !exact(tx,saved.data) || !sameHash(tx.blockHash,receipt.blockHash))) throw invalid();
    }
    if (!receipt) { await wait(); continue; }
    const success = receipt.status === '0x1';
    if (saved.mode) {
      if (expectedSuccess !== undefined && success !== expectedSuccess) throw invalid();
      if (success) {
        const event = tokenAbi.encodeEventLog('Approval',[wallet,spender,BigInt(saved.amountAtomic)]);
        if (!receipt.logs?.some(log => !log.removed && sameHash(log.transactionHash,txHash) &&
          sameHash(log.blockHash,receipt.blockHash) && sameAddress(log.address,token) &&
          log.data?.toLowerCase() === event.data && log.topics?.length === event.topics.length &&
          event.topics.every((topic,i) => sameHash(log.topics[i],topic)))) throw invalid();
      }
    }
    const sufficient = success && await allowance() >= BigInt(amountAtomic);
    await assertCurrent();
    await journal.clear(saved);
    await assertCurrent();
    if (!success) throw Error('Token approval failed.');
    if (!sufficient) throw Error('Previous token approval confirmed but does not cover this amount. Review and approve the new amount.');
    return {transactionHash:txHash};
  }
  throw Error('Deposit review expired while confirming token approval. Review the deposit again.');
}
