export interface FamilyTokenApprovalRecord {
 readonly id:string; readonly amountAtomic:string; readonly data:string; readonly transactionHash?:string;
 readonly tagged?:true;
 readonly mode?:'calls'; readonly nonce?:string; readonly startBlock?:string; readonly phase?:'reserved'|'submitting';
}
export interface FamilyTokenApprovalJournal {
 read():Promise<FamilyTokenApprovalRecord|null>;
 reserve(amountAtomic:string,mode?:'calls',startBlock?:string,attemptId?:string):Promise<{record:FamilyTokenApprovalRecord;created:boolean}>;
 begin(expected:FamilyTokenApprovalRecord):Promise<FamilyTokenApprovalRecord>;
 observeNonce(expected:FamilyTokenApprovalRecord,nonce:string):Promise<FamilyTokenApprovalRecord>;
 attach(expected:FamilyTokenApprovalRecord,transactionHash:string):Promise<FamilyTokenApprovalRecord>;
 clear(expected:FamilyTokenApprovalRecord):Promise<void>;
 close():void;
}
export function createFamilyTokenApprovalJournal(input:{
 chainId:number;genesisHash:string;wallet:string;token:string;spender:string;
}):Promise<FamilyTokenApprovalJournal>;
