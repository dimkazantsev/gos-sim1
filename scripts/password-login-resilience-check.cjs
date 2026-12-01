/* Password entry and role restoration: deterministic mock, no real users or game writes. */
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
function compile(file){return ts.transpileModule(fs.readFileSync(file,'utf8'),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}
}).outputText}
const source=compile('app/page.tsx'),authSource=compile('lib/authTransport.ts');
const errorSource=compile('lib/userError.ts'),clientSource=compile('lib/supabase.ts'),refreshSource=compile('lib/boundedSessionRefresh.ts');
function loadModule(source,globals={}){
 const exports={};vm.runInNewContext(source,{exports,...globals});return exports;
}
const nodes=(node,match)=>!node||typeof node!=='object'?[]:[
 ...(match(node)?[node]:[]),...[node.props?.children].flat(Infinity).flatMap(v=>nodes(v,match))];
const label=node=>node==null||typeof node==='boolean'?'':typeof node==='object'?[node.props?.children].flat(Infinity).map(label).join(''):String(node);
const successful={data:{session:{access_token:'fixture-access',refresh_token:'fixture-refresh',user:{id:'fixture-user'}},user:{id:'fixture-user'}},error:null};
function harness({services,teacher=false,teacherGames=[{id:'old-game',status:'open'},{id:'latest-game',status:'open'}],lastGame='latest-game',
 memberships=[{game_id:'first-game',kind:'student',joined_at:'2026-10-01'},{game_id:'second-game',kind:'student',joined_at:'2026-11-01'}],
 responses=[successful],online=true,adoptions=[{error:null}],teacherError=null,membershipError=null}={}){
 const slots=[],navigation=[],calls={auth:0,adopt:0,profiles:0,teacherList:0,access:0,membership:0,saved:0},storage=new Map();
 let cursor=0,tree;
 const react={
  useState(value){const i=cursor++;if(!slots[i])slots[i]={value};return[slots[i].value,updated=>slots[i].value=typeof updated==='function'?updated(slots[i].value):updated]},
  useEffect(){cursor++},useMemo(f){cursor++;return f()},useRef(value){const i=cursor++;if(!slots[i])slots[i]={value:{current:value}};return slots[i].value}
 };
 const jsx=(type,props)=>({type,props:props||{}});
 const from=table=>{
  if(table==='teacher_profiles'){
   return {select(){return this},eq(){return this},async maybeSingle(){calls.profiles++;return{data:teacher?{last_game_id:lastGame}:null,error:teacherError}},
    update(){return this},then(resolve){calls.saved++;resolve({error:null})}};
  }
  assert.equal(table,'game_members');
  return{select(fields){assert(fields.includes('game_id'));return this},eq(field,value){assert.equal(field,'user_id');assert.equal(value,'fixture-user');return this},
   in(field,list){assert.equal(field,'kind');assert.equal(list.join(','),'student,observer');return this},
   is(field,value){assert.equal(field,'roster_archived_at');assert.equal(value,null);return this},
   order(field,opts){assert.equal(field,'joined_at');assert.equal(opts.ascending,false);return this},
   async limit(number){assert.equal(number,20);calls.membership++;return{data:memberships,error:membershipError}}};
 };
 const api={from,auth:{getSession(){throw Error('Password login must not refresh stale session')},
  async setSession(v){assert.equal(v.access_token,'fixture-access');return adoptions[Math.min(calls.adopt++,adoptions.length-1)];}},
  async rpc(name){
   if(name==='list_my_teacher_games'){calls.teacherList++;return{data:{games:teacherGames},error:null}}
   if(name==='ensure_my_game_access'){calls.access++;return{data:true,error:null}}
   throw Error('Unexpected RPC '+name);
  }
 };
 const errors=loadModule(errorSource),transport=loadModule(authSource);
 const requireFor=name=>{
  if(name==='react')return react;
  if(name==='react/jsx-runtime')return{jsx,jsxs:jsx};
  if(name==='next/navigation')return{useRouter:()=>({push:url=>navigation.push(url)})};
  if(name==='@/lib/supabase')return services||{supabase:api,createPasswordAuthClient:()=>({auth:{async signInWithPassword(opts){
   calls.auth++;assert.equal(opts.email,'probe@example.com');return responses[Math.min(calls.auth-1,responses.length-1)];
  }}})};
  if(name==='@/lib/userError')return errors;
  if(name==='@/lib/authTransport')return transport;
  if(name==='@/lib/rememberedGameCodes')return{readRememberedGameCodes:()=>[],rememberGameCode:()=>[],forgetRememberedGameCode:()=>[]};
  if(name==='lucide-react'||name.startsWith('@/components/'))return new Proxy({}, {get:()=> 'fixture'});
  throw Error('Unexpected import: '+name);
 };
 const browserStorage={
  getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)
 };
 const browser={location:{search:'',origin:'https://fixture.example',hostname:'fixture.example'},localStorage:browserStorage,sessionStorage:{getItem:()=>null,setItem(){}},history:{},setTimeout};
 const mod={exports:{}};
 vm.runInNewContext('(function(require,module,exports){'+source+'})',
  {console,navigator:{onLine:online},window:browser,URLSearchParams,setTimeout:fn=>{queueMicrotask(fn);return 1},clearTimeout(){}}
 )(requireFor,mod,mod.exports);
 function render(){cursor=0;tree=mod.exports.default();return tree}
 function change(match,value){const node=nodes(tree,match)[0];assert(node,'Field not found');
  node.props.onChange({target:{value,checked:value}});render();}
 render();
 return{calls,navigation,storage,render,
  fields:()=>nodes(tree,n=>n.type==='input').map(n=>({type:n.props.type,id:n.props.id,name:n.props.name})),
  toggleRemember(){change(n=>n.type==='input'&&n.props.type==='checkbox',true)},
  preferGame(id){storage.set('gos-id:last-member-game:fixture-user',id)},
  error:()=>label(nodes(tree,n=>n.props?.role==='alert')[0]),
  busy(){return nodes(render(),n=>n.type==='form')[0].props['aria-busy']},
  fillPassword(){
   change(n=>n.type==='input'&&n.props.type==='email','probe@example.com');
   change(n=>n.type==='input'&&n.props.type==='password','fixture-pass');
  },
  fillInvite(kind){
   nodes(tree,n=>n.type==='button'&&label(n).includes('Первый вход по приглашению'))[0].props.onClick();render();
   if(kind==='guest'){nodes(tree,n=>n.type==='button'&&label(n)==='Гость')[0].props.onClick();render();}
   change(n=>n.props?.name==='fullName','Участник Тестовый');
   change(n=>n.props?.name==='gameCode','TEST');
   change(n=>n.props?.id==='invite-code','QA-CODE');
   if(kind==='student')change(n=>n.props?.name==='group','Учебная группа');
  },
  async submit(){const form=nodes(tree,n=>n.type==='form')[0];assert(form);await form.props.onSubmit({preventDefault(){}});render()}
 };
}
// Use the real Auth/PostgREST SDK and app transport with only network and timers replaced.
function networkFixture(stalled,{teacher=false,partial=false,partialStatus=200}={}){
 const base='https://fixture.invalid',timers=new Map(),calls=[];
 const anonymousId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',gameId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 const personalId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
 const authUser=is_anonymous=>({id:is_anonymous?anonymousId:personalId,aud:'authenticated',role:'authenticated',is_anonymous,user_metadata:{full_name:'Участник Тестовый'}});
 const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
 const authSession=anonymous=>({access_token:encode({alg:'HS256'})+'.'+encode({sub:authUser(anonymous).id,exp:Math.floor(Date.now()/1000)+3600})+'.fixture-sig',
  refresh_token:'fixture-refresh',expires_in:3600,token_type:'bearer',user:authUser(anonymous)});
 function json(body){return Response.json(body)}
 let now=0,sequence=0,held;
 const network=async(url,init)=>{
  const parsed=new URL(url);assert.equal(parsed.origin,base);
  const key=init.method+' '+parsed.pathname;
  const claims=new Headers(init.headers).get('authorization')?.split('.')[1];
  const userId=claims?JSON.parse(Buffer.from(claims,'base64url').toString()).sub:null;
  calls.push({key,userId,body:init.body?JSON.parse(init.body):null});
  if(key===stalled&&!held){
   held={signal:init.signal,aborts:0};
   if(partial){
    const body=new ReadableStream({start(controller){
     controller.enqueue(new TextEncoder().encode('{'));
     init.signal?.addEventListener('abort',()=>{held.aborts++;controller.error(init.signal.reason)},{once:true});
    }});
    return new Response(body,{status:partialStatus,headers:{'content-type':'application/json'}});
   }
   return new Promise((_resolve,reject)=>init.signal?.addEventListener('abort',()=>{held.aborts++;reject(init.signal.reason)},{once:true}));
  }
  switch(key){
  case 'POST /auth/v1/signup':return json(authSession(true));
  case 'POST /auth/v1/token':return json(authSession(false));
  case 'GET /auth/v1/user':return json(authUser(false));
  case 'POST /auth/v1/logout':return new Response(null,{status:204});
  case 'GET /rest/v1/teacher_profiles':return json(teacher?[{last_game_id:null,user_id:personalId}]:[]);
  case 'PATCH /rest/v1/teacher_profiles':{
   const response=new Response(null,{status:204});
   Object.defineProperty(response,'body',{value:new ReadableStream({start(c){c.close()}})});
   return response;
  }
  case 'GET /rest/v1/game_members':return json([{game_id:gameId,kind:'student'}]);
  case 'POST /rest/v1/rpc/list_my_teacher_games':return json({games:[{id:gameId,status:'open'}]});
  case 'POST /rest/v1/rpc/ensure_my_game_access':{
   // Chromium/Firefox may report a non-null stream for a network 204.
   // Node's Response(null) alone would hide this browser regression.
   const response=new Response(null,{status:204});
   Object.defineProperty(response,'body',{value:new ReadableStream({start(c){c.close()}})});
   return response;
  }
  case 'POST /rest/v1/rpc/join_game_as_role':return json(gameId);
  default:throw Error('Unexpected fixture route '+key);
  }
 };
 const globals={URL,URLSearchParams,Headers,Response,AbortController,fetch:network,performance,window:{},
  setTimeout(fn,delay){const id=++sequence;timers.set(id,{fn,at:now+delay});return id;},
  clearTimeout(id){timers.delete(id);}};
 const libs={'./userError':loadModule(errorSource),'./authTransport':loadModule(authSource,globals),
  './boundedSessionRefresh':loadModule(refreshSource,globals),'@supabase/supabase-js':require('@supabase/supabase-js')};
 const services=loadModule(clientSource,{...globals,require:name=>libs[name],process:{env:{NEXT_PUBLIC_SUPABASE_URL:base}}});
 return {services,calls,gameId,anonymousId,get held(){return held;},get timers(){return timers.size;},
  async seedTeacher(){const {access_token,refresh_token}=authSession(false);
   assert.equal((await services.supabase.auth.setSession({access_token,refresh_token})).error,null);},
  advance(ms){now+=ms;for(const [id,timer] of timers)if(timer.at<=now){timers.delete(id);timer.fn();}}
 };
}

