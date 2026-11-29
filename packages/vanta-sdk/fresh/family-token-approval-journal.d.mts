export interface FamilyTokenApprovalRecord {
 readonly id:string; readonly amountAtomic:string; readonly data:string; readonly transactionHash?:string;
}
export interface FamilyTokenApprovalJournal {
 read():Promise<FamilyTokenApprovalRecord|null>;
 reserve(amountAtomic:string):Promise<{record:FamilyTokenApprovalRecord;created:boolean}>;
 attach(expected:FamilyTokenApprovalRecord,transactionHash:string):Promise<FamilyTokenApprovalRecord>;
 clear(expected:FamilyTokenApprovalRecord):Promise<void>;
 close():void;
}
export function createFamilyTokenApprovalJournal(input:{
 chainId:number;genesisHash:string;wallet:string;token:string;spender:string;
}):Promise<FamilyTokenApprovalJournal>;
