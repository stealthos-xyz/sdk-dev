import type {FamilyTokenApprovalJournal} from './family-token-approval-journal.mjs';
type Rpc = (method:string, params:unknown[]) => Promise<unknown>;
export function approvalRpc(url:string):Rpc;
export function reconcileTokenApproval(input:{
  journal:FamilyTokenApprovalJournal; rpc:Rpc; walletRpc:Rpc; wallet:string; token:string; spender:string;
  chainId:number; genesisHash:string; amountAtomic:string; approvalTransactionHash?:string; deadline:number;
  assertCurrent:()=>Promise<void>; assertCurrentSync:()=>void;
}):Promise<{transactionHash:null}|{transactionHash:string}>;
