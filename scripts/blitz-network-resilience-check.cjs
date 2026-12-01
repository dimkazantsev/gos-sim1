/* Reproduce stalled Blitz transport locally; no Supabase access, network or writes. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const source=fs.readFileSync('components/game/blitzRequest.ts','utf8');
const component=fs.readFileSync('components/game/Blitz.tsx','utf8');
const gameClient=fs.readFileSync('components/GameClient.tsx','utf8');
const compilerOptions={module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX};
function fixtureModule(code,modules={},globals={}){
 const exports={};
 const js=ts.transpileModule(code,{compilerOptions}).outputText;
 vm.runInNewContext(js,{exports,require:name=>modules[name],AbortController,setTimeout,clearTimeout,Promise,Error,...globals});
 return exports;
}
const coalesceInFlight=fixtureModule(fs.readFileSync('components/game/coalesceInFlight.ts','utf8'));
const requestModule=(supabase={})=>fixtureModule(source,{'@/lib/supabase':{supabase},'./coalesceInFlight':coalesceInFlight});
const {blitzBoundedRequest,BLITZ_RPC_TIMEOUT_MS}=requestModule();
assert.equal(BLITZ_RPC_TIMEOUT_MS,10000);
assert(component.includes("BLITZ_RECEIVE_GRACE_MS=2000")&&component.includes("BLITZ_CHOICE_WINDOW_MS=20_000"),'The 20+2-second server contract must remain unchanged');
assert(component.includes('BLITZ_UNCONFIRMED')&&component.includes('Проверить результат в истории'),'An ambiguous server failure must not be presented as a wrong answer');
assert(component.includes('blitz_archive_filtered')&&/finally\{[^}]*if\(token===request\.current\)setLoading\(false\)/.test(component),'Archive must stop displaying indefinite loading');
assert.equal(component.split('blitzBoundedRequest(').length-1,6,'All six direct Blitz RPC paths are bounded');
assert(source.includes("blitzBoundedRequest(signal=>supabase.rpc('blitz_inbox_counts'"),'The shared archive and badge count also has a deadline');
assert(!component.includes('await supabase.rpc('),'No unbounded Blitz RPC left');

function archiveHarness({historyRows=row=>[row]}={}){
 const rootHooks=[],effects=[],calls=[],counters=[],badge=[];
 let hooks=rootHooks,cursor=0,child=null,archiveTimer;
 const unchanged=(entry,deps)=>entry&&entry.deps.length===deps.length&&entry.deps.every((value,index)=>Object.is(value,deps[index]));
 const react={
  useState(initial){
   const state=hooks[cursor++]??={value:typeof initial==='function'?initial():initial};
   return [state.value,value=>{state.value=typeof value==='function'?value(state.value):value}];
  },
  useRef(initial){return hooks[cursor++]??={current:initial}},
  useCallback(callback,deps){
   const index=cursor++;
   if(!unchanged(hooks[index],deps))hooks[index]={deps,callback};
   return hooks[index].callback;
  },
  useEffect(effect,deps){
   const index=cursor++;
   if(unchanged(hooks[index],deps))return;
   const previous=hooks[index];
   const entry=hooks[index]={deps};
   effects.push(()=>{previous?.cleanup?.();entry.cleanup=effect()});
  }
 };
 const rpc=(name,args)=>{
  calls.push({name,args});
  if(name==='blitz_inbox_counts'){
   const count=new Promise(resolve=>counters.push(resolve));
   return Object.assign(count,{abortSignal:()=>count});
  }
  assert.equal(name,'blitz_archive_filtered');
  const answered=args.p_state==='answered';
  const row={id:args.p_student+':'+args.p_state,stage_no:1,available_at:'2026-10-25T11:00:00Z',
   started_at:answered?'2026-10-25T11:01:00Z':null,answered_at:answered?'2026-10-25T11:01:10Z':null,
   question:answered?'Вопрос с ответом':null,topic:'Конституция',options:answered?['Первый','Второй']:null,
   chosen_index:answered?1:null,correct_index:answered?0:null,is_correct:answered?false:null};
  return {abortSignal:()=>Promise.resolve(historyRows(row,args)).then(data=>({data,error:null}))};
 };
 const jsx=(type,props,key)=>({type,props,key});
 const requests=requestModule({rpc});
 const modules={react,'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'},'react-dom':{createPortal:child=>child},
  'lucide-react':{X:'close-icon',RefreshCw:'refresh-icon'},'./blitzRequest':requests,
  '@/lib/supabase':{supabase:{rpc}},'../ui/useDialog':{useDialog:()=>null}};
 const exports={};
 const browser=new EventTarget();
 Object.assign(browser,{
  setInterval(callback,delay){if(delay===20000)archiveTimer=callback;return delay},
  clearInterval(delay){if(delay===20000)archiveTimer=undefined}
 });
 const compiled=ts.transpileModule(component,{compilerOptions}).outputText;
 vm.runInNewContext(compiled,{exports,require:name=>modules[name],window:browser,document:{body:{},visibilityState:'visible'},Event});
 const badgeMarker="['blitz_assignments'],";
 const badgeAt=gameClient.indexOf(badgeMarker);
 const badgeEnd=gameClient.indexOf('},counterScope,undefined,750,60000,firstBlitzBadgeDelay)',badgeAt);
 assert(badgeAt>=0&&badgeEnd>badgeAt,'GameClient Blitz badge callback must be present');
 const runBadge=new Function('game','me','previewMode','counterScope','counterScopeRef','supabase','setPendingBlitz','fetchBlitzInboxCounts',
  'return ('+gameClient.slice(badgeAt+badgeMarker.length,badgeEnd+1)+')();');
 const changeMarker=gameClient.indexOf("const changed=()=>notifyGameDataRefresh(game.id,'blitz_assignments');");
 const effectAt=gameClient.lastIndexOf('useEffect(',changeMarker);
 const effectEnd=gameClient.indexOf('},[game?.id,me?.user_id,previewMode,me?.kind]);',changeMarker);
 assert(changeMarker>0&&effectAt>0&&effectEnd>changeMarker,'GameClient Blitz change listener must be present');
 const {subscribe}=fixtureModule(
  'export function subscribe(game,me,previewMode,window,notifyGameDataRefresh,GAME_DATA_REFRESH_EVENT,invalidateBlitzInboxCounts){return ('+
  gameClient.slice(effectAt+'useEffect('.length,effectEnd+1)+')()}');
 const {notifyGameDataRefresh,GAME_DATA_REFRESH_EVENT}=fixtureModule(
  fs.readFileSync('components/game/useGameTableSync.ts','utf8'),{react},{window:browser,CustomEvent});
 return {counters,calls,badge,
  archiveTick(){archiveTimer()},
  attachBadge(gameId='test-game',userId='student-1'){
   return subscribe({id:gameId},{kind:'student',user_id:userId},false,browser,notifyGameDataRefresh,
    GAME_DATA_REFRESH_EVENT,requests.invalidateBlitzInboxCounts);
  },
  localChange(){browser.dispatchEvent(new Event('blitz:updated'))},
  remoteChange(gameId,table='blitz_assignments'){notifyGameDataRefresh(gameId,table)},
  refreshBadge(gameId='test-game',userId='student-1'){
   const scope=gameId+':'+userId;
   return runBadge({id:gameId},{kind:'student',user_id:userId},false,scope,{current:scope},{rpc},
    count=>badge.push(count),requests.fetchBlitzInboxCounts);
  },
  render(overrides={}){
  hooks=rootHooks;
  cursor=0;
  let tree=exports.BlitzArchive({gameId:'test-game',userId:'student-1',open:true,onClose(){},...overrides});
  if(typeof tree?.type==='function'){
   if(child?.key!==tree.key){
    const previous=child;
    if(previous)effects.unshift(()=>{for(const hook of previous.hooks)hook?.cleanup?.()});
    child={key:tree.key,hooks:[]};
   }
   hooks=child.hooks;
   cursor=0;
   tree=tree.type(tree.props);
  }
  for(const effect of effects.splice(0))effect();
  return tree;
 }};
}
function findElement(tree,predicate){
 if(Array.isArray(tree)){
  for(const child of tree){const result=findElement(child,predicate);if(result)return result;}
 }else if(tree&&typeof tree==='object'){
  if(predicate(tree))return tree;
  return findElement(tree.props?.children,predicate);
 }
}
const flushArchive=()=>new Promise(resolve=>setImmediate(resolve));
const inboxCounts={data:{pending:1,scheduled:0,answered:1},error:null};
const answeredTab=tree=>findElement(tree,element=>element.props?.role==='tab'&&element.props['aria-selected']===false);
const article=tree=>findElement(tree,element=>element.type==='article');
const countListReads=harness=>harness.calls.filter(call=>call.name==='blitz_archive_filtered').length;
function renderedInboxCount(harness){
 const selected=findElement(harness.render(),element=>element.props?.role==='tab'&&element.props['aria-selected']===true);
 return selected.props.children[1].props.children[0];
}
async function checkSharedCounter(){
 const shared=archiveHarness();
 shared.render();
 const badge=shared.refreshBadge();
 await flushArchive();
 const overlapping=shared.counters.length;
 assert(shared.calls.every(call=>call.name==='blitz_inbox_counts'),'The history waits for the counter');
 for(const settle of shared.counters)settle(inboxCounts);
 await badge;
 await flushArchive();
 assert.equal(overlapping,1,'Badge and archive share one count request');
 assert.deepEqual(shared.badge,[1]);
 assert(article(shared.render()),'The archive loads its list after the shared counter');
 const failed=shared.refreshBadge();
 await flushArchive();
 assert.equal(shared.counters.length,2,'A completed count is never cached');
 shared.counters[1]({data:null,error:{code:'57014',message:'synthetic failure'}});
 await failed;
 assert.deepEqual(shared.badge,[1],'A failure keeps the last visible badge');
 const recovered=shared.refreshBadge();
 await flushArchive();
 assert.equal(shared.counters.length,3,'A fresh request can run after failure');
 shared.counters[2]({data:{pending:3,scheduled:0,answered:0},error:null});
 await recovered;
 assert.deepEqual(shared.badge,[1,3]);

 const scoped=archiveHarness();
 scoped.render();
 const otherGame=scoped.refreshBadge('other-game'),otherUser=scoped.refreshBadge('test-game','student-2');
 await flushArchive();
 assert.deepEqual(scoped.calls.map(call=>call.args.p_game).sort(),['other-game','test-game','test-game'],'Do not share counts across games or users');
 for(const settle of scoped.counters)settle(inboxCounts);
 await Promise.all([otherGame,otherUser]);
 await flushArchive();
 console.log('PASS Blitz badge and archive: one shared count request and one history request, fresh reads after success or failure, scope isolation');
}

async function checkChangedCounter(){
 const staleEmpty={data:{pending:0,scheduled:0,answered:2},error:null};
 for(const badgeFirst of [false,true]){
  const changed=archiveHarness();
  if(badgeFirst)changed.attachBadge();
  changed.render();
  if(!badgeFirst)changed.attachBadge();
  await flushArchive();
  const old=changed.refreshBadge();
  changed.localChange();
  await flushArchive();
  const fresh=changed.refreshBadge();
  await flushArchive();
  assert.equal(changed.counters.length,2,'One change starts one new shared count');
  if(badgeFirst){
   changed.counters[0](staleEmpty);
   await old;
   await flushArchive();
   assert.equal(countListReads(changed),0,'The old refresh may not load history');
   const duringRefresh=changed.refreshBadge();
   await flushArchive();
   assert.equal(changed.counters.length,2,'Old completion does not drop the new pending count');
   changed.counters[1](inboxCounts);
   await Promise.all([fresh,duringRefresh]);
  }else{
   changed.counters[1](inboxCounts);
   await fresh;
   changed.counters[0](staleEmpty);
   await old;
  }
  await flushArchive();
  assert.deepEqual(changed.badge,badgeFirst?[1,1]:[1],'A late empty snapshot may not update the badge');
  assert.equal(renderedInboxCount(changed),1,'A late empty snapshot may not update the archive');
  assert(article(changed.render()),'A late empty snapshot may not clear the current archive rows');
  assert.equal(countListReads(changed),1,'Only the current archive refresh loads the history');
 }
 console.log('PASS Blitz local invalidation: one fresh shared count, stale completions ignored in both listener orders');
}

async function checkRealtimeArchiveCounter(){
 const overlap=archiveHarness();
 overlap.attachBadge();
 overlap.render();
 await flushArchive();
 overlap.remoteChange('other-game');
 overlap.remoteChange('test-game','game_votes');
 const originalBadge=overlap.refreshBadge();
 await flushArchive();
 assert.equal(overlap.counters.length,1,'Irrelevant realtime events keep the in-flight count');
 overlap.remoteChange('test-game');
 const badge=overlap.refreshBadge();
 await flushArchive();
 assert.equal(overlap.counters.length,2);
 overlap.counters[0](inboxCounts);
 await originalBadge;
 await flushArchive();
 overlap.counters[1](inboxCounts);
 await badge;
 await flushArchive();
 assert.deepEqual(overlap.badge,[1]);
 assert.equal(renderedInboxCount(overlap),1,'Realtime refresh must leave the open archive on the same count as the badge');
 assert.equal(overlap.counters.length,2,'The archive reuses the newer in-flight count');
 assert.equal(countListReads(overlap),1);

 const quota=archiveHarness();
 quota.attachBadge();quota.render();await flushArchive();
 quota.remoteChange('test-game');
 quota.counters[0]({data:null,status:402,error:{code:'QUOTA',message:'synthetic quota stop'}});
 await flushArchive();
 assert.equal(quota.counters.length,1,'A quota error never launches a replacement count');

 const bounded=archiveHarness();
 bounded.attachBadge();bounded.render();await flushArchive();
 bounded.remoteChange('test-game');bounded.counters[0](inboxCounts);await flushArchive();
 assert.equal(bounded.counters.length,2,'An invalidated archive count may reattach once');
 bounded.remoteChange('test-game');bounded.counters[1](inboxCounts);await flushArchive();
 assert.equal(bounded.counters.length,2,'A second invalidation cannot form a retry chain');
 assert.equal(countListReads(bounded),1);
 console.log('PASS Blitz Realtime archive counter: same count as badge, two requests for one invalidation, quota and retries bounded');
}

async function checkArchiveRequests(){
 const switching=archiveHarness();
 const initial=switching.render();
 await flushArchive();
 answeredTab(initial).props.onClick();
 switching.render();
 await flushArchive();
 const overlapping=switching.counters.length;
 // Release a later request first when the implementation started a second counter.
 if(switching.counters[1]){
  switching.counters[1](inboxCounts);
  await flushArchive();
 }
 switching.counters[0](inboxCounts);
 await flushArchive();
 const current=switching.render();
 const historyFilters=switching.calls.filter(call=>call.name==='blitz_archive_filtered').map(call=>call.args.p_state);
 assert.deepEqual(historyFilters,['answered'],'Only the selected tab loads after overlapping refreshes');
 assert(findElement(current,element=>element.props?.children==='Вопрос с ответом'),'The answered tab keeps its own list');
 assert.equal(overlapping,1,'One counter request serves the overlapping refreshes');

 const closing=archiveHarness();
 closing.render();
 await flushArchive();
 closing.render({open:false});
 closing.counters[0](inboxCounts);
 await flushArchive();
 assert.equal(closing.calls.filter(call=>call.name==='blitz_archive_filtered').length,0,'A late counter does not start a history request after closing');

 const changingUser=archiveHarness();
 changingUser.render();
 await flushArchive();
 changingUser.render({userId:'student-2'});
 await flushArchive();
 assert.equal(changingUser.counters.length,2,'A different user starts a separate counter request');
 changingUser.counters[0](inboxCounts);
 changingUser.counters[1](inboxCounts);
 await flushArchive();
 const historyUsers=changingUser.calls.filter(call=>call.name==='blitz_archive_filtered').map(call=>call.args.p_student);
 assert.deepEqual(historyUsers,['student-2'],'A late counter does not start history for the previous user');

 const rendered=archiveHarness();
 rendered.render();
 await flushArchive();
 rendered.counters[0](inboxCounts);
 await flushArchive();
 const pending=rendered.render();
 assert(article(pending),'The fixture has a rendered pending row');
 answeredTab(pending).props.onClick();
 assert(!article(rendered.render()),'The new tab never renders the old tab’s rows');
 await flushArchive();
 rendered.counters[1](inboxCounts);
 await flushArchive();
 assert(article(rendered.render()),'The current tab renders its own loaded row');
 assert(!article(rendered.render({userId:'student-2'})),'The next user never renders the previous user’s rows');
 await flushArchive();
 rendered.counters[2](inboxCounts);
 await flushArchive();

 const failedCounter=archiveHarness();
 failedCounter.render();
 await flushArchive();
 failedCounter.counters[0]({data:null,error:{code:'57014',message:'synthetic counter timeout'}});
 await flushArchive();
 const recovered=failedCounter.render();
 assert(article(recovered),'The list still loads if the counter fails');
 assert(!findElement(recovered,element=>element.props?.role==='status'),'The archive stops loading after the list arrives');
 console.log('PASS Blitz archive requests: one counter and one current list during a tab switch, zero lists after close, scoped rendering, counter failure recovery');
}

async function checkEmptyArchiveFilters(){
 const emptyCounts={data:{pending:0,scheduled:0,answered:0},error:null};
 const refresh=tree=>findElement(tree,element=>element.props?.['aria-label']==='Обновить историю').props.onClick();
 const empty=archiveHarness({historyRows:()=>[]});
 empty.render();
 await flushArchive();
 empty.counters[0]({data:{pending:0,scheduled:0,answered:1},error:null});
 await flushArchive();
 const pending=empty.render();
 assert.equal(countListReads(empty),0,'A fresh zero pending and scheduled total skips the history request');
 assert(findElement(pending,element=>element.props?.children==='Неотвеченных вопросов нет.'));

 answeredTab(pending).props.onClick();
 empty.render();
 await flushArchive();
 empty.counters[1]({data:{pending:1,scheduled:0,answered:0},error:null});
 await flushArchive();
 const answered=empty.render();
 assert.equal(countListReads(empty),0,'A fresh zero answered total skips the history request');
 assert(findElement(answered,element=>element.props?.children==='Ответов пока нет.'));
 assert(!findElement(answered,element=>element.props?.role==='status'),'An empty result ends loading');

 refresh(answered);
 await flushArchive();
 assert.equal(empty.counters.length,3,'A manual refresh still starts a fresh count');
 empty.counters[2]({data:null,error:null});
 await flushArchive();
 assert.equal(countListReads(empty),1,'An absent count still loads history');

 const scheduled=archiveHarness({historyRows:row=>[{...row,available_at:'2099-01-01T00:00:00Z'}]});
 scheduled.render();
 await flushArchive();
 scheduled.counters[0]({data:{pending:0,scheduled:1,answered:0},error:null});
 await flushArchive();
 const scheduledList=scheduled.render();
 assert.equal(countListReads(scheduled),1,'Scheduled questions still load when none are available yet');
 assert(findElement(scheduledList,element=>element.props?.children==='Запланирован'));

 refresh(scheduledList);
 await flushArchive();
 scheduled.counters[1](emptyCounts);
 await flushArchive();
 assert.equal(countListReads(scheduled),1,'A newly empty list skips a redundant history request');
 assert(!article(scheduled.render()),'A freshly empty list clears the previously loaded rows');
 console.log('PASS Blitz archive skips history for fresh zero counts, with scheduled questions and missing counts preserved');
}

async function checkArchivePagination(){
 let resolvePage;
 const counts={data:{pending:31,scheduled:0,answered:0},error:null};
 const history=archiveHarness({historyRows:(row,{p_offset})=>p_offset
  ?new Promise(resolve=>{resolvePage=()=>resolve([{...row,id:'next-page'}])})
  :Array.from({length:30},(_,index)=>({...row,id:'first-page-'+index}))});
 const more=tree=>findElement(tree,element=>element.props?.className==='secondary blitzArchiveMore');
 const nextPage=tree=>findElement(tree,element=>element.key==='next-page');
 const offsets=()=>history.calls.filter(call=>call.name==='blitz_archive_filtered').map(call=>call.args.p_offset);
 history.render();
 await flushArchive();
 history.counters[0](counts);
 await flushArchive();
 more(history.render()).props.onClick();
 await flushArchive();

 history.archiveTick();
 await flushArchive();
 history.counters[1]?.(counts);
 await flushArchive();
 resolvePage();
 await flushArchive();
 const paginated=history.render();
 if(more(paginated)){
  more(paginated).props.onClick();
  await flushArchive();
  resolvePage();
  await flushArchive();
 }
 assert.deepEqual(offsets(),[0,30],'The timer must not require the user to load the same page twice');
 assert.equal(history.counters.length,1,'A background tick does not start a count during pagination');
 assert(nextPage(paginated),'The requested next page remains visible');

 history.archiveTick();
 await flushArchive();
 assert.equal(history.counters.length,2,'The following timer tick still reconciles after the page settles');
 history.counters[1](counts);
 await flushArchive();
 assert.deepEqual(offsets(),[0,30,0]);

 more(history.render()).props.onClick();
 await flushArchive();
 history.localChange();
 await flushArchive();
 assert.equal(history.counters.length,3,'Assignment updates still refresh during pagination');
 history.counters[2](counts);
 await flushArchive();
 resolvePage();
 await flushArchive();
 assert(!nextPage(history.render()),'The earlier page does not override the refreshed history');
 console.log('PASS Blitz archive pagination: the timer preserves the requested page and resumes while real updates can still refresh');
}

async function run(){
 let started=0,aborted=false;
 await assert.rejects(
  blitzBoundedRequest(signal=>{started++;signal.addEventListener('abort',()=>{aborted=true});return new Promise(()=>{})},15),
  /Сервер блиц-вопросов|abort/i
 );
 assert.equal(aborted,true,'The network request must be aborted');
 assert.equal(started,1,'Never automatically repeat an uncertain write');
 const fast=await blitzBoundedRequest(()=>Promise.resolve({data:'accepted',error:null}),50);
 assert.equal(fast.data,'accepted');
 await assert.rejects(blitzBoundedRequest(()=>Promise.reject(Error('server 500')),50),/server 500/);
 const late=new Promise(resolve=>setTimeout(()=>resolve({data:'late acceptance'}),40));
 await assert.rejects(blitzBoundedRequest(()=>{started++;return late},8),/Сервер блиц-вопросов|abort/i);
 assert.equal(started,2,'The late response must not cause another submission');
 assert.equal((await late).data,'late acceptance','A committed server response may arrive after the local deadline');
 await checkSharedCounter();
 await checkChangedCounter();
 await checkRealtimeArchiveCounter();
 await checkArchiveRequests();
 await checkEmptyArchiveFilters();
 await checkArchivePagination();
 console.log('PASS: bounded Blitz request, transport abort, no replay, ambiguous acceptance, archive recovery and intact scoring contract');
}
run().catch(error=>{console.error(error);process.exitCode=1});
