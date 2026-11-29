'use client';
import {useEffect,useRef,useState} from 'react';
import {RefreshCw,Save} from 'lucide-react';
import {supabase} from '@/lib/supabase';
import {userError} from '@/lib/userError';
import {useGameTableSync} from './useGameTableSync';
import type {ReturnTypeRepublic} from './viewTypes';
import catalog from '@/data/taxes-2026.json';
import type {FiscalContext,FiscalRegion,FiscalRate} from './fiscalMath';
import FiscalMacroPanel from './FiscalMacroPanel';
import BudgetChangeRegistry from './BudgetChangeRegistry';
import FederalBudgetSimulator from './FederalBudgetSimulator';
import type {SignedBudgetProgram} from './BudgetExpenses';
import StyledSelect from '../ui/StyledSelect';
import styles from './FederalBudgetSimulator.module.css';
type Proposal={id:string;tax_key:string;region_code:string;new_rate:number;status:string;document_id:string|null;author_id:string};
export default function BudgetView({g,readOnly=false,onOpenDocument,onOpenEvents,onOpenStage,onOpenVotes}:{g:ReturnTypeRepublic;readOnly?:boolean;onOpenDocument:(id:string)=>void;onOpenEvents:()=>void;onOpenVotes?:(id:string)=>void;onOpenStage?:(stageNo:number)=>void}){
 const [regions,setRegions]=useState<FiscalRegion[]>([]),[rates,setRates]=useState<FiscalRate[]>([]),[context,setContext]=useState<FiscalContext|null>(null),[programs,setPrograms]=useState<SignedBudgetProgram[]>([]),[proposals,setProposals]=useState<Proposal[]>([]);
 const [ready,setReady]=useState(false),[busy,setBusy]=useState(false),[canPropose,setCanPropose]=useState(false),[notice,setNotice]=useState(''),[regionNotice,setRegionNotice]=useState(''),[error,setError]=useState('');
 const [taxLevel,setTaxLevel]=useState<'federal'|'regional'|'municipal'>('federal'),[taxSearch,setTaxSearch]=useState(''),[regionCode,setRegionCode]=useState('54'),[taxKey,setTaxKey]=useState('vat'),[rate,setRate]=useState('22'),[parameters,setParameters]=useState<Record<string,string>>({});
 const scope=[g.game?.id,g.me?.user_id].join('|'),live=useRef(scope),sequence=useRef(0),parameterDirty=useRef(false),editedParameters=useRef(new Set<string>());live.current=scope;
 const mounted=useRef(true),reads=useRef<{scope:string;promise:Promise<void>;cancel:()=>void}|null>(null);
 const availableTaxes=catalog.taxes.filter(t=>t.level===taxLevel),tax=catalog.taxes.find(t=>t.key===taxKey)!,region=regions.find(r=>r.region_code===regionCode);
 const editableTax=tax.default_rate!==null,filteredTaxes=availableTaxes.filter(t=>t.label.toLocaleLowerCase('ru-RU').includes(taxSearch.trim().toLocaleLowerCase('ru-RU')));
 const taxChangeCount=availableTaxes.filter(t=>t.default_rate!==null).length;
 function chooseTaxLevel(level:'federal'|'regional'|'municipal'){setTaxLevel(level);setTaxSearch('');const first=catalog.taxes.find(t=>t.level===level);if(first)setTaxKey(first.key);}
 const currentRate=rates.find(r=>r.tax_key===taxKey&&r.region_code===(tax.level==='federal'?'00':regionCode))?.rate??tax.default_rate??0;
 useEffect(()=>{mounted.current=true;sequence.current++;setReady(false);setBusy(false);setRegions([]);setRates([]);setContext(null);setPrograms([]);setProposals([]);setError('');setNotice('');setRegionNotice('');parameterDirty.current=false;editedParameters.current.clear();return()=>{mounted.current=false;sequence.current++;reads.current?.cancel();reads.current=null;};},[scope]);
 function load(fresh=false):Promise<void>{
  if(!g.game||!mounted.current||live.current!==scope)return Promise.resolve();
  if(!fresh&&reads.current?.scope===scope)return reads.current.promise;
  const requested=scope,version=++sequence.current,gameId=g.game.id,abort=new AbortController();
  reads.current?.cancel();
  let timeout:ReturnType<typeof setTimeout>|undefined,cancel=()=>{};
  const promise=(async()=>{
  try{const [f,m,p]=await Promise.race([
   Promise.all([supabase.rpc('get_fiscal_budget',{p_game_id:gameId}).abortSignal(abort.signal),supabase.rpc('get_fiscal_context',{p_game_id:gameId}).abortSignal(abort.signal),supabase.rpc('get_signed_state_program_budget',{p_game_id:gameId}).abortSignal(abort.signal)]),
   new Promise<never>((_,reject)=>{
    cancel=()=>{clearTimeout(timeout);abort.abort();reject(new Error('Обновление бюджета отменено.'));};
    timeout=setTimeout(()=>{abort.abort();reject(new Error('Не удалось обновить бюджет за 18 секунд. Повторите попытку.'));},18000);
   })
  ]);if(!mounted.current||live.current!==requested||version!==sequence.current)return;
   const failure=f.error||m.error||p.error;if(failure){setError(userError(failure));return;}
   if(!f.data||!m.data){setError('Не удалось получить общие исходные данные бюджета. Обновите раздел.');return;}
   setRegions(f.data.regions||[]);setRates(f.data.rates||[]);setProposals(f.data.proposals||[]);setCanPropose(!!f.data.can_propose);setContext(m.data);setPrograms(p.data||[]);setReady(true);setError('');
  }catch(e){if(mounted.current&&live.current===requested&&version===sequence.current)setError(userError(e));}
  })().finally(()=>{clearTimeout(timeout);if(reads.current?.cancel===cancel)reads.current=null;});
  reads.current={scope,promise,cancel};
  return promise;
 }
 useGameTableSync(g.game?.id,['game_fiscal_policy','game_fiscal_regions','game_fiscal_rates','fiscal_rate_proposals','fiscal_change_ledger','state_metrics','state_programs','state_program_budget_commitments'],()=>load(true),scope);
 useEffect(()=>{setRate(String(currentRate))},[currentRate,taxKey,regionCode,scope]);
 useEffect(()=>{if(!region||parameterDirty.current)return;setParameters(Object.fromEntries(['enterprises','employees_per_firm','monthly_wage','profit_per_firm','consumption_per_firm','expenditure','transfer_in','debt','compliance'].map(k=>[k,String(region[k as keyof FiscalRegion])])));},[region]);
 async function propose(){if(!g.game||readOnly||busy||!canPropose||!editableTax)return;const value=Number(rate);if(!rate.trim()||!Number.isFinite(value)||value<0||(tax.min_rate!==null&&value<tax.min_rate)||(tax.max_rate!==null&&value>tax.max_rate)){setError('Укажите допустимую числовую ставку.');return;}setBusy(true);try{const r=await supabase.rpc('propose_fiscal_rate',{p_game_id:g.game.id,p_region:regionCode,p_tax:taxKey,p_rate:value});if(r.error)setError(userError(r.error));else{setNotice('Инициатива зарегистрирована. Изменение ставки требует принятия соответствующего нормативного акта и его вступления в силу.');await load(true);}}catch(e){setError(userError(e));}finally{setBusy(false);}}
 async function apply(id:string){if(readOnly||busy||!g.teacher)return;setBusy(true);try{const r=await supabase.rpc('apply_fiscal_rate_proposal',{p_proposal:id,p_document:null});if(r.error)setError(userError(r.error));else{setNotice('Опубликованный налоговый акт учтён. Доходы пересчитаны.');await load(true);}}catch(e){setError(userError(e));}finally{setBusy(false);}}
 async function saveParameters(){
  if(!g.game||!region||readOnly||busy||!g.teacher)return;
  const entries=Array.from(editedParameters.current,key=>[key,parameters[key]??''] as const);
  if(entries.some(([,v])=>!v.trim()||!Number.isFinite(Number(v)))){setError('Заполните числовые параметры региона.');return;}
  const values=Object.fromEntries(entries.map(([k,v])=>[k,Number(v)] as const).filter(([k,v])=>Number(region[k as keyof FiscalRegion])!==v));
  if('enterprises' in values&&(!Number.isInteger(values.enterprises)||values.enterprises<0||values.enterprises>10000000)){setError('Количество предприятий — целое число от 0 до 10 000 000.');return;}
  if(!Object.keys(values).length){parameterDirty.current=false;editedParameters.current.clear();setError('');setRegionNotice('Параметры региона не изменились.');return;}
  const requested=scope;setBusy(true);setError('');setRegionNotice('');
  try{const r=await supabase.rpc('set_fiscal_parameters',{p_game_id:g.game.id,p_region:regionCode,p_values:values});if(!mounted.current||live.current!==requested)return;if(r.error)setError(userError(r.error));else{parameterDirty.current=false;editedParameters.current.clear();setRegionNotice('Исходные параметры региона сохранены в экономическом сценарии.');await load(true);}}catch(e){if(mounted.current&&live.current===requested)setError(userError(e));}finally{if(mounted.current&&live.current===requested)setBusy(false);}
 }
 const labels:Record<string,string>={enterprises:'Предприятия, ед.',employees_per_firm:'Работники на предприятие, чел.',monthly_wage:'Средняя зарплата в месяц, ₽',profit_per_firm:'Прибыль на предприятие, млн ₽ в год',consumption_per_firm:'Оборот на предприятие, млн ₽ в год',expenditure:'Расходы региона, млн ₽',transfer_in:'Ранее полученные трансферты, млн ₽',debt:'Исходный долг региона, млн ₽',compliance:'Собираемость, от 0 до 1'};
 return <div className="budgetPage"><header className="budgetHero"><div><small>ЭТАП 13 · ФЕДЕРАЛЬНЫЙ БЮДЖЕТ</small><h1>Бюджет</h1><p>Макроэкономические параметры и пять последовательных шагов от расчёта доходов до закона. События, госпрограммы и региональные заявки связаны с общими расходами.</p></div><button type="button" className="secondary" onClick={()=>void load()} disabled={busy}><RefreshCw size={18}/> Обновить данные</button></header>
  {error&&<p role="alert" className="budgetNotice">{error}</p>}
  {!ready?<p role="status">Загружаем общие исходные данные бюджета…</p>:<><FiscalMacroPanel g={g} context={context} enterpriseCount={regions.reduce((sum,r)=>sum+r.enterprises,0)} readOnly={readOnly} onOpenDocument={onOpenDocument} onSaved={changed=>{
   if(!mounted.current||live.current!==scope)return;
   // Keep the editor responsive once the server has committed the decision.
   // Discard a pre-save budget read that could otherwise overwrite new figures.
   sequence.current++;
   reads.current?.cancel();
   reads.current=null;
   setContext(previous=>previous?{...previous,policy:{...previous.policy,...changed,updated_at:new Date().toISOString()}}:previous);
   void g.refreshBudgetPulse?.();
  }}/>{g.teacher&&<section className="surface budgetMethod budgetTaxWorkspace" aria-label="Редактирование количества предприятий и экономики регионов"><header className="budgetTaxHeader"><div><h2>Количество предприятий и экономика регионов</h2><p>Выберите субъект РФ и измените число предприятий. Общий показатель рассчитывается по всем регионам автоматически.</p></div></header><details className="budgetTaxParameters"><summary>Исходные параметры выбранного региона</summary><div className={styles.fields}><StyledSelect label="Субъект РФ" value={regionCode} onChange={value=>{parameterDirty.current=false;editedParameters.current.clear();setRegionNotice('');setRegionCode(value)}} options={regions.map(r=>({value:r.region_code,label:r.name}))} disabled={busy} wrap/>{Object.entries(labels).map(([key,label])=><label key={key}>{label}<input type="number" min={key==='enterprises'?0:undefined} max={key==='enterprises'?10000000:undefined} step={key==='enterprises'?1:'any'} value={parameters[key]??''} onChange={e=>{parameterDirty.current=true;editedParameters.current.add(key);setParameters(p=>({...p,[key]:e.target.value}));}} disabled={readOnly||busy}/></label>)}</div><button type="button" className="secondary" onClick={()=>void saveParameters()} disabled={readOnly||busy}><Save size={18}/> Сохранить параметры региона</button></details>{regionNotice&&<p role="status" className="budgetNotice">{regionNotice}</p>}</section>}<FederalBudgetSimulator key={scope} g={g} context={context} regions={regions} rates={rates} programs={programs} readOnly={readOnly} onOpenDocument={onOpenDocument} onOpenEvents={onOpenEvents} onOpenVotes={onOpenVotes} onOpenStage={onOpenStage} onSaved={()=>load(true)}/>
   <section className="surface budgetMethod budgetTaxWorkspace" aria-label="Налоговые решения и региональные параметры">
     <header className="budgetTaxHeader"><div><small>НОРМАТИВНЫЕ РЕШЕНИЯ</small><h2>Налоговые инициативы</h2><p>Сначала выбирают налог и оценивают последствия. Изменение ставки учитывается только после вступления соответствующего НПА в силу.</p></div></header>
     <div className="budgetTaxSwitch" role="group" aria-label="Уровень налогового решения">
       <button type="button" aria-pressed={taxLevel==='federal'} onClick={()=>chooseTaxLevel('federal')}>Федеральные</button>
       <button type="button" aria-pressed={taxLevel==='regional'} onClick={()=>chooseTaxLevel('regional')}>Региональные</button>
       <button type="button" aria-pressed={taxLevel==='municipal'} onClick={()=>chooseTaxLevel('municipal')}>Местные</button>
     </div>
     <div className="budgetTaxProcess" aria-label="Маршрут налогового решения">
       {(taxLevel==='federal'?['Инициатива','Проект федерального закона','Три чтения Госдумы','Совет Федерации и Президент','Опубликование и вступление в силу']:taxLevel==='regional'?['Инициатива региона','Проект регионального акта','Рассмотрение уполномоченным органом','Принятие и опубликование','Вступление в силу']:['Местная инициатива','Проект муниципального акта','Рассмотрение представительным органом','Принятие и опубликование','Вступление в силу']).map((label,i)=><span key={label}><b>{i+1}</b>{label}</span>)}
     </div>
     <div className="budgetTaxCard"><div className="budgetTaxCardHead"><h3>Подготовить инициативу</h3><p>{taxLevel==='federal'?'Федеральные налоги: единые правила, проект ФЗ и федеральная процедура.':taxLevel==='regional'?'Региональные налоги: решение действует в выбранном субъекте РФ в рамках Налогового кодекса.':'Местные налоги: необходим акт соответствующего муниципального представительного органа.'}</p></div>
       <div className="budgetTaxCatalogHeading"><label htmlFor="budget-tax-search">Поиск по налогам<input id="budget-tax-search" type="search" value={taxSearch} onChange={e=>setTaxSearch(e.target.value)} placeholder="Введите название налога"/></label><span>В справочнике: {availableTaxes.length} · с единой ставкой: {taxChangeCount}</span></div>
       <div className="budgetTaxCatalog" role="group" aria-label="Полный перечень налогов выбранного уровня">{filteredTaxes.length===0?<p>Налоги по запросу не найдены.</p>:filteredTaxes.map(t=><button key={t.key} type="button" className={taxKey===t.key?'selected':''} aria-pressed={taxKey===t.key} onClick={()=>setTaxKey(t.key)}><span>{t.label}<small>НК РФ · {t.chapter}</small></span><em>{t.default_rate===null?'Особая формула / ставки':t.default_rate+' '+t.unit}</em></button>)}</div>
       <div className={styles.fields}>
       {taxLevel!=='federal'&&<StyledSelect label="Субъект РФ" value={regionCode} onChange={value=>{parameterDirty.current=false;editedParameters.current.clear();setRegionNotice('');setRegionCode(value)}} options={regions.map(r=>({value:r.region_code,label:r.name}))} disabled={busy} wrap/>}
       {editableTax&&<label>Предлагаемая ставка, {tax.unit}<input type="number" min={tax.min_rate??undefined} max={tax.max_rate??undefined} step="any" value={rate} onChange={e=>setRate(e.target.value)} disabled={readOnly||!canPropose}/></label>}</div>
       <p className="budgetTaxEffective">{editableTax?<>Действующая ставка в сценарии: <b>{currentRate} {tax.unit}</b>.</>:<b>Единой ставки нет — применяется специальный порядок расчёта.</b>} {tax.explanation} <a href={tax.source_url} target="_blank" rel="noreferrer">Правовая справка ↗</a></p>
       {editableTax?<button type="button" className="primary" onClick={()=>void propose()} disabled={readOnly||busy||!canPropose}>Подготовить налоговую инициативу</button>:<p className="budgetTaxHint">Для этой статьи изменение единой числовой ставки через калькулятор не предусмотрено. Нужен отдельный проект изменения налогового законодательства в реестре НПА.</p>}
       <p className="budgetTaxHint">При наличии полномочий система автоматически создаёт связанный проект документа в реестре НПА. Инициатива не равнозначна принятому акту.</p>
       {availableTaxes.some(t=>t.default_rate===null)&&<details className="budgetTaxSpecial"><summary>Налоги со специальными ставками и формулами</summary><p>Для этих платежей нельзя заменить правовую формулу одним процентом. Просмотрите правила и подготовьте отдельный нормативный документ.</p>{availableTaxes.filter(t=>t.default_rate===null).map(t=><p key={t.key}><b>{t.label}:</b> {t.explanation}</p>)}</details>}
     </div>
     

     <p className="budgetTaxHint">Региональные доходы не добавляются повторно к федеральным. Бюджетные последствия рассчитываются после применения вступившего в силу акта.</p>
     {notice&&<p role="status" className="budgetNotice">{notice}</p>}
   </section><BudgetChangeRegistry g={g} readOnly={readOnly} onOpenDocument={onOpenDocument}/></>}
 </div>;
}