const nextTurn=()=>new Promise(resolve=>setImmediate(resolve));
async function assertUnlocksOnDeadline({operation,limit,kind,teacher=false,switchTeacher=false,partial=false}){
 const fixture=networkFixture(operation,{teacher,partial});
 const form=harness({services:fixture.services});
 if(switchTeacher)await fixture.seedTeacher();
 if(kind)form.fillInvite(kind);else form.fillPassword();
 const pending=form.submit();await nextTurn();
 assert(fixture.held,operation+' must be reached by the actual entry form');
 assert(form.busy(),'The entry form waits for the pending request');
 fixture.advance(limit-1);assert.equal(fixture.held.aborts,0,'No premature cancellation');
 fixture.advance(1);await nextTurn();
 assert.equal(fixture.held.aborts,1,operation+' must abort once at '+limit+'ms');
 assert.equal(form.busy(),false,'The form becomes usable without reloading');
 await pending;
 assert.match(form.error(),/Сервер .* не ответил|Повторите вход/,'Report the timeout in the existing form');
 assert.deepEqual(form.navigation,[],'A timed out request does not authorize navigation');
 assert.equal(fixture.calls.filter(call=>call.key===operation).length,1,'No automatic replay');
 assert.equal(fixture.timers,0,'No timer remains after cancellation');
 await form.submit();
 assert.equal(fixture.calls.filter(call=>call.key===operation).length,switchTeacher?1:2);
 assert.deepEqual(form.navigation,['/game/'+fixture.gameId]);
 assert.equal(fixture.timers,0,'No timer remains after successful retry');
 const joins=fixture.calls.filter(call=>call.key==='POST /rest/v1/rpc/join_game_as_role');
 if(kind){
  assert.equal(joins.at(-1).body.p_expected_kind,kind==='guest'?'observer':'student');
  assert.equal(joins.at(-1).userId,fixture.anonymousId,'Only the anonymous identity may join in this fixture');
  if(operation.endsWith('/join_game_as_role'))assert.equal(fixture.calls.filter(call=>call.key==='POST /auth/v1/signup').length,1,'Retry reuses the anonymous session');
 }
}

