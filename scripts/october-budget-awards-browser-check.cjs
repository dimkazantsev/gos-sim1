/* Real components, responsive interactions and payload assertions. Server guards
   are checked independently by fiscal/achievement-integration-check.sql. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright-core');
const {startTestServer,closeTestBrowser,stopTestServer,cleanTestRoute}=require('./browser-test-runtime.cjs');
const root=path.resolve(__dirname,'..'),route=path.join(root,'app/october-budget-test-route'),screens=path.join(root,'.design-review/screenshots');
const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium','/opt/google/chrome/chrome'].find(p=>p&&fs.existsSync(p));
if(!chrome)throw Error('Chrome is required for iteration checks');
const fixture=JSON.parse(fs.readFileSync(path.join(root,'.design-review/fixture.json'),'utf8'));
const budget2026=require('../data/federal-budget-2026.json');
const refs=JSON.parse(fs.readFileSync(path.join(root,'data/regions.json'),'utf8'));
const allDefinitions=fs.readFileSync(path.join(root,'content/achievements.tsv'),'utf8').trim().split('\n').map((s,i)=>{const [title,description]=s.split('|');return {id:'medal-'+String(i+1).padStart(3,'0'),title,description,hidden:i>=60,earned_at:i===0||i===60?'2026-10-01T12:00:00Z':null,progress:i===1?50:0}});
const definitions=allDefinitions.filter(x=>!x.hidden||x.earned_at);
const source=`'use client';
import {useEffect,useState} from 'react';
import TeacherAwards from '../../components/game/TeacherAwards';
import BudgetView from '../../components/game/BudgetView';
import {AwardShelf,AchievementCelebration} from '../../components/game/Achievements';
import StageArtifacts from '../../components/game/StageArtifacts';
import DocumentsView from '../../components/game/DocumentsView';
import RepublicComic from '../../components/game/RepublicComic';
import ChatPanel from '../../components/game/ChatPanel';
import type {ReturnTypeRepublic} from '../../components/game/viewTypes';
const initial=${JSON.stringify(fixture)};initial.members[1].full_name="Миронова Анна";initial.members[2].full_name="Миронова Людмила";initial.members[3].full_name="Илья Тихонов";
export default function Test(){const [data,setData]=useState(initial),[view,setView]=useState('budget'),[template,setTemplate]=useState(''),[comic,setComic]=useState(false),[notice,setNotice]=useState(''),[chatDraft,setChatDraft]=useState(''),[chatChannel,setChatChannel]=useState(initial.channelId);
 useEffect(()=>{document.body.dataset.iterationReady='yes'},[]);useEffect(()=>{document.body.dataset.iterationTeacher=String(data.teacher)},[data.teacher]);
 const g={...data,refreshDocuments:async(id:string)=>{if(!data.formalDocuments.some((doc:any)=>doc.id===id))throw Error('Unknown selected fixture document')},setError:setNotice,channelId:chatChannel,messages:[],setChannelId:setChatChannel,setChatOpen:(open:boolean)=>{if(!open)setView('budget')},sendText:async(text:string,target=chatChannel,mentions:string[]=[] )=>{setNotice(JSON.stringify({text,channel:target,mentions}));return true},sendChatFile:async(file:File,caption='')=>{setNotice(JSON.stringify({fileName:file.name,caption,channel:chatChannel}));return true},refreshChatDirectory:async()=>setData(old=>({...old,channels:[...initial.channels,...initial.members.slice(1).map(m=>({id:'direct-'+m.user_id,name:m.full_name,kind:'private'}))]})),refresh:async()=>setData(old=>({...old,channels:[...initial.channels,...initial.members.slice(1).map(m=>({id:'direct-'+m.user_id,name:m.full_name,kind:'private'}))]})),createFormalDocument:async(p:any,file?:File)=>{setNotice(JSON.stringify({...p,fileName:file?.name}));const doc={...initial.formalDocuments[0],id:'iteration-doc',title:p.title,body_text:p.bodyText,doc_type:p.docType,subject_key:p.subjectKey,subject_label:p.subjectLabel,author_id:data.me.user_id,stage_no:p.stageNo,status_code:'draft',status_label:'Черновик',metadata:p.metadata};setData(old=>({...old,formalDocuments:[doc,...old.formalDocuments]}));return doc.id}} as unknown as ReturnTypeRepublic;
 return <main style={{padding:16,maxWidth:1200,margin:'0 auto'}}><nav aria-label='Проверка итерации' style={{display:'flex',gap:8,flexWrap:'wrap',marginBottom:16}}>{['budget','stage','awards','teacher-awards','chat'].map(v=><button key={v} onClick={()=>setView(v)}>{({budget:'Бюджет',stage:'Этап',awards:'Награды','teacher-awards':'Управление наградами',chat:'Чат'} as any)[v]}</button>)}<button onClick={()=>setData(old=>({...old,teacher:!old.teacher,me:old.teacher?initial.members[1]:initial.me}))}>{data.teacher?'Режим студента':'Режим преподавателя'}</button><button onClick={()=>setComic(true)}>Комиксы</button></nav>
 {view==='budget'&&<BudgetView g={g} onOpenDocument={()=>setView('registry')} onOpenEvents={()=>setNotice('События открыты')}/>}
 {view==='stage'&&<StageArtifacts g={g} stage={data.stages[9]} onCreateDocument={key=>{setTemplate(key);setView('registry')}} onOpenDocument={()=>setView('registry')} onOpenVotes={()=>setNotice('Голосования')} onNavigate={()=>setView('budget')} onOpenWork={()=>setView('work')}/>}
 {view==='work'&&<section aria-label='Работа · Государственные программы'><h2>Государственные программы</h2><p>Редактор программ открыт через вкладку «Работа».</p></section>}
 {view==='registry'&&<DocumentsView g={g} createTemplate={template} createStageNo={10} onOpenVotes={()=>{}} onSelectDocument={()=>setTemplate('')}/>}
 {view==='chat'&&<ChatPanel g={g} draft={chatDraft} onDraftChange={setChatDraft}/>}
 {view==='teacher-awards'&&data.teacher&&<TeacherAwards g={g}/>}
 {view==='awards'&&<AwardShelf gameId={data.game.id} userId='student-0' showCatalog defaultCollapsed/>}
 <AchievementCelebration gameId={data.game.id} userId={data.me.user_id} enabled={!data.teacher}/>
 <RepublicComic initialView="archive" gameId={data.game.id} open={comic} onClose={()=>setComic(false)}/><output id='iteration-output' style={{display:'block',maxWidth:'100%',overflowWrap:'anywhere',whiteSpace:'pre-wrap'}}>{notice}</output></main>;
}`;
const address='http://127.0.0.1:3996/october-budget-test-route';let server,browser,logs='';
async function ready(){for(let i=0;i<60;i++){if(server.exitCode!==null)throw Error(logs);try{if((await fetch(address,{signal:AbortSignal.timeout(5000)})).ok)return}catch{}await new Promise(r=>setTimeout(r,1000))}throw Error('Iteration route unavailable: '+logs)}
function region(r,i){return {...r,region_code:r.code,game_id:'design-preview',budget_year:2026,enterprises:900+i*7,employees_per_firm:14,monthly_wage:56000,profit_per_firm:3,consumption_per_firm:4,expenditure:24000+i*70,transfer_in:4000+i*15,debt:1800,compliance:.92,activity_multiplier:1,cost_multiplier:1,source_url:r.statistics_source,source_year:r.statistics_year}}
async function geometry(page){const r=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,buttons:[...document.querySelectorAll('.budgetRateFields button,.stageArtifactActions button,.awardShelf nav button,.teacherAwardFilters nav button,.teacherAwardGrid article>button')].filter(x=>x.getBoundingClientRect().height).map(x=>x.getBoundingClientRect().height)}));assert(r.scroll<=r.width+2,'No page overflow: '+JSON.stringify(r));assert(r.buttons.every(h=>h>=44),'Touch targets >=44px: '+JSON.stringify(r.buttons))}
(async()=>{fs.mkdirSync(route,{recursive:true});fs.mkdirSync(screens,{recursive:true});fs.writeFileSync(path.join(route,'page.tsx'),source);server=startTestServer(root,3996,{NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'build-placeholder-key'});for(const s of [server.stdout,server.stderr])s.on('data',x=>{logs=(logs+x).slice(-5000)});
try{await ready();browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox','--disable-dev-shm-usage']});for(const width of [320,390,768,1440]){const context=await browser.newContext({viewport:{width,height:1000},reducedMotion:'reduce',hasTouch:width<600,isMobile:width<600}),page=await context.newPage(),errors=[],calls=[],regions=refs.map(region),proposals=[],ledger=[];let notifications=0,regionalEventActive=false;const policy={key_rate:16,fx_rate:80,oil_price:75,cutoff_price:60,inflation:6.00000953,federal_expenditure:500000,municipal_expenditure:200000,baseline_economy:50,baseline_trust:50,updated_at:'2026-10-02T10:00:00Z'};const awardCatalog=allDefinitions.map(a=>({...a,earned_count:a.earned_at?1:0}));page.on('pageerror',e=>errors.push(e.message));
await page.route('https://*.supabase.co/**',async route=>{const url=route.request().url(),rpc=url.split('/rpc/')[1]?.split('?')[0],p=rpc?route.request().postDataJSON():null;let response=rpc?null:[];if(rpc)calls.push({rpc,...p});
 if(rpc==='get_fiscal_budget')response={regions,rates:[],proposals,ledger,can_propose:await page.evaluate(()=>document.body.dataset.iterationTeacher==='true')};
 if(rpc==='get_budget_simulator')response={state:{anchor:{key_rate:16,fx_rate:80,oil_price:75,inflation:6,enterprises:regions.reduce((n,r)=>n+r.enterprises*r.activity_multiplier,0),economy:50,trust:50},internal_debt:budget2026.internal_debt_end,external_debt:budget2026.external_debt_end,reserve_remaining:budget2026.reserve_available_model,service_adjustment:0,revenue_adjustment:0,last_financing:budget2026.financing,last_plan_id:null,financing_rates:{},month:0,version:1},plans:[],requests:[],contracts:[],ledger:[],regional_events:[{id:'regional-case-54',title:'Научный аванс',situation:'Региональный научно-образовательный центр требует софинансирования инфраструктуры и оборудования.',status:regionalEventActive?'assigned':'ready',region_code:'54',assigned:regionalEventActive,budget_request:{section_key:'09',kind:'subsidy',amount:1250,cofinancing:250,expected_result:'Запуск научно-образовательного центра и достижение целевых показателей.',justification:'Софинансирование строительства и оснащения регионального научно-образовательного центра.'}}],can_prepare:await page.evaluate(()=>document.body.dataset.iterationTeacher==='true'),can_request:true,event_count:1};
 if(rpc==='get_fiscal_context')response={policy,metrics:{economy:50,public_trust:50},can_change_rate:await page.evaluate(()=>document.body.dataset.iterationTeacher==='true')};
 if(rpc==='set_fiscal_policy')Object.assign(policy,p.p_values,{updated_at:new Date().toISOString()});
 if(rpc==='get_achievement_catalog_counts')response={total:awardCatalog.length,open:awardCatalog.filter(a=>!a.hidden).length,hidden:awardCatalog.filter(a=>a.hidden).length};
 if(rpc==='get_teacher_achievements')response=awardCatalog;
 if(rpc==='get_teacher_achievement_stats')response=[{user_id:fixture.members[1].user_id,opened:awardCatalog[0].hidden?0:1,hidden:awardCatalog[0].hidden?2:1,total:2},{user_id:fixture.members[2].user_id,opened:2,hidden:0,total:2}];
 if(rpc==='set_achievement_visibility')awardCatalog.find(a=>a.id===p.p_achievement_id).hidden=p.p_hidden;
 if(rpc==='get_fiscal_legal_plans')response={plans:[{id:'budget-scenario',title:'Учебный федеральный бюджет',budget_year:2027,source_note:'Учебные миллионы рублей',revenue:12000,expenditure:15000,balance:-3000,debt_end:3500,financing:500,legal_status:'ready',document_id:'budget-doc',registry_no:'ФБ-2027-1',document_status:'Первое чтение',allocations:[{program_id:'program-1',title:'Научное развитие',ministry:'Министерство образования',amount:7000}]}],programs:[{id:'program-1',title:'Научное развитие',ministry:'Министерство образования',total_budget:7000,vote_id:null}]};
 if(rpc==='list_regional_cases')response=[{id:'regional-case-54',title:'Научный аванс',status:'ready',comic_scene:{region_code:'54'}}];
 if(rpc==='set_fiscal_enterprise_total'){
  const total=regions.reduce((sum,r)=>sum+r.enterprises,0);assert.equal(p.p_expected_total,total);
  const shares=regions.map(r=>({r,base:Math.floor(r.enterprises*p.p_target/total),rem:r.enterprises*p.p_target%total})).sort((a,b)=>b.rem-a.rem||a.r.region_code.localeCompare(b.r.region_code));
  const extras=p.p_target-shares.reduce((sum,v)=>sum+v.base,0);
  shares.forEach((v,i)=>{v.r.enterprises=v.base+(i<extras?1:0)});
 }
 if(rpc==='set_fiscal_parameters'){Object.assign(regions.find(r=>r.region_code===p.p_region),p.p_values);ledger.push({id:1,region_code:p.p_region,note:'Параметры изменены',source_type:'teacher',created_at:new Date().toISOString()})}
 if(rpc==='propose_fiscal_rate'){proposals.push({id:'proposal-1',tax_key:p.p_tax,region_code:p.p_region,new_rate:p.p_rate,status:'pending',document_id:'iteration-doc',author_id:'teacher-demo'});response='proposal-1'}
 if(rpc==='start_regional_case'){regionalEventActive=true;response='regional-case-54'}
 if(rpc==='get_game_achievements')response=awardCatalog.filter(a=>!a.hidden||a.earned_at);
 if(rpc==='evaluate_game_achievements')response=2;
 if(rpc==='claim_achievement_notification'){response=notifications++===0?definitions[0]:null}
 if(url.includes('/republic_comic_chapters'))response=[{id:'chapter-10',stage_no:10,kind:'completed',title:'Государственные программы',body:'Создана программа. Документы: 1. Голосования: 0.',snapshot:{documents:1,votes:0},created_at:'2026-10-01'},{id:'preview-11',stage_no:11,kind:'preview',title:'Следующая глава: Заседание Правительства',body:'Подготовьте повестку и рассмотрение программы.',snapshot:{},created_at:'2026-10-01'}];
 if(rpc==='open_direct_conversation')response='direct-'+p.p_recipient;
 if(rpc==='get_formal_subjects')response=['government','ministry','gd_deputy'];
 await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(response)});
});
await page.goto(address);await page.waitForFunction(()=>document.body.dataset.iterationReady==='yes');
await page.getByRole('tab',{name:/Регионы/}).click();
const budgetMap=page.getByRole('group',{name:'Бюджетная карта регионов'});
await budgetMap.locator('path[role=button]').first().waitFor();assert.equal(await budgetMap.locator('path[role=button]').count(),89);
await geometry(page);await page.screenshot({path:path.join(screens,'budget-map-'+width+'.png')});await budgetMap.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(screens,'budget-regions-'+width+'.png')});
await page.getByRole('button',{name:'Таблица',exact:true}).click();const regionTable=page.getByLabel('Таблица бюджетов регионов');assert.equal(await regionTable.locator('tbody tr').count(),89);await page.getByRole('button',{name:'Новосибирская область',exact:true}).click();await page.getByRole('region',{name:'Бюджет выбранного региона'}).getByRole('heading',{name:'Новосибирская область'}).waitFor();
await page.locator('.fiscalMacroStats article').filter({has:page.getByText('Инфляция',{exact:true})}).getByText('6 % в год',{exact:true}).waitFor();
await page.locator('.fiscalMacroStats article').filter({has:page.getByText('Количество предприятий',{exact:true})}).getByText(new Intl.NumberFormat('ru-RU').format(regions.reduce((sum,r)=>sum+r.enterprises,0))+' ед.',{exact:true}).waitFor();
await page.getByText('Исходные параметры выбранного региона',{exact:true}).click();await page.getByLabel('Предприятия, ед.').fill('1234');await page.getByRole('button',{name:'Сохранить параметры региона',exact:true}).click();await page.getByRole('status').filter({hasText:'Исходные параметры региона сохранены'}).waitFor();assert.equal(calls.find(x=>x.rpc==='set_fiscal_parameters').p_values.enterprises,1234);
const enterpriseCard=page.locator('.fiscalMacroStats article').filter({has:page.getByText('Количество предприятий',{exact:true})});
const totalBefore=regions.reduce((sum,r)=>sum+r.enterprises,0),regionBefore=regions.find(r=>r.region_code==='54').enterprises;
await enterpriseCard.getByText(new Intl.NumberFormat('ru-RU').format(totalBefore)+' ед.',{exact:true}).waitFor();
const writesBefore=calls.filter(x=>x.rpc==='set_fiscal_parameters').length;
await enterpriseCard.getByRole('button',{name:/Изменить количество предприятий/}).click();
const enterpriseEditor=page.getByRole('group',{name:'Корректировка количества предприятий'});
await enterpriseEditor.getByLabel('Новое количество предприятий по стране, ед.').fill(String(totalBefore+100));
assert.equal(await enterpriseEditor.getByRole('button',{name:/Регион корректировки/}).count(),0,'National mode does not request a region');
assert.equal(await enterpriseEditor.getByRole('button',{name:'Применить корректировку',exact:true}).isDisabled(),false,'National mode is available by default');
await enterpriseEditor.getByRole('button',{name:/Масштаб корректировки/}).click();
await page.getByRole('option',{name:'Отдельный регион',exact:true}).click();
assert(await enterpriseEditor.getByRole('button',{name:'Применить корректировку',exact:true}).isDisabled(),'Regional mode must explicitly select affected region');
await enterpriseEditor.getByRole('button',{name:/Регион корректировки/}).click();
await page.getByRole('option',{name:'Новосибирская область',exact:true}).click();
await enterpriseEditor.getByLabel('Новое количество предприятий по стране, ед.').fill(String(totalBefore+0.5));
assert(await enterpriseEditor.getByRole('button',{name:'Применить корректировку',exact:true}).isDisabled(),'No fractional enterprises');
await enterpriseEditor.getByLabel('Новое количество предприятий по стране, ед.').fill(String(totalBefore+100));
assert.equal(calls.filter(x=>x.rpc==='set_fiscal_parameters').length,writesBefore,'Opening and editing never writes');
await geometry(page);await enterpriseEditor.getByRole('button',{name:'Применить корректировку',exact:true}).click();
await enterpriseCard.getByText(new Intl.NumberFormat('ru-RU').format(totalBefore+100)+' ед.',{exact:true}).waitFor();
const enterpriseWrites=calls.filter(x=>x.rpc==='set_fiscal_parameters').slice(writesBefore);
assert.equal(enterpriseWrites.length,1,'One write for the manual enterprise correction');assert.equal(enterpriseWrites[0].p_region,'54');assert.deepEqual(enterpriseWrites[0].p_values,{enterprises:regionBefore+100});
const nationalBefore=regions.reduce((sum,r)=>sum+r.enterprises,0),nationalTarget=Math.floor(nationalBefore/2),nationalWritesBefore=calls.filter(x=>x.rpc==='set_fiscal_enterprise_total').length;
await enterpriseCard.getByRole('button',{name:/Изменить количество предприятий/}).click();
assert.equal(await enterpriseEditor.getByRole('button',{name:/Регион корректировки/}).count(),0,'Reopening defaults to national mode');
await enterpriseEditor.getByLabel('Новое количество предприятий по стране, ед.').fill(String(nationalTarget+0.5));
assert(await enterpriseEditor.getByRole('button',{name:'Применить корректировку',exact:true}).isDisabled(),'National mode rejects fractions');
await enterpriseEditor.getByLabel('Новое количество предприятий по стране, ед.').fill('-1');
assert(await enterpriseEditor.getByRole('button',{name:'Применить корректировку',exact:true}).isDisabled(),'National mode rejects negatives');
await enterpriseEditor.getByLabel('Новое количество предприятий по стране, ед.').fill(String(nationalTarget));
assert.equal(calls.filter(x=>x.rpc==='set_fiscal_enterprise_total').length,nationalWritesBefore,'Preview does not write');
await geometry(page);await page.screenshot({path:path.join(screens,'budget-enterprise-national-'+width+'.png')});
await enterpriseEditor.getByRole('button',{name:'Применить корректировку',exact:true}).click();
await enterpriseCard.getByText(new Intl.NumberFormat('ru-RU').format(nationalTarget)+' ед.',{exact:true}).waitFor();
const nationalWrites=calls.filter(x=>x.rpc==='set_fiscal_enterprise_total').slice(nationalWritesBefore);
assert.equal(nationalWrites.length,1,'One national RPC');
assert.equal(nationalWrites[0].p_expected_total,nationalBefore);assert.equal(nationalWrites[0].p_target,nationalTarget);
assert.equal(calls.filter(x=>x.rpc==='set_fiscal_parameters').length,writesBefore+1,'No per-region RPC loop');
console.log('PASS enterprise correction: both modes, one national RPC, '+width+'px');

await page.getByLabel(/Предлагаемая ставка/).fill('2');await page.getByRole('button',{name:'Подготовить налоговую инициативу',exact:true}).click();await page.getByRole('status').filter({hasText:'Инициатива зарегистрирована'}).waitFor();assert.equal(calls.find(x=>x.rpc==='propose_fiscal_rate').p_rate,2);await geometry(page);
await page.locator('.fiscalMacroEditor>summary').click();const inflationField=page.getByLabel('Инфляция, % в год');assert.equal(await inflationField.inputValue(),'6');assert.equal(await inflationField.getAttribute('step'),'1');await inflationField.fill('6.5');await page.getByRole('button',{name:'Применить решение и пересчитать',exact:true}).click();await page.getByRole('alert').filter({hasText:'Инфляция задаётся целым числом'}).waitFor();assert.equal(calls.filter(x=>x.rpc==='set_fiscal_policy').length,0);await inflationField.fill('6');await page.getByLabel('Ключевая ставка, % годовых').fill('');await page.getByLabel('Основание решения').fill('Решение по учебному макросценарию');await page.getByRole('button',{name:'Применить решение и пересчитать',exact:true}).click();await page.getByRole('alert').filter({hasText:'Заполните параметры числами'}).waitFor();assert.equal(calls.filter(x=>x.rpc==='set_fiscal_policy').length,0,'An empty macro input must never become zero');await page.getByLabel('Ключевая ставка, % годовых').fill('19');await page.getByLabel('Основание решения').fill('Решение по учебному макросценарию');await page.getByRole('button',{name:'Применить решение и пересчитать',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.fiscalMacroPanel')?.textContent?.includes('19'));assert.equal(calls.find(x=>x.rpc==='set_fiscal_policy').p_values.key_rate,19);assert(!Object.prototype.hasOwnProperty.call(calls.find(x=>x.rpc==='set_fiscal_policy').p_values,'inflation'),'Unchanged displayed inflation must not overwrite accrued precision');const activityField=page.locator('.fiscalMacroEditor input[placeholder="Автоматически"]');await activityField.fill('115');await page.getByLabel('Основание решения').fill('Ручное изменение деловой активности для сценария');await page.getByRole('button',{name:'Применить решение и пересчитать',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.fiscalMacroStats')?.textContent?.includes('115'));assert.equal(calls.filter(x=>x.rpc==='set_fiscal_policy').at(-1).p_values.activity_override,115,'Manual teacher activity must be saved');await activityField.fill('');await page.getByLabel('Основание решения').fill('Возврат к автоматической деловой активности');await page.getByRole('button',{name:'Применить решение и пересчитать',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.fiscalMacroStats')?.textContent?.includes('115'));assert.equal(calls.filter(x=>x.rpc==='set_fiscal_policy').at(-1).p_values.activity_override,null,'Empty manual activity restores automatic mode');await page.getByRole('tab',{name:/Регионы/}).click();const regionalCase=page.locator('[data-budget-regional-event="regional-case-54"]');await regionalCase.filter({hasText:'Научный аванс'}).waitFor();await regionalCase.getByRole('button',{name:'Начать событие',exact:true}).click();await regionalCase.getByRole('button',{name:'Открыть в событиях',exact:true}).waitFor();assert(calls.some(x=>x.rpc==='start_regional_case'&&x.p_case_id==='regional-case-54'));
await page.getByRole('button',{name:'Режим студента',exact:true}).click();await page.locator('.achievementBurst').waitFor();const toastGeometry=await page.locator('.achievementBurst>button').evaluate(n=>{const b=n.getBoundingClientRect(),i=n.querySelector('svg').getBoundingClientRect();return {width:b.width,height:b.height,offset:Math.max(Math.abs(b.x+b.width/2-i.x-i.width/2),Math.abs(b.y+b.height/2-i.y-i.height/2))}});assert(toastGeometry.width>=44&&toastGeometry.height>=44&&toastGeometry.offset<=1,'Award close control is centered and touchable');assert.equal(await page.getByRole('button',{name:'Сохранить параметры'}).count(),0);assert.equal(await page.getByRole('button',{name:/Изменить количество предприятий/}).count(),0,'Student cannot adjust enterprises');await page.locator('.achievementBurst').getByRole('button',{name:'Закрыть уведомление',exact:true}).click();
await page.getByRole('button',{name:'Награды',exact:true}).click();await page.locator('.awardShelf').getByRole('button',{name:'Все награды',exact:true}).waitFor();assert.equal(await page.locator('.awardEarnedCount').count(),0,'Collapsed award shelf must not repeat the earned count');await page.waitForFunction(()=>document.querySelector('.awardCollectionSummary strong')?.textContent?.trim()==='2',{},{timeout:10000});assert.equal((await page.locator('.awardCollectionSummary strong').innerText()).trim(),'2','Collection summary retains the earned count');assert.equal(await page.locator('.awardCollectionTrack').getAttribute('aria-valuenow'),'2','Collection progress remains accessible');await geometry(page);await page.locator('.awardShelf').getByRole('button',{name:'Показать награды',exact:true}).click();await page.locator('.awardGrid article').first().waitFor();assert.equal(await page.locator('.awardGrid article').count(),2,'Only earned medals display before opening the catalog');assert.equal(await page.locator('.awardGrid article.earned').count(),2,'Earned secret medals are visible to their owner');assert.equal(await page.locator('.awardGrid article').filter({hasText:allDefinitions[61].title}).count(),0,'Unearned secrets stay hidden');await page.locator('.awardShelf').getByRole('button',{name:/^Все награды\s+61$/,exact:true}).click();assert.equal(await page.locator('.awardGrid article').count(),61,'The catalog includes 60 public plus 1 earned secret medal');assert.equal(await page.locator('.awardGrid article.unearned').count(),59);await page.locator('.awardShelf').getByRole('button',{name:/^Полученные\s+2$/,exact:true}).click();assert.equal(await page.locator('.awardGrid article').count(),2,'Switching back shows only earned medals');await page.locator('.awardShelf').getByRole('button',{name:/^Все награды\s+61$/,exact:true}).click();assert.equal(await page.locator('.awardGrid article').count(),61);assert.equal(await page.locator('.awardGrid article.earned').count(),2);await page.locator('.awardShelf').getByRole('button',{name:'Свернуть награды',exact:true}).click();await page.locator('.awardShelf').getByRole('button',{name:'Все награды',exact:true}).click();assert.equal(await page.locator('.awardGrid article').count(),61,'Collapsed catalog shortcut reveals all available awards');await geometry(page);await page.waitForFunction(()=>[...document.querySelectorAll('.awardGrid img')].filter(n=>{const r=n.getBoundingClientRect();return r.bottom>0&&r.top<innerHeight}).every(n=>n.complete&&n.naturalWidth>0));await page.screenshot({path:path.join(screens,'award-shelf-'+width+'.png')});
await page.getByRole('button',{name:'Режим преподавателя',exact:true}).click();await page.getByRole('button',{name:'Этап',exact:true}).click();await page.locator('.stageArtifacts').waitFor();const programmeLink=page.getByRole('button',{name:'Государственные программы · Работа',exact:true});await programmeLink.waitFor();assert.equal(await page.getByRole('button',{name:'Государственная программа',exact:true}).count(),0,'Stage 10 must not duplicate the Work programme editor');await programmeLink.click();await page.getByRole('region',{name:'Работа · Государственные программы'}).waitFor();assert.equal(calls.filter(x=>x.rpc==='create_formal_document').length,0,'Opening Work never creates a parallel draft');await page.getByRole('button',{name:'Этап',exact:true}).click();await page.locator('.stageArtifacts').waitFor();
await page.getByRole('button',{name:'Управление наградами',exact:true}).click();await page.locator('.teacherAwardGrid article').first().waitFor();assert.equal(await page.locator('.teacherAwardGrid article').count(),100);await page.getByRole('button',{name:'Скрыть условие: '+allDefinitions[0].title,exact:true}).click();await page.getByRole('button',{name:'Открыть условие: '+allDefinitions[0].title,exact:true}).waitFor();assert.equal(calls.filter(x=>x.rpc==='set_achievement_visibility').at(-1).p_hidden,true);await page.getByRole('button',{name:'Открыть условие: '+allDefinitions[0].title,exact:true}).click();await page.getByRole('button',{name:'Скрыть условие: '+allDefinitions[0].title,exact:true}).waitFor();
assert.equal(calls.filter(x=>x.rpc==='get_teacher_achievement_stats').length,0,'Stats must not fetch until opened');
await page.locator('.teacherAwardsStats .blitzSectionToggle').click();
await page.locator('.teacherAwardsStats .blitzStatsTable tbody tr').first().waitFor();
assert.equal(calls.filter(x=>x.rpc==='get_teacher_achievement_stats').length,1,'One lazy aggregate for opened statistics');
assert.equal(await page.locator('.teacherAwardsStats .blitzStatsTable tbody tr').count(),fixture.members.filter(m=>m.kind==='student').length);
assert.deepEqual(await page.locator('.teacherAwardsStats .blitzStatsTable tbody tr').first().locator('td').allInnerTexts(),['1','1','2'],'Both visible and secret earned awards count, not whole catalog');
await page.locator('.teacherAwardsStats .blitzSectionToggle').click();
await page.locator('.teacherAwardsStats .blitzSectionToggle').click();
assert.equal(calls.filter(x=>x.rpc==='get_teacher_achievement_stats').length,1,'Reopening cached stats must not repeat DB read');
await page.screenshot({path:path.join(screens,'teacher-awards-'+width+'.png')});await page.getByRole('button',{name:'Этап',exact:true}).click();await page.getByRole('button',{name:'Государственные программы · Работа',exact:true}).waitFor();assert.equal(await page.locator('.stageArtifactResults').count(),0,'Stage 10 exposes only linked Work programmes');await geometry(page);await page.screenshot({path:path.join(screens,'stage-artifacts-'+width+'.png')});
await page.getByRole('button',{name:'Комиксы',exact:true}).click();await page.getByRole('button',{name:/Итоги · Этап 10/i}).click();await page.locator('.comicOverlay h2').filter({hasText:'Государственные программы'}).waitFor();await page.screenshot({path:path.join(screens,'comic-archive-'+width+'.png')});console.log('COMIC_GEOMETRY '+JSON.stringify(await page.evaluate(()=>[...document.querySelectorAll('.comicBackdrop,.comicDialog,.comicDialog>header,.comicDialog>header b,.comicDialog>header>div,.comicDialog>header button')].map(n=>{const b=n.getBoundingClientRect(),s=getComputedStyle(n);return {tag:n.tagName,class:n.className,label:n.getAttribute('aria-label'),box:{x:b.x,y:b.y,width:b.width,height:b.height},css:{display:s.display,position:s.position,flex:s.flex,overflow:s.overflow,transform:s.transform,width:s.width,height:s.height,minWidth:s.minWidth}}}))));await page.getByRole('button',{name:'Закрыть комикс',exact:true}).click();await page.getByRole('button',{name:'Чат',exact:true}).click();const input=page.getByRole('textbox',{name:'Ваше сообщение'});
await input.fill('@Мир');await page.locator('.chatMentionList button').filter({hasText:'Миронова Анна'}).click();
await page.waitForFunction(()=>document.querySelector('[aria-label="Ваше сообщение"]')?.value?.startsWith('@mironova_'));
await input.pressSequentially('Обсудим основания документа');
await page.getByRole('button',{name:'Отправить сообщение',exact:true}).click();
await page.waitForFunction(()=>document.querySelector('#iteration-output')?.textContent?.includes('Обсудим основания документа'));
let dm=JSON.parse(await page.locator('#iteration-output').textContent());
assert.equal(dm.channel,fixture.channelId);assert(dm.text.includes('Обсудим основания документа'));assert.equal(calls.filter(x=>x.rpc==='open_direct_conversation').length,0,'Mention must not open a direct chat');
await page.getByRole('button',{name:'Поиск в чате',exact:true}).click();
const search=page.getByRole('searchbox',{name:'Поиск сообщений или человека'});await search.fill('Тихонов');
await page.locator('.chatPeopleResults button').filter({hasText:'Илья Тихонов'}).click();
await page.waitForFunction(()=>document.querySelector('[aria-label="Ваше сообщение"]')!==null);
assert.equal(calls.filter(x=>x.rpc==='open_direct_conversation').at(-1).p_recipient,'student-2');
await input.fill('Уточните');
const beforeEnter=await page.locator('#iteration-output').textContent();
await input.press('Enter');
assert.equal(await input.inputValue(),'Уточните\n','Enter inserts a newline instead of sending');
assert.equal(await page.locator('#iteration-output').textContent(),beforeEnter,'Enter does not publish');
await input.type('сроки');
await page.getByRole('button',{name:'Отправить сообщение',exact:true}).click();
await page.waitForFunction(()=>document.querySelector('#iteration-output')?.textContent?.includes('direct-student-2'));
dm=JSON.parse(await page.locator('#iteration-output').textContent());
assert.equal(dm.channel,'direct-student-2');assert.equal(dm.text,'Уточните\nсроки');
const beforeFile=await page.locator('#iteration-output').textContent();
// The browser fixture runs inside Next dev mode; its diagnostic portal can
// intercept the paperclip click. The picker handler is tested by setting the
// actual hidden file input; separate chat geometry checks cover button visibility.
assert(await page.getByRole('button',{name:'Прикрепить файл',exact:true}).isVisible());
await page.locator('input[type=file][aria-label="Выбрать файл для чата"]').setInputFiles({
 name:'заявка.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n')
});
await page.getByLabel('Подготовлено вложение').waitFor();
assert.equal(await page.locator('#iteration-output').textContent(),beforeFile,'File selection must not send a separate message');
await input.fill('Пояснение к файлу');
await page.getByRole('button',{name:'Отправить сообщение',exact:true}).click();
await page.waitForFunction(()=>document.querySelector('#iteration-output')?.textContent?.includes('"fileName":"заявка.pdf"'));
dm=JSON.parse(await page.locator('#iteration-output').textContent());
assert.equal(dm.channel,'direct-student-2');
assert.equal(dm.caption,'Пояснение к файлу','Attachment and caption sent together');
await page.getByRole('button',{name:'Закрыть чат',exact:true}).click();assert.deepEqual(errors,[],'No React/runtime errors at '+width);console.log('PASS '+width+'px: 89 regions, rate/parameters, case, 60 public medals, stage draft linkage, archive');await page.unrouteAll({behavior:'ignoreErrors'});await context.close();}}
finally{try{await closeTestBrowser(browser)}finally{try{await stopTestServer(server)}finally{cleanTestRoute(root,route)}}}})().catch(e=>{console.error(e);console.error(logs);process.exitCode=1});
