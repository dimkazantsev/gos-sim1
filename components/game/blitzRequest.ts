import {supabase} from '@/lib/supabase';
import {coalesceInFlight} from './coalesceInFlight';

// ГОС.ID: an interrupted response does not prove the original answer was rejected.
// Never automatically replay a write after a transport timeout: a previous
// request may already have committed on the server.
export const BLITZ_RPC_TIMEOUT_MS=10_000;

export async function blitzBoundedRequest<T>(
 request:(signal:AbortSignal)=>PromiseLike<T>,
 timeoutMs=BLITZ_RPC_TIMEOUT_MS
):Promise<T>{
 const controller=new AbortController();
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const timeout=new Promise<T>((_,reject)=>{
   timer=setTimeout(()=>{
    controller.abort();
    reject(new Error('Сервер блиц-вопросов не ответил вовремя. Статус попытки необходимо проверить в истории.'));
   },timeoutMs);
  });
  return await Promise.race([Promise.resolve().then(()=>request(controller.signal)),timeout]);
 }finally{
  if(timer!==undefined)clearTimeout(timer);
 }
}

export type BlitzInboxCounts={pending:number;scheduled:number;answered:number};
const INVALIDATED_INBOX_COUNT=Symbol('invalidated Blitz inbox count');
type InboxCountResult=BlitzInboxCounts|typeof INVALIDATED_INBOX_COUNT|null;
const inboxCountRequests=new Map<string,Promise<InboxCountResult>>();
const inboxCountScope=(gameId:string,userId:string)=>gameId+':'+userId;

export function invalidateBlitzInboxCounts(gameId:string,userId:string){
 inboxCountRequests.delete(inboxCountScope(gameId,userId));
}

function readBlitzInboxCounts(gameId:string,userId:string):Promise<InboxCountResult>{
 // This RPC settles expired attempts before counting. Share a pending call
 // between the badge and archive, then discard it so the next check is fresh.
 const scope=inboxCountScope(gameId,userId);
 const request:Promise<InboxCountResult>=coalesceInFlight(inboxCountRequests,scope,()=>
  blitzBoundedRequest(signal=>supabase.rpc('blitz_inbox_counts',{p_game:gameId}).abortSignal(signal))
   .then(result=>{
    if(result.error)return null;
    return inboxCountRequests.get(scope)===request?result.data as BlitzInboxCounts|null:INVALIDATED_INBOX_COUNT;
   })
   .catch(()=>null)
 );
 return request;
}

export async function fetchBlitzInboxCounts(gameId:string,userId:string,mayReattach?:()=>boolean):Promise<BlitzInboxCounts|null>{
 let result=await readBlitzInboxCounts(gameId,userId);
 if(result===INVALIDATED_INBOX_COUNT&&mayReattach?.())result=await readBlitzInboxCounts(gameId,userId);
 return result===INVALIDATED_INBOX_COUNT?null:result;
}
