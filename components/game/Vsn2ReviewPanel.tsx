'use client';

import {useState} from 'react';
import {supabase} from '@/lib/supabase';
import {formatGradeScore} from '@/lib/gradeScore';

type DutyStatus='fulfilled'|'unfulfilled'|'not_applicable'|'unknown';
type Duty={key:string;reason:string;status:DutyStatus};
type Applicability={cases?:boolean;duties?:boolean;quiz?:boolean;reason?:string};
type RubricValue=0|1|2|null;
type Rubric={strategy:RubricValue[];debrief:RubricValue[]};
const blank=():RubricValue[]=>[null,null,null,null,null];
const totalOf=(x:RubricValue[])=>x.length===5&&x.every(v=>v!==null)?x.reduce<number>((a,v)=>a+(v??0),0)/10:null;
const rubricLabels={strategy:['Цель','Интересы сторон','Альтернативы и выбор','Ресурсы и реализуемость','Риски и последствия'],debrief:['Причины','Интересы','Институты и полномочия','Объяснение результата','Политические последствия']};
type Review={
 rubric?:Partial<Rubric>;
 applicability:Applicability;
 duty_items:Duty[];duties_complete:boolean;strategy:number|null;strategy_reason:string|null;
 debrief:number|null;debrief_reason:string|null;debrief_id:string|null;debrief_revision:string|null;reviewed_at:string|null;
};
type PersonalEvidence={key:string;label:string;at:string};
type AuthorityEvent={source:'member'|'office'|'institution'|'municipal'|'access'|'consequence';key:string;at:string;state:Record<string,unknown>|null};
const authorityLabels={member:'Участие в игре',office:'Должность',institution:'Назначение в орган',municipal:'Муниципальный проект',access:'Ограничение доступа',consequence:'Ограничение полномочий'};
type Preview={
 authority_history?:{coverage:'none'|'partial'|'tracked';captured_at:string;truncated:boolean;items:AuthorityEvent[]}|null;
 can_approve:boolean;missing_timely_debrief:boolean;
 proposed_total:number|null;applicability_options:{cases:boolean;duties:boolean;quiz:boolean};
 personal_evidence:{items:PersonalEvidence[];truncated:boolean};
 total:number|null;strategy:number|null;debrief:number|null;
 ratios:{cases:number|null;duties:number|null;quiz_correct:number|null;quiz_coverage:number|null};
 duties:{votes_due:number;votes_done:number;verified_special:{key:string;label:string;status?:'fulfilled'|'unfulfilled';aliases?:string[]}[];other_due:number;other_done:number;unknown:number;review_complete:boolean};
 review:Review;debrief_source:{id:string;revision:string}|null;
};
const statuses:{value:DutyStatus;label:string}[]=[
 {value:'unknown',label:'Не подтверждено'}, {value:'fulfilled',label:'Исполнено'},
 {value:'unfulfilled',label:'Не исполнено'}, {value:'not_applicable',label:'Не применимо'}
];
const component=(n:number|null,weight:number)=>n===null?'Не определено':formatGradeScore(n*weight)+' / '+formatGradeScore(weight);