async function main(){
 const pass=async(name,fn)=>{try{await fn();console.log('PASS '+name)}catch(e){console.error('FAIL '+name+': '+e.stack);process.exitCode=1}};

 for(const [operation,limit,kind,teacher=false,switchTeacher=false] of [
  ['POST /auth/v1/signup',30000,'student'],
  ['POST /auth/v1/logout',30000,'student',true,true],
  ['POST /rest/v1/rpc/join_game_as_role',30000,'guest'],
  ['GET /rest/v1/teacher_profiles',14000,null,true],
  ['POST /rest/v1/rpc/list_my_teacher_games',30000,null,true],
  ['POST /rest/v1/rpc/ensure_my_game_access',30000,null,true],
  ['PATCH /rest/v1/teacher_profiles',30000,null,true]
 ])await pass(operation+' releases entry by '+limit+'ms and allows an explicit retry',
  ()=>assertUnlocksOnDeadline({operation,limit,kind,teacher,switchTeacher}));
 await pass('Password response with partial JSON still expires without replay',
  ()=>assertUnlocksOnDeadline({operation:'POST /auth/v1/token',limit:45000,partial:true}));
 await pass('Joining as guest cannot hang on partially received JSON',
  ()=>assertUnlocksOnDeadline({operation:'POST /rest/v1/rpc/join_game_as_role',limit:30000,kind:'guest',partial:true}));
 for(const [operation,teacher] of [['GET /rest/v1/teacher_profiles',true],['GET /rest/v1/game_members',false]])
  await pass(operation+' still expires at 14000ms after partial JSON',
   ()=>assertUnlocksOnDeadline({operation,limit:14000,teacher,partial:true}));
 await pass('A partial HTTP 402 unlocks the form and keeps the REST quota stop',async()=>{
  const operation='POST /rest/v1/rpc/join_game_as_role';
  const fixture=networkFixture(operation,{partial:true,partialStatus:402});
  const form=harness({services:fixture.services});form.fillInvite('student');
  const pending=form.submit();await nextTurn();fixture.advance(30000);await nextTurn();
  assert.equal(form.busy(),false);await pending;
  assert.match(form.error(),/код 402/);assert.equal(fixture.held.aborts,1);
  await form.submit();
  assert.equal(fixture.calls.filter(call=>call.key===operation).length,1,'The quota stop suppresses a second outbound request');
  assert.deepEqual(form.navigation,[]);
 });

 await pass('Password Auth allows a delayed first response without duplicate calls',async()=>{
  const mod={};
  const compiled=ts.transpileModule(fs.readFileSync('lib/authTransport.ts','utf8'),{
   compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText;
  let scheduled=0,fireDeadline=()=>{},respond=()=>{};
  new Function('exports','setTimeout','clearTimeout','AbortController','URL',compiled)(
   mod,(fn,ms)=>{scheduled=ms;fireDeadline=fn;return 1},()=>{},AbortController,URL);
  const password=mod.fetchWithAuthTimeout('https://example.supabase.co/auth/v1/token?grant_type=password',
   {method:'POST'},(_url,init)=>new Promise(resolve=>{
    assert(!init.signal.aborted,'Valid delayed sign-in must not be aborted prematurely');
    respond=()=>resolve({status:200});
   }));
  assert.equal(scheduled,45000,'Password request must survive the old 12-second limit');
  respond();assert.equal((await password).status,200);
  const verify=mod.fetchWithAuthTimeout('https://example.supabase.co/auth/v1/user',
   {method:'GET'},(_url,init)=>new Promise((_resolve,reject)=>{
    init.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});
   }));
  assert.equal(scheduled,30000,'Verification has a finite, separate deadline');
  fireDeadline();
  await assert.rejects(verify,/Сервер авторизации не ответил за 30 секунд/);
  assert.equal(mod.isTransientAuthError({message:'Сервер авторизации не ответил за 45 секунд. Повторите вход.'}),false,
   'A fully elapsed password request must not be automatically duplicated');
 });
 await pass('A timed-out password request is not submitted twice',async()=>{
  const h=harness({responses:[{data:{session:null},error:{message:'Сервер авторизации не ответил за 45 секунд. Повторите вход.'}}]});
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0].props.onChange({target:{value:'probe@example.com'}});h.render();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'fixture-pass'}});h.render();
  await h.submit();assert.equal(h.calls.auth,1);assert.deepEqual(h.navigation,[]);
 });
 await pass('Personal password login is the default; no game code or role switch',async()=>{
  const h=harness();assert.equal(h.fields().filter(x=>x.type==='email').length,1);
  assert.equal(h.fields().filter(x=>x.type==='password').length,1);
  assert.equal(h.fields().filter(x=>x.type==='checkbox').length,1);
  assert(!h.fields().some(x=>x.id==='personal-game-code'));});
 await pass('Student goes straight to their most recently joined active game',async()=>{
  const h=harness();h.render();
  const email=nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0];email.props.onChange({target:{value:' Probe@Example.com '}});h.render();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'fixture-pass'}});h.render();
  await h.submit();assert.equal(h.calls.auth,1);assert.equal(h.calls.profiles,1);assert.equal(h.calls.membership,1);
  assert.deepEqual(h.navigation,['/game/first-game']); // server returns ordered memberships; fixture array is order of server result
 });
 await pass('Remembered account-specific membership takes precedence',async()=>{
  const h=harness();h.preferGame('second-game');
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0].props.onChange({target:{value:'probe@example.com'}});h.render();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'fixture-pass'}});h.render();
  await h.submit();assert.deepEqual(h.navigation,['/game/second-game']);});
 await pass('Teacher goes to the last authorized game rather than another user’s game',async()=>{
  const h=harness({teacher:true});
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0].props.onChange({target:{value:'probe@example.com'}});h.render();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'fixture-pass'}});h.render();
  await h.submit();assert.equal(h.calls.teacherList,1);assert.equal(h.calls.access,1);
  assert.equal(h.calls.membership,0);assert.deepEqual(h.navigation,['/game/latest-game']);});
 await pass('Teacher with no games enters protected permanent cabinet',async()=>{
  const h=harness({teacher:true,teacherGames:[]});
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0].props.onChange({target:{value:'probe@example.com'}});h.render();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'fixture-pass'}});h.render();
  await h.submit();assert.deepEqual(h.navigation,['/teacher']);assert.equal(h.calls.membership,0);});
 await pass('Only the email is remembered, never the plaintext password',async()=>{
  const h=harness();h.toggleRemember();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0].props.onChange({target:{value:'probe@example.com'}});h.render();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'very-secret-password'}});h.render();
  await h.submit();assert.equal(h.storage.get('gos-id:remembered-login-email'),'probe@example.com');
  assert(![...h.storage.values()].some(v=>v==='very-secret-password'));});
 await pass('Denied teacher profile read is fail-closed',async()=>{
  const h=harness({teacherError:{message:'Denied',code:'42501'}});
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0].props.onChange({target:{value:'probe@example.com'}});h.render();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'fixture-pass'}});h.render();
  await h.submit();assert.equal(h.calls.membership,0);assert.deepEqual(h.navigation,[]);});
 await pass('Missing student membership cannot open any game',async()=>{
  const h=harness({memberships:[]});
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0].props.onChange({target:{value:'probe@example.com'}});h.render();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'fixture-pass'}});h.render();
  await h.submit();assert.deepEqual(h.navigation,[]);assert.match(h.error(),/активная игра/);});
 await pass('Invalid credentials are not retried',async()=>{
  const h=harness({responses:[{data:{session:null},error:{message:'Invalid login credentials',code:'invalid_credentials',status:400}}]});
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0].props.onChange({target:{value:'probe@example.com'}});h.render();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'incorrect'}});h.render();
  await h.submit();assert.equal(h.calls.auth,1);assert.deepEqual(h.navigation,[]);});
 await pass('HTTP 402 never causes repeated auth requests',async()=>{
  const h=harness({responses:[{data:{session:null},error:{message:'Payment Required',code:'exceed_egress_quota',status:402}}]});
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0].props.onChange({target:{value:'probe@example.com'}});h.render();
  nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'incorrect'}});h.render();
  await h.submit();assert.equal(h.calls.auth,1);assert.deepEqual(h.navigation,[]);});
 await pass('Offline mode does not contact Auth',async()=>{
  const h=harness({online:false});await h.submit();assert.equal(h.calls.auth,0);assert.deepEqual(h.navigation,[]);});
 await pass('40 concurrent simulated students do not duplicate logins',async()=>{
  const hs=Array.from({length:40},()=>harness());
  for(const h of hs){
   nodes(h.render(),n=>n.type==='input'&&n.props.type==='email')[0].props.onChange({target:{value:'probe@example.com'}});h.render();
   nodes(h.render(),n=>n.type==='input'&&n.props.type==='password')[0].props.onChange({target:{value:'fixture-pass'}});h.render();
  }
  await Promise.all(hs.map(h=>h.submit()));
  assert(hs.every(h=>h.calls.auth===1&&h.calls.membership===1&&h.navigation.length===1));});
}
main().catch(e=>{console.error(e);process.exitCode=1});
