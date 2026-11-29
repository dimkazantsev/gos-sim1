'use client';

import {useState} from 'react';
import {supabase} from '@/lib/supabase';
import {formatGradeScore,parseTeacherGradeInput} from '@/lib/gradeScore';

type DutyStatus='fulfilled'|'unfulfilled'|'not_applicable'|'unknown';
type Duty={key:string;reason:string;status:DutyStatus};
type Applicability={cases?:boolean;duties?:boolean;quiz?:boolean;reason?:string};
type Review={
 applicability:Applicability;
 duty_items:Duty[];duties_complete:boolean;strategy:number|null;strategy_reason:string|null;
 debrief:number|null;debrief_reason:string|null;debrief_id:string|null;debrief_revision:string|null;reviewed_at:string|null;
};
type PersonalEvidence={key:string;label:string;at:string};
type Preview={
 proposed_total:number|null;applicability_options:{cases:boolean;duties:boolean;quiz:boolean};
 personal_evidence:{items:PersonalEvidence[];truncated:boolean};
 total:number|null;strategy:number|null;debrief:number|null;
 ratios:{cases:number|null;duties:number|null;quiz_correct:number|null;quiz_coverage:number|null};
 duties:{votes_due:number;votes_done:number;other_due:number;other_done:number;unknown:number;review_complete:boolean};
 review:Review;debrief_source:{id:string;revision:string}|null;
};
const statuses:{value:DutyStatus;label:string}[]=[
 {value:'unknown',label:'Не подтверждено'}, {value:'fulfilled',label:'Исполнено'},
 {value:'unfulfilled',label:'Не исполнено'}, {value:'not_applicable',label:'Не применимо'}
];
const inputScore=(s:string)=>s.trim()===''?null:parseTeacherGradeInput(s);
const validScore=(s:string)=>{const n=inputScore(s);return s.trim()===''||(n!==null&&n<=1);};
const component=(n:number|null,weight:number)=>n===null?'Не определено':formatGradeScore(n*weight)+' / '+formatGradeScore(weight);

