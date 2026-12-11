/** Local-only, allowlisted operation progress. */
const details=new Set(['reviewing-fees','recovering-notes','authorizing-fees','building-witness','screening','generating-proof','generating-fee-proof','opening-notes','generating-spend-proof','generating-payout-proof','simulating','awaiting-approval','submitting','confirming']);
export function readFamilyOperationStage(value){
 return typeof value?.operationStage==='string'&&details.has(value.operationStage)?value.operationStage:undefined;
}
export function reportFamilyOperationStage(listener,detail){
 if(typeof listener!=='function'||!details.has(detail))return;
 try{Promise.resolve(listener(Object.freeze({operationStage:detail}))).catch(()=>{});}catch{}
}
