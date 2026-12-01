'use client';
import {userError} from '@/lib/userError';
import {useEffect,useState,useRef,useCallback} from 'react';
import {createPortal} from 'react-dom';
import {RefreshCw,X} from 'lucide-react';
import {useDialog} from '../ui/useDialog';
import {supabase} from '@/lib/supabase';
import {blitzBoundedRequest,fetchBlitzInboxCounts,invalidateBlitzInboxCounts,type BlitzInboxCounts} from './blitzRequest';
import {GAME_DATA_REFRESH_EVENT,gameRealtimeConnected} from './useGameTableSync';
type Row={server_now?:string;remaining_at_receipt?:number;receipt_monotonic?:number;id:string;question:string|null;topic:string;options:string[]|null;stage_no:number;available_at?:string;started_at?:string|null;deadline?:string;answered_at?:string|null;chosen_index?:number|null;correct_index?:number|null;is_correct?:boolean|null;explanation?:string|null;legal_act?:string|null;article?:string|null;source_url?:string|null};
// Серверные часы определяют оставшийся срок; время телефона не используется как доказательство.
const BLITZ_RECEIVE_GRACE_MS=2000;
const BLITZ_CHOICE_WINDOW_MS=20_000;
const BLITZ_UNCONFIRMED='Сервер не подтвердил результат. Ответ мог сохраниться. Проверьте его в истории блиц-вопросов.';
const blitzClockNow=()=>typeof performance==='undefined'?Date.now():performance.now();
function withBlitzClock(row:Row,sentAt:number):Row{
 const receivedAt=blitzClockNow();
 const serverAt=Date.parse(row.server_now||'');
 const deadline=Date.parse(row.deadline||'');
 // При долгой серверной обработке не вычитаем весь RTT из времени выбора.
 const transit=Math.min(1000,Math.max(0,receivedAt-sentAt)/2);
 const estimatedNow=Number.isFinite(serverAt)?serverAt+transit:Date.now();
 const remaining=Number.isFinite(deadline)?Math.max(0,Math.min(BLITZ_CHOICE_WINDOW_MS,deadline-estimatedNow)):0;
 return {...row,remaining_at_receipt:remaining,receipt_monotonic:receivedAt};
}
function remainingBlitzMs(row:Row){
 if(row.remaining_at_receipt!==undefined&&row.receipt_monotonic!==undefined)
  return Math.max(0,row.remaining_at_receipt-(blitzClockNow()-row.receipt_monotonic));
 const remaining=Date.parse(row.deadline||'')-Date.now();
 return Number.isFinite(remaining)?Math.max(0,Math.min(BLITZ_CHOICE_WINDOW_MS,remaining)):0;
}
function remainingBlitzSeconds(row:Row){return Math.max(0,Math.min(20,Math.ceil(remainingBlitzMs(row)/1000)))}
const legal=(r:Row)=>r.source_url&&/^https:\/\//.test(r.source_url)?<a href={r.source_url} target="_blank" rel="noopener noreferrer">{r.legal_act}, {r.article} ↗</a>:<span>{r.legal_act} {r.article}</span>;
export function BlitzOverlay({gameId,userId,stageKey='',enabled}:{gameId:string;userId?:string;stageKey?:string;enabled:boolean}){
 const refreshBusy=useRef(false),answerBusy=useRef(false),selectedQueued=useRef('');
 const missedAssignmentSignal=useRef(false);
 const timeoutFinalized=useRef('');
 const since=useRef(new Date().toISOString()),issuedDay=useRef(''),issueRetryAfter=useRef(0);
 const archiveShowing=useRef(false);
 // Suppress automatic retries during a backend outage without delaying healthy
 // 45-second delivery or retrying an exhausted quota (HTTP 402).
 const deliveryFailures=useRef(0),deliveryRetryAfter=useRef(0),deliveryQuotaBlocked=useRef(false);
 useEffect(()=>{const opened=()=>{archiveShowing.current=true},closed=()=>{archiveShowing.current=false;window.dispatchEvent(new Event('blitz:resume'))};window.addEventListener('blitz:archive-open',opened);window.addEventListener('blitz:archive-close',closed);return()=>{window.removeEventListener('blitz:archive-open',opened);window.removeEventListener('blitz:archive-close',closed)}},[]);
 const [card,setCard]=useState<Row|null>(null),[feedback,setFeedback]=useState<Row|null>(null),[time,setTime]=useState(20),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{since.current=new Date().toISOString();issuedDay.current='';issueRetryAfter.current=0;setCard(null);setFeedback(null)},[gameId,userId]);
 // A new stage is a new delivery scope. HTTP 402 remains blocked across stages.
 useEffect(()=>{deliveryFailures.current=0;deliveryRetryAfter.current=0},[gameId,userId,stageKey]);
 useEffect(()=>{
  if(!enabled||card||feedback)return;
  let stopped=false;
  let assignmentSignalTimer:ReturnType<typeof setTimeout>|null=null;
  // A healthy shared socket carries each student's own RLS-filtered assignment.
  // Retain a 45s disconnected fallback and a 3-minute connected safety check.
  let lastHealthyFallbackAt=Date.now();
  function deferDelivery(status:number,code?:string){
   if(status===402){deliveryQuotaBlocked.current=true;return}
   if(status===0||status===429||status>=500||code==='PGRST003'||code==='57014'){
    deliveryFailures.current=Math.min(3,deliveryFailures.current+1);
    deliveryRetryAfter.current=Date.now()+Math.min(180_000,45_000*2**(deliveryFailures.current-1));
   }
  }
  async function refresh(selectedId='',queueOnSignal=false){
   if(document.visibilityState!=='visible'||archiveShowing.current&&!selectedId)return;
   if(deliveryQuotaBlocked.current||(!selectedId&&Date.now()<deliveryRetryAfter.current))return;
   if(refreshBusy.current){if(selectedId)selectedQueued.current=selectedId;else if(queueOnSignal)missedAssignmentSignal.current=true;return}
   refreshBusy.current=true;
   try{
    // Assignment preparation is idempotent, but its backfill must not run on every delivery check.
    const day=gameId+':'+(userId||'')+':'+stageKey+':'+new Date().toLocaleDateString('en-CA',{timeZone:'Europe/Moscow'});
    if(!selectedId&&issuedDay.current!==day&&Date.now()>=issueRetryAfter.current){
     // Offline scheduler recovers failed backfills. Avoid retry storms.
     try{
      const issued=await blitzBoundedRequest(signal=>
       supabase.rpc('blitz_issue_today',{p_game:gameId}).abortSignal(signal));
      if(!issued.error){
       issuedDay.current=day;
       if(!stopped&&issued.data>0)window.dispatchEvent(new Event('blitz:updated'));
      }else issueRetryAfter.current=Date.now()+300_000;
     }catch{issueRetryAfter.current=Date.now()+300_000}
    }
    if(stopped||document.visibilityState!=='visible')return;
    const requestedAt=blitzClockNow();
    const result=await blitzBoundedRequest(signal=>selectedId
     ?supabase.rpc('blitz_open_selected',{p_id:selectedId}).abortSignal(signal)
     :supabase.rpc('blitz_open_recent',{p_game:gameId,p_not_before:since.current}).abortSignal(signal));
    if(stopped)return;
    if(result.error){if(selectedId)setError(userError(result.error));else deferDelivery(result.status,result.error.code);return}
    if(!selectedId){deliveryFailures.current=0;deliveryRetryAfter.current=0}
    if(result.data){
     const question=withBlitzClock(result.data as Row,requestedAt);
     setCard(question);
     setTime(remainingBlitzSeconds(question));
     setError('');
    }else if(selectedId){setError('Вопрос уже закрыт или недоступен. Обновите историю.');window.dispatchEvent(new Event('blitz:updated'))}
   }catch(e){
    if(selectedId&&!stopped)setError(userError(e));
    else if(!selectedId)deferDelivery(0);
   }finally{
    refreshBusy.current=false;
    const queued=selectedQueued.current;selectedQueued.current='';
    if(queued&&!stopped)void refresh(queued);
    else if(missedAssignmentSignal.current&&!stopped){missedAssignmentSignal.current=false;void refresh()}
   }
  }
  void refresh();
  const jitter=userId?[...userId].reduce((hash,char)=>(Math.imul(hash^char.charCodeAt(0),16777619))>>>0,2166136261)%15000:0;
  let id:number|undefined;
  const periodic=()=>{
   if(document.visibilityState!=='visible')return;
   const now=Date.now();
   if(gameRealtimeConnected(gameId)&&now-lastHealthyFallbackAt<180000)return;
   lastHealthyFallbackAt=now;
   void refresh();
  };
  const first=window.setTimeout(()=>{
   periodic();
   id=window.setInterval(periodic,45000);
  },45000-jitter);
  const request=(event:Event)=>void refresh((event as CustomEvent<{assignmentId?:string}>).detail?.assignmentId||'');
  const assignmentChanged=(event:Event)=>{
   const detail=(event as CustomEvent<{gameId?:string;table?:string}>).detail;
   if(detail?.gameId!==gameId||detail.table!=='blitz_assignments'||assignmentSignalTimer!==null)return;
   // Coalesce nearby RLS-authorised changes without missing a signal in flight.
   assignmentSignalTimer=setTimeout(()=>{
    assignmentSignalTimer=null;
    if(stopped||document.visibilityState!=='visible')return;
    lastHealthyFallbackAt=Date.now();
    void refresh('',true);
   },400);
  };
  const resume=()=>{if(document.visibilityState==='visible'){lastHealthyFallbackAt=Date.now();void refresh()}};
  window.addEventListener('blitz:open',request);
  window.addEventListener('blitz:resume',resume);
  window.addEventListener(GAME_DATA_REFRESH_EVENT,assignmentChanged);
  document.addEventListener('visibilitychange',resume);
  return()=>{
   stopped=true;missedAssignmentSignal.current=false;
   window.clearTimeout(first);window.clearInterval(id);
   if(assignmentSignalTimer!==null)clearTimeout(assignmentSignalTimer);
   window.removeEventListener('blitz:open',request);
   window.removeEventListener('blitz:resume',resume);
   window.removeEventListener(GAME_DATA_REFRESH_EVENT,assignmentChanged);
   document.removeEventListener('visibilitychange',resume);
  }
 },[gameId,userId,stageKey,enabled,!!card,!!feedback]);
 useEffect(()=>{if(!card?.deadline)return;const f=()=>setTime(remainingBlitzSeconds(card));f();const id=setInterval(f,250);return()=>clearInterval(id)},[card?.deadline]);
 async function answer(choice:number){
  if(!card||answerBusy.current||busy||feedback||(choice>=0&&time===0))return;
  answerBusy.current=true;setBusy(true);setError('');
  try{
   const r=await blitzBoundedRequest(signal=>
    supabase.rpc('blitz_answer',{p_id:card.id,p_choice:choice}).abortSignal(signal));
   if(r.error||!r.data)setError(choice<0||time===0?BLITZ_UNCONFIRMED:userError(r.error||new Error('Нет подтверждения ответа')));
   else{setError('');setFeedback({...card,...r.data});window.dispatchEvent(new Event('blitz:updated'))}
  }catch(e){setError(choice<0||time===0?BLITZ_UNCONFIRMED:userError(e))}
  finally{answerBusy.current=false;setBusy(false)}
 }
 // Не закрываем попытку на 20-й секунде: ответ мог быть отправлен и находиться в сети.
 useEffect(()=>{
  if(!card?.deadline||feedback||busy||timeoutFinalized.current===card.id)return;
  const ms=Math.max(0,remainingBlitzMs(card)+BLITZ_RECEIVE_GRACE_MS+100);
  const timer=window.setTimeout(()=>{
   if(!answerBusy.current&&timeoutFinalized.current!==card.id){
    timeoutFinalized.current=card.id;
    void answer(-1);
   }
  },ms);
  return()=>window.clearTimeout(timer);
 },[card?.id,card?.deadline,!!feedback,busy]);
 useEffect(()=>{if(!feedback)return;const id=setTimeout(()=>{setCard(null);setFeedback(null);setError('')},4800);return()=>clearTimeout(id)},[feedback]);
 if(!enabled)return null;
 if(!card)return null;
 return <div className="blitzBackdrop" role="presentation"><section className="blitzCard" role="dialog" aria-modal="true" aria-label="Блиц-вопрос">
  <header><strong>Блиц · {card.topic}</strong><span aria-live="off">{feedback?'Ответ зафиксирован':time>0?time+' секунд':busy?'Отправляем ответ…':'Время вышло — проверяем результат'}</span></header>
  <h2>{card.question}</h2>
  <div className="blitzAnswers">{(card.options||[]).map((option,i)=><button key={i} type="button" disabled={busy||!!feedback||time===0} onClick={()=>void answer(i)} className={feedback?(i===feedback.correct_index?'correct':i===feedback.chosen_index?'incorrect':''):''}>{option}</button>)}</div>
  {feedback&&<footer><p><b>{feedback.is_correct?'Правильно':'Ответ неверный или время истекло.'}</b> {feedback.explanation}</p>{legal(feedback)}<button type="button" className="primary" onClick={()=>{setCard(null);setFeedback(null);setError('')}}>Продолжить игру</button></footer>}
  {error&&<p role="alert">{error}</p>}
  {!feedback&&time===0&&!busy&&error&&<button type="button" className="secondary" onClick={()=>{setCard(null);setError('')}}>Закрыть вопрос · Проверить результат в истории</button>}
 </section></div>;
}
type BlitzArchiveProps={gameId:string;userId:string;open:boolean;onClose:()=>void};