export default function Vsn2ReviewPanel({assessmentId}:{assessmentId:string}){
 const [data,setData]=useState<Preview|null>(null);
 const [items,setItems]=useState<Duty[]>([]);
 const [complete,setComplete]=useState(false);
 const [applicability,setApplicability]=useState<Applicability>({});
 const [strategy,setStrategy]=useState('');
 const [strategyReason,setStrategyReason]=useState('');
 const [debrief,setDebrief]=useState('');
 const [debriefReason,setDebriefReason]=useState('');
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [loaded,setLoaded]=useState(false);

 function apply(p:Preview|null){
  setData(p);setLoaded(true);
  if(!p)return;
  const r=p.review;
  setItems(r.duty_items);setComplete(r.duties_complete);setApplicability(r.applicability||{});
  setStrategy(formatGradeScore(r.strategy)==='—'?'':formatGradeScore(r.strategy));
  setStrategyReason(r.strategy_reason||'');
  const current=p.debrief_source&&r.debrief_id===p.debrief_source.id&&r.debrief_revision===p.debrief_source.revision;
  setDebrief(current&&r.debrief!==null?formatGradeScore(r.debrief):'');
  setDebriefReason(current?r.debrief_reason||'':'');
 }

 async function load(){
  setBusy(true);setMessage('');
  try{
   const r=await supabase.rpc('get_vsn2_review',{p_assessment_id:assessmentId});
   if(r.error){setMessage(r.error.message);return;}
   apply(r.data as Preview|null);
  }catch{setMessage('Не удалось получить проверочный расчёт.');}
  finally{setBusy(false);}
 }
 function changeItem(index:number,patch:Partial<Duty>){
  setItems(prev=>prev.map((x,i)=>i===index?{...x,...patch}:x));
  setComplete(false);
 }
 const keys=items.map(x=>x.key.trim().toLowerCase());
 const valid=validScore(strategy)&&validScore(debrief)
  &&(strategy.trim()===''||strategyReason.trim().length>0)
  &&(debrief.trim()===''||(!!data?.debrief_source&&debriefReason.trim().length>0))
  &&items.every(x=>x.key.trim()&&x.reason.trim()&&!x.key.trim().toLowerCase().startsWith('vote:'))
  &&new Set(keys).size===keys.length&&(!complete||items.every(x=>x.status!=='unknown'))
  &&(!(applicability.cases||applicability.duties||applicability.quiz)||!!applicability.reason?.trim());
 async function save(){
  if(!valid||!data)return;
  setBusy(true);setMessage('');
  try{
   const ds=inputScore(debrief);
   const r=await supabase.rpc('save_vsn2_review',{
    p_assessment_id:assessmentId,p_duty_items:items,p_duties_complete:complete,
    p_strategy:inputScore(strategy),p_strategy_reason:strategyReason.trim()||null,
    p_debrief:ds,p_debrief_reason:debriefReason.trim()||null,
    p_debrief_id:ds===null?null:data.debrief_source?.id,
    p_debrief_revision:ds===null?null:data.debrief_source?.revision,
    p_expected_reviewed_at:data.review.reviewed_at,p_applicability:applicability
   });
   if(r.error){setMessage(r.error.message);return;}
   apply(r.data as Preview|null);setMessage('Проверка сохранена. Ведомость не изменена.');
  }catch{setMessage('Не удалось завершить запрос. Проверьте сохранённые данные перед повтором.');}
  finally{setBusy(false);}
 }

 return <section className="gradeEvidence" aria-label="Проверочный расчёт ВСН 2.0">
  <div className="gradeEvidenceHead"><div><small>ВСН 2.0 · ПРОВЕРОЧНЫЙ РЕЖИМ</small><h3>Персональная проверка</h3></div></div>
  <p>Этот расчёт не изменяет итоговую или автоматическую оценку. Неизвестные сведения не считаются нарушениями.</p>
  {!data&&<button type="button" disabled={busy} onClick={()=>void load()}>{busy?'Загрузка…':'Открыть проверочный расчёт'}</button>}
  {loaded&&!data&&<p>Проверка недоступна: окно оценки закрыто или участник недоступен.</p>}
  {data&&<>
   <section className="gradeRationale gradeRationaleExplained">
    <p>Ситуации: {component(data.ratios.cases,0.3)}</p>
    <p>Обязанности: {component(data.ratios.duties,0.3)}. Голосования: {data.duties.votes_done} из {data.duties.votes_due}.</p>
    <p>Блиц: правильность {component(data.ratios.quiz_correct,0.3)}; полнота {component(data.ratios.quiz_coverage,0.1)}.</p>
    <p>Стратегия: {component(data.strategy,1)}. Разбор: {component(data.debrief,1)}.</p>
    <p><strong>Проверочный итог: {data.total===null?'Не определён':formatGradeScore(data.total)+' / 3'}</strong></p>
   </section>
   <section className="gradeApproval">
    <details>
     <summary>Предлагаемый порядок неприменимых компонентов</summary>
     <p>Вес перераспределяется только внутри правового балла. Неизвестные сведения не исключаются. Этот вариант не утверждён и не применяется к Ведомости.</p>
     {([{key:'cases',label:'Не назначены ситуации',allowed:data.applicability_options?.cases},
        {key:'duties',label:'Нет доступных личных обязанностей',allowed:complete&&data.duties.votes_due===0&&items.every(x=>x.status==='not_applicable')},
        {key:'quiz',label:'Не назначен Блиц',allowed:data.applicability_options?.quiz}] as const).map(x=>
       <label key={x.key}><input type="checkbox" checked={!!applicability[x.key]} disabled={busy||(!x.allowed&&!applicability[x.key])}
        onChange={e=>setApplicability(prev=>({...prev,[x.key]:e.target.checked}))}/>{x.label}</label>)}
     <label>Обоснование неприменимости<textarea rows={2} maxLength={1000} value={applicability.reason||''} disabled={busy}
      onChange={e=>setApplicability(prev=>({...prev,reason:e.target.value}))}/></label>
     <p>Сохранённый предложенный расчёт: {data.proposed_total==null?'Не определён':formatGradeScore(data.proposed_total)+' / 3'}</p>
    </details>
    <p><strong>Личные обязанности, кроме автоматически учтённых голосований</strong></p>
    {data.personal_evidence?.items.length>0&&<details>
     <summary>Зафиксированные личные действия ({data.personal_evidence.items.length})</summary>
     <p>Действие — только источник для проверки. Оно не доказывает обязанность, качество или правомерность.</p>
     {data.personal_evidence.items.map(e=><div key={e.key}>
      <span>{e.label}</span>{' '}
      <button type="button" disabled={busy||items.length>=200||keys.includes(e.key.toLowerCase())} onClick={()=>{
       setItems(prev=>[...prev,{key:e.key,reason:e.label,status:'unknown'}]);setComplete(false);
      }}>Проверить как обязанность</button>
     </div>)}
     {data.personal_evidence.truncated&&<p>Показаны последние 200 записей. Полноту перечня необходимо проверить отдельно.</p>}
    </details>}
    {items.map((x,i)=><div key={i}>
     <label>Идентификатор исторического доказательства<input value={x.key} maxLength={200} disabled={busy} onChange={e=>changeItem(i,{key:e.target.value})}/></label>
     <label>Статус<select value={x.status} disabled={busy} onChange={e=>changeItem(i,{status:e.target.value as DutyStatus})}>{statuses.map(s=><option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
     <label>Обоснование<textarea rows={2} maxLength={500} disabled={busy} value={x.reason} onChange={e=>changeItem(i,{reason:e.target.value})}/></label>
     <button type="button" disabled={busy} onClick={()=>{setItems(prev=>prev.filter((_,j)=>j!==i));setComplete(false);}}>Удалить обязанность</button>
    </div>)}
    <button type="button" disabled={busy||items.length>=200} onClick={()=>{setItems(prev=>[...prev,{key:'',reason:'',status:'unknown'}]);setComplete(false);}}>Добавить обязанность</button>
    <label><input type="checkbox" checked={complete} disabled={busy} onChange={e=>setComplete(e.target.checked)}/> Подтверждён полный перечень доступных персональных обязанностей</label>
    <p>Предлагаемая шкала содержательной оценки: 0 — критерий не раскрыт; 0,1 — раскрыт частично; 0,2 — раскрыт аргументированно. Пять признаков по каждому направлению, до 1 балла. Преподаватель проверяет фактический смысл, а не длину текста или наличие слов.</p>
    <label>Стратегия и интересы (0–1)<input type="text" inputMode="decimal" maxLength={4} value={strategy} disabled={busy} aria-invalid={!validScore(strategy)} onChange={e=>setStrategy(e.target.value)}/></label>
    <label>Обоснование стратегии: цели, интересы, альтернативы, ресурсы, риски и последствия<textarea rows={3} maxLength={2000} value={strategyReason} disabled={busy} onChange={e=>setStrategyReason(e.target.value)}/></label>
    <label>Разбор этапа (0–1)<input type="text" inputMode="decimal" maxLength={4} value={debrief} disabled={busy||!data.debrief_source} aria-invalid={!validScore(debrief)} onChange={e=>setDebrief(e.target.value)}/></label>
    <label>Обоснование разбора: причины, интересы, институты, результат, политические последствия<textarea rows={3} maxLength={2000} value={debriefReason} disabled={busy||!data.debrief_source} onChange={e=>setDebriefReason(e.target.value)}/></label>
    {!data.debrief_source&&<p>Нет сохранённого разбора для проверки.</p>}
    <div><button type="button" className="primary" disabled={busy||!valid} onClick={()=>void save()}>Сохранить проверку</button></div>
   </section>
  </>}
  {message&&<p role="status">{message}</p>}
 </section>;
}
