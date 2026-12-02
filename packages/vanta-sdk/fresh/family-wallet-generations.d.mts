import type {FamilyReleaseContext} from './family-network.mjs';
import type {VantaHostAtomicStore} from './host-storage.mjs';
import type {FamilyExitHost,FamilyExitReview} from './family-exit-host.mjs';
import type {FamilyDepositHostOptions,VantaFamilyDepositHost} from './family-deposit-host.mjs';
import type {VantaFamilyEnhancedHostOptions} from './family-enhanced-host.mjs';
export interface FamilyGenerationSelection {networkId:string;generationId?:string;asset?:'native'|'token'|`0x${string}`;}
export interface SwapRecoveryCredit {creditId:string;amount:string;availableAt:number;status:'waiting'|'available'|'withdrawn'|'privately-claimed';recipient?:string;transactionHash?:string;}
export function createVantaFamilyGenerationWallet(options:{
 walletController:VantaFamilyEnhancedHostOptions['walletController'];
 getStore(context:FamilyReleaseContext):Promise<VantaHostAtomicStore>|VantaHostAtomicStore;
 getProviders(networkId:string):Promise<Pick<VantaFamilyEnhancedHostOptions,'provider'|'verificationProvider'>>|Pick<VantaFamilyEnhancedHostOptions,'provider'|'verificationProvider'>;
 artifactBaseUrl:string;fetcher?:typeof fetch;signal?:AbortSignal;onProgress?:(value:unknown)=>void;
 approveExit(review:FamilyExitReview):Promise<boolean>;
 submitTransaction(request:Readonly<{chainId:number;to:string;value:string;data:string}>):Promise<{transactionHash:string}>;
}):{
 generations():readonly Readonly<FamilyReleaseContext&{pools:readonly Readonly<{pool:string;asset:string;symbol:string;decimals:number;mode:'active'|'withdraw-only'}>[]}>[];
 openWithdrawal(selection:FamilyGenerationSelection):Promise<FamilyExitHost>;
 openScheduledRecovery(selection:FamilyGenerationSelection):Promise<{
   list():Promise<({legacy:true;transactionHash:string}|{unverified:true;transactionHash:string}|{transactionHash:string;slot:number;amount:string;recipient:string;spent:boolean;notBeforeEpoch:string})[]>;
   prepare(input:{transactionHash:string;slot:number;recipient:string;amount:string}):Promise<{chainId:number;to:string;value:string;data:string;deadline:number}>;
   dispose():void;
 }>;
 openSwapRecovery(selection:FamilyGenerationSelection):Promise<{
   list():Promise<{supported:boolean;credits:SwapRecoveryCredit[]}>;
   authorize(input:{creditId:string;recipient:string;amount:string;gasPayer:string}):Promise<{chainId:number;to:string;value:string;data:string;deadline:number}>;
 }>;
 openDeposit(selection:FamilyGenerationSelection&Pick<FamilyDepositHostOptions,'relayerUrl'|'walletAddress'|'getSession'|'approveDeposit'|'submitTransaction'|'authorizePartnerDeposit'>):Promise<VantaFamilyDepositHost>;
 dispose():void;
};
