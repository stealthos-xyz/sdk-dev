import {requireFamilyRecipientForPool} from './family-normal-address.mjs';

export async function verifyNormalFeeRecipients({routes,amounts,partnerHandle,resources,resolve}){
 if(!Array.isArray(routes)||routes.length!==3)throw Error('Private transfer: Fee recipient routes are missing.');
 const handles=['protocol.stealth',partnerHandle,'relayer.stealth'];
 await Promise.all(amounts.map(async(amount,index)=>{
  if(amount===0n)return;
  const route=routes[index],recipient=requireFamilyRecipientForPool(route?.recipient,resources);
  const verified=await resolve(handles[index]);
  if(BigInt(recipient.masterPublicKey)!==verified.collectorMpk||recipient.viewingPublicKey!==verified.viewingPublicKey||
    BigInt(route.masterPublicKey)!==verified.collectorMpk||BigInt(index===1?route.receiverSalt:route.collectorSalt)!==verified.receiverSalt||
    (route.handleId!==undefined&&BigInt(route.handleId)!==BigInt(verified.handleId)))
   throw Error('Private transfer: Fee recipient differs from the confirmed registry route.');
 }));
}
