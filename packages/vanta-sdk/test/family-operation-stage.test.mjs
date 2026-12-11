import test from 'node:test';import assert from 'node:assert/strict';
import {readFamilyOperationStage,reportFamilyOperationStage} from '../fresh/family-operation-stage.mjs';
test('fixed operation-stage events contain no transaction or witness data',()=>{
 const events=[];reportFamilyOperationStage(e=>events.push(e),'generating-spend-proof');
 assert.deepEqual(events,[{operationStage:'generating-spend-proof'}]);assert.ok(Object.isFrozen(events[0]));
 assert.equal(readFamilyOperationStage({operationStage:'generating-spend-proof',secret:'fixture'}),'generating-spend-proof');
 assert.equal(readFamilyOperationStage({operationStage:'private witness'}),undefined);
 reportFamilyOperationStage(()=>{throw Error('observer')},'submitting');reportFamilyOperationStage(()=>Promise.reject(Error('observer')),'submitting');
});
