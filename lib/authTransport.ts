/** Classify Auth failures before translated messages reach the entry form. */
export function isTransientAuthError(value:unknown):boolean{
 const error=value&&typeof value==='object'?value as {status?:unknown;code?:unknown;message?:unknown}:{};
 const status=typeof error.status==='number'?error.status:undefined;
 // A fully elapsed request deadline is not retried automatically: it may
 // have completed upstream. Another password POST could create a session
 // and consume a free-tier Auth request without repairing the first one.
 if(/^Сервер авторизации не ответил за \d+ секунд\./.test(String(error.message||'')))return false;
 if(status!==undefined&&status>=400&&status<500)return status===408;
 if(status===0||(status!==undefined&&status>=500))return true;
 const detail=[error.code,error.message,typeof value==='string'?value:''].filter(Boolean).join(' ');
 return /\b5\d\d\b|request_timeout|context (?:deadline exceeded|canceled)|timeout|temporarily unavailable|fetch failed|failed to fetch|network|Нет ответа от сервера|Сервер.*(?:не ответил|не отвечает|недоступен)/i.test(detail);
}

// Supabase Auth responses can be delayed by the user's network or proxy.
// Do not multiply requests during an intermittent outage.
export const AUTH_REQUEST_TIMEOUT_MS=30000;
export const AUTH_PASSWORD_TIMEOUT_MS=45000;
export function isPasswordAuthRequest(input:RequestInfo|URL,init?:RequestInit):boolean{
 const href=typeof input==='string'?input:input instanceof URL?input.href:input.url;
 const method=init?.method||(typeof input==='object'&&'method' in input?input.method:'GET');
 return method.toUpperCase()==='POST'&&/\/auth\/v1\/token\?(?:[^#]*&)?grant_type=password(?:[&#]|$)/.test(href);
}

/** setSession() verifies its fresh token through GET /user as well as /token. */
export function isAuthVerificationRequest(input:RequestInfo|URL,init?:RequestInit):boolean{
 const href=typeof input==='string'?input:input instanceof URL?input.href:input.url;
 const method=init?.method||(typeof input==='object'&&'method' in input?input.method:'GET');
 return method.toUpperCase()==='GET'&&/\/auth\/v1\/user(?:[?#]|$)/.test(href);
}

/** Read only small entry responses under the same deadline as their fetch. */
export async function readEntryResponse(response:Response,signal:AbortSignal):Promise<Response>{
 // Browsers may expose an empty ReadableStream even for HTTP 204/205/304.
 // Reconstructing such a response with an ArrayBuffer throws a TypeError.
 if(response.status===204||response.status===205||response.status===304||!response.body)return response;
 try{return new Response(await response.arrayBuffer(),response)}
 catch(error){
  // A received service restriction remains authoritative even if its body stalls.
  if(signal.aborted&&response.status===402)return new Response('{"code":"exceeded_project_quota","message":"Payment Required"}',response);
  if(signal.aborted&&response.status===429)return new Response('{"code":"RATE_LIMITED","message":"Too many requests"}',response);
  throw error;
 }
}

async function fetchWithTimeout(input:RequestInfo|URL,init:RequestInit|undefined,transport:typeof fetch,limit:number,timeoutMessage:string):Promise<Response>{
 const controller=new AbortController();
 const signals=[init?.signal,typeof input==='object'&&'signal' in input?input.signal:null].filter((value):value is AbortSignal=>!!value);
 const abort=()=>controller.abort();
 for(const signal of signals){if(signal.aborted){abort();break;}signal.addEventListener('abort',abort,{once:true});}
 let timedOut=false;
 const timer=setTimeout(()=>{timedOut=true;controller.abort()},limit);
 try{return await readEntryResponse(await transport(input,{...init,signal:controller.signal}),controller.signal)}
 catch(error){if(timedOut)throw new Error(timeoutMessage);throw error}
 finally{clearTimeout(timer);for(const signal of signals)signal.removeEventListener('abort',abort);}
}

export function fetchWithAuthTimeout(input:RequestInfo|URL,init?:RequestInit,transport:typeof fetch=fetch):Promise<Response>{
 const limit=isPasswordAuthRequest(input,init)?AUTH_PASSWORD_TIMEOUT_MS:AUTH_REQUEST_TIMEOUT_MS;
 return fetchWithTimeout(input,init,transport,limit,'Сервер авторизации не ответил за '+(limit/1000)+' секунд. Повторите вход.');
}

const GAME_ENTRY_TIMEOUT_MS=30000;
export function fetchWithGameEntryTimeout(input:RequestInfo|URL,init?:RequestInit,transport:typeof fetch=fetch):Promise<Response>{
 return fetchWithTimeout(input,init,transport,GAME_ENTRY_TIMEOUT_MS,
  'Сервер игровых данных не ответил за '+(GAME_ENTRY_TIMEOUT_MS/1000)+' секунд. Проверьте соединение и повторите вход.');
}
