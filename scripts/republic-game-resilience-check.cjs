/* Executes the actual client hook with deterministic simulated Supabase I/O.
 * No database, browser server, session credentials, or external writes are used. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
// Compile once while keeping each simulated tab's execution isolated.
const compiledFixtures=new Map();
function compileFixture(relativePath){
 if(!compiledFixtures.has(relativePath))compiledFixtures.set(relativePath,
  ts.transpileModule(fs.readFileSync(path.join(root,relativePath),'utf8'),{
   compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText);
 return compiledFixtures.get(relativePath);
}
const code=compileFixture('components/game/useRepublicGame.ts');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};}

function harness({effects=false,compiledCode=code}={}){
 const slots=[],pendingEffects=[],channels=[],timers=new Map(),listeners=new Map(),counts=new Map(),holds=new Map(),failures=new Set(),failureCodes=new Map(),failureStatuses=new Map();
 let roomLeaveHold=null,assetHold=null,quotaAssetPath=null;
 let cursor=0,dirty=false,revision=1,user='teacher-a',memberKind='teacher',gameId='game-a',authCallback,authError=null,clock=0,requests=0,disposed=false,recorders=0,stoppedTracks=0,withBallots=false,assetPaths=false,signed=0,activeSigns=0,peakSigns=0,batchCalls=0;
 let realtimeConnected=false;
 let virtualNow=Date.parse('2026-10-26T00:00:00Z'),responseBytes=0,aborted=0,ignoreAbort=false,failFuturePresenceTrack=false;
 const started=new Map(),notices=[],docListeners=new Map(),fixtures=new Map(),queryLog=[],rpcFailures=new Map(),assetRequests=[];
 const assetUrl=objectPath=>objectPath.includes('/avatars/perf-')
  ?'https://example.invalid/'+objectPath:'https://example.invalid/media';
 async function recordAssetRequest(bucket,paths,batch){
  assetRequests.push({bucket,paths:[...paths],batch});
  signed+=paths.length;
  activeSigns++;
  peakSigns=Math.max(peakSigns,activeSigns);
  await (assetHold?.promise||tick());
  activeSigns--;
 }
 class ClockDate extends Date{constructor(...args){super(...(args.length?args:[virtualNow]));}static now(){return virtualNow;}}
 const permission=deferred(),mediaSend=deferred();
 class Recorder{constructor(){recorders++;this.state='inactive';}static isTypeSupported(){return false;}start(){this.state='recording';}stop(){this.state='inactive';this.onstop?.();}}
 const redirects=[];
 const react={
  useState(initial){const i=cursor++;if(!slots[i])slots[i]={value:typeof initial==='function'?initial():initial};return[slots[i].value,next=>{const value=typeof next==='function'?next(slots[i].value):next;if(!Object.is(value,slots[i].value)){slots[i].value=value;dirty=true;}}];},
  useRef(initial){const i=cursor++;return(slots[i]??={value:{current:initial}}).value;},
  useMemo(fn){cursor++;return fn();},
  useEffect(effect,deps){const i=cursor++,old=slots[i];if(!old||!deps||deps.some((v,j)=>!Object.is(v,old.deps?.[j]))){slots[i]={deps,cleanup:old?.cleanup};if(effects)pendingEffects.push(()=>{slots[i].cleanup?.();slots[i].cleanup=effect();});}}
 };
 const supabase={
  auth:{
   getSession:async()=>{requests++;if(authError)throw authError;return{data:{session:user?{user:{id:user}}:null},error:null};},
   onAuthStateChange(callback){authCallback=callback;return{data:{subscription:{unsubscribe(){if(authCallback===callback)authCallback=undefined;}}}};},
   signOut:async()=>{user=null;authCallback?.('SIGNED_OUT',null);return{error:null};}
  },
  realtime:{setAuth:async()=>{}},
  channel(topic,options){const handlers=[],presence={tracks:0,untracks:0,payloads:[],result:failFuturePresenceTrack?'error':'ok',nextHold:null,heldTrack:null};const channel={topic,options,presence,on(kind,filter,callback){handlers.push({kind,filter,callback});return this;},subscribe(callback){this.statusCallback=callback;callback?.('SUBSCRIBED');return this;},track:async payload=>{presence.tracks++;presence.payloads.push(payload);if(presence.nextHold){const hold=presence.nextHold;presence.nextHold=null;presence.heldTrack=hold;await hold.promise;presence.heldTrack=null;}return presence.result;},untrack:async()=>{presence.untracks++;return 'ok';},handlers};channels.push(channel);return channel;},
  removeChannel:async channel=>{const hold=roomLeaveHold;if(hold)await hold.promise;const index=channels.indexOf(channel);if(index!==-1)channels.splice(index,1);},
  from(table){
   requests++;const number=(counts.get(table)||0)+1;counts.set(table,number);
   const snapshot={revision,user,gameId,memberKind},fixtureSnapshot=fixtures.has(table)?JSON.parse(JSON.stringify(fixtures.get(table))):null;
   const query={singleRow:false,eqs:{},ins:{},upsert(){started.set('write:'+table,(started.get('write:'+table)||0)+1);return Promise.resolve({data:null,error:null});},insert(){started.set('write:'+table,(started.get('write:'+table)||0)+1);return Promise.resolve({data:null,error:null});},select(columns='*'){this.columns=columns;return this;},order(){return this;},limit(){return this;},eq(key,value){this.eqs[key]=value;return this;},single(){this.singleRow=true;return this;},maybeSingle(){this.singleRow=true;return this;},in(key,values){this.ins[key]=values;return this;},abortSignal(signal){this.signal=signal;signal.addEventListener('abort',()=>{aborted++},{once:true});return this;},
    async then(resolve,reject){try{
     started.set(table,(started.get(table)||0)+1);
     queryLog.push({table,columns:this.columns||'*',eqs:{...this.eqs},ins:{...this.ins},at:virtualNow});
     const wait=holds.get(table+':'+number)?.promise;
     if(wait&&this.signal&&!ignoreAbort)await Promise.race([wait,new Promise((_,fail)=>this.signal.addEventListener('abort',()=>fail(new Error('simulated abort')),{once:true}))]);
     else await wait;
     const id=this.eqs.game_id||snapshot.gameId;
     let data=[];
     if(table==='games')data={id:this.eqs.id||snapshot.gameId,current_round:snapshot.revision,title:'revision-'+snapshot.revision};
     if(table==='game_members'){const member={game_id:id,user_id:snapshot.user,full_name:snapshot.user,kind:snapshot.user==='teacher-a'?snapshot.memberKind:'student'};data=this.singleRow?member:[member];}
     if(table==='state_metrics')data=[{id:'metric',game_id:id,value:snapshot.revision}];
     if(withBallots&&table==='game_votes')data=[{id:'vote',game_id:id}];
     if(withBallots&&table==='game_ballots')data=[{id:'ballot-'+snapshot.revision,user_id:snapshot.user}];
     if(withBallots&&table==='game_evaluations')data=[{id:'evaluation-'+snapshot.revision,user_id:snapshot.user}];
     if(withBallots&&table==='game_crises')data=[{id:'crisis-'+snapshot.revision,game_id:id}];
     if(withBallots&&table==='game_documents')data=[{id:'document-'+snapshot.revision,game_id:id,created_by:snapshot.user}];
     if(table==='game_parties')data=[{id:'party-'+snapshot.revision,game_id:id,name:'party-'+snapshot.revision,...(assetPaths?{logo_path:id+'/parties/logo.png'}:{})}];
      if(table==='party_documents'&&assetPaths)data=Array.from({length:12},(_,i)=>({id:'doc-'+i,game_id:id,party_id:'party-1',doc_kind:'program',storage_path:id+'/docs/doc-'+i+'.pdf',created_at:'2026-10-16T00:00:00Z'}));
      if(table==='game_profiles'&&assetPaths)data=[{game_id:id,user_id:snapshot.user,avatar_path:'teacher-assets/'+snapshot.user+'/avatar-fixture.webp',signature_path:'teacher-assets/'+snapshot.user+'/signature-fixture.png'}];
     if(table==='political_posts')data=[{id:'post-'+snapshot.revision,game_id:id,title:'post-'+snapshot.revision}];
     if(table==='chat_channels')data=[{id:'channel-a',game_id:id,name:'Общий чат',kind:'public'}];
     if(table==='chat_messages')data=[{id:'message-'+snapshot.revision,game_id:id,channel_id:this.eqs.channel_id||'channel-a',text:'message-'+snapshot.revision,created_at:'2026-10-08T10:00:00Z'}];
     if(fixtureSnapshot){data=fixtureSnapshot.filter(row=>Object.entries(this.eqs).every(([key,value])=>row[key]===value)&&Object.entries(this.ins).every(([key,values])=>values.includes(row[key])));if(this.singleRow)data=data[0]||null;}
     // Emulate PostgREST column projection for the changed formal document path.
     if(['formal_documents','game_members','game_parties','game_profiles'].includes(table)&&Array.isArray(data)&&this.columns&&this.columns!=='*'){
      const fields=this.columns.split(',').map(field=>field.trim());
      data=data.map(row=>Object.fromEntries(fields.filter(field=>field in row).map(field=>[field,row[field]])));
     }
     const result=failures.has(table)?{data:null,error:{message:'simulated read outage '+table,code:failureCodes.get(table)},status:failureStatuses.get(table)}:{data,error:null};
     responseBytes+=Buffer.byteLength(JSON.stringify(result));resolve(result);
    }catch(error){reject(error);}}
   };return query;
  },
  rpc(name,args){
   // Match the real PostgREST lazy thenable, including AbortSignal support.
   let promise,signal;
   const run=()=>promise??=(async()=>{
    if(signal?.aborted&&!ignoreAbort)throw new Error('simulated abort');
    const read=supabase.rpcImpl(name,args);
    if(!signal||ignoreAbort)return read;
    let onAbort;
    try{return await Promise.race([read,new Promise((_,fail)=>{onAbort=()=>fail(new Error('simulated abort'));signal.addEventListener('abort',onAbort,{once:true});if(signal.aborted)onAbort();})]);}
    finally{if(onAbort)signal.removeEventListener('abort',onAbort);}
   })();
   return{abortSignal(value){signal=value;signal.addEventListener('abort',()=>{aborted++},{once:true});return this;},then(resolve,reject){return run().then(resolve,reject);}};
  },
  rpcImpl:async(name,args)=>{
   requests++;
   started.set('rpc:'+name,(started.get('rpc:'+name)||0)+1);
   if(rpcFailures.has(name))return{data:null,error:{code:rpcFailures.get(name),message:'simulated RPC failure '+name}};
   if(name==='get_formal_registry_projection'){
    // The server-side snapshot is captured before a synthetic delayed response.
    // This lets recovery tests exercise stale responses and per-ID invalidation.
    const id=args.p_game_id,ids=args.p_document_ids;
    const read=table=>fixtures.has(table)
     ?JSON.parse(JSON.stringify(fixtures.get(table))).filter(row=>row.game_id===id&&
       (ids===null||ids===undefined||ids.includes(table==='formal_documents'?row.id:row.document_id)))
     :[];
    const documents=read('formal_documents').sort((a,b)=>String(b.updated_at).localeCompare(String(a.updated_at)));
    const history=read('formal_document_history').sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
    const number=(counts.get('formal_registry')||0)+1;counts.set('formal_registry',number);
    queryLog.push({table:'rpc:get_formal_registry_projection',eqs:{game_id:id},ins:{document_ids:ids}});
    await holds.get('formal_registry:'+number)?.promise;
    const broken=['formal_documents','formal_document_history'].find(table=>failures.has(table));
    if(broken)return{data:null,error:{message:'simulated read outage '+broken,code:failureCodes.get(broken)||'PGRST123'},status:400};
    return{data:{documents,history},error:null,status:200};
   }
   if(name==='get_chat_pins_projection'){
    // Model a bounded, joined RPC response so the 100-client test observes
    // exactly the transport used by the actual hook, not a legacy table read.
    const rows=fixtures.has('chat_pins')?JSON.parse(JSON.stringify(fixtures.get('chat_pins'))):[];
    const pins=rows.filter(row=>row.channel_id===args.p_channel_id)
     .sort((a,b)=>String(b.pinned_at).localeCompare(String(a.pinned_at))).slice(0,12);
    const ids=new Set(pins.map(row=>row.message_id));
    const allMessages=fixtures.has('chat_messages')?JSON.parse(JSON.stringify(fixtures.get('chat_messages')))
     :[{id:'message-'+revision,game_id:gameId,channel_id:args.p_channel_id,text:'message-'+revision,created_at:'2026-10-08T10:00:00Z'}];
    const messages=allMessages.filter(row=>row.channel_id===args.p_channel_id&&ids.has(row.id));
    return{data:{pins,messages},error:null,status:200};
   }
   if(name==='get_impact_engine_projection'){
    const id=args.p_game_id;
    const read=(table,defaultRows)=>fixtures.has(table)
     ?JSON.parse(JSON.stringify(fixtures.get(table))).filter(row=>row.game_id===id)
     :defaultRows;
    const broken=['impact_rules','impact_ledger'].find(table=>failures.has(table));
    if(broken)return{data:null,error:{message:'simulated read outage '+broken,code:failureCodes.get(broken)||'PGRST123'},status:400};
    return{data:{
     rules:read('impact_rules',[{id:'impact-rule',game_id:id,priority:1,enabled:true}]).sort((a,b)=>a.priority-b.priority),
     ledger:read('impact_ledger',[]).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,500)
    },error:null,status:200};
   }
   if(name==='get_political_wall_projection'||name==='get_political_wall_page'){
    const snapshot={revision,user,gameId},id=args.p_game_id;
    const n=(counts.get('political_wall')||0)+1;counts.set('political_wall',n);
    await holds.get('political_wall:'+n)?.promise;
    // An entire PostgreSQL projection fails if one of its SELECTs fails.
    const broken=['political_posts','political_post_media','political_post_formal_links','state_metric_history','party_support_history','state_metrics'].find(table=>failures.has(table));
    if(broken)return{data:null,error:{message:'simulated read outage '+broken,code:failureCodes.get(broken)||'PGRST123'},status:400};
    const fixtureRows=(table,defaults)=>fixtures.has(table)
     ?JSON.parse(JSON.stringify(fixtures.get(table))).filter(row=>row.game_id===id)
     :defaults;
    if(name==='get_political_wall_page'&&args.p_cursor_id&&fixtures.has('qa_political_older'))
     return{data:{posts:fixtureRows('qa_political_older',[]),media:[],formal_links:[],has_more:false},error:null,status:200};
    return{data:{
     posts:fixtureRows('political_posts',[{id:'post-'+snapshot.revision,game_id:id,title:'post-'+snapshot.revision}]),
     media:fixtureRows('political_post_media',[]),
     formal_links:fixtureRows('political_post_formal_links',[]),
     metric_history:fixtureRows('state_metric_history',[]),
     support_history:fixtureRows('party_support_history',[]),
     metrics:fixtureRows('state_metrics',[{id:'metric',game_id:id,value:snapshot.revision}]),
     has_more:fixtures.has('qa_political_older'),total_posts:fixtureRows('political_posts',[{id:'post-'+snapshot.revision,game_id:id}]).length,
     actor_options:[]
    },error:null,status:200};
   }
   if(name==='get_party_representation_projection'){
    const id=args.p_game_id;
    const rows=table=>fixtures.has(table)
     ?JSON.parse(JSON.stringify(fixtures.get(table))).filter(item=>item.game_id===id)
     :[];
    return {data:{
     invitations:rows('party_invitations').sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))),
     mandates:rows('party_member_mandates'),
     agreements:rows('party_agreements').sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)))
    },error:null,status:200};
   }
   if(name==='get_game_bootstrap_v2'||name==='get_game_bootstrap_v3'||name==='get_game_entry_v4'||name==='get_game_entry_v5'){
    const snapshot={revision,user,gameId,memberKind},id=args.p_game_id;
    // A v4 call is rejected server-side if current game membership is lost.
    if((name==='get_game_entry_v4'||name==='get_game_entry_v5')&&failures.has('game_members'))
     return{data:null,error:{message:'simulated revoked membership',code:failureCodes.get('game_members')||'42501'},status:403};
    const num=(counts.get('games')||0)+1;counts.set('games',num);
    await holds.get('games:'+num)?.promise;
    const bundled=['games','state_metrics','game_events','chat_channels','game_stages','game_votes','game_evaluations','game_crises','game_documents','game_profiles','formal_documents'];
    const broken=bundled.filter(table=>name!=='get_game_entry_v5'||!['game_events','game_evaluations','game_documents'].includes(table)).find(table=>failures.has(table));
    if(broken)return{data:null,error:{message:'simulated read outage '+broken,code:failureCodes.get(broken)||'PGRST123'},status:400};
    const game={id,current_round:snapshot.revision,title:'revision-'+snapshot.revision};
    const fixtureRows=(table,defaults)=>{
     if(!fixtures.has(table))return defaults;
     return JSON.parse(JSON.stringify(fixtures.get(table))).filter(row=>row.game_id===id);
    };
    const projection={
     game,metrics:fixtureRows('state_metrics',[{id:'metric',game_id:id,value:snapshot.revision}]),events:fixtureRows('game_events',[]),
     channels:fixtureRows('chat_channels',[{id:'channel-a',game_id:id,name:'Общий чат',kind:'public'}]),
     stages:fixtureRows('game_stages',[]),votes:fixtureRows('game_votes',withBallots?[{id:'vote',game_id:id}]:[]),
     evaluations:fixtureRows('game_evaluations',withBallots?[{id:'evaluation-'+snapshot.revision,user_id:snapshot.user}]:[]),
     crises:fixtureRows('game_crises',withBallots?[{id:'crisis-'+snapshot.revision,game_id:id}]:[]),
     documents:fixtureRows('game_documents',withBallots?[{id:'document-'+snapshot.revision,game_id:id,created_by:snapshot.user}]:[]),
     profiles:fixtureRows('game_profiles',assetPaths?[{game_id:id,user_id:snapshot.user,avatar_path:'teacher-assets/'+snapshot.user+'/avatar-fixture.webp',signature_path:'teacher-assets/'+snapshot.user+'/signature-fixture.png'}]:[])
      .map(row=>name!=='get_game_bootstrap_v2'?{...row,bio:null}:row),
     formal_documents:fixtureRows('formal_documents',[])
      .map(row=>name!=='get_game_bootstrap_v2'?{...row,body_text:null,metadata:{}}:row)
    };
    if(name==='get_game_entry_v4'||name==='get_game_entry_v5'){
     // The fixture emulates the SECURITY INVOKER projection. The student role
     // never becomes teacher and only its own current member is authoritative.
     const member={game_id:id,user_id:snapshot.user,full_name:snapshot.user,kind:snapshot.user==='teacher-a'?snapshot.memberKind:'student'};
     const roster=fixtureRows('game_members',[member]);
     const parties=fixtureRows('game_parties',[{id:'party-'+snapshot.revision,game_id:id,name:'party-'+snapshot.revision}])
      .map(({description,ideology,registration_note,...summary})=>summary);
     if(name==='get_game_entry_v5'){
      const {events,evaluations,documents,...lite}=projection;
      return{data:{...lite,member,roster,parties,intro:true},error:null,status:200};
     }
     return{data:{...projection,member,roster,parties,intro:true},error:null,status:200};
    }
    return{data:projection,error:null,status:200};
   }
   if(name==='get_my_game_identity'){
    const snapshot={revision,user,gameId,memberKind};
    const gameNumber=(counts.get('games')||0)+1;counts.set('games',gameNumber);
    const memberNumber=(counts.get('game_members')||0)+1;counts.set('game_members',memberNumber);
    await holds.get('games:'+gameNumber)?.promise;
    await holds.get('game_members:'+memberNumber)?.promise;
    if(failures.has('games'))return{data:null,error:{message:'simulated read outage games',code:failureCodes.get('games')}};
    if(failures.has('game_members'))return{data:null,error:{message:'simulated read outage game_members',code:failureCodes.get('game_members')}};
    return{data:{
     game:{id:snapshot.gameId,current_round:snapshot.revision,title:'revision-'+snapshot.revision},
     member:{game_id:snapshot.gameId,user_id:snapshot.user,full_name:snapshot.user,kind:snapshot.user==='teacher-a'?snapshot.memberKind:'student'}
    },error:null};
   }
   return{data:name==='has_seen_my_intro'?true:name==='get_my_chat_overview'?(fixtures.get('chat_overview')||[{channel_id:'channel-a',unread_count:0}]):[],error:null};
  },
  storage:{from:(bucket)=>({
   async createSignedUrl(path){
    await recordAssetRequest(bucket,[path],false);
    if(path===quotaAssetPath)return {data:null,error:{statusCode:'402',message:'Synthetic storage quota'}};
    return {data:{signedUrl:assetUrl(path)},error:null};
   },
   async createSignedUrls(paths){
    batchCalls++;
    await recordAssetRequest(bucket,paths,true);
    return {data:paths.map(path=>({path,signedUrl:assetUrl(path),error:null})).reverse(),error:null};
   }
  })}
 };
 const win={addEventListener:(key,fn)=>listeners.set(key,fn),removeEventListener:(key,fn)=>{if(listeners.get(key)===fn)listeners.delete(key);},localStorage:{getItem:()=>null,setItem:()=>{}}};
 const doc={visibilityState:'visible',addEventListener:(name,fn)=>{const values=docListeners.get(name)||new Set();values.add(fn);docListeners.set(name,values);},removeEventListener:(name,fn)=>docListeners.get(name)?.delete(fn)};
 const module={exports:{}};
 const moduleCache=new Map();
 function requireFor(name){
  // Execute real pure helpers in the same virtual-clock environment as the hook.
  // Missing helpers must not silently turn authenticated entry into an error.
  if(['./boundedIdentityRead','./assetFailureBackoff','./votingBodies','./gdVoteAllowance','@/lib/featureFreeze','@/lib/boundedChatWrite'].includes(name)){
   if(moduleCache.has(name))return moduleCache.get(name);
   const filename=(name.startsWith('@/')?name.slice(2):'components/game/'+name.slice(2))+'.ts';
   const compiled=compileFixture(filename);
   const child={exports:{}};
   vm.runInNewContext('(function(require,module,exports){'+compiled+'\n})',{AbortController,Promise,Date:ClockDate,setTimeout:(fn,delay=0)=>{const id=++clock;timers.set(id,{fn,at:virtualNow+delay});return id;},clearTimeout:id=>timers.delete(id)})(requireFor,child,child.exports);
   moduleCache.set(name,child.exports);return child.exports;
  }
  if(name==='react')return react;
  if(name==='next/navigation')return{useRouter:()=>({replace:target=>redirects.push(target)})};
  if(name==='@/lib/supabase')return{supabase};
  if(name==='@/lib/localGameSnapshot')return{readLocalGameSnapshot:async()=>null,writeLocalGameSnapshot:async()=>{},deleteLocalGameSnapshot:async()=>{}};
  if(name==='@/lib/userError')return{userError:error=>String(error?.message||error)};
  if(name==='@/lib/resolveStoredAsset'){
   const compiled=compileFixture('lib/resolveStoredAsset.ts');
   const child={exports:{}};
   vm.runInNewContext('(function(require,module,exports){'+compiled+'\n})')(requireFor,child,child.exports);
   return child.exports;
  }
  if(name==='./useGameTableSync')return{notifyGameDataRefresh:(gameId,table)=>notices.push({gameId,table}),notifySectionUpdates:()=>{},setGameRealtimeConnection:(_game,connected)=>{realtimeConnected=connected},gameRealtimeConnected:()=>realtimeConnected};
  if(name==='./useBudgetPulse')return{useBudgetPulse:()=>({budgetPulse:null,budgetPulseError:'',refreshBudgetPulse:async()=>{}}),withBudgetIncome:rows=>rows};
  if(name==='./gameRoster')return{currentGameMembers:(rows,id)=>rows.filter(row=>row.game_id===id),currentGameProfiles:(rows,_,id)=>rows.filter(row=>row.game_id===id)};
  if(name==='./chatChannelSelection'||name==='./chatRealtime'||name==='./chatHistoryPaging'||name==='./coalesceInFlight'||name==='./signDocumentAssetBatch'||name==='./formalDocumentSummary'||name==='./partyProfileSummary'||name==='./voteReadIndex'){
   const compiled=compileFixture('components/game/'+name.slice(2)+'.ts');
   const child={exports:{}};
   vm.runInNewContext('(function(require,module,exports){'+compiled+'\n})')(requireFor,child,child.exports);
   return child.exports;
  }
  if(name==='./recordingMedia')return{CHAT_MAX_FILE_BYTES:25*1024*1024,preferredRecordingMime:()=>'',inferChatMime:file=>file.type,uploadedChatKind:()=> 'audio'};
  if(name==='./chatMediaTransport')return{sendChatMedia:async input=>{input.onPhase?.('uploading');await mediaSend.promise;input.onPhase?.('saving');return{ok:false,stage:'message',error:'old media save failure',pending:{messageId:'old-pending',path:'game-a/channel-a/teacher-a/old.webm'}};}};
  return{};
 }
 vm.runInNewContext('(function(require,module,exports){'+compiledCode+'\n})',{
  console,window:win,document:doc,Date:ClockDate,Promise,Map,Set,WeakMap,Object,Blob,AbortController,MediaRecorder:Recorder,
  navigator:{mediaDevices:{getUserMedia:()=>permission.promise}},
  URL:{revokeObjectURL:()=>{}},
  setTimeout:(fn,delay=0)=>{const id=++clock;timers.set(id,{fn,at:virtualNow+delay});return id;},clearTimeout:id=>timers.delete(id),
  setInterval:(fn,delay)=>{const id=++clock;timers.set(id,{fn,at:virtualNow+delay,interval:delay});return id;},clearInterval:id=>timers.delete(id)
 })(requireFor,module,module.exports);
 function render(id=gameId){cursor=0;dirty=false;gameId=id;const result=module.exports.useRepublicGame(id);while(pendingEffects.length)pendingEffects.shift()();return result;}
 async function settle(){for(let i=0;i<8;i++){render();await tick();if(!dirty)break;}return render();}
 return{
  render,settle,redirects,
  rpcCount:name=>started.get('rpc:'+name)||0,writeCount:table=>started.get('write:'+table)||0,failRpc:(name,code)=>code===null?rpcFailures.delete(name):rpcFailures.set(name,code),
  enableBallots(){withBallots=true;},readCount:table=>counts.get(table)||0,
  setRevision:value=>{revision=value;},setUser:value=>{user=value;},setMemberKind:value=>{memberKind=value;},setAssetPaths:value=>{assetPaths=value;},assetStats:()=>({signed,peakSigns,batchCalls}),
  assetRequests:()=>[...assetRequests],
  holdAssetRequests(){assetHold=deferred()},
  setQuotaAssetPath(path){quotaAssetPath=path},
  releaseAssetRequests(){const pending=assetHold;assetHold=null;pending?.resolve()},
  failTable(table,code,status){failures.add(table);failureCodes.set(table,code);failureStatuses.set(table,status);},
  restoreTable(table){failures.delete(table);failureCodes.delete(table);failureStatuses.delete(table);},setAuthError:value=>{authError=value;},
  hold(table,number=(counts.get(table)||0)+1){const pending=deferred();holds.set(table+':'+number,pending);return pending;},
  emit(table,row,eventType){for(const channel of [...channels])for(const {kind,filter,callback} of channel.handlers){
   if(table==='party_documents'&&kind==='broadcast'&&filter.event==='party_documents_changed'&&channel.topic==='gos-id-live:'+gameId)
    callback({event:'party_documents_changed',payload:{table:'party_documents'}});
   if(table==='game_parties'&&kind==='broadcast'&&filter.event==='game_parties_changed'&&channel.topic==='gos-id-live:'+gameId)
    callback({event:'game_parties_changed',payload:{table:'game_parties'}});
   if(table==='political_posts'&&kind==='broadcast'&&filter.event==='political_posts_changed'&&channel.topic==='gos-id-live:'+gameId)
    callback({event:'political_posts_changed',payload:{table:'political_posts'}});
   if(kind==='postgres_changes'&&filter.table===table&&filter.event!=='DELETE')
    callback({eventType:eventType||(table==='chat_messages'?'UPDATE':'INSERT'),new:{game_id:gameId,...row}});
  }},
  callbacks(table){return channels.flatMap(channel=>channel.handlers.filter(item=>item.filter.table===table).map(item=>item.callback))},
  broadcast(topic,event,payload){for(const channel of [...channels])if(channel.topic===topic)for(const handler of channel.handlers)if(handler.kind==='broadcast'&&handler.filter.event===event)handler.callback({event,payload});},
  channelsInfo(){return channels.map(channel=>({topic:channel.topic,private:channel.options?.config?.private===true,tracked:channel.presence.tracks,untracked:channel.presence.untracks,presencePayloads:channel.presence.payloads,handlers:channel.handlers.map(item=>({kind:item.kind,event:item.filter.event,table:item.filter.table}))}))},
  channelStatus(status){for(const channel of channels)channel.statusCallback?.(status)},
  holdNextPresenceTrack(){for(const channel of channels)channel.presence.nextHold=deferred()},
  holdRoomLeave(){roomLeaveHold=deferred()},
  releaseRoomLeave(){roomLeaveHold?.resolve();roomLeaveHold=null},
  releasePresenceTrack(){for(const channel of channels)channel.presence.heldTrack?.resolve()},
  failPresenceTrack(){failFuturePresenceTrack=true;for(const channel of channels)channel.presence.result='error'},
  auth(event,nextUser){user=nextUser;const before=requests;authCallback?.(event,nextUser?{user:{id:nextUser}}:null);assert.equal(requests,before,'Auth callback must schedule Supabase I/O outside its synchronous callback.');},
  runTimers(){for(const [id,timer] of [...timers]){if(timer.interval)continue;timers.delete(id);timer.fn();}},
  async advance(ms){await settle();const end=virtualNow+ms;let turns=0;while(true){const next=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;assert(++turns<10000,'Timers must remain bounded');virtualNow=next[1].at;if(next[1].interval)next[1].at+=next[1].interval;else timers.delete(next[0]);next[1].fn();await settle();}virtualNow=end;await settle();},
  visible(state){doc.visibilityState=state;for(const fn of docListeners.get('visibilitychange')||[])fn();},
  signal(name){listeners.get(name)?.()},
  stats:()=>({requests,responseBytes,aborted,started:Object.fromEntries(started),notices:[...notices],queryLog:[...queryLog],timers:timers.size,activeIntervals:[...timers.values()].filter(t=>!!t.interval).length}),ignoreAbort(value){ignoreAbort=value;},fixture(table,rows){fixtures.set(table,rows)},
  resolveMedia(){permission.resolve({getTracks:()=>[{stop(){stoppedTracks++;}}]});},mediaState:()=>({recorders,stoppedTracks}),
  resolveMediaSend(){mediaSend.resolve();},
  dispose(){if(disposed)return;disposed=true;for(const slot of slots)slot?.cleanup?.();}
 };
}

async function main(){
 const failures=[];
 async function check(name,fn){try{await fn();console.log('PASS '+name);}catch(error){failures.push(name);console.error('FAIL '+name+': '+error.message);}}
 await check('Concurrent identity reads coalesce; a subsequent refresh is authoritative',async()=>{
  const h=harness(),old=h.hold('games');try{
   const first=h.render().refresh();await tick();h.setRevision(2);const second=h.render().refresh();await tick();
   assert.equal(h.rpcCount('get_my_game_identity'),1,'Concurrent refresh must share only the pending identity read');
   old.resolve();await Promise.all([first,second]);
   // The subsequent core projection may already contain revision 2; the identity RPC was coalesced.
   assert.equal(h.render().game.current_round,2);assert.equal(h.rpcCount('get_my_game_identity'),1);
   h.setRevision(3);await h.render().refresh();assert.equal(h.render().game.current_round,3);assert.equal(h.rpcCount('get_my_game_identity'),2);
  }finally{old.resolve();h.dispose();}
 });
 await check('Realtime waits for previous room removal before constructing a replacement',async()=>{
  const h=harness({effects:true});
  try{
   await h.settle();
   assert.equal(h.channelsInfo().length,1);
   h.holdRoomLeave();
   h.render('game-b');await h.settle();
   assert.equal(h.render().game.id,'game-b');
   assert.equal(h.channelsInfo().length,1,'No replacement room may be constructed while the previous leave is pending');
   h.render('game-a');await h.settle();
   assert.equal(h.channelsInfo().length,1,'Rapid navigation must not queue additional room constructions');
   h.releaseRoomLeave();await h.settle();
   assert.equal(h.channelsInfo().length,1);
   assert.equal(h.channelsInfo()[0].topic,'gos-id-live:game-a');
   assert.equal(h.channelsInfo()[0].private,true);
  }finally{h.releaseRoomLeave();h.dispose()}
 });
 await check('Party documents realtime refreshes only documents, not every core table',async()=>{
  const h=harness({effects:true});
  await h.settle();
  h.render().setActiveView('parties');
  await h.settle();
  await h.render().loadSelectedPartyDocuments('party-1');
  await h.settle();
  const coreBefore=h.readCount('games'),documentsBefore=h.readCount('party_documents');
  h.emit('party_documents');
  await h.advance(650);
  assert(h.readCount('party_documents')>documentsBefore,'New document metadata must reach the party screen after bounded Broadcast coalescing');
  assert.equal(h.readCount('games'),coreBefore,'Uploading one file must not reload the full game');
 });
 await check('Storage signatures are cached and never exceed four parallel requests per client',async()=>{
  const h=harness({effects:true});h.setAssetPaths(true);
  await h.settle();h.render().setActiveView('parties');await h.settle();
  await h.render().loadSelectedPartyDocuments('party-1');
  await h.settle();
  for(let i=0;i<15;i++)await tick();
  const first=h.assetStats();
  assert(first.signed>=12,'Asset fixture must exercise document, avatar and emblem signatures');
  assert(first.peakSigns<=4,'Client must not launch more than four simultaneous Storage sign requests');
  assert(first.batchCalls>=1,'Party document file URLs must use the new bounded Storage batch');
  await h.render().refresh();await h.settle();
  assert.equal(h.assetStats().signed,first.signed,'Unchanged Storage paths must reuse session-scoped signed URLs');
  h.dispose();
 });
 await check('100 profile avatars sign in five requests without loading private signatures',async()=>{
  const h=harness({effects:true});
  const profiles=Array.from({length:100},(_,i)=>({
   game_id:'game-a',user_id:'student-'+i,avatar_path:'game-a/avatars/perf-'+i+'.webp',
   signature_path:'game-a/signatures/perf-'+i+'.png'
  }));
  try{
   h.fixture('game_profiles',profiles);
   await h.settle();
   h.render().setActiveView('profile');
   await h.settle();
   for(let i=0;i<32;i++)await tick();
   const links=h.render().profiles;
   assert.equal(links.length,100);
   assert(links.every(row=>row.avatar_url==='https://example.invalid/'+row.avatar_path));
   const requests=h.assetRequests();
   assert(requests.every(request=>request.bucket==='game-assets'&&request.paths.every(path=>path.includes('/avatars/'))),
    'The profile view only signs avatars, never private personal signatures');
   assert.equal(requests.length,5,'100 visible avatars should make five Storage requests, not '+requests.length);
   assert(requests.every(request=>request.batch&&request.paths.length===20));
   await h.render().refresh();
   await h.settle();
   assert.equal(h.assetRequests().length,5,'Refresh reuses the same authorised avatar links');
   console.log('PASS: 100 profile avatars -> 5 Storage calls, cached refresh -> 0, private signatures -> 0.');
  }finally{h.dispose();}
 });
 await check('Avatar batches share signing slots and reuse overlapping roster paths',async()=>{
  const h=harness({effects:true});
  const profiles=Array.from({length:3},(_,i)=>({
   game_id:'game-a',user_id:'student-'+i,bio:'bio-'+i,avatar_path:'game-a/avatars/perf-'+i+'.webp'
  }));
  try{
   h.fixture('political_posts',[{id:'post-1',game_id:'game-a',title:'Публикация'}]);
   h.fixture('political_post_media',Array.from({length:4},(_,i)=>({
    id:'wall-'+i,game_id:'game-a',post_id:'post-1',storage_path:'game-a/news/wall-'+i+'.png',media_kind:'image'
   })));
   h.fixture('game_profiles',profiles);
   await h.settle();
   h.render().setActiveView('actions');
   await h.settle();
   h.holdAssetRequests();
   const wallImages=Array.from({length:4},(_,i)=>h.render().loadPoliticalMediaUrl('wall-'+i));
   await tick();
   assert.equal(h.assetRequests().length,4,'Four article images occupy the normal signing slots');
   h.render().setActiveView('profile');
   await h.settle();
   assert.equal(h.render().profiles.find(row=>row.user_id==='student-1')?.bio,'bio-1','Profile text renders while link signing waits');
   assert.equal(h.assetStats().peakSigns,4,'The avatar batch must wait for a shared slot');
   h.releaseAssetRequests();
   h.holdAssetRequests();
   await Promise.all(wallImages);
   await h.settle();
   assert.equal(h.assetRequests().filter(request=>request.batch).length,1,'The released slot starts the first avatar batch');
   h.fixture('game_profiles',[{...profiles[0],avatar_path:'game-a/avatars/perf-new.webp'},...profiles.slice(1)]);
   h.render().setActiveView('parties');
   await h.settle();
   assert.equal(h.assetRequests().filter(request=>request.batch).length,1,'The changed roster waits for existing links');
   h.releaseAssetRequests();
   for(let i=0;i<5;i++)await tick();
   const avatars=h.assetRequests().flatMap(request=>request.paths).filter(path=>path.includes('/avatars/'));
   assert.deepEqual(avatars.sort(),[...profiles.map(row=>row.avatar_path),'game-a/avatars/perf-new.webp'].sort(),
    'The existing two avatar paths are not signed again');
   assert(h.render().profiles.every(row=>row.avatar_url==='https://example.invalid/'+row.avatar_path));
  }finally{h.releaseAssetRequests();h.dispose();}
 });
 await check('Storage 402 on the first avatar stops the next bucket and refresh during backoff',async()=>{
  const h=harness({effects:true});
  const ordinary='game-a/avatars/perf-0.webp';
  const teacher='teacher-assets/teacher-a/avatars/perf-1.webp';
  try{
   h.setQuotaAssetPath(ordinary);
   h.fixture('game_profiles',[
    {game_id:'game-a',user_id:'student-0',avatar_path:ordinary},
    {game_id:'game-a',user_id:'teacher-a',avatar_path:teacher}
   ]);
   await h.settle();
   h.render().setActiveView('profile');
   await h.settle();
   for(let i=0;i<5;i++)await tick();
   assert.equal(h.assetRequests().length,1,'HTTP 402 must stop the second bucket');
   assert.equal(h.render().profiles.length,2,'Missing images leave the profile readable');
   h.setQuotaAssetPath(null);
   await h.render().refresh();await h.settle();
   assert.equal(h.assetRequests().length,1,'A refresh within the backoff sends no new Storage requests');
   await h.advance(61000);
   await h.render().refresh();await h.settle();
   for(let i=0;i<5;i++)await tick();
   assert.equal(h.assetRequests().length,3,'Two avatar links recover after the backoff');
   assert(h.render().profiles.every(row=>row.avatar_url?.includes('/avatars/')));
  }finally{h.dispose();}
 });
 await check('Entry v5 reuses all RLS-scoped projections with old-server fallback',async()=>{
  const source=fs.readFileSync(path.join(root,'components/game/useRepublicGame.ts'),'utf8').replace(/\r\n/g,'\n');
  const a=source.indexOf('async function loadCoreSections()'),b=source.indexOf('async function hydrateActiveView(',a);
  assert(a>=0&&b>a);
  assert(source.slice(a,b).includes("supabase.rpc('get_game_entry_v5'"));
  assert(source.slice(a,b).includes("supabase.rpc('get_game_entry_v4'"));
  assert(source.slice(a,b).includes("supabase.rpc('get_game_bootstrap_v3'"),'Old v3 remains only as fallback');
  assert(source.includes(".eq('user_id',uid).maybeSingle()"),'Old-server refresh still rechecks membership');
  assert(source.includes("coalesceInFlight(initialCoreReads.current,key,loadCoreSections)"));
  assert(source.includes("if(!cache.full&&!cache.inflight)"),'Do not downgrade full party dossiers');
  assert(source.includes("if(view==='actions')\n   jobs.push(core?core.then(()=>loadPoliticalWall(allowFreshCore)):loadPoliticalWall(allowFreshCore))"),'Full political feed must load only when Political Process is visible');
  assert(source.includes("const request=limitedCoreRead(query)")&&source.includes(".select(PARTY_LIST_COLUMNS)"));
  assert(source.includes("const response=await limitedCoreRead(supabase.from('game_members').select(MEMBER_ROSTER_COLUMNS)"));
 });
 await check('Publishing a news item refreshes only its RLS-scoped feed, not the full game',async()=>{
  const h=harness({effects:true});await h.settle();
  const before=h.stats(),membersBefore=h.readCount('game_members');
  const result=await h.render().publishEvent('Проверка','Текст');
  assert.equal(result,true);
  assert.equal(h.rpcCount('get_game_entry_v5'),before.started['rpc:get_game_entry_v5'],'News write must not reload entry v5');
  assert.equal(h.stats().started.game_events||0,(before.started.game_events||0)+1,'One bounded news read');
  assert.equal(h.writeCount('game_events'),1,'Exactly one news write');
  assert.equal(h.readCount('game_members'),membersBefore,'News write must not reload roster');
  h.dispose();
 });
 await check('Creating a plain game document refreshes only its scoped document feed',async()=>{
  const h=harness({effects:true});await h.settle();
  const before=h.stats(),membersBefore=h.readCount('game_members');
  const result=await h.render().createDocument({title:'Проверка',type:'Документ',body:'Текст'});
  assert.equal(result,true);
  assert.equal(h.rpcCount('get_game_entry_v5'),before.started['rpc:get_game_entry_v5'],'Document write must not reload entry v5');
  assert.equal(h.stats().started.game_documents||0,(before.started.game_documents||0)+1);
  assert.equal(h.writeCount('game_documents'),1,'Exactly one document write');
  assert.equal(h.readCount('game_members'),membersBefore);
  h.dispose();
 });
 await check('Non-Realtime dashboard data stays synchronised without full entry',async()=>{
  const h=harness({effects:true});
  try{
   await h.settle();
   const before=h.rpcCount('get_game_entry_v5');
   h.fixture('game_events',[{id:'event-new',game_id:'game-a',title:'Новая новость',published_at:'2026-10-26T01:00:00Z'}]);
   h.fixture('game_evaluations',[{id:'evaluation-new',game_id:'game-a',user_id:'teacher-a',stage_no:1,score:4}]);
   h.fixture('game_crises',[{id:'crisis-new',game_id:'game-a',created_at:'2026-10-26T01:00:00Z'}]);
   await h.advance(190000);
   assert.equal(h.rpcCount('get_game_entry_v5'),before);
   assert.equal(h.readCount('game_events'),0,'Dashboard must not load hidden history');
   assert.equal(h.readCount('game_evaluations'),0,'Dashboard must not load hidden grades');
   assert(h.readCount('game_crises')>0,'Visible global crisis notice remains reconciled');
   assert(h.render().crises.some(e=>e.id==='crisis-new'));
   h.render().setActiveView('events');await h.settle();
   assert(h.render().events.some(e=>e.id==='event-new'),'Opening Events restores latest news');
   h.render().setActiveView('grades');await h.settle();
   assert(h.render().evaluations.some(e=>e.id==='evaluation-new'),'Opening Grades restores evaluations');
   h.fixture('game_documents',[{id:'document-new',game_id:'game-a',created_at:'2026-10-26T01:00:00Z'}]);
   h.render().setActiveView('documents');await h.settle();await h.advance(3500);
   assert(h.readCount('game_documents')>0,'An older newly opened view must reconcile its own documents');
   assert(h.render().documents.some(d=>d.id==='document-new'));
   assert.equal(h.rpcCount('get_game_entry_v5'),before,'View reconciliation must not download the full game');
  }finally{h.dispose();}
 });
 await check('Connected 40 clients reconcile authority without repeated full entry bundles',async()=>{
  const clients=Array.from({length:40},(_,i)=>{const h=harness({effects:true});h.setUser('student-'+i);return h});
  try{
   await Promise.all(clients.map(h=>h.settle()));
   const before=clients.map(h=>({entry:h.rpcCount('get_game_entry_v5'),identity:h.rpcCount('get_my_game_identity')}));
   await Promise.all(clients.map(h=>h.advance(600001)));
   for(let i=0;i<clients.length;i++){
    const h=clients[i];
    assert.equal(h.rpcCount('get_game_entry_v5'),before[i].entry,'Periodic connected reconciliation cannot redownload full game');
    assert(h.rpcCount('get_my_game_identity')>before[i].identity,'Connected view must still recheck server identity');
    assert.equal(h.render().teacher,false,'Student must stay student');
    assert.equal(h.readCount('game_stages'),0,'Healthy Realtime does not repeatedly scan stages');
   }
  }finally{clients.forEach(h=>h.dispose());}
 });
 await check('Disconnected recovery reads only stages and votes and still checks identity',async()=>{
  const h=harness({effects:true});
  try{
   await h.settle();const before=h.rpcCount('get_game_entry_v5');
   h.channelStatus('CLOSED');await h.advance(85000);
   assert.equal(h.rpcCount('get_game_entry_v5'),before,'Disconnected poll does not invoke full entry');
   assert(h.rpcCount('get_my_game_identity')>=2,'Disconnected poll rechecks membership');
   assert(h.readCount('game_stages')>0,'Offline poll requests current stages');
   assert(h.readCount('game_votes')>0,'Offline poll requests current vote status');
  }finally{h.dispose()}
 });
 const recoveredStage={id:'recovered-stage',game_id:'game-a',stage_no:1,title:'Первый этап',status:'open'};
 const recoveredVote={id:'recovered-vote',game_id:'game-a',stage_no:1,status:'open',opened_at:'2026-10-26T00:00:00Z'};
 async function captureMissedChanges(h){
  h.channelStatus('CHANNEL_ERROR');await h.advance(5000);
  h.fixture('game_stages',[{...recoveredStage,status:'completed'}]);h.fixture('game_votes',[recoveredVote]);
 }
 await check('100 short reconnects recover stages and votes without another entry bundle',async()=>{
  const closedVote={...recoveredVote,id:'old-vote',status:'closed'};
  const clients=Array.from({length:100},(_,i)=>{
   const h=harness({effects:true});h.setUser('student-reconnect-'+i);
   h.fixture('game_stages',[recoveredStage]);h.fixture('game_votes',[closedVote]);return h;
  });
  try{
   const readTimes=await Promise.all(clients.map(async h=>{
    await h.settle();h.render().setActiveView('stages');await h.settle();
    h.channelStatus('SUBSCRIBED');await h.advance(1000);
    assert.equal(h.readCount('game_stages'),0,'Initial and duplicate healthy status do not reload stages');
    assert.equal(h.render().stages[0]?.status,'open');
    const before={entry:h.rpcCount('get_game_entry_v5'),identity:h.rpcCount('get_my_game_identity'),
     games:h.readCount('games'),queries:h.stats().queryLog.length};
    await captureMissedChanges(h);
    h.fixture('game_votes',[closedVote,recoveredVote]);
    h.fixture('game_ballots',[{id:'new-ballot',vote_id:recoveredVote.id}]);
    h.channelStatus('SUBSCRIBED');h.channelStatus('SUBSCRIBED');await h.advance(12000);
    assert.equal(h.render().realtimeState,'connected');
    assert.equal(h.render().stages[0]?.status,'completed');
    assert(h.render().votes.some(vote=>vote.id===recoveredVote.id));
    assert(h.render().ballots.some(ballot=>ballot.id==='new-ballot'));
    assert.equal(h.rpcCount('get_game_entry_v5'),before.entry);
    assert.equal(h.rpcCount('get_my_game_identity'),before.identity+1);
    assert.equal(h.readCount('games'),before.games+1,'Reuse the game row from the identity check');
    const queries=h.stats().queryLog.slice(before.queries);
    const stages=queries.filter(query=>query.table==='game_stages');
    assert.equal(stages.length,1);assert.equal(stages[0].eqs.game_id,'game-a');
    const votes=queries.filter(query=>query.table==='game_votes');
    assert.equal(votes.length,1);assert.equal(votes[0].eqs.game_id,'game-a');
    const ballots=queries.filter(query=>query.table==='game_ballots');
    assert.equal(ballots.length,1);assert.deepEqual([...ballots[0].ins.vote_id],[recoveredVote.id]);
    return stages[0].at;
   }));
   assert(new Set(readTimes.map(time=>Math.floor(time/1000))).size>=5,'Distribute reads across the classroom');
   console.log('RECONNECT_RECOVERY: 100/100 clients recovered, 100 identity checks, 100 stage reads, 100 vote reads, 100 scoped ballot reads, 0 full entry reloads');
  }finally{clients.forEach(h=>h.dispose())}
 });
 await check('Reconnect pauses in hidden tabs and discards the former scope on sign-out',async()=>{
  const h=harness({effects:true});
  try{
   h.fixture('game_stages',[recoveredStage]);await h.settle();h.visible('hidden');
   await captureMissedChanges(h);h.channelStatus('SUBSCRIBED');await h.advance(12000);
   assert.equal(h.readCount('game_stages'),0,'A hidden client does not send catch-up requests');
   h.visible('visible');await h.advance(12000);
   assert.equal(h.render().stages[0]?.status,'completed');
   const reads=h.readCount('game_stages');
   h.channelStatus('CHANNEL_ERROR');h.channelStatus('SUBSCRIBED');h.auth('SIGNED_OUT',null);
   await h.advance(12000);
   assert.equal(h.readCount('game_stages'),reads,'A signed-out scope cannot start deferred catch-up');
   assert.equal(h.render().me,null);
  }finally{h.dispose()}
 });
 for(const operation of ['identity','game_stages','game_votes']){
  await check('Short reconnect retries only the transiently failed '+operation,async()=>{
   const h=harness({effects:true});
   try{
    h.fixture('game_stages',[recoveredStage]);await h.settle();await captureMissedChanges(h);
    if(operation==='identity')h.failRpc('get_my_game_identity','PGRST003');
    else h.failTable(operation,'PGRST003',503);
    h.channelStatus('SUBSCRIBED');await h.advance(12000);
    assert(h.render().error.includes('simulated'),'The initial catch-up reaches the failing request');
    if(operation==='identity')h.failRpc('get_my_game_identity',null);
    else h.restoreTable(operation);
    await h.advance(143000);
    assert.equal(h.render().stages[0]?.status,'completed');
    assert(h.render().votes.some(vote=>vote.id===recoveredVote.id));
    assert.equal(h.rpcCount('get_my_game_identity'),3,'Revalidate membership before retrying');
    assert.equal(h.readCount('game_stages'),operation==='game_stages'?2:1);
    assert.equal(h.readCount('game_votes'),operation==='game_votes'?2:1);
    assert.equal(h.rpcCount('get_game_entry_v5'),1);
   }finally{h.dispose()}
  });
 }
 await check('An intervening push preserves the newer stage while recovering the missed one',async()=>{
  const h=harness({effects:true});
  const second={...recoveredStage,id:'second-stage',stage_no:2,title:'Второй этап',status:'locked'};
  const oldSnapshot=h.hold('game_stages');
  try{
   h.fixture('game_stages',[recoveredStage,second]);await h.settle();await captureMissedChanges(h);
   h.fixture('game_stages',[{...recoveredStage,status:'completed'},second]);
   h.channelStatus('SUBSCRIBED');await h.advance(12000);
   assert.equal(h.readCount('game_stages'),1);
   h.fixture('game_stages',[{...recoveredStage,status:'completed'},{...second,status:'open'}]);
   h.emit('game_stages',{...second,status:'open'},'UPDATE');await h.settle();
   oldSnapshot.resolve();await h.settle();
   assert.equal(h.render().stages.find(stage=>stage.id===second.id)?.status,'open');
   await h.advance(20000);
   assert.equal(h.render().stages.find(stage=>stage.id===recoveredStage.id)?.status,'completed');
   assert.equal(h.render().stages.find(stage=>stage.id===second.id)?.status,'open');
   assert.equal(h.readCount('game_stages'),2);
   assert.equal(h.readCount('game_votes'),1,'A stale stage response does not reread votes');
  }finally{oldSnapshot.resolve();h.dispose()}
 });
 await check('A reconnect stops after one retry and never retries HTTP 402',async()=>{
  for(const status of [402,503]){
   const h=harness({effects:true});
   try{
    h.fixture('game_stages',[recoveredStage]);await h.settle();await captureMissedChanges(h);
    h.failTable('game_stages','PGRST003',status);
    h.channelStatus('SUBSCRIBED');await h.advance(375000);
    assert.equal(h.readCount('game_stages'),status===402?1:2);
    assert.equal(h.readCount('game_votes'),1,'Successful vote reconciliation is not replayed');
   }finally{h.dispose()}
  }
 });
 await check('A cold Dashboard reconnect refreshes the game and only open-vote ballots',async()=>{
  const h=harness({effects:true});h.setUser('cold-participant');
  try{
   await h.settle();await captureMissedChanges(h);h.setRevision(2);
   const closedVotes=Array.from({length:20},(_,i)=>({...recoveredVote,id:'closed-vote-'+i,status:'closed'}));
   h.fixture('game_votes',[recoveredVote,...closedVotes]);
   h.channelStatus('SUBSCRIBED');await h.advance(12000);
   assert.equal(h.render().game?.current_round,2);
   assert.equal(h.render().stages[0]?.status,'completed');
   assert.equal(h.rpcCount('get_game_entry_v5'),0,'Dashboard remains lazy');
   const ballots=h.stats().queryLog.filter(query=>query.table==='game_ballots');
   assert.equal(ballots.length,1);assert.deepEqual([...ballots[0].ins.vote_id],[recoveredVote.id]);
  }finally{h.dispose()}
 });
 await check('Periodic identity check revokes obsolete teacher privileges without full bootstrap',async()=>{
  const h=harness({effects:true});
  try{
   await h.settle();const before=h.rpcCount('get_game_entry_v5');
   h.setMemberKind('student');await h.advance(190000);await h.settle();
   assert.equal(h.render().teacher,false,'Server demotion must clear teacher UI');
   assert(h.rpcCount('get_my_game_identity')>=2);
  }finally{h.dispose()}
 });
 await check('40 simultaneous entrants use one v5 RPC, no extra roster/party/intro calls',async()=>{
  const clients=Array.from({length:40},()=>harness({effects:true}));
  try{
   await Promise.all(clients.map(h=>h.settle()));
   for(const h of clients){
    assert.equal(h.rpcCount('get_game_entry_v5'),1,'One RLS-scoped entry read');
    assert.equal(h.rpcCount('get_game_bootstrap_v3'),0,'New backend must not fall back');
    assert.equal(h.readCount('game_members'),1,'Identity only, roster is now inside v4');
    assert.equal(h.readCount('game_parties'),0,'Dashboard party summary is served by v4');
    assert.equal(h.rpcCount('has_seen_my_intro'),0,'Intro is included in v4');
    assert.equal(h.readCount('formal_documents'),0,'Heavy documents stay lazy');
    assert.equal(h.render().teacher,true);
    assert.equal(h.render().game.id,'game-a');
    assert.equal(h.render().metrics.length,1);
   }
  }finally{clients.forEach(h=>h.dispose());}
 });
 await check('A new RPC read always rechecks the server role on explicit refresh',async()=>{
  const h=harness({effects:true});
  try{
   await h.settle();
   assert.equal(h.render().teacher,true);
   h.setMemberKind('student');
   await h.render().refresh();await h.settle();
   assert(h.rpcCount('get_game_entry_v5')>=2,'New core refresh must not use an old cached role');
   assert.equal(h.render().teacher,false,'A demoted teacher must have student permissions');
  }finally{h.dispose();}
 });
 await check('Failed v5 request recovers without reusing cached initial roles',async()=>{
  const h=harness({effects:true});
  try{
   h.failRpc('get_game_entry_v5','PGRST003');
   await h.settle();
   assert.equal(h.rpcCount('get_game_bootstrap_v3'),0,'Backend pool errors must not fan out to legacy reads');
   h.failRpc('get_game_entry_v5',null);
   await h.render().refresh();await h.settle();
   assert(h.rpcCount('get_game_entry_v5')>=2);
   assert.equal(h.render().teacher,true);
  }finally{h.dispose();}
 });
 await check('Rapid navigation coalesces pending v5 entry reads, later refresh is fresh',async()=>{
  const h=harness({effects:true});
  const held=h.hold('games',2);
  try{
   await h.settle();
   assert.equal(h.rpcCount('get_game_entry_v5'),1);
   h.render().setActiveView('parties');await h.settle();
   assert.equal(h.rpcCount('get_game_entry_v5'),1);
   held.resolve();await h.settle();
   await h.render().refresh();await h.settle();
   assert.equal(h.rpcCount('get_game_entry_v5'),2);
  }finally{held.resolve();h.dispose();}
 });
 await check('100 clients revisit unchanged sections without duplicate presentation requests',async()=>{
  const clients=Array.from({length:100},(_,i)=>{const h=harness({effects:true});if(i===1)h.setMemberKind('observer');else if(i>1)h.setUser('student-'+i);return h});
  const visit=async(h,view)=>{h.render().setActiveView(view);await h.settle()};
  try{
   await Promise.all(clients.map(async h=>{
    await h.settle();await visit(h,'stages');
    for(const [view,count] of [
      ['documents',()=>h.readCount('formal_documents')],
      ['profile',()=>h.readCount('game_profiles')],
      ['parties',()=>h.rpcCount('get_party_representation_projection')],
      ['actions',()=>h.rpcCount('get_political_wall_page')]]){
     await visit(h,view);const first=count();assert(first>0,view+' must load initially');
     for(let i=0;i<4;i++){await visit(h,'dashboard');await visit(h,view)}
     assert.equal(count(),first,view+' must reuse accepted unchanged presentation');
    }
   }));
   console.log('NAVIGATION_REUSE: 100 clients x 4 projections x 4 revisits = 1600 duplicate projection invocations avoided (synthetic)');
  }finally{clients.forEach(h=>h.dispose())}
 });
 await check('Navigation reuse expires and explicit refresh and political events still read',async()=>{
  const h=harness({effects:true});
  const visit=async view=>{h.render().setActiveView(view);await h.settle()};
  try{
   await h.settle();await visit('actions');
   const before=h.rpcCount('get_political_wall_page');
   await visit('dashboard');await visit('actions');assert.equal(h.rpcCount('get_political_wall_page'),before);
   await h.render().refreshPoliticalWall();await h.settle();assert.equal(h.rpcCount('get_political_wall_page'),before+1);
   await visit('dashboard');h.emit('political_posts');await h.settle();await visit('actions');
   assert.equal(h.rpcCount('get_political_wall_page'),before+2);
   await visit('dashboard');await h.advance(16000);await visit('actions');
   assert.equal(h.rpcCount('get_political_wall_page'),before+3);
   await visit('dashboard');h.channelStatus('CHANNEL_ERROR');await h.settle();await visit('actions');
   assert(h.rpcCount('get_political_wall_page')>before+3,'Disconnected navigation revalidates');
   h.channelStatus('SUBSCRIBED');await h.settle();
   await visit('dashboard');h.render().setChatOpen(true);await h.settle();
   const chatReads=h.rpcCount('get_my_chat_overview');
   await visit('documents');await visit('dashboard');await visit('votes');
   assert.equal(h.rpcCount('get_my_chat_overview'),chatReads,'Open chat must not refetch just because main view changes');
  }finally{h.dispose()}
 });
 await check('Missing v4 function retains the prior protected v3 bootstrap',async()=>{
  const h=harness();h.failRpc('get_game_entry_v5','PGRST202');h.failRpc('get_game_entry_v4','PGRST202');
  await h.render().refresh();
  assert(h.rpcCount('get_game_bootstrap_v3')>0);
  assert.equal(h.render().teacher,true);
  h.dispose();
 });
 await check('Missing v4 and v3 functions still use protected v2 bootstrap',async()=>{
  const h=harness();h.failRpc('get_game_entry_v5','PGRST202');h.failRpc('get_game_entry_v4','PGRST202');h.failRpc('get_game_bootstrap_v3','PGRST202');
  await h.render().refresh();
  assert(h.rpcCount('get_game_bootstrap_v2')>0);
  assert.equal(h.render().teacher,true);
  h.dispose();
 });
 await check('Student and guest entry do not acquire teacher controls',async()=>{
  for(const kind of ['student','observer']){
   const h=harness({effects:true});h.setMemberKind(kind);
   try{
    await h.settle();
    assert.equal(h.render().teacher,false);
    assert.equal(h.rpcCount('get_game_entry_v5'),0,'Student and observer enter without an eager full game query');
    h.render().setActiveView('stages');await h.settle();
    assert.equal(h.rpcCount('get_game_entry_v5'),1,'A chosen stage opens the full authorised game');
   }finally{h.dispose();}
  }
 });
 await check('40 synthetic teacher panels read one impact projection and preserve results',async()=>{
  const clients=Array.from({length:40},()=>harness({effects:true}));
  try{
   for(const h of clients){
    h.fixture('impact_rules',[{id:'rule-a',game_id:'game-a',rule_key:'education',priority:1,enabled:true}]);
    h.fixture('impact_ledger',[{id:1,game_id:'game-a',rule_key:'education',created_at:'2026-10-29T10:00:00Z',effects:{score:2}}]);
   }
   await Promise.all(clients.map(async h=>{
    await h.settle();h.render().setActiveView('teacher');await h.settle();
    assert.equal(h.rpcCount('get_impact_engine_projection'),0,'Overview should not load the impact editor');
    await h.render().hydrateTeacherWorkspace('impact');await h.settle();
   }));
   for(const h of clients){
    assert(h.rpcCount('get_impact_engine_projection')>=1,'Teacher panel has one impact RPC');
    assert.equal(h.readCount('impact_rules'),0,'No separate rule HTTP request');
    assert.equal(h.readCount('impact_ledger'),0,'No separate ledger HTTP request');
    assert.equal(h.render().impactRules.length,1,'Rule state unchanged');
    assert.equal(h.render().impactLedger[0].effects.score,2,'Ledger effects unchanged');
   }
  }finally{clients.forEach(h=>h.dispose());}
 });
 await check('Missing impact RPC uses original RLS reads, overload does not fan out',async()=>{
  const legacy=harness({effects:true});legacy.failRpc('get_impact_engine_projection','PGRST202');
  await legacy.settle();legacy.render().setActiveView('teacher');await legacy.settle();await legacy.render().hydrateTeacherWorkspace('impact');await legacy.settle();
  assert(legacy.readCount('impact_rules')>=1);
  assert(legacy.readCount('impact_ledger')>=1);
  legacy.dispose();
  const failed=harness({effects:true});failed.failRpc('get_impact_engine_projection','PGRST003');
  await failed.settle();failed.render().setActiveView('teacher');await failed.settle();await failed.render().hydrateTeacherWorkspace('impact');await failed.settle();
  assert.equal(failed.readCount('impact_rules'),0);
  assert.equal(failed.readCount('impact_ledger'),0);
  failed.dispose();
 });
 await check('40 simulated party screens share a single grouped read instead of three independent reads',async()=>{
  const clients=Array.from({length:40},()=>harness({effects:true}));
  try{
   for(const h of clients)h.fixture('party_invitations',[{id:'invite-1',game_id:'game-a',party_id:'party-1',invited_user_id:'teacher-a',status:'pending',created_at:'2026-10-27T00:00:00Z'}]);
   await Promise.all(clients.map(async h=>{await h.settle();h.render().setActiveView('parties');await h.settle()}));
   for(const h of clients){
    assert(h.rpcCount('get_party_representation_projection')>=1,'Party screen fetches one grouped RLS projection');
    assert.equal(h.readCount('party_invitations'),0);
    assert.equal(h.readCount('party_member_mandates'),0);
    assert.equal(h.readCount('party_agreements'),0);
    assert.equal(h.render().partyInvitations?.length,1,'Existing invitations reach the screen');
   }
  }finally{clients.forEach(h=>h.dispose());}
 });
 await check('40 dashboards defer political wall; entering Process fetches it once per client',async()=>{
  const clients=Array.from({length:40},()=>harness({effects:true}));
  try{
   await Promise.all(clients.map(h=>h.settle()));
   for(const h of clients)
    assert.equal(h.rpcCount('get_political_wall_page'),0,
     'Dashboard must not fetch invisible political feed or its media/history');
   await Promise.all(clients.map(async h=>{h.render().setActiveView('actions');await h.settle()}));
   for(const h of clients){
    assert.equal(h.rpcCount('get_political_wall_page'),1,
     'Opening Political Process must fetch the current RLS-scoped feed once');
    for(const table of ['political_posts','political_post_media','political_post_formal_links','state_metric_history','party_support_history']){
     assert.equal(h.readCount(table),0,'No direct '+table+' reads');
    }
   }
   console.log('Measured simulated shared RPCs: dashboard 40 -> 0; Process 40 -> 40');
  }finally{clients.forEach(h=>h.dispose());}
 });
 await check('40 event decisions refresh only visible metrics, never the hidden political feed',async()=>{
  const clients=Array.from({length:40},()=>harness({effects:true}));
  try{
   await Promise.all(clients.map(async h=>{
    await h.settle();
    h.render().setActiveView('events');await h.settle();
    const before=h.readCount('state_metrics'),wall=h.rpcCount('get_political_wall_page');
    h.setRevision(2);
    await h.render().refreshEventEffects();
    await h.settle();
    assert.equal(h.rpcCount('get_political_wall_page'),wall,
     'An event response must not download the invisible process feed');
    assert.equal(h.readCount('state_metrics'),before+1,'Read only the changed visible metric table');
    assert.equal(h.render().metrics[0].value,2,'New metric value must reach the participant');
   }));
   console.log('PASS: 40 simulated event responses: 0 heavy political RPCs, 40 targeted metric reads');
   const teacher=clients[0];
   teacher.render().setActiveView('actions');await teacher.settle();
   const before=teacher.rpcCount('get_political_wall_page');
   await teacher.render().refreshEventEffects();await teacher.settle();
   assert.equal(teacher.rpcCount('get_political_wall_page'),before+1,
    'Visible political process must continue to refresh its detail feed');
  }finally{clients.forEach(h=>h.dispose())}
 });
 await check('40 political readers sign no offscreen media; explicit visible asset signs once',async()=>{
  const clients=Array.from({length:40},()=>harness({effects:true}));
  try{
   for(const h of clients){
    h.fixture('political_posts',[{id:'post-1',game_id:'game-a',title:'Публикация',body:'Текст'}]);
    h.fixture('political_post_media',[{id:'media-1',game_id:'game-a',post_id:'post-1',
     storage_path:'game-a/news/post-1/asset.png',media_kind:'image',file_name:'asset.png'}]);
   }
   await Promise.all(clients.map(h=>h.settle()));
   const initial=clients.map(h=>h.assetStats().signed);
   await Promise.all(clients.map(async h=>{
    h.render().setActiveView('actions');await h.settle();
   }));
   for(let i=0;i<clients.length;i++){
    const h=clients[i];
    assert(h.render().politicalMedia.some(row=>row.id==='media-1'));
    assert.equal(h.assetStats().signed,initial[i],
     'An offscreen image must NOT request a signed Storage URL');
   }
   const first=clients[0],url=await first.render().loadPoliticalMediaUrl('media-1');
   await first.settle();
   assert(url?.includes('https://'),'Visible RLS-authorized image is signed on demand');
   assert.equal(first.assetStats().signed,initial[0]+1);
   await first.render().loadPoliticalMediaUrl('media-1');await first.settle();
   assert.equal(first.assetStats().signed,initial[0]+1,'Repeated render reuses signed image');
   assert.equal(await first.render().loadPoliticalMediaUrl('other-game-media'),null,
    'A media id absent from this authorized page must not be signed');
   assert.equal(first.assetStats().signed,initial[0]+1);
   assert(clients.slice(1).every((h,i)=>h.assetStats().signed===initial[i+1]),
    'The other 39 readers have no extra Storage signing calls');
   console.log('PASS: 40 simulated readers, 0 initial post-image signatures, 1 selected image signed once');
  }finally{clients.forEach(h=>h.dispose())}
 });
 await check('Missing political projection falls back under RLS; 402 never fans out',async()=>{
  const old=harness({effects:true});old.failRpc('get_political_wall_page','PGRST202');old.failRpc('get_political_wall_projection','PGRST202');
  await old.settle();old.render().setActiveView('actions');await old.settle();assert(old.readCount('political_posts')>=1);old.dispose();
  const stop=harness({effects:true});stop.failRpc('get_political_wall_page','PGRST003');
  await stop.settle();stop.render().setActiveView('actions');await stop.settle();assert.equal(stop.readCount('political_posts'),0);stop.dispose();
 });
 await check('Missing projection allows backwards-compatible reads but overloaded RPC never fans out',async()=>{
  const old=harness({effects:true});old.failRpc('get_party_representation_projection','PGRST202');
  await old.render().refresh();old.render().setActiveView('parties');await old.settle();
  assert(old.readCount('party_invitations')>=1,'Old schema retains per-table RLS');old.dispose();
  const down=harness({effects:true});down.failRpc('get_party_representation_projection','PGRST003');
  await down.render().refresh();down.render().setActiveView('parties');await down.settle();
  assert.equal(down.readCount('party_invitations'),0,'No fallbacks on overload');down.dispose();
 });
  await check('40 rapid navigations coalesce SQL presence and preserve the latest screen',async()=>{
   const clients=Array.from({length:40},(_,i)=>{const h=harness();h.setUser('student-'+i);return h});
   try{
    await Promise.all(clients.map(h=>h.render().refresh()));
    await Promise.all(clients.map(async h=>{
     const before=h.rpcCount('record_my_game_presence');
     await h.render().touchPresence('dashboard','Панель');
     await h.render().touchPresence('stages','Этапы');
     await h.render().touchPresence('votes','Голосование');
     assert.equal(h.rpcCount('record_my_game_presence'),before+1,'Fast navigation should not issue repeated SQL writes');
    }));
    // Presence navigation writes now coalesce over 20 seconds instead of 12.
    await Promise.all(clients.map(h=>h.advance(21000)));
    for(const h of clients){
     assert.equal(h.rpcCount('record_my_game_presence'),2,'Only first and latest views are persisted');
     await h.render().touchPresence('votes','Голосование');
     assert.equal(h.rpcCount('record_my_game_presence'),2,'Same-view heartbeat remains cached for 60 seconds');
    }
   }finally{clients.forEach(h=>h.dispose())}
  });
  await check('Membership recovery keeps scoped reads and bounded core single-flight',async()=>{
   const source=fs.readFileSync(path.join(root,'components/game/useRepublicGame.ts'),'utf8');
   const begin=source.indexOf("if(tables.has('game_members'))"),end=source.indexOf('const view=activeViewRef.current;',begin);
   assert(begin>=0&&end>begin,'Member reconciliation branch must exist');
   const recoverySlice=source.slice(begin,end);
   assert(recoverySlice.includes("new Set(['session_recovery'])"),'Identity is rechecked under RLS');
   assert(recoverySlice.includes("loadMemberRoster()"),'Only scoped roster rows are reloaded');
   assert(!recoverySlice.includes('hydrateActiveView('),'Membership signal must not reload the whole entry bundle');
   assert(source.includes('const BOOTSTRAP_TIMEOUT_MS=20000'),'The bounded client request no longer times out after 12 seconds');
   assert(source.includes("coalesceInFlight(initialCoreReads.current,key,loadCoreSections)"));
  });
  await check('100 simulated players submit one presence plus one navigation event in one network call',async()=>{
  const clients=Array.from({length:100},()=>harness());
  try{
   await Promise.all(clients.map(async h=>{
    await h.render().refresh();
    assert(h.render().me,'Client must have accepted server identity');
    const before=h.rpcCount('record_my_game_presence');
    await h.render().touchPresence('stages','Открыл раздел «Этапы»');
    assert.equal(h.rpcCount('record_my_game_presence'),before+1);
    assert.equal(h.writeCount('game_presence'),0,'The RPC does not need a separate client presence upsert');
    assert.equal(h.writeCount('game_activity'),0,'The RPC writes the journal within the same server transaction');
    await h.render().touchPresence('stages','Открыл раздел «Этапы»');
    assert.equal(h.rpcCount('record_my_game_presence'),before+1,'Duplicate same-view heartbeats remain throttled');
   }));
  }finally{clients.forEach(h=>h.dispose());}
 });
 await check('Presence RPC schema fallback and permission failure preserve original RLS path',async()=>{
  const h=harness();
  try{
   await h.render().refresh();
   h.failRpc('record_my_game_presence','PGRST202');
   await h.render().touchPresence('parties','Открыл раздел «Партия»');
   assert.equal(h.rpcCount('record_my_game_presence'),1);
   assert.equal(h.writeCount('game_presence'),1);
   assert.equal(h.writeCount('game_activity'),1,'Legacy fallback preserves the navigation journal');
  }finally{h.dispose();}
  const denied=harness();
  try{
   await denied.render().refresh();
   denied.failRpc('record_my_game_presence','42501');
   await denied.render().touchPresence('parties','Открыл раздел «Партия»');
   assert.equal(denied.writeCount('game_presence'),0,'RLS denial must never retry through another write path');
   assert.equal(denied.writeCount('game_activity'),0);
  }finally{denied.dispose();}
 });
 await check('40 simulated simultaneous party panels survive the same document update',async()=>{
  const clients=Array.from({length:40},()=>harness({effects:true}));
  await Promise.all(clients.map(async h=>{await h.settle();h.render().setActiveView('parties');await h.settle();}));
  const coreReads=clients.map(h=>h.readCount('games'));
  for(const h of clients)h.emit('party_documents');
  await Promise.all(clients.map(h=>h.settle()));
  clients.forEach((h,index)=>{
   assert.equal(h.readCount('games'),coreReads[index],'A version update must not fan out into a full reload');
   assert.equal(h.render().parties.length,1);
   h.dispose();
  });
 });
 await check('40 simulated clients keep their sections isolated during a document update',async()=>{
  const clients=Array.from({length:40},()=>harness({effects:true}));
  const views=['parties','stages','documents','teacher','budget','actions','votes','dashboard'];
  await Promise.all(clients.map(async(h,i)=>{
   await h.settle();h.render().setActiveView(views[i%views.length]);await h.settle();
  }));
  const before=clients.map(h=>h.readCount('games'));
  for(const h of clients)h.emit('party_documents');
  await Promise.all(clients.map(h=>h.settle()));
  clients.forEach((h,i)=>{
   assert.equal(h.readCount('games'),before[i],'A document update must not reload all core tables for any client');
   assert.equal(h.render().parties.length,1,'The party list must remain available to each client');
   h.dispose();
  });
 });
 await check('Party records survive a document-table failure',async()=>{
  const h=harness({effects:true});
  h.failTable('party_documents');
  await h.settle();
  h.render().setActiveView('parties');
  await h.settle();
  assert.equal(h.render().parties.length,1,'A document outage must not erase the party list');
 });
 await check('Party records survive an optional representation failure',async()=>{
  const h=harness({effects:true});
  h.failTable('party_agreements');
  await h.settle();
  h.render().setActiveView('parties');
  await h.settle();
  assert.equal(h.render().parties.length,1,'Agreements must not block the party list');
 });
 await check('User changes invalidate an older teacher response',async()=>{
  const h=harness(),old=h.hold('games');const first=h.render().refresh();await tick();h.setUser('student-b');h.setRevision(2);await h.render().refresh();assert.equal(h.render().me.user_id,'student-b');old.resolve();await first;assert.equal(h.render().me.user_id,'student-b');assert.equal(h.render().teacher,false);h.dispose();
 });
 await check('Failed optional table reads retain accepted data and expose an error',async()=>{
  const h=harness();await h.render().refresh();assert.equal(h.render().metrics.length,1);h.failTable('state_metrics');await h.render().refresh();assert.equal(h.render().metrics.length,1);assert.match(h.render().error,/simulated read outage/);h.dispose();
 });
 await check('Missing session clears old private data before navigation',async()=>{
  const h=harness();await h.render().refresh();h.setUser(null);await h.render().refresh();assert.equal(h.render().me,null);assert.equal(h.render().teacher,false);assert.equal(h.render().game,null);assert.equal(h.render().messages.length,0);assert.equal(h.redirects.at(-1),'/');h.dispose();
 });
 await check('Auth events clear private state synchronously and reject pending reads',async()=>{
  const h=harness({effects:true});await h.settle();assert.equal(h.render().teacher,true);const old=h.hold('games');h.setRevision(2);const first=h.render().refresh();await tick();h.auth('SIGNED_OUT',null);assert.equal(h.render().me,null);assert.equal(h.render().game,null);old.resolve();await first;assert.equal(h.render().me,null);assert.equal(h.render().messages.length,0);h.runTimers();await h.settle();assert.equal(h.redirects.at(-1),'/');h.dispose();
 });
 for(const transition of ['sign out','switch user','switch game','newer refresh']){
  await check('Late ballot read cannot restore old data after '+transition,async()=>{
   const h=harness({effects:true});h.enableBallots();await h.settle();
   const count=h.readCount('game_ballots'),old=h.hold('game_ballots');
   const first=h.render().refresh();await h.settle();
   assert.equal(h.readCount('game_ballots'),count+1,'The original refresh must reach the delayed ballot request');
   if(transition==='sign out')h.auth('SIGNED_OUT',null);
   if(transition==='switch user'){h.auth('SIGNED_IN','student-b');h.runTimers();await h.settle();}
   if(transition==='switch game'){h.render('game-b');await h.settle();}
   if(transition==='newer refresh'){h.setRevision(2);await h.render().refresh();}
   old.resolve();await first;await h.settle();
   const current=h.render();
   if(transition==='sign out'){
    assert.equal(current.me,null);assert.equal(current.game,null);
    for(const key of ['ballots','evaluations','crises','documents'])assert.equal(current[key].length,0,key+' must remain cleared');
   }
   if(transition==='switch user'){
    h.render().setActiveView('grades');await h.settle();
    assert.equal(h.render().evaluations[0].user_id,'student-b');
   }
   if(transition==='switch game'){
    h.render().setActiveView('documents');await h.settle();
    assert.equal(h.render().documents[0].game_id,'game-b');
   }
   if(transition==='newer refresh'){
    assert.equal(current.ballots[0].id,'ballot-2');
    h.render().setActiveView('grades');await h.settle();
    assert.equal(h.render().evaluations[0].id,'evaluation-2');
   }
   h.dispose();
  });
 }
 await check('Auth user switch reloads outside the callback without restoring teacher access',async()=>{
  const h=harness({effects:true});await h.settle();const old=h.hold('games');const first=h.render().refresh();await tick();h.auth('SIGNED_IN','student-b');assert.equal(h.render().teacher,false);assert.equal(h.render().me,null);h.runTimers();await h.settle();assert.equal(h.render().me.user_id,'student-b');old.resolve();await first;assert.equal(h.render().me.user_id,'student-b');h.dispose();
 });
 await check('Rejected auth I/O leaves loading and reports a recoverable error',async()=>{
  const h=harness({effects:true});h.setAuthError(new Error('simulated auth network rejection'));await h.settle();assert.equal(h.render().loading,false);assert.match(h.render().error,/simulated auth network rejection/);h.dispose();
 });
 await check('Partial realtime reads coalesce behind one request and retain the trailing version',async()=>{
  const h=harness({effects:true});await h.settle();h.render().setActiveView('actions');await h.settle();const olderWall=h.hold('political_wall');h.setRevision(2);h.emit('political_posts');await h.advance(1000);
  const before=h.rpcCount('get_political_wall_page');h.setRevision(3);h.emit('political_posts');await h.advance(1000);assert.equal(h.rpcCount('get_political_wall_page'),before,'An in-flight read is not duplicated');
  olderWall.resolve();await h.settle();await h.advance(3000);assert.equal(h.render().politicalPosts[0].id,'post-3');
  const full=h.hold('games');h.setRevision(4);const refresh=h.render().refresh();await tick();h.setRevision(5);h.emit('political_posts');await h.advance(1000);full.resolve();await refresh;assert.equal(h.render().game.current_round,5);assert.equal(h.render().metrics[0].value,5);h.dispose();
 });
 await check('Changing political feed search retires the previous history request',async()=>{
  const h=harness({effects:true});
  const post=(id,day)=>({id,game_id:'game-a',title:id,created_at:'2026-10-'+day+'T00:00:00Z',pinned:false});
  const first=post('first','25'),older=post('older','24');
  let old,slow;
  try{
   h.fixture('political_posts',[first]);h.fixture('qa_political_older',[older]);
   await h.settle();h.render().setActiveView('actions');await h.settle();
   assert.equal(h.render().politicalHasOlder,true);
   old=h.hold('political_wall');
   const obsolete=h.render().loadOlderPoliticalPosts();await tick();
   assert.equal(h.render().politicalOlderLoading,true);
   h.render().setPoliticalWallFullSearch(true);await h.settle();
   h.render().setPoliticalWallFullSearch(false);await h.settle();
   old.resolve();assert.equal(await obsolete,false,'Obsolete response must not apply after returning to paged mode');
   assert.equal(h.render().politicalPosts.length,1);
   assert.equal(h.render().politicalOlderLoading,false);
   slow=h.hold('political_wall');
   const timedOut=h.render().loadOlderPoliticalPosts();await tick();
   await h.advance(20001);
   assert.equal(await timedOut,false,'Stalled history request is bounded');
   assert.match(h.render().error,/Загрузка истории публикаций/);
   assert.equal(h.render().politicalOlderLoading,false,'Timeout releases the button');
   slow.resolve();
   assert.equal(await h.render().loadOlderPoliticalPosts(),true);
   assert.deepEqual(JSON.stringify(h.render().politicalPosts.map(post=>post.id)),JSON.stringify(['first','older']));
  }finally{old?.resolve();slow?.resolve();h.dispose()}
 });
 await check('Same-channel message refresh keeps the latest accepted history',async()=>{
  const h=harness({effects:true});await h.settle();h.render().setChatOpen(true);await h.settle();assert.equal(h.render().channelId,'channel-a');const old=h.hold('chat_messages');h.setRevision(2);h.emit('chat_messages');await tick();h.setRevision(3);h.emit('chat_messages');await h.settle();assert.equal(h.render().messages[0].id,'message-3');old.resolve();await h.settle();assert.equal(h.render().messages[0].id,'message-3');h.dispose();
 });
 await check('Switching channels while the chat is closed does not download message bodies',async()=>{
  const h=harness({effects:true});await h.settle();
  const before=h.readCount('chat_messages');
  h.render().setChannelId('channel-b');await h.settle();
  assert.equal(h.readCount('chat_messages'),before,'Closed chat must not trigger a history fetch');
  h.render().setChatOpen(true);await h.settle();
  assert(h.readCount('chat_messages')>before,'Opening the selected channel loads its recent page');
  h.dispose();
 });
 await check('General game refresh does not reload chat history; explicit chat refresh still works',async()=>{
  const h=harness({effects:true});try{
   await h.settle();h.render().setChatOpen(true);await h.settle();
   assert.equal(h.render().channelId,'channel-a');
   h.render().setChatOpen(false);await h.settle();
   const closedReads=h.readCount('chat_messages');
   await h.render().refresh();await h.settle();
   assert.equal(h.readCount('chat_messages'),closedReads,'A closed chat must not download history during game refresh');
   h.render().setChatOpen(true);await h.settle();
   assert.equal(h.readCount('chat_messages'),closedReads+1,'Reopening must still refresh the selected channel');
   const openReads=h.readCount('chat_messages');
   await h.render().refresh();await h.settle();
   assert.equal(h.readCount('chat_messages'),openReads,'An unrelated game refresh must not read history even if chat is open');
   await h.render().refresh({chatHistory:true});await h.settle();
   assert.equal(h.readCount('chat_messages'),openReads+1,'Explicit chat reconciliation must still refresh an open channel');
   h.render().setChatOpen(false);await h.settle();
   await h.render().refresh({chatHistory:true});await h.settle();
   assert.equal(h.readCount('chat_messages'),openReads+1,'A closed chat must not read history even if reconciliation was requested');
  }finally{h.dispose()}
 });
 await check('A completed send in an old channel does not cancel the new channel history',async()=>{
  const h=harness({effects:true});
  h.fixture('chat_channels',[
   {id:'channel-a',game_id:'game-a',name:'Общий чат',kind:'public'},
   {id:'channel-b',game_id:'game-a',name:'Другой чат',kind:'public'}
  ]);
  h.fixture('chat_overview',[{channel_id:'channel-a',unread_count:0},{channel_id:'channel-b',unread_count:0}]);
  await h.settle();h.render().setChatOpen(true);await h.settle();const newChannel=h.hold('chat_messages');h.setRevision(2);h.render().setChannelId('channel-b');h.render();await tick();await h.render().sendText('earlier message','channel-a');newChannel.resolve();await h.settle();assert.equal(h.render().messages[0].channel_id,'channel-b');assert.equal(h.render().chatLoading,false);h.dispose();
 });
 await check('An older partial response cannot restore data from another game',async()=>{
  const h=harness({effects:true});await h.settle();h.render().setActiveView('actions');await h.settle();const old=h.hold('political_wall');h.setRevision(2);h.emit('political_posts');await tick();h.setRevision(3);h.render('game-b');await h.settle();assert.equal(h.render().game.id,'game-b');old.resolve();await h.settle();assert.equal(h.render().politicalPosts[0].game_id,'game-b');assert.equal(h.render().politicalPosts[0].id,'post-3');h.dispose();
 });
 await check('Same-user auth events retain accepted state',async()=>{
  const h=harness({effects:true});await h.settle();h.auth('SIGNED_IN','teacher-a');h.auth('TOKEN_REFRESHED','teacher-a');assert.equal(h.render().me.user_id,'teacher-a');assert.equal(h.render().game.current_round,1);assert.equal(h.render().teacher,true);h.dispose();
 });
 await check('A latest background refresh also completes initial loading',async()=>{
  const h=harness({effects:true}),old=h.hold('games');try{h.render();await tick();h.setRevision(2);const latest=h.render().refresh();await tick();assert.equal(h.rpcCount('get_my_game_identity'),1,'Initial and manual identity checks coalesce');old.resolve();await latest;await h.settle();assert.equal(h.render().loading,false);assert.equal(h.render().game.current_round,2);}finally{old.resolve();h.dispose();}
 });
 await check('Unmounted reads cannot publish state',async()=>{
  const h=harness({effects:true});await h.settle();const old=h.hold('games');h.setRevision(2);const refresh=h.render().refresh();await tick();h.dispose();old.resolve();await refresh;assert.equal(h.render().game.current_round,1);
 });
 await check('A late microphone permission response cannot start capture after unmount',async()=>{
  const h=harness({effects:true});await h.settle();h.render().setChatOpen(true);await h.settle();const recording=h.render().toggleRecording('audio');await tick();h.dispose();h.resolveMedia();await recording;assert.equal(h.mediaState().recorders,0);assert.equal(h.mediaState().stoppedTracks,1);assert.equal(h.render().recording,null);
 });
 await check('Late media completion cannot restore old upload state after sign out',async()=>{
  const h=harness({effects:true});await h.settle();h.render().setChatOpen(true);await h.settle();const file=new Blob(['recording'],{type:'audio/webm'});file.name='voice.webm';const sending=h.render().sendChatFile(file);await tick();assert.equal(h.render().chatMediaPhase,'uploading');h.auth('SIGNED_OUT',null);assert.equal(h.render().chatMediaPhase,'idle');h.resolveMediaSend();assert.equal(await sending,false);assert.equal(h.render().chatMediaPhase,'idle');assert.equal(h.render().chatMediaError,'');h.dispose();
 });
 await check('Membership demotion clears old privileges and private data despite an optional read failure',async()=>{
  const h=harness({effects:true});await h.settle();h.render().setChatOpen(true);await h.settle();assert.equal(h.render().teacher,true);assert.equal(h.render().messages.length,1);h.setMemberKind('observer');h.failTable('state_metrics');await h.render().refresh();assert.equal(h.render().teacher,false);assert.equal(h.render().me.kind,'observer');assert.equal(h.render().messages.length,0);h.runTimers();await h.settle();assert.equal(h.render().teacher,false);assert.equal(h.render().metrics.length,0);assert.match(h.render().error,/simulated read outage/);h.dispose();
 });
 await check('Revoked membership removes previously accepted game on v4 refusal',async()=>{
  for(const code of ['42501','PGRST116']){
   const h=harness({effects:true});await h.settle();h.failTable('game_members',code);
   const refreshing=h.render().refresh();await tick();h.runTimers();await refreshing;
   assert.equal(h.render().me,null);assert.equal(h.render().game,null);
   assert.equal(h.render().teacher,false);assert.equal(h.render().messages.length,0);
   assert.equal(h.render().loading,false);assert.equal(h.render().error,'Нет доступа к игре');
   assert.equal(h.rpcCount('get_game_bootstrap_v3'),0,'Denied membership must not trigger a legacy fallback');
   h.dispose();
  }
 });
 if(failures.length)process.exitCode=1;
}
// Fake timers inside the hook must not let Node exit successfully while the
// last asynchronous test is still unresolved.
module.exports={harness};
if(require.main===module){
 const watchdog=setTimeout(()=>{console.error('FAIL Hook regression suite did not complete');process.exitCode=1;},30000);
 main().then(()=>clearTimeout(watchdog),error=>{clearTimeout(watchdog);console.error(error);process.exitCode=1;});
}