export function BlitzArchive(props:BlitzArchiveProps){
 useEffect(()=>{
  if(!props.open)return;
  window.dispatchEvent(new Event('blitz:archive-open'));
  return()=>{window.dispatchEvent(new Event('blitz:archive-close'))};
 },[props.open]);
 // A game/account switch replaces the whole archive, including any open attempt.
 return <BlitzArchivePanel key={props.gameId+':'+props.userId} {...props}/>;
}

function BlitzArchivePanel({gameId,userId,open,onClose}:BlitzArchiveProps){
 const [rows,setRows]=useState<Row[]>([]),[filter,setFilter]=useState<'pending'|'answered'>('pending');
 const [listFilter,setListFilter]=useState<typeof filter|null>(null);
 const currentList=listFilter===filter;
 const [offset,setOffset]=useState(0),[hasMore,setHasMore]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const [counts,setCounts]=useState<BlitzInboxCounts>({pending:0,scheduled:0,answered:0});
 const [active,setActive]=useState<Row|null>(null),[activeFeedback,setActiveFeedback]=useState<Row|null>(null);
 const [activeSeconds,setActiveSeconds]=useState(20),[activeError,setActiveError]=useState('');
 const [answerBusy,setAnswerBusy]=useState(false);
 const activeLock=useRef(false);
 const activeTurn=useRef(false);
 useEffect(()=>()=>{activeLock.current=false},[]);
 const archiveTimeoutFinalized=useRef('');
 async function openSelected(id:string){
  if(active||activeLock.current)return;
  activeLock.current=true;setActiveError('');
  try{
   const requestedAt=blitzClockNow();
   const result=await blitzBoundedRequest(signal=>supabase.rpc('blitz_open_selected',{p_id:id}).abortSignal(signal));
   if(!activeLock.current)return;
   if(result.error){setActiveError(userError(result.error));void refresh();return;}
   if(!result.data){setActiveError('Вопрос уже закрыт или недоступен.');void refresh();return;}
   const question=withBlitzClock(result.data as Row,requestedAt);
   activeTurn.current=true;
   setActive(question);
   setActiveSeconds(remainingBlitzSeconds(question));
  }catch(e){if(activeLock.current)setActiveError((userError(e)||'Вопрос не открылся.'))}
  finally{activeLock.current=false;}
 }
 async function answerSelected(choice:number){
  if(!active||activeFeedback||answerBusy||activeLock.current||(choice>=0&&activeSeconds===0))return;
  activeLock.current=true;setAnswerBusy(true);setActiveError('');
  try{
   const result=await blitzBoundedRequest(signal=>supabase.rpc('blitz_answer',{p_id:active.id,p_choice:choice}).abortSignal(signal));
   if(!activeLock.current)return;
   if(result.error||!result.data)setActiveError(activeSeconds===0||choice<0?BLITZ_UNCONFIRMED:'Нет подтверждения ответа: '+userError(result.error||new Error('Нет ответа сервера')));
   else{setActiveFeedback({...active,...result.data});window.dispatchEvent(new Event('blitz:updated'));}
  }catch(e){if(activeLock.current)setActiveError(activeSeconds===0||choice<0?BLITZ_UNCONFIRMED:userError(e))}
  finally{if(activeLock.current){activeLock.current=false;setAnswerBusy(false)}}
 }
 useEffect(()=>{
  if(!active?.deadline||activeFeedback)return;
  const tick=()=>setActiveSeconds(remainingBlitzSeconds(active));
  tick();const timer=window.setInterval(tick,250);return()=>window.clearInterval(timer);
 },[active?.deadline,!!activeFeedback]);
 // Даём уже выбранному варианту дойти до сервера, не открывая выбор после 20 секунд.
 useEffect(()=>{
  if(!active?.deadline||activeFeedback||answerBusy||archiveTimeoutFinalized.current===active.id)return;
  const ms=Math.max(0,remainingBlitzMs(active)+BLITZ_RECEIVE_GRACE_MS+100);
  const timer=window.setTimeout(()=>{
   if(!activeLock.current&&archiveTimeoutFinalized.current!==active.id){
    archiveTimeoutFinalized.current=active.id;
    void answerSelected(-1);
   }
  },ms);
  return()=>window.clearTimeout(timer);
 },[active?.id,active?.deadline,!!activeFeedback,answerBusy]);
 useEffect(()=>{if(!activeFeedback)return;const timer=window.setTimeout(()=>{activeTurn.current=false;setActive(null);setActiveFeedback(null);void refresh()},4800);return()=>window.clearTimeout(timer)},[activeFeedback]);

 const request=useRef(0);
 const pageRequest=useRef<number|null>(null);
 const openFilter=useRef<typeof filter|null>(null);
 const dialogRef=useDialog(open,onClose);
 const load=useCallback(async(next=0,refreshToken?:number)=>{
  if(openFilter.current!==filter)return;
  const token=refreshToken??++request.current;
  if(token!==request.current)return;
  if(next)pageRequest.current=token;
  setLoading(true);setError('');
  try{
   const r=await blitzBoundedRequest(signal=>
    supabase.rpc('blitz_archive_filtered',{p_game:gameId,p_student:userId,p_state:filter,p_offset:next,p_limit:30}).abortSignal(signal));
   if(token!==request.current)return;
   if(r.error)setError('Не удалось загрузить блиц-вопросы. Повторите запрос.');
   else{
    const page=Array.isArray(r.data)?r.data as Row[]:[];
    setRows(old=>next?[...old.filter(x=>!page.some(y=>y.id===x.id)),...page]:page);
    setOffset(next+page.length);setHasMore(page.length===30);
   }
  }catch(e){
   if(token===request.current)setError(userError(e));
  }finally{
   if(pageRequest.current===token)pageRequest.current=null;
   if(token===request.current)setLoading(false);
  }
 },[gameId,userId,filter]);
 const refresh=useCallback(async()=>{
  if(openFilter.current!==filter)return;
  const token=++request.current;
  setLoading(true);setError('');
  // The counter finalizes expired attempts before we fetch the filtered history.
  const result=await fetchBlitzInboxCounts(gameId,userId,()=>
   token===request.current&&openFilter.current===filter&&!activeTurn.current&&!activeLock.current
  );
  if(token!==request.current)return;
  if(result){
   setCounts(result);
   const empty=filter==='answered'?result.answered===0:result.pending===0&&result.scheduled===0;
   if(empty){
    setRows([]);setOffset(0);setHasMore(false);setLoading(false);
    return;
   }
  }
  await load(0,token);
 },[gameId,userId,filter,load]);
 useEffect(()=>{setRows([]);
  setOffset(0);setHasMore(false);setListFilter(filter);
  if(!open){setLoading(false);return}
  openFilter.current=filter;
  void refresh();
  return()=>{openFilter.current=null;request.current++};
 },[filter,open,refresh]);
 useEffect(()=>{
  if(!open)return;
  const update=()=>{
   invalidateBlitzInboxCounts(gameId,userId);
   if(active)return;
   const token=++request.current;
   // Let the badge process the same signal before starting the new count.
   void Promise.resolve().then(()=>{if(token===request.current)void refresh()});
  };
  window.addEventListener('blitz:updated',update);
  const timer=window.setInterval(()=>{
   if(!active&&document.visibilityState==='visible'&&pageRequest.current!==request.current)void refresh();
  },20000);
  return()=>{window.removeEventListener('blitz:updated',update);window.clearInterval(timer)};
 },[gameId,userId,open,refresh,active?.id]);
 if(!open||typeof document==='undefined')return null;
 return createPortal(<div className="blitzArchiveBackdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}>
  <section ref={dialogRef} tabIndex={-1} className="surface blitzArchive blitzArchiveModal" role="dialog" aria-modal="true" aria-label="История блиц-вопросов">
   <header className="blitzArchiveHeader"><div><small>ПРАВОВЫЕ ЗНАНИЯ</small><h2>Блиц-вопросы</h2><p>Новые вопросы сохраняются, даже когда вы не в игре. При открытии начинается отсчёт 20 секунд.</p></div>
    <button type="button" onClick={onClose} className="blitzArchiveClose" aria-label="Закрыть блиц-вопросы"><X size={19}/></button></header>
   <div className="blitzArchiveTabs" role="tablist" aria-label="Статус блиц-вопросов">
    <button type="button" role="tab" aria-selected={filter==='pending'} className={filter==='pending'?'active':''} onClick={()=>{if(!active&&!activeLock.current)setFilter('pending')}}>Ответ не дан <span>{counts.pending}{counts.scheduled?' +'+counts.scheduled+' позже':''}</span></button>
    <button type="button" role="tab" aria-selected={filter==='answered'} className={filter==='answered'?'active':''} onClick={()=>{if(!active&&!activeLock.current)setFilter('answered')}}>Ответ дан <span>{counts.answered}</span></button>
    <button type="button" onClick={()=>void refresh()} disabled={loading} className="blitzArchiveRefresh" aria-label="Обновить историю"><RefreshCw size={17}/></button>
   </div>
   {currentList&&error&&<p role="alert">{error}</p>}
   {activeError&&<p role="alert">{activeError}</p>}
   {(loading||!currentList)&&<p role="status">Обновление списка…</p>}
   {currentList&&!loading&&!error&&!rows.length&&<p className="blitzArchiveEmpty">{filter==='pending'?'Неотвеченных вопросов нет.':'Ответов пока нет.'}</p>}
   <div className="blitzArchiveList">{currentList&&rows.map((r,index)=>{
    const answered=Boolean(r.answered_at),correct=answered&&r.is_correct===true;
    const available=!r.available_at||Date.parse(r.available_at)<=Date.now();
    const choice=r.chosen_index==null||r.chosen_index<0?'Ответ не дан (время истекло)':r.options?.[r.chosen_index]||'Ответ не найден';
    const correctAnswer=r.correct_index!=null&&r.correct_index>=0?r.options?.[r.correct_index]||'Ответ недоступен':'Ответ недоступен';
    return <article key={r.id} className={'blitzHistoryCard '+(answered?(correct?'isCorrect':'isIncorrect'):'isPending')}>
     <div className="blitzHistoryMeta"><span className="blitzHistoryStage">Этап {r.stage_no}{answered&&r.topic?' · '+r.topic:''}</span><span className="blitzHistoryStatus">{answered?(correct?'Верно':'Неверно'):available?'Ожидает ответа':'Запланирован'}</span></div>
     {answered?<><p className="blitzHistoryQuestion">{r.question}</p>
      <div className="blitzHistoryAnswers"><div className="blitzHistoryAnswer blitzHistoryAnswerCorrect"><span>Правильный ответ</span><strong>{correctAnswer}</strong></div>
       <div className="blitzHistoryAnswer blitzHistoryAnswerStudent"><span>Ваш ответ</span><strong>{choice}</strong></div></div>
      {(r.explanation||r.legal_act||r.source_url)&&<details className="blitzHistoryExplain"><summary>Пояснение и правовой источник</summary>{r.explanation&&<p>{r.explanation}</p>}{(r.legal_act||r.source_url)&&legal(r)}</details>}
     </>:<div className="blitzHistoryPending"><button type="button" className="blitzPendingQuestion" disabled={!available||!!active} onClick={()=>void openSelected(r.id)}>Блиц-вопрос № {index+1}</button><p>Текст и варианты появятся только после начала попытки. С этого момента даётся 20 секунд на ответ.</p>
      <button type="button" className="secondary" disabled={!available||!!active} onClick={()=>void openSelected(r.id)}>{available?'Начать · 20 секунд':'Пока недоступен'}</button></div>}

     {active?.id===r.id&&<div className="blitzInlineQuiz" role="group" aria-label="Открытый блиц-вопрос">
      <div className="blitzInlineTimer"><strong>Вопрос открыт</strong><span>{activeFeedback?'Ответ сохранён':activeSeconds>0?activeSeconds+' секунд':answerBusy?'Отправляем ответ…':'Время вышло — проверяем результат'}</span></div>
      <h3>{active.question}</h3>
      <div className="blitzAnswers">{(active.options||[]).map((option,i)=>
       <button key={i} type="button" disabled={answerBusy||!!activeFeedback||activeSeconds===0} onClick={()=>void answerSelected(i)}
        className={activeFeedback?(i===activeFeedback.correct_index?'correct':i===activeFeedback.chosen_index?'incorrect':''):''}>{option}</button>
      )}</div>
      {activeFeedback&&<p className="blitzInlineFeedback">{activeFeedback.is_correct?'Верно.':'Неверно или время истекло.'} {activeFeedback.explanation}</p>}
      {activeError&&activeSeconds===0&&!answerBusy&&!activeFeedback&&<button type="button" className="secondary" onClick={()=>{activeTurn.current=false;setActive(null);setActiveError('');void refresh()}}>Вернуться к списку · Проверить результат</button>}
     </div>}
    </article>;
   })}</div>
   {currentList&&hasMore&&<button type="button" className="secondary blitzArchiveMore" disabled={loading} onClick={()=>void load(offset)}>Загрузить ещё 30</button>}
  </section></div>,document.body);
}
