/* Real useSectionUpdates hook, virtual timer and synthetic RPC. Never uses production. */
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const name='components/game/useSectionUpdates.ts',source=fs.readFileSync(name,'utf8');
const parsed=ts.createSourceFile(name,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
assert.equal(parsed.parseDiagnostics.length,0,'Hook source must parse');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
let now=1_000_000;
function session(n,view='chat',initiallyVisible=true){
 const timers=[],events=new Map(),docs=new Map(),calls=[],effects=[],refs=[],readVotes=new Set();
 let state={},lateVote=false,quota=false,pollTicks=0,refIndex=0,effectIndex=0;
 let gameId='game-a',userId='student-'+n,readOnly=false,markResponse=null,nextReadResponse=null;
 const registered=(map,key,fn)=>{const list=map.get(key)||[];list.push(fn);map.set(key,list)};
 const removed=(map,key,fn)=>map.set(key,(map.get(key)||[]).filter(x=>x!==fn));
 const window={addEventListener:(k,f)=>registered(events,k,f),removeEventListener:(k,f)=>removed(events,k,f)};
 const document={visibilityState:initiallyVisible?'visible':'hidden',addEventListener:(k,f)=>registered(docs,k,f),removeEventListener:(k,f)=>removed(docs,k,f)};
 const schedule=(f,delay,period=0)=>{const t={f,due:now+delay,period,cancelled:false};timers.push(t);return t};
 const supabase={rpc:async function(method,args){
  calls.push({at:now,method,args});
  if(quota&&method==='get_section_updates')return{status:402,error:{code:'quota'}};
  if(method==='mark_section_read'){
   const result=markResponse?await markResponse():{status:200,error:null};
   if(!result.error&&args.p_section==='votes')readVotes.add(args.p_game_id);
   return result;
  }
  if(nextReadResponse){const respond=nextReadResponse;nextReadResponse=null;return respond()}
  return{status:200,data:{documents:0,votes:lateVote?4:readVotes.has(args.p_game_id)?0:4,events:0},error:null}
 }};
 const react={
  useState:()=>[state,updater=>{state=typeof updater==='function'?updater(state):updater}],
  useRef:value=>refs[refIndex++]??={current:value},
  useEffect:(run,deps)=>{
   const i=effectIndex++,previous=effects[i];
   if(previous&&deps.every((value,j)=>value===previous.deps[j]))return;
   previous?.cleanup?.();
   effects[i]={deps,cleanup:run()};
  }
 };
 const mod={exports:{}};
 const env={module:mod, exports:mod.exports,window,document,console,Math,Promise,Set,Date:class extends Date{static now(){return now}},
  setTimeout:(f,ms)=>schedule(f,ms),clearTimeout:t=>{if(t)t.cancelled=true},
  setInterval:(f,ms)=>schedule(f,ms,ms),clearInterval:t=>{if(t)t.cancelled=true}};
 const requireMock=p=>p==='react'?react:p==='@/lib/supabase'?{supabase}:p==='./useGameTableSync'?{
  GAME_DATA_REFRESH_EVENT:'gos-sims:refresh',SECTION_UPDATES_REFRESH_EVENT:'gos-sims:section-updates',
  gameRealtimeConnected:()=>true,notifySectionUpdates:(gameId)=>{for(const f of events.get('gos-sims:section-updates')||[])f({type:'gos-sims:section-updates',detail:{gameId}})}
 }:null;
 vm.runInNewContext('(function(require,module,exports){'+js+'})',env)(requireMock,mod,mod.exports);
 function render(next={}){
  ({gameId,userId,view,readOnly}={gameId,userId,view,readOnly,...next});
  refIndex=0;effectIndex=0;
  mod.exports.useSectionUpdates(gameId,userId,view,readOnly);
 }
 render();
 return {calls,document,
  getCounts(){return state},setLateVote(){lateVote=true},setQuota(){quota=true},
  render,setMarkResponse(response){markResponse=response},setNextReadResponse(response){nextReadResponse=response},
  getPollTicks(){return pollTicks},activePolls(){return timers.filter(t=>!t.cancelled&&t.period).length},
  event(type='gos-sims:refresh',table='game_votes'){if(type==='gos-sims:refresh')lateVote=true;for(const f of events.get(type)||[])f({type,detail:{gameId:'game-a',table}})},
  visible(next){document.visibilityState=next?'visible':'hidden';for(const f of docs.get('visibilitychange')||[])f()},
  tick(){for(const t of timers){if(t.cancelled||t.due>now)continue;
   if(t.period){pollTicks++;t.due+=t.period;while(t.due<=now)t.due+=t.period}else t.cancelled=true;
   t.f();
  }
  // Timer lists compact after elapsed tests; callbacks may append new timers.
  },
  dispose(){effects.forEach(effect=>effect.cleanup?.());assert.equal((events.get('gos-sims:refresh')||[]).length,0,'Listeners removed');assert.equal((docs.get('visibilitychange')||[]).length,0,'Visibility listeners removed')}
 };
}
async function tick(clients,steps=1){for(let i=0;i<steps;i++){now+=1000;for(const c of clients)c.tick();await Promise.resolve();await Promise.resolve()}}
(async()=>{
 const clients=Array.from({length:40},(_,i)=>session(i));
 await tick(clients,12);
 assert(clients.every(c=>c.calls.filter(x=>x.method==='get_section_updates').length===1),'Every client starts with one staggered badge read');
 for(let second=0;second<600;second++){
  clients.forEach(c=>c.event());
  await tick(clients);
 }
 const reads=clients.reduce((total,c)=>total+c.calls.filter(x=>x.method==='get_section_updates').length,0);
 assert(reads<=2000,'Burst of Realtime invalidations created too many section counter RPC calls: '+reads);
 assert(reads>=1000,'The refresh cap cannot disable badge reconciliation entirely: '+reads);
 for(const c of clients)c.dispose();
 const one=session(77);await tick([one],12);
 const original=one.calls.length;one.event('gos-sims:refresh','chat_messages');await tick([one],3);
 assert.equal(one.calls.length,original,'Unrelated tables do not refresh unread section badges');
 await tick([one],25);one.event();await tick([one],11);
 assert.equal(one.calls.length,original+1,'First relevant notification after quiet period must reconcile within 10 seconds');
 one.visible(false);const beforeHidden=one.calls.length;
 for(let i=0;i<90;i++){one.event();await tick([one],1)}
 assert.equal(one.calls.length,beforeHidden,'Hidden tab sends no badge RPC under events');
 one.visible(true);await tick([one],2);
 assert.equal(one.calls.length,beforeHidden+1,'A returning tab reconciles badges');
 await tick([one],25);one.event('gos-sims:section-updates');await tick([one],11);
 assert.equal(one.calls.length,beforeHidden+2,'Explicit section-read invalidation reconciles within the bounded stagger window');
 one.dispose();
 const hiddenSignals=Array.from({length:100},(_,i)=>session(6000+i));
 const quietReturn=session(6111);
 const signalGroup=[...hiddenSignals,quietReturn];
 await tick(signalGroup,12);
 signalGroup.forEach(c=>c.visible(true));await tick(signalGroup,20);
 const priorSignalReads=signalGroup.map(c=>c.calls.length);
 signalGroup.forEach(c=>c.visible(false));
 for(let i=0;i<10;i++){
  hiddenSignals.forEach(c=>c.event('gos-sims:refresh','event_assignments'));
  quietReturn.event('gos-sims:refresh','chat_messages');
  await tick(signalGroup);
 }
 assert.deepEqual(signalGroup.map(c=>c.calls.length),priorSignalReads,'Hidden invalidations send no requests');
 signalGroup.forEach(c=>{c.visible(true);c.visible(true)});await tick(signalGroup,20);
 const catchUpReads=hiddenSignals.reduce((sum,c,i)=>sum+c.calls.length-priorSignalReads[i],0);
 assert.equal(catchUpReads,100,'A recently focused tab recovers one relevant hidden invalidation on return');
 assert(hiddenSignals.every((c,i)=>c.calls.length===priorSignalReads[i]+1),'Each tab sends one catch-up read for the burst');
 assert.equal(quietReturn.calls.length,priorSignalReads.at(-1),'Irrelevant events and quick returns retain the 60s focus guard');
 signalGroup.forEach(c=>c.dispose());
 for(const status of [503,402]){
  const interrupted=session(6122);await tick([interrupted],12);
  let releaseRead;
  interrupted.setNextReadResponse(()=>new Promise(resolve=>{releaseRead=resolve}));
  interrupted.event('gos-sims:refresh','game_votes');await tick([interrupted],17);
  assert(releaseRead,'A visible read is in flight');
  assert.equal(interrupted.calls.length,2,'A normal initial read and one in-flight read');
  interrupted.visible(false);
  interrupted.event('gos-sims:refresh','event_assignments');
  interrupted.visible(true);
  releaseRead({status,error:{code:status===402?'quota':'PGRST003'}});
  await tick([interrupted],119);
  assert.equal(interrupted.calls.length,2,'The pending read respects a newly imposed backoff or restriction');
  await tick([interrupted],8);
  assert.equal(interrupted.calls.length,status===402?2:3,'One pending read survives a temporary failure and is discarded on HTTP 402');
  interrupted.dispose();
 }
 // A confirmed read removes the old badge locally. The server read should
 // not be duplicated while the staggered initial request is still pending.
 const acknowledged=session(777,'votes');
 await tick([acknowledged],2);
 assert(acknowledged.calls.some(x=>x.method==='mark_section_read'),'The section read must be acknowledged by the server');
 assert.equal(acknowledged.getCounts().votes,0,'Confirmed read must clear old local badge immediately');
 await tick([acknowledged],10);
 assert.equal(acknowledged.calls.filter(x=>x.method==='get_section_updates').length,1,'No duplicate initial RPC when read is acknowledged before initial stagger');
 acknowledged.dispose();
 // Realtime changes after opening must not be hidden by the old read timestamp.
 const concurrent=session(778,'votes');
 await tick([concurrent],1);
 concurrent.event();
 await tick([concurrent],11);
 assert.equal(concurrent.getCounts().votes,4,'Newly arrived notifications remain unread after marking an earlier timestamp');
 concurrent.dispose();
 // 100 clients receive 60 explicit read invalidations each. These previously
 // bypassed the ordinary 15-second budget, causing a synchronized RPC flood.
 const hundred=Array.from({length:100},(_,i)=>session(1000+i));
 await tick(hundred,12);
 const initialReads=hundred.reduce((total,c)=>total+c.calls.filter(x=>x.method==='get_section_updates').length,0);
 assert.equal(initialReads,100,'The 100 participants must each obtain initial badges');
 for(let second=0;second<60;second++){
  hundred.forEach(c=>c.event('gos-sims:section-updates'));
  await tick(hundred);
 }
 const burstReads=hundred.reduce((total,c)=>total+c.calls.filter(x=>x.method==='get_section_updates').length,0)-initialReads;
 assert(burstReads<=500,'Repeated read acknowledgements must respect the 15s counter limit: '+burstReads);
 assert(burstReads>=250,'Counter reconciliation must remain active: '+burstReads);
 const perSecond=new Map();for(const c of hundred)for(const call of c.calls.filter(x=>x.method==='get_section_updates'))perSecond.set(call.at,(perSecond.get(call.at)||0)+1);
 const peak=Math.max(...perSecond.values());
 assert(peak<=25,'Initial stagger must avoid a 100-client 1-second burst: '+peak);
 hundred.forEach(c=>c.dispose());
 // Marking the first dashboard visit is not allowed to create a simultaneous
 // SQL upsert storm when 100 browsers have just authenticated.
 const dashboardClients=Array.from({length:100},(_,i)=>session(3000+i,'dashboard'));
 await tick(dashboardClients,3);
 assert(dashboardClients.every(c=>c.calls.every(x=>x.method!=='mark_section_read')),
  'The first dashboard write must not happen during the immediate entry burst');
 await tick(dashboardClients,18);
 const marks=dashboardClients.flatMap(c=>c.calls.filter(x=>x.method==='mark_section_read'));
 assert.equal(marks.length,100,'Every visible dashboard eventually acknowledges entry');
 const markSeconds=new Map();
 for(const m of marks)markSeconds.set(m.at,(markSeconds.get(m.at)||0)+1);
 const peakMarks=Math.max(...markSeconds.values());
 assert(peakMarks<=20,'One-second first-dashboard SQL write peak must be bounded: '+peakMarks);
 dashboardClients.forEach(c=>c.dispose());

 const hiddenEntries=Array.from({length:100},(_,i)=>session(4000+i,'dashboard',false));
 await tick(hiddenEntries,20);
 const hiddenMarks=hiddenEntries.flatMap(c=>c.calls.filter(x=>x.method==='mark_section_read')).length;
 assert.equal(hiddenMarks,0,'A section first opened in a hidden tab has not been seen');
 const firstVisibleAt=new Date(now).toISOString();
 hiddenEntries.forEach(c=>{c.visible(true);c.visible(true)});
 await tick(hiddenEntries,3);
 assert(hiddenEntries.every(c=>!c.calls.some(x=>x.method==='mark_section_read')),'First foreground dashboard keeps its jitter');
 await tick(hiddenEntries,18);
 const resumedMarks=hiddenEntries.flatMap(c=>c.calls.filter(x=>x.method==='mark_section_read'));
 assert.equal(resumedMarks.length,100,'Exactly one mark per first actual visible visit');
 assert(resumedMarks.every(x=>x.args.p_seen_at===firstVisibleAt),'Server uses the first visible time');
 hiddenEntries.forEach(c=>c.dispose());

 const enteredVisibleAt=new Date(now).toISOString();
 const deferred=session(4200,'votes');await tick([deferred],1);deferred.visible(false);
 await tick([deferred],10);
 assert(!deferred.calls.some(x=>x.method==='mark_section_read'),'Pause before a delayed visible mark runs');
 deferred.event();deferred.visible(true);await tick([deferred],3);
 assert.equal(deferred.calls.find(x=>x.method==='mark_section_read')?.args.p_seen_at,enteredVisibleAt,
  'Items arriving while hidden remain newer than the original visible entry');
 await tick([deferred],9);
 assert.equal(deferred.getCounts().votes,4,'The newer badge must remain unread');
 deferred.visible(false);deferred.visible(true);await tick([deferred],10);
 assert.equal(deferred.calls.filter(x=>x.method==='mark_section_read').length,1,'Resuming the same visit does not repeat its mark');
 deferred.dispose();

 for(const next of [{view:'chat'},{gameId:'game-b',view:'chat'},{userId:undefined},{readOnly:true}]){
  const abandoned=session(4300,'votes',false);
  abandoned.render(next);abandoned.visible(true);await tick([abandoned],3);
  assert(!abandoned.calls.some(x=>x.method==='mark_section_read'),'A hidden mark cannot cross section, game, account or read-only scope');
  abandoned.dispose();
 }
 const scoped=session(4399,'votes');
 let releaseMark;
 scoped.setMarkResponse(()=>new Promise(resolve=>{releaseMark=resolve}));
 await tick([scoped],2);assert(releaseMark,'A visible mark was started');
 scoped.render({gameId:'game-b',view:'chat'});await tick([scoped],12);
 releaseMark({status:200,error:null});await tick([scoped],1);
 assert.equal(scoped.getCounts().votes,4,'A late mark cannot clear the badge of another game');
 scoped.dispose();
 for(const request of [
  async()=>({status:503,error:{code:'PGRST003'}}),
  async()=>{throw new Error('simulated connection failure')}
 ]){
  const failed=session(4400,'votes');failed.setMarkResponse(request);
  await tick([failed],20);
  assert.equal(failed.getCounts().votes,4,'A failed mark leaves the badge unread');
  assert.equal(failed.calls.filter(x=>x.method==='mark_section_read').length,1,'A failed mark does not automatically restart');
  failed.dispose();
 }

 const hidden=Array.from({length:100},(_,i)=>session(5000+i));
 await tick(hidden,12);
 hidden.forEach(c=>c.visible(false));
 const beforePolls=hidden.reduce((n,c)=>n+c.getPollTicks(),0),beforeReads=hidden.reduce((n,c)=>n+c.calls.length,0);
 await tick(hidden,600);
 assert.equal(hidden.reduce((n,c)=>n+c.getPollTicks(),0),beforePolls,'Hidden clients must not execute periodic badge callbacks');
 assert.equal(hidden.reduce((n,c)=>n+c.calls.length,0),beforeReads,'Hidden clients must not issue badge RPCs');
 assert(hidden.every(c=>c.activePolls()===0),'Hidden clients must release the periodic timer');
 hidden.forEach(c=>{c.visible(true);c.visible(true)});await tick(hidden,2);
 assert(hidden.every(c=>c.activePolls()===1),'Visible clients resume precisely one timer');
 assert.equal(hidden.reduce((n,c)=>n+c.calls.length,0),beforeReads+100,'Visible clients reconcile exactly once');
 hidden.forEach(c=>c.dispose());
 const quota=session(9999);quota.setQuota();await tick([quota],12);
 assert.equal(quota.calls.length,1,'One failed quota read');
 assert.equal(quota.activePolls(),0,'HTTP 402 must release badge periodic timer');
 quota.visible(false);quota.visible(true);await tick([quota],180);
 assert.equal(quota.activePolls(),0,'HTTP 402 must not restart polling on focus');
 assert.equal(quota.calls.length,1,'No automatic retries after HTTP 402');quota.dispose();
 console.log('PASS: 100 hidden clients, zero periodic badge callbacks; exactly one resume; HTTP 402 stops timer.');
 console.log(JSON.stringify({status:'PASS',clients:100,burstEvents:6000,burstSeconds:60,burstRpcCalls:burstReads,initialBadgeReads:initialReads,peakReadsPerSecond:peak,initialDashboardMarks:marks.length,peakDashboardMarksPerSecond:peakMarks,hiddenDashboardMarks:hiddenMarks,resumedDashboardMarks:resumedMarks.length,hiddenInvalidationCatchUpReads:catchUpReads,baselineClients:40,baselineInvalidations:24000,baselineRpcCalls:reads,source:'actual useSectionUpdates transpiled TS',network:'synthetic',liveDatabaseReads:0,hidden_tab:'paused',on_return:'reconciled',confirmedRead:'optimistic',concurrentNotification:'preserved'},null,2));
})().catch(error=>{console.error(error);process.exitCode=1});
