import type {VantaOperationDetail} from '../api/developer.d.mts';
export function readFamilyOperationStage(value:unknown):VantaOperationDetail|undefined;
export function reportFamilyOperationStage(listener:((event:unknown)=>unknown)|undefined,detail:VantaOperationDetail):void;
