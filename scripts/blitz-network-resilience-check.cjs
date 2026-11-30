/* Reproduce stalled Blitz transport locally; no Supabase access, network or writes. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const source=fs.readFileSync('components/game/blitzRequest.ts','utf8');
const component=fs.readFileSync('components/game/Blitz.tsx','utf8');
const sandboxModule={exports:{}};
const js=ts.transpileModule(source,{fileName:'blitzRequest.ts',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
vm.runInNewContext('(function(module,exports){'+js+'})',{AbortController,setTimeout,clearTimeout,Promise,Error})(sandboxModule,sandboxModule.exports);
const {blitzBoundedRequest,BLITZ_RPC_TIMEOUT_MS}=sandboxModule.exports;
assert.equal(BLITZ_RPC_TIMEOUT_MS,10000);
assert(component.includes("BLITZ_RECEIVE_GRACE_MS=2000")&&component.includes("BLITZ_CHOICE_WINDOW_MS=20_000"),'The 20+2-second server contract must remain unchanged');
assert(component.includes('BLITZ_UNCONFIRMED')&&component.includes('Проверить результат в истории'),'An ambiguous server failure must not be presented as a wrong answer');
assert(component.includes("blitz_archive_filtered")&&component.includes('finally{if(token===request.current)setLoading(false)}'),'Archive must stop displaying indefinite loading');
assert.equal(component.split('blitzBoundedRequest(').length-1,7,'All seven Blitz RPC paths are bounded');
assert(!component.includes('await supabase.rpc('),'No unbounded Blitz RPC left');

function archiveHarness(){
 const rootHooks=[],effects=[],calls=[],counters=[];
 let hooks=rootHooks,cursor=0,child=null;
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
   return {abortSignal:()=>new Promise(resolve=>counters.push(resolve))};
  }
  assert.equal(name,'blitz_archive_filtered');
  const answered=args.p_state==='answered';
  const row={id:args.p_student+':'+args.p_state,stage_no:1,available_at:'2026-10-25T11:00:00Z',
   started_at:answered?'2026-10-25T11:01:00Z':null,answered_at:answered?'2026-10-25T11:01:10Z':null,
   question:answered?'Вопрос с ответом':null,topic:'Конституция',options:answered?['Первый','Второй']:null,
   chosen_index:answered?1:null,correct_index:answered?0:null,is_correct:answered?false:null};
  return {abortSignal:()=>Promise.resolve({data:[row],error:null})};
 };
 const jsx=(type,props,key)=>({type,props,key});
 const modules={react,'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'},'react-dom':{createPortal:child=>child},
  'lucide-react':{X:'close-icon',RefreshCw:'refresh-icon'},'./blitzRequest':{blitzBoundedRequest},
  '@/lib/supabase':{supabase:{rpc}},'../ui/useDialog':{useDialog:()=>null}};
 const exports={};
 const browser=new EventTarget();
 Object.assign(browser,{setInterval:()=>1,clearInterval:()=>{}});
 const compiled=ts.transpileModule(component,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(compiled,{exports,require:name=>modules[name],window:browser,document:{body:{},visibilityState:'visible'},Event});
 return {counters,calls,render(overrides={}){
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
 await checkArchiveRequests();
 console.log('PASS: bounded Blitz request, transport abort, no replay, ambiguous acceptance, archive recovery and intact scoring contract');
}
run().catch(error=>{console.error(error);process.exitCode=1});
