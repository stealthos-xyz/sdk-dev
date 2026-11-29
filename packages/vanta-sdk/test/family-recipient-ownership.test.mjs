import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeVantaFamilyReceivingAddress,decodeVantaFamilyReceivingAddress,requireLocallyVerifiedRecipient} from '../fresh/family-normal-address.mjs';
const word=n=>'0x'+n.toString(16).padStart(64,'0'),addr=n=>'0x'+n.toString(16).padStart(40,'0');
const own={schema:'vanta-family-note-recipient-v1',familyTag:word(1),chainId:6281971,genesisHash:word(2),generationId:word(3),setupId:word(4),pool:addr(5),asset:addr(0),masterPublicKey:word(6),viewingPublicKey:word(7)};
test('syntactically valid v1 keys are not evidence of external recipient ownership',()=>{
 assert.deepEqual(requireLocallyVerifiedRecipient({...own},own),own);
 for(const field of ['masterPublicKey','viewingPublicKey']){
  const changed={...own,[field]:word(8)};
  const parsed=decodeVantaFamilyReceivingAddress(encodeVantaFamilyReceivingAddress(changed));
  assert.deepEqual(parsed,changed);
  assert.throws(()=>requireLocallyVerifiedRecipient(parsed,own),/ownership proof is unavailable/);
 }
 assert.throws(()=>requireLocallyVerifiedRecipient(own,null),/ownership proof is unavailable/);
});