export default function Vsn2ReviewPanel({assessmentId,onApproved}:{assessmentId:string;onApproved:()=>Promise<void>}){
 const [data,setData]=useState<Preview|null>(null);
 const [items,setItems]=useState<Duty[]>([]);
 const [complete,setComplete]=useState(false);
 const [applicability,setApplicability]=useState<Applicability>({});
 const [rubric,setRubric]=useState<Rubric>({strategy:blank(),debrief:blank()});
 const strategy=totalOf(rubric.strategy),debrief=totalOf(rubric.debrief);
 const [strategyReason,setStrategyReason]=useState('');
 const [debriefReason,setDebriefReason]=useState('');
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [loaded,setLoaded]=useState(false);
 const [policyConfirmed,setPolicyConfirmed]=useState(false);

 function apply(p:Preview|null){
  setData(p);setLoaded(true);setPolicyConfirmed(false);
  if(!p)return;
  const r=p.review;
  setItems(r.duty_items);setComplete(r.duties_complete);setApplicability(r.applicability||{});
  const current=p.debrief_source?r.debrief_id===p.debrief_source.id&&r.debrief_revision===p.debrief_source.revision:p.missing_timely_debrief&&r.debrief===0&&r.debrief_id===null;
  setRubric({strategy:r.rubric?.strategy||blank(),debrief:current?r.rubric?.debrief||blank():blank()});
  setStrategyReason(r.strategy_reason||'');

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
 const valid=(strategy===null||strategyReason.trim().length>0)
  &&(debrief===null||((!!data?.debrief_source||(debrief===0&&!!data?.missing_timely_debrief))&&debriefReason.trim().length>0))
  &&items.every(x=>x.key.trim()&&x.reason.trim()&&!x.key.trim().toLowerCase().startsWith('vote:')&&!data?.duties.verified_special.some(d=>d.key===x.key.trim().toLowerCase()||d.aliases?.includes(x.key.trim().toLowerCase())))
  &&new Set(keys).size===keys.length&&(!complete||items.every(x=>x.status!=='unknown'))
  &&(!(applicability.cases||applicability.duties||applicability.quiz)||!!applicability.reason?.trim());
 async function save(){
  if(!valid||!data)return;
  setBusy(true);setMessage('');
  try{
   const ds=debrief;
   const r=await supabase.rpc('save_vsn2_review',{
    p_assessment_id:assessmentId,p_duty_items:items,p_duties_complete:complete,
    p_strategy:strategy,p_strategy_reason:strategyReason.trim()||null,
    p_debrief:ds,p_debrief_reason:debriefReason.trim()||null,
    p_debrief_id:ds===null?null:data.debrief_source?.id??null,
    p_debrief_revision:ds===null?null:data.debrief_source?.revision??null,
    p_expected_reviewed_at:data.review.reviewed_at,p_applicability:applicability,p_rubric:rubric
   });
   if(r.error){setMessage(r.error.message);return;}
   apply(r.data as Preview|null);setMessage('Проверка сохранена. Ведомость не изменена.');
  }catch{setMessage('Не удалось завершить запрос. Проверьте сохранённые данные перед повтором.');}
  finally{setBusy(false);}
 }

 const saved=data?.review;
 const same=(x:unknown,y:unknown)=>JSON.stringify(x)===JSON.stringify(y);
 const clean=!!saved&&same(items,saved.duty_items)&&complete===saved.duties_complete&&same(applicability,saved.applicability||{})&&same(rubric.strategy,saved.rubric?.strategy||blank())&&same(rubric.debrief,saved.rubric?.debrief||blank())&&strategyReason.trim()===(saved.strategy_reason||'')&&debriefReason.trim()===(saved.debrief_reason||'');
 async function approve(){
  if(!data?.can_approve||data.proposed_total===null||!data.review.reviewed_at||!clean||!policyConfirmed)return;
  setBusy(true);setMessage('');
  try{
   const r=await supabase.rpc('approve_vsn2_review',{p_assessment_id:assessmentId,p_expected_reviewed_at:data.review.reviewed_at,p_expected_total:data.proposed_total,p_policy_confirmed:true});
   if(r.error){setMessage(r.error.message);return;}
   setMessage('Оценка ВСН 2.0 утверждена.');await onApproved();
  }catch{setMessage('Не удалось подтвердить состояние. Проверьте Ведомость перед повтором.');}
  finally{setBusy(false);}
 }
 return <section className="gradeEvidence" aria-label="Проверочный расчёт ВСН 2.0">
  <div className="gradeEvidenceHead"><div><small>ВСН 2.0 · ПРОВЕРОЧНЫЙ РЕЖИМ</small><h3>Персональная проверка</h3></div></div>
  <p>Проверка не изменяет оценку до отдельного утверждения преподавателем. Неизвестные сведения не считаются нарушениями.</p>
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
    {data.authority_history&&<details><summary>История персональных полномочий</summary><p>{data.authority_history.coverage==='tracked'?'Изменения фиксируются в пределах этапа.':data.authority_history.coverage==='partial'?'История охватывает только часть этапа.':'Достоверной истории полномочий за этот этап нет.'} Запись не подтверждает исполнение обязанности.</p>{data.authority_history.items.map((x,i)=><p key={i}>{new Date(x.at).toLocaleString('ru-RU')} · {authorityLabels[x.source]}: {x.state===null?'прекращено':String(x.state.role||x.state.unit_kind||x.state.kind||x.state.action||'зафиксировано')}{x.state?.status?' · '+(x.state.status==='active'?'действует':x.state.status==='ended'?'прекращено':x.state.status==='pending'?'ожидает подтверждения':({suspended:'отстранён',arrested:'арестован',detained:'задержан',deceased:'погиб',incapacitated:'недееспособен'} as Record<string,string>)[String(x.state.status)]||'статус зафиксирован'):''}</p>)}{data.authority_history.truncated&&<p>Показаны первые 200 записей. Полноту необходимо проверить отдельно.</p>}</details>}
    <details>
     <summary>Предлагаемый порядок неприменимых компонентов</summary>
     <p>Вес перераспределяется только внутри правового балла. Неизвестные сведения не исключаются. Вариант применяется к Ведомости только при отдельном явном подтверждении методики и утверждении оценки.</p>
     {([{key:'cases',label:'Не назначены ситуации',allowed:data.applicability_options?.cases},
        {key:'duties',label:'Нет доступных личных обязанностей',allowed:complete&&data.duties.votes_due===0&&data.duties.verified_special.length===0&&items.every(x=>x.status==='not_applicable')},
        {key:'quiz',label:'Не назначен Блиц',allowed:data.applicability_options?.quiz}] as const).map(x=>
       <label key={x.key}><input type="checkbox" checked={!!applicability[x.key]} disabled={busy||(!x.allowed&&!applicability[x.key])}
        onChange={e=>setApplicability(prev=>({...prev,[x.key]:e.target.checked}))}/>{x.label}</label>)}
     <label>Обоснование неприменимости<textarea rows={2} maxLength={1000} value={applicability.reason||''} disabled={busy}
      onChange={e=>setApplicability(prev=>({...prev,reason:e.target.value}))}/></label>
     <p>Сохранённый предложенный расчёт: {data.proposed_total==null?'Не определён':formatGradeScore(data.proposed_total)+' / 3'}</p>
    </details>
    {data.duties.verified_special.length>0&&<details><summary>Автоматически подтверждённые специальные обязанности ({data.duties.verified_special.length})</summary>{data.duties.verified_special.map(d=><p key={d.key}>{d.label} — {d.status==='unfulfilled'?'Не исполнено':'Исполнено'}</p>)}</details>}
    <p><strong>Остальные личные обязанности</strong></p>
    {data.personal_evidence?.items.length>0&&<details>
     <summary>Зафиксированные личные действия ({data.personal_evidence.items.length})</summary>
     <p>Действие — только источник для проверки. Оно не доказывает обязанность, качество или правомерность.</p>
     {data.personal_evidence.items.filter(e=>!data.duties.verified_special.some(d=>d.key===e.key.trim().toLowerCase()||d.aliases?.includes(e.key.trim().toLowerCase()))).map(e=><div key={e.key}>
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
    <label><input type="checkbox" aria-label="Подтверждён полный перечень доступных персональных обязанностей" checked={complete} disabled={busy} onChange={e=>setComplete(e.target.checked)}/> Подтверждён полный перечень доступных персональных обязанностей</label>
    <p>Предлагаемая шкала содержательной оценки: 0 — критерий не раскрыт; 0,1 — раскрыт частично; 0,2 — раскрыт аргументированно. Пять признаков по каждому направлению, до 1 балла. Преподаватель проверяет фактический смысл, а не длину текста или наличие слов.</p>
    <strong>Стратегия и интересы: {component(strategy,1)}</strong>
    {rubricLabels.strategy.map((label,i)=><label key={label}>{label}<select aria-label={label} value={rubric.strategy[i]??''} disabled={busy} onChange={e=>{const v=e.target.value;setRubric(r=>({...r,strategy:r.strategy.map((x,j)=>j===i?(v===''?null:Number(v) as RubricValue):x)}));}}><option value="">Не проверено</option><option value="0">0 — не раскрыто</option><option value="1">0,10 — частично</option><option value="2">0,20 — аргументированно</option></select></label>)}
    <label>Обоснование стратегии: цели, интересы, альтернативы, ресурсы, риски и последствия<textarea aria-label="Обоснование стратегии" rows={3} maxLength={2000} value={strategyReason} disabled={busy} onChange={e=>setStrategyReason(e.target.value)}/></label>
    <strong>Разбор этапа: {component(debrief,1)}</strong>
    {data.debrief_source&&rubricLabels.debrief.map((label,i)=><label key={label}>{label}<select aria-label={label} value={rubric.debrief[i]??''} disabled={busy} onChange={e=>{const v=e.target.value;setRubric(r=>({...r,debrief:r.debrief.map((x,j)=>j===i?(v===''?null:Number(v) as RubricValue):x)}));}}><option value="">Не проверено</option><option value="0">0 — не раскрыто</option><option value="1">0,10 — частично</option><option value="2">0,20 — аргументированно</option></select></label>)}
    <label>Обоснование разбора: причины, интересы, институты, результат, политические последствия<textarea aria-label="Обоснование разбора" rows={3} maxLength={2000} value={debriefReason} disabled={busy||(!data.debrief_source&&!data.missing_timely_debrief)} onChange={e=>setDebriefReason(e.target.value)}/></label>
    {!data.debrief_source&&data.missing_timely_debrief&&<label><input type="checkbox" aria-label="Подтверждаю отсутствие своевременного разбора" checked={debrief===0} disabled={busy} onChange={e=>setRubric(r=>({...r,debrief:e.target.checked?[0,0,0,0,0]:blank()}))}/> Подтверждаю отсутствие своевременного разбора после истечения часа: 0 баллов.</label>}
    {!data.debrief_source&&!data.missing_timely_debrief&&<p>Нет сохранённого разбора для проверки. Нулевой балл нельзя подтвердить до истечения часа.</p>}
    <div><button type="button" className="primary" disabled={busy||!valid} onClick={()=>void save()}>Сохранить проверку</button></div>
    {data.can_approve&&data.proposed_total!==null&&data.review.reviewed_at&&clean&&<div><p>Итог до предусмотренных правилами снижений: {formatGradeScore(data.proposed_total)} / 3.</p><label><input type="checkbox" aria-label="Подтверждаю методику ВСН 2.0 для этой оценки" checked={policyConfirmed} disabled={busy} onChange={e=>setPolicyConfirmed(e.target.checked)}/> Подтверждаю методику ВСН 2.0 для этой оценки, включая перераспределение веса только внутри правового критерия при подтверждённой неприменимости.</label><button type="button" className="primary" disabled={busy||!policyConfirmed} onClick={()=>void approve()}>Утвердить оценку ВСН 2.0</button></div>}
   </section>
  </>}
  {message&&<p role="status">{message}</p>}
 </section>;
}
