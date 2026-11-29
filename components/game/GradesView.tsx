'use client';
import {gameValueLabel} from '../../lib/gameLabels';
import {IconAction} from '../ui/IconAction';
import {useEffect,useMemo,useRef,useState} from 'react';
import {useDialog} from '../ui/useDialog';
import {supabase} from '@/lib/supabase';
import type {ReturnTypeRepublic} from './viewTypes';
import {currentStageRoleTitle} from './stageRoles';
import StyledSelect from '../ui/StyledSelect';
import ScoreFormula from './ScoreFormula';
import BlitzKnowledgeScore from './BlitzKnowledgeScore';
import Vsn2ReviewPanel from './Vsn2ReviewPanel';
import {ChevronDown} from 'lucide-react';
import {formatGradeScore,parseTeacherGradeInput} from '@/lib/gradeScore';
import {assessmentRationaleParagraphs,assessmentRationaleSections,assessmentRationaleDetail,assessmentDisplaySentence,assessmentRunLabel} from './assessmentPresentation';
import {useGameTableSync} from './useGameTableSync';
import {stageAnalysisPhase} from './stageAnalysisWindow';
import analysisNoticeStyles from './MandatoryStageAnalysis.module.css';

type Assessment={
 id:string;game_id:string;stage_no:number;user_id:string;auto_score:number|null;final_score:number|null;
 status:'draft'|'final';criterion_law:boolean;criterion_strategy:boolean;criterion_debrief:boolean;
 public_rationale:string;last_run_type:string;last_auto_at:string|null;revision_count:number;
 teacher_note:string|null;finalized_at:string|null
};
type Evidence=Record<string,unknown[]|unknown>;
type Run={id:number;assessment_id:string;run_type:string;auto_score:number;criterion_law:boolean;criterion_strategy:boolean;criterion_debrief:boolean;created_at:string};
type Debrief={id:string;game_id:string;stage_no:number;user_id:string;body:string;updated_at:string};
export type PublicGradeScore=Pick<Assessment,'user_id'|'stage_no'|'auto_score'|'final_score'|'status'>;

const ASSESSMENT_COLUMNS='id,game_id,stage_no,user_id,auto_score,final_score,status,criterion_law,criterion_strategy,criterion_debrief,public_rationale,last_run_type,last_auto_at,revision_count,teacher_note,finalized_at';

const STAGES=Array.from({length:16},(_,i)=>i+1);
const shownScore=(a?:Assessment)=>a?(a.status==='final'?(a.final_score??a.auto_score):a.public_rationale?.startsWith('ВСН 2.0.')?null:a.auto_score):null;
const level=(n:number)=>n>=3?'Высокий':n>=2?'Средний':n>0?'Низкий':'Нет участия';
const finalScoreChoice=(a?:Assessment)=>{const score=shownScore(a);return score!==null&&Number.isFinite(score)&&score>=0&&score<=3?formatGradeScore(score):'';};
const when=(v?:string|null)=>v?new Date(v).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';

export default function GradesView({g,compact=false,previewUserId,onOpenProfile,onPublicScores}:{g:ReturnTypeRepublic;compact?:boolean;previewUserId?:string;onOpenProfile?:(id:string)=>void;onPublicScores?:(rows:PublicGradeScore[])=>void}){
 const {game,me,members,stages,teacher}=g;
 const [storedRows,setRows]=useState<Assessment[]>([]);
 const [runs,setRuns]=useState<Run[]>([]);
 const [storedDebriefs,setDebriefRows]=useState<Debrief[]>([]);
 const [storedAnalysisCounts,setStoredAnalysisCounts]=useState<{scope:string;rows:{stage_no:number;submitted:number}[]}|null>(null);
 const [analysisClock,setAnalysisClock]=useState(()=>Date.now());
 const [selected,setSelected]=useState<{userId:string;stageNo:number}|null>(null);
 const evidenceRequest=useRef(0);
 const loadRequest=useRef(0);
 const [evidence,setEvidence]=useState<Evidence|null>(null);
 const [loadingEvidence,setLoadingEvidence]=useState(false);
 const [selectedDebrief,setSelectedDebrief]=useState<string|null>(null);
 const [editScore,setEditScore]=useState('');
 const [note,setNote]=useState('');
 const [busy,setBusy]=useState(false);
 const [debrief,setDebrief]=useState('');
 const [debriefStage,setDebriefStage]=useState<number|null>(null);
 const [expiredNoticeStage,setExpiredNoticeStage]=useState<number|null>(null);
 const expiredNoticeRef=useDialog(expiredNoticeStage!==null,()=>setExpiredNoticeStage(null));
 // The game hook already checks the active authenticated user's membership
 // through get_my_game_identity. Reuse that verified identity: a second
 // auth.getUser() on every profile/grades mount causes classroom Auth storms.
 // Preview keeps the teacher's verified identity. The teacher is authorized
 // to read a selected student's journal, but never to write as that student.
 const authId=g.verifiedUserId;
 const safePreviewUserId=previewUserId&&authId!==previewUserId&&me?.user_id===previewUserId?previewUserId:undefined;
 const loadScope=[game?.id,me?.user_id,me?.kind,teacher,compact,authId,safePreviewUserId].join(':');
 const activeScope=useRef(loadScope),acceptedRowsScope=useRef(''),acceptedDebriefScope=useRef(''),selectedScope=useRef('');activeScope.current=loadScope;
 const reads=useRef({scope:loadScope,promise:null as Promise<void>|null,queued:false,controller:null as AbortController|null});
 if(reads.current.scope!==loadScope)reads.current={scope:loadScope,promise:null,queued:false,controller:null};
 const readState=reads.current;
 const publicScoresCallback=useRef(onPublicScores);publicScoresCallback.current=onPublicScores;
 const rows=acceptedRowsScope.current===loadScope?storedRows:[];
 const debriefRows=acceptedDebriefScope.current===loadScope?storedDebriefs:[];
 const countScope=game?.id+':'+authId;
 const analysisCounts=storedAnalysisCounts?.scope===countScope
  ?new Map(storedAnalysisCounts.rows.map(row=>[row.stage_no,row.submitted])):new Map<number,number>();
 const countRead=useRef(false);
 async function refreshAnalysisCounts(){
  if(!teacher||compact||!game||!authId||countRead.current)return;
  countRead.current=true;
  const scope=countScope;
  try{
   const result=await supabase.rpc('get_stage_debrief_counts',{p_game_id:game.id});
   if(!result.error&&activeScope.current===loadScope){
    setStoredAnalysisCounts({scope,rows:(result.data||[]) as {stage_no:number;submitted:number}[]});
   }
  }finally{countRead.current=false}
 }
 useEffect(()=>{
  if(!teacher||compact||!game||!authId)return;
  // One compact aggregation per minute, only while the teacher views Grades.
  const refresh=()=>{if(document.visibilityState==='visible')void refreshAnalysisCounts()};
  refresh();
  const timer=window.setInterval(refresh,60000);
  document.addEventListener('visibilitychange',refresh);
  return()=>{window.clearInterval(timer);document.removeEventListener('visibilitychange',refresh)};
 },[teacher,compact,game?.id,authId,loadScope]);
 const [gradeSearch,setGradeSearch]=useState('');
 const [gradeTeam,setGradeTeam]=useState('');
 const [gradeSort,setGradeSort]=useState<'surname'|'name'|'sum'|'average'|'final'|'graded'>('sum');
 const [gradeAsc,setGradeAsc]=useState(false);
 const [gradeOnlyPending,setGradeOnlyPending]=useState(false);
 const [gradesScrolled,setGradesScrolled]=useState(false);
 // An individual preview must not mark 16 unseen scores for every OTHER
 // student as zero. Public class statistics remain in the teacher journal.
 const students=members.filter(m=>m.kind==='student'&&(!safePreviewUserId||m.user_id===safePreviewUserId));
 const activeStudentCount=students.filter(m=>!m.roster_archived_at).length;
 const gradeByStudent=useMemo(()=>{
  const totals=new Map<string,{sum:number;final:number;graded:number;pending:number}>();
  for(const a of rows){
   const stats=totals.get(a.user_id)||{sum:0,final:0,graded:0,pending:0};
   const score=shownScore(a);
   if(score!==null&&Number.isFinite(score)){stats.sum+=score;stats.graded++;}
   if(a.status==='final')stats.final++;else stats.pending++;
   totals.set(a.user_id,stats);
  }
  const map=new Map<string,{sum:number;average:number|null;final:number;graded:number;pending:number}>();
  for(const student of students){
   const stats=totals.get(student.user_id);
   const sum=stats?.sum??0,graded=stats?.graded??0;
   map.set(student.user_id,{sum,average:graded?sum/graded:null,final:stats?.final??0,graded,pending:stats?.pending??0});
  }
  return map;
 },[rows,members]);
 // One indexed lookup for all 16 cells per student, not a full-array scan per cell.
 const assessmentLookup=useMemo(()=>new Map(rows.map(a=>[a.user_id+':'+a.stage_no,a] as const)),[rows]);
 const teams=[...new Set(students.map(s=>s.team||s.group_name||'').filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ru'));
 const sortedStudents=students.filter(s=>{
  const stats=gradeByStudent.get(s.user_id);
  return (!gradeTeam||(s.team||s.group_name||'')===gradeTeam)&&
   (!gradeOnlyPending||!!stats&&stats.pending>0)&&
   (!gradeSearch||[s.full_name,s.team||'',s.group_name||'',s.role_title||''].some(v=>v.toLocaleLowerCase('ru').includes(gradeSearch.trim().toLocaleLowerCase('ru'))));
 }).sort((a,b)=>{
  const av=gradeByStudent.get(a.user_id),bv=gradeByStudent.get(b.user_id);
  const part=(s:string,i:number)=>s.trim().split(/\s+/)[i]||'';
  const cmp=gradeSort==='surname'?part(a.full_name,0).localeCompare(part(b.full_name,0),'ru'):
   gradeSort==='name'?part(a.full_name,1).localeCompare(part(b.full_name,1),'ru'):
   gradeSort==='sum'?(av?.sum||0)-(bv?.sum||0):
   gradeSort==='average'?(av?.average??-1)-(bv?.average??-1):
   gradeSort==='final'?(av?.final||0)-(bv?.final||0):(av?.graded||0)-(bv?.graded||0);
  return (gradeAsc?cmp:-cmp)||a.full_name.localeCompare(b.full_name,'ru');
 });


 async function load(){
  if(!game||authId===null||activeScope.current!==loadScope)return;
  const state=reads.current;
  if(state.promise){state.queued=true;return state.promise}
  state.promise=Promise.resolve().then(async()=>{
   do{state.queued=false;await loadPass()}while(state.queued&&activeScope.current===loadScope);
  }).finally(()=>{state.promise=null});
  return state.promise;
 }
 async function loadPass(){
  if(!game||authId===null)return;
  const request=++loadRequest.current,requestedScope=loadScope;
  const controller=new AbortController();readState.controller=controller;
  const signal=controller.signal,current=()=>request===loadRequest.current&&activeScope.current===requestedScope&&!signal.aborted;
  let timeout:ReturnType<typeof setTimeout>|undefined;
  try{
   await Promise.race([(async()=>{
   if(safePreviewUserId){
    // Preview is deliberately cheaper than the public 100-person journal:
    // two bounded, index-supported reads for this participant, only when
    // the teacher opens Grades. No polling or impersonated Auth session.
    const [own,notes]=await Promise.all([
     supabase.from('stage_assessments').select(ASSESSMENT_COLUMNS)
      .eq('game_id',game.id).eq('user_id',safePreviewUserId).order('stage_no').limit(16).abortSignal(signal),
     supabase.from('stage_debriefs').select('id,game_id,stage_no,user_id,body,updated_at')
      .eq('game_id',game.id).eq('user_id',safePreviewUserId).order('stage_no').limit(16).abortSignal(signal)
    ]);
    if(!current())return;
    if(own.error||notes.error){g.setError((own.error||notes.error)!.message);return}
    acceptedRowsScope.current=requestedScope;
    acceptedDebriefScope.current=requestedScope;
    setRows((own.data||[]) as Assessment[]);
    setDebriefRows((notes.data||[]) as Debrief[]);
    return;
   }
   if(teacher){
    // PostgREST caps a single result at 1000 rows. 100 players × 16 stages
    // need two ordered pages; never accept a truncated teacher journal.
    const collected:Assessment[]=[];
    let failed=false;
    for(let page=0;page<50;page++){
     const offset=page*1000;
     const r=await supabase.from('stage_assessments').select(ASSESSMENT_COLUMNS).eq('game_id',game.id).order('stage_no').order('user_id').range(offset,offset+999).abortSignal(signal);
     if(!current())return;
     if(r.error){g.setError(r.error.message);failed=true;break}
     collected.push(...((r.data||[]) as Assessment[]));
     if((r.data||[]).length<1000)break;
     if(page===49){g.setError('Превышен безопасный лимит загрузки оценок.');failed=true}
    }
    if(!failed&&current()){acceptedRowsScope.current=requestedScope;setRows(collected)}
   }else{
    // A profile needs one participant; the full journal still shows every public score.
    const publicRows:PublicGradeScore[]=[];
    // A compact personal journal is one short query; a full 100-person
    // journal requires ordered, bounded PostgREST pages (1000-row cap).
    for(let page=0;page<50;page++){
     let query=supabase.rpc('get_public_stage_scores',{p_game_id:game.id});
     if(compact&&me)query=query.eq('user_id',me.user_id);
     const offset=page*1000;
     const publicResult=await query.range(offset,offset+999).abortSignal(signal);
     if(!current())return;
     if(publicResult.error){g.setError(publicResult.error.message);return}
     publicRows.push(...((publicResult.data||[]) as PublicGradeScore[]).map(a=>({user_id:a.user_id,stage_no:a.stage_no,auto_score:a.auto_score,final_score:a.final_score,status:a.status})));
     if((publicResult.data||[]).length<1000)break;
     if(page===49){g.setError('Превышен безопасный лимит загрузки оценок.');return}
    }
    publicScoresCallback.current?.(publicRows);
    const safeRows:Assessment[]=publicRows
    .map(a=>({...a,id:'public-'+a.user_id+'-'+a.stage_no,game_id:game.id,
      criterion_law:false,criterion_strategy:false,criterion_debrief:false,
      public_rationale:a.status==='draft'&&a.auto_score===null?'ВСН 2.0. Ожидает проверки.':'',last_run_type:'',last_auto_at:null,revision_count:0,
      teacher_note:null,finalized_at:null}));
    if(me?.kind==='student'&&authId===me.user_id){
     const own=await supabase.from('stage_assessments').select(ASSESSMENT_COLUMNS).eq('game_id',game.id).eq('user_id',me.user_id).order('stage_no').abortSignal(signal);
     if(!current())return;
     if(!own.error){
      const map=new Map(safeRows.map(a=>[a.user_id+':'+a.stage_no,a]));
      for(const a of (own.data||[]) as Assessment[])map.set(a.user_id+':'+a.stage_no,a);
      acceptedRowsScope.current=requestedScope;setRows([...map.values()]);
     }else{g.setError(own.error.message);acceptedRowsScope.current=requestedScope;setRows(safeRows)}
    }else{acceptedRowsScope.current=requestedScope;setRows(safeRows)}
   }
   if(!current())return;
   if(me?.kind==='student'&&authId===me.user_id){
    const d=await supabase.from('stage_debriefs').select('*').eq('game_id',game.id).eq('user_id',me.user_id).order('stage_no').abortSignal(signal);
    if(!current())return;
    if(d.error)g.setError(d.error.message);else{acceptedDebriefScope.current=requestedScope;setDebriefRows((d.data||[]) as Debrief[])}
   }
   })(),new Promise<never>((_,reject)=>{timeout=setTimeout(()=>{controller.abort();reject(new Error('Не удалось обновить оценки: сервер не ответил вовремя.'))},12000)})]);
  }catch(error){if(request===loadRequest.current&&activeScope.current===requestedScope)g.setError(error instanceof Error?error.message:String(error))}
  finally{clearTimeout(timeout);if(readState.controller===controller)readState.controller=null}
 }
 useEffect(()=>{
  setSelected(null);setEvidence(null);setRuns([]);setLoadingEvidence(false);setDebrief('');
  return()=>{loadRequest.current++;evidenceRequest.current++;readState.controller?.abort()};
 },[loadScope]);
 // Assessment tables are not in Realtime publication; retain visible reconciliation.
 useGameTableSync(authId===null||safePreviewUserId?undefined:game?.id,['stage_assessments','stage_debriefs'],load,loadScope,undefined,3000,180000);
 // The read-only preview takes exactly one scoped snapshot when opened.
 useEffect(()=>{if(safePreviewUserId&&game&&authId)void load()},[loadScope,safePreviewUserId,game?.id,authId]);

 const currentStage=stages.find(s=>s.status==='open');
 const eligibleDebriefStages=stages.filter(s=>s.status==='open'||s.status==='completed');
 const activeDebrief=eligibleDebriefStages.find(s=>stageAnalysisPhase(s,analysisClock)==='active');
 const targetDebriefStage=debriefStage??activeDebrief?.stage_no??currentStage?.stage_no??eligibleDebriefStages.at(-1)?.stage_no??null;
 useEffect(()=>setExpiredNoticeStage(null),[game?.id,me?.user_id,targetDebriefStage]);
 const targetDebrief=targetDebriefStage?stages.find(s=>s.stage_no===targetDebriefStage):undefined;
 const targetAssessment=targetDebriefStage?rows.find(r=>r.user_id===me?.user_id&&r.stage_no===targetDebriefStage):undefined;
 const targetCompletedAt=targetDebrief?.completed_at;
 useEffect(()=>{
  const sync=()=>{if(document.visibilityState==='visible')setAnalysisClock(Date.now())};
  sync();
  if(!targetCompletedAt||targetDebrief?.status!=='completed')return;
  const start=Date.parse(targetCompletedAt),now=Date.now();
  const next=start+3600000>now&&Number.isFinite(start)?start+3600000:undefined;
  const timer=next===undefined?null:window.setTimeout(()=>setAnalysisClock(Date.now()),Math.max(1,next-now+25));
  window.addEventListener('focus',sync);document.addEventListener('visibilitychange',sync);
  return()=>{if(timer!==null)window.clearTimeout(timer);window.removeEventListener('focus',sync);document.removeEventListener('visibilitychange',sync)};
 },[targetCompletedAt,targetDebrief?.status,targetDebriefStage]);
 const analysisPhase=targetDebrief?stageAnalysisPhase(targetDebrief,analysisClock):'unavailable';
 const canWriteDebrief=!!me&&me.kind==='student'&&authId===me.user_id&&analysisPhase==='active';
 const analysisWindowNote=analysisPhase==='expired'?'Час на анализ завершён. Отправка недоступна.'
  :analysisPhase==='early'?'Сдача анализа откроется после завершения этапа.'
  :analysisPhase==='unavailable'?'Окно итогового анализа ещё недоступно.'
  :targetAssessment?.status==='final'?'Оценка уже утверждена; отправка анализа не изменит итоговый балл.'
  :'Сдайте анализ в течение часа после завершения этапа.';
 const savedDebrief=targetDebriefStage==null?undefined:debriefRows.find(d=>d.stage_no===targetDebriefStage);
 useEffect(()=>{if(me?.kind!=='student'||targetDebriefStage==null)return;setDebrief(savedDebrief?.body||'')},[targetDebriefStage,savedDebrief?.body,me?.user_id]);
 const myRows=rows.filter(r=>r.user_id===me?.user_id);
 const myAverage=useMemo(()=>{
  const vals=myRows.map(shownScore).filter((x):x is number=>x!==null);
  return vals.length?vals.reduce((a,b)=>a+b,0)/vals.length:null;
 },[myRows]);

 async function open(userId:string,stageNo:number){
  const request=++evidenceRequest.current,requestedScope=loadScope;selectedScope.current=loadScope;
  const a=rows.find(x=>x.user_id===userId&&x.stage_no===stageNo);
  setSelected({userId,stageNo});
  setEditScore(finalScoreChoice(a));
  setNote(a?.teacher_note||'');
  setEvidence(null);setRuns([]);setSelectedDebrief(null);
  if(!game||(!teacher&&(userId!==me?.user_id||authId!==me.user_id&&safePreviewUserId!==userId)))return;
  setLoadingEvidence(true);
  const requests:any[]=[supabase.rpc('get_stage_assessment_evidence',{p_game_id:game.id,p_user_id:userId,p_stage_no:stageNo})];
  if(a)requests.push(supabase.from('stage_assessment_runs').select('id,assessment_id,run_type,auto_score,criterion_law,criterion_strategy,criterion_debrief,created_at').eq('assessment_id',a.id).order('created_at',{ascending:false}).limit(50));
  // Read the full student analysis only when the teacher opens this assessment.
  const debriefRequest=teacher?supabase.from('stage_debriefs').select('body').eq('game_id',game.id).eq('user_id',userId).eq('stage_no',stageNo):null;
  const [rr,deb]=await Promise.all([Promise.all(requests),debriefRequest]);
  if(request!==evidenceRequest.current||activeScope.current!==requestedScope)return;
  if(!rr[0].error)setEvidence((rr[0].data||{}) as Evidence);
  if(rr[1]&&!rr[1].error)setRuns((rr[1].data||[]) as Run[]);
  if(teacher&&deb&&!deb.error)setSelectedDebrief((deb.data||[])[0]?.body||'');
  setLoadingEvidence(false);
 }
 const assessment=selected?rows.find(x=>x.user_id===selected.userId&&x.stage_no===selected.stageNo):undefined;
 const selectedStudent=selected?members.find(m=>m.user_id===selected.userId):undefined;
 useEffect(()=>{
  if(teacher&&assessment?.status==='draft'&&!Number.isFinite(assessment.auto_score))setEditScore('');
 },[assessment?.id,assessment?.auto_score,assessment?.status,teacher]);

 async function syncTeacherDraft(assessmentId:string){
  const fresh=await supabase.from('stage_assessments').select(ASSESSMENT_COLUMNS).eq('id',assessmentId).single();
  if(!fresh.error&&fresh.data){
   const a=fresh.data as Assessment;
   setEditScore(finalScoreChoice(a));
   setNote(a.teacher_note||'');
  }
  await load();
 }
 async function ensureDraft(){
  if(!game||!selected||!teacher)return;
  setBusy(true);
  const r=await supabase.rpc('recalculate_student_stage',{p_game_id:game.id,p_user_id:selected.userId,p_stage_no:selected.stageNo});
  if(r.error)g.setError(r.error.message);else if(r.data)await syncTeacherDraft(String(r.data));else await load();
  setBusy(false);
 }
 async function recalc(){
  if(!assessment)return;
  setBusy(true);
  const r=await supabase.rpc('recalculate_stage_assessment',{p_assessment_id:assessment.id});
  if(r.error)g.setError(r.error.message);else await syncTeacherDraft(assessment.id);
  setBusy(false);
 }
 async function finalize(){
  if(!assessment||!teacher)return;
  const score=parseTeacherGradeInput(editScore);
  if(score===null){g.setError('Введите итоговый балл от 0 до 3, не более двух знаков после запятой.');return;}
  setBusy(true);
  const r=await supabase.rpc('finalize_stage_assessment',{p_assessment_id:assessment.id,p_score:score,p_teacher_note:note||null});
  if(r.error)g.setError(r.error.message);else await load();
  setBusy(false);
 }
 async function reopen(){
  if(!assessment)return;
  setBusy(true);
  const r=await supabase.rpc('reopen_stage_assessment',{p_assessment_id:assessment.id});
  if(r.error)g.setError(r.error.message);else await load();
  setBusy(false);
 }
 async function submitDebrief(){
  if(!game||!targetDebrief||!canWriteDebrief||busy||stageAnalysisPhase(targetDebrief,Date.now())!=='active'||debrief.trim().length<40)return;
  setBusy(true);
  const r=await supabase.rpc('submit_stage_debrief',{p_game_id:game.id,p_stage_no:targetDebrief.stage_no,p_body:debrief.trim()});
  if(r.error)g.setError(r.error.message);else await load()
  setBusy(false);
 }

 if(!game||!me)return null;
 if(compact){
  return <section className="surface vsnCompact">
   <div className="surfaceHead"><div><small>ЖУРНАЛ ВСН</small><h2>Динамика по 16 этапам</h2></div><strong>{myAverage!==null?formatGradeScore(myAverage):'—'}</strong></div>
   <div className="vsnMiniTrend">{STAGES.map(n=>{const a=myRows.find(x=>x.stage_no===n),v=shownScore(a);return <button key={n} className={a?.status||'empty'} onClick={()=>void open(me.user_id,n)} aria-label={'Этап '+n+', оценка '+(v===null?'нет':formatGradeScore(v))}><small>{n}</small><b>{formatGradeScore(v)}</b></button>})}</div>
   <p className="vsnCompactHint">Нажмите на этап, чтобы увидеть критерии и обоснование оценки.</p>
   {expiredNoticeStage!==null&&<div className={analysisNoticeStyles.backdrop}>
    <section ref={expiredNoticeRef} tabIndex={-1} className={analysisNoticeStyles.dialog} role="dialog" aria-modal="true" aria-labelledby="grade-expired-stage-title" aria-describedby="grade-expired-stage-description">
     <header className={analysisNoticeStyles.heading}>
      <small>ГОС.ID · АНАЛИЗ ЭТАПА</small>
      <h2 id="grade-expired-stage-title">Этап {expiredNoticeStage} · {stages.find(s=>s.stage_no===expiredNoticeStage)?.title||'Завершённый этап'}</h2>
      <p id="grade-expired-stage-description">Час на итоговый анализ завершён. Отправить или изменить анализ этого этапа нельзя.</p>
     </header>
     <div className={analysisNoticeStyles.content}><p>Уже сданные анализы сохраняются.</p></div>
     <footer className={analysisNoticeStyles.footer}><button type="button" className="secondary" onClick={()=>setExpiredNoticeStage(null)}>Понятно</button></footer>
    </section>
   </div>}
   {selected&&selectedScope.current===loadScope&&<AssessmentModal g={g} assessment={assessment} selected={selected} student={selectedStudent} evidence={evidence} runs={runs} loading={loadingEvidence} teacher={false} editScore={editScore} setEditScore={setEditScore} note={note} setNote={setNote} busy={busy} close={()=>{evidenceRequest.current++;setSelected(null)}} ensureDraft={ensureDraft} recalc={recalc} finalize={finalize} reopen={reopen} onVsn2Approved={load}/>}
  </section>;
 }

 return <div className="gradesPage">
  {safePreviewUserId&&<p className="stageOperationsNotice" role="status">Показаны личные оценки выбранного студента. В режиме просмотра оценки и итоговый анализ не изменяются; полная статистика группы доступна преподавателю.</p>}
   <section className="gradesHero">
   <div><small>ВСН · 0–3 БАЛЛА</small><h1>Журнал оценок</h1><p>Все 16 этапов игры. Черновые оценки пересчитываются автоматически каждый час и дополнительно в 03:00; окончательную оценку утверждает только преподаватель.</p></div>
   <div className="gradesHeroLegend"><span className="draft">Черновик</span><span className="final">Итоговая</span><span className="empty">Нет оценки</span></div>
  </section>

  {teacher&&!compact&&<section className="surface gradesAnalysisCounter" aria-label="Количество сданных анализов">
   <div className="surfaceHead"><div><small>АНАЛИЗЫ СТУДЕНТОВ</small><h2>Сданные анализы этапов</h2></div>
    <button type="button" className="secondary" onClick={()=>void refreshAnalysisCounts()}>Обновить</button></div>
   <div className="gradesHeroLegend">{stages.filter(stage=>stage.status==='open'||stage.status==='completed')
    .sort((a,b)=>a.stage_no-b.stage_no).map(stage=><span key={stage.stage_no}>
     Этап {stage.stage_no} · <b>{storedAnalysisCounts?.scope===countScope?(analysisCounts.get(stage.stage_no)??0):'—'} из {activeStudentCount}</b>
    </span>)}</div>
  </section>}
  <details className="surface gradesRulesCompact vsnGuide"><summary><div className="vsnGuideHeading"><strong>Критерии и формула ВСН</strong><span>Как рассчитывается оценка за этап</span></div><span className="vsnGuideRange">0–3 балла</span><ChevronDown className="vsnGuideChevron" size={20} aria-hidden="true"/></summary><div className="gradesRuleItems vsnCriteria">
   <article><b>1 балл</b><h3>Право и правила</h3><p>Знание норм, полномочий и процедур. Корректное применение их в игровой ситуации.</p></article>
   <article><b>1 балл</b><h3>Стратегия и интересы</h3><p>Осмысленные решения с учётом целей своей стороны, ресурсов, выгод, рисков и последствий.</p></article>
   <article><b>1 балл</b><h3>Анализ этапа</h3><p>Разбор причин, интересов, институтов, результата и политических последствий.</p></article>
   <article><b>0 баллов</b><h3>Нет участия</h3><p>На этапе не зафиксировано содержательных действий студента.</p></article>
  </div>{teacher&&<ScoreFormula embedded/>}</details>
  <section className="surface gradesMatrixWrap">
   <div className="surfaceHead"><div><small>ГРУППА × ЭТАПЫ</small><h2>Оценки всех участников</h2></div><span>{sortedStudents.length} из {students.length}</span></div>
   <div className="gradesToolbar">
    <label><span>Поиск</span><input type="search" value={gradeSearch} onChange={e=>setGradeSearch(e.target.value)} placeholder="Фамилия, имя, роль" aria-label="Поиск студентов"/></label>
    <StyledSelect label="Партия или группа" value={gradeTeam} onChange={setGradeTeam} options={[{value:'',label:'Все'},...teams.map(t=>({value:t,label:t}))]}/>
    <StyledSelect label="Сортировка" value={gradeSort} onChange={v=>setGradeSort(v as typeof gradeSort)} options={[
     {value:'surname',label:'По фамилии'},{value:'name',label:'По имени'},{value:'sum',label:'По сумме баллов'},
     {value:'average',label:'По среднему баллу'},{value:'final',label:'По утверждённым'},{value:'graded',label:'По количеству оценок'}]}/>
    <button type="button" className="gradesSortDir" onClick={()=>setGradeAsc(!gradeAsc)} aria-label={gradeAsc?'Сортировать по убыванию':'Сортировать по возрастанию'}>{gradeAsc?'↑':'↓'}</button>
    <label className="gradesPending"><input type="checkbox" checked={gradeOnlyPending} onChange={e=>setGradeOnlyPending(e.target.checked)}/> Есть неутверждённые</label>
   </div>
   <div className={gradesScrolled?'gradesMatrix gradesMatrixScrolled':'gradesMatrix'} role="table" aria-label="Матрица оценок по этапам"
    onScroll={event=>{const scrollLeft=event.currentTarget.scrollLeft;setGradesScrolled(previous=>scrollLeft>24?true:scrollLeft<8?false:previous);}}>
    <div className="gradesMatrixHead" role="row"><b>Студент</b><span className="gradeTotalHead">Σ</span><span className="gradeTotalHead">Ср.</span>{STAGES.map(n=><span key={n} title={stages.find(s=>s.stage_no===n)?.title||''}>{n}</span>)}</div>
    {sortedStudents.length===0?<div className="emptyState">Нет студентов по выбранным фильтрам.</div>:sortedStudents.map(s=><div className="gradesMatrixRow" role="row" key={s.user_id}>
     <div className="gradesStudentCell">{onOpenProfile?<button type="button" className="gradesProfileLink" onClick={()=>onOpenProfile(s.user_id)} aria-label={s.full_name} title={s.full_name}><span className="gradesNameFull">{s.full_name}</span><span className="gradesNameShort" aria-hidden="true">{s.full_name.trim().split(/\s+/)[0]||s.full_name}</span></button>:<b className="gradesStudentName" title={s.full_name}><span className="gradesNameFull">{s.full_name}</span><span className="gradesNameShort" aria-hidden="true">{s.full_name.trim().split(/\s+/)[0]||s.full_name}</span></b>}<small>{s.team||'Без партии'} · {currentStageRoleTitle(g,s.user_id)||'Роль не назначена'}</small></div>
     <span className="gradeTotal">{gradeByStudent.get(s.user_id)?.graded?formatGradeScore(gradeByStudent.get(s.user_id)?.sum):'—'}</span>
     <span className="gradeTotal">{formatGradeScore(gradeByStudent.get(s.user_id)?.average)}</span>
     {STAGES.map(n=>{const a=assessmentLookup.get(s.user_id+':'+n),v=shownScore(a);return <button key={n} className={a?.status||'empty'} onClick={()=>void open(s.user_id,n)} aria-label={s.full_name+', этап '+n+', '+(v===null?'нет оценки':formatGradeScore(v))}><b>{formatGradeScore(v)}</b><small>{a?.status==='final'?'итог':a?.public_rationale?.startsWith('ВСН 2.0.')?'проверка':a?'авто':''}</small></button>})}
    </div>)}
   </div>
  </section>

  {!!me&&me.kind==='student'&&authId===me.user_id&&eligibleDebriefStages.length>0&&<section className="surface gradesDebrief gradesDebriefRefined">
    <header className="gradesDebriefHeading">
     <div><small>КРИТЕРИЙ 3 · ИТОГОВЫЙ РАЗБОР</small><h2>Анализ этапа</h2><p>Напишите итоговый разбор для содержательной оценки. Более подробную дискуссию можно вести в чате «Вне игры».</p></div>
     <span className="gradesDebriefCriterion">Критерий ВСН · 1 балл</span>
    </header>
    <div className="gradesDebriefFields">
     <div className="gradesDebriefContext">
      <StyledSelect label="Этап для итогового разбора" value={String(targetDebriefStage??'')} onChange={v=>setDebriefStage(Number(v))} options={eligibleDebriefStages.map(stage=>({value:String(stage.stage_no),label:stage.stage_no+'. '+stage.title}))}/>
      <div className="gradesDebriefPrompt"><b>Кому предназначен разбор</b><p>Этот текст вы отправляете для проверки итогового анализа этапа. Укажите причины и цели действий, интересы сторон, применённые правила, результаты и политические последствия.</p><p>В чате «Вне игры» можно подробнее обсуждать закономерности, аргументы и альтернативные решения. Преподаватель может учесть содержательное обсуждение и повысить итоговую оценку.</p><small>{analysisWindowNote}</small></div>
     </div>
     <label className="gradesDebriefEditor"><span>Ваш итоговый разбор</span><textarea aria-label="Итоговый разбор этапа" rows={7} value={debrief} readOnly={!canWriteDebrief} disabled={!canWriteDebrief&&targetDebrief?.status!=='completed'} onClick={()=>{if(targetDebrief&&analysisPhase==='expired')setExpiredNoticeStage(targetDebrief.stage_no)}} onKeyDown={event=>{if(targetDebrief&&analysisPhase==='expired'&&(event.key==='Enter'||event.key.length===1)){event.preventDefault();setExpiredNoticeStage(targetDebrief.stage_no)}}} onChange={e=>setDebrief(e.target.value)} placeholder={!canWriteDebrief?analysisWindowNote:'Изложите содержательный анализ выбранного этапа…'}/></label>
    </div>
    <footer className="gradesDebriefFooter"><div aria-live="polite"><strong>{canWriteDebrief?debrief.trim().length+' знаков':analysisWindowNote}</strong><span>Минимум 40 знаков для отправки</span></div><button type="button" className="primary" disabled={!canWriteDebrief||busy||debrief.trim().length<40} onClick={()=>void submitDebrief()}>{busy?'Сохранение…':'Сдать / обновить разбор'}</button></footer>
   </section>}

  {selected&&selectedScope.current===loadScope&&<AssessmentModal g={g} assessment={assessment} selected={selected} student={selectedStudent} evidence={evidence} runs={runs} loading={loadingEvidence} teacher={teacher} selectedDebrief={selectedDebrief} editScore={editScore} setEditScore={setEditScore} note={note} setNote={setNote} busy={busy} close={()=>{evidenceRequest.current++;setSelected(null)}} ensureDraft={ensureDraft} recalc={recalc} finalize={finalize} reopen={reopen} onVsn2Approved={load}/>}
 </div>;
}

function AssessmentModal(p:any){
 const {g,assessment:a,selected,student,evidence,runs,loading,teacher,selectedDebrief,editScore,setEditScore,note,setNote,busy,close,ensureDraft,recalc,finalize,reopen}=p;
 const dialogRef=useDialog(true,close);
 const v=shownScore(a);
 const canSeeEvidence=teacher||(selected.userId===g.me?.user_id&&a?.id?.startsWith('public-')===false);
 return <div className="gradeModalBack" onMouseDown={e=>{if(e.target===e.currentTarget)close()}}><article ref={dialogRef} tabIndex={-1} className="gradeModal gradeModalRefined" role="dialog" aria-modal="true" aria-labelledby="assessment-title">
  <header className="gradeModalHeading"><div><small>Этап {selected.stageNo} · Результат участника</small><h2 id="assessment-title">{student?.full_name||g.me?.full_name}</h2><p>{g.stages.find((s:any)=>s.stage_no===selected.stageNo)?.title}</p></div><IconAction onClick={close} label="Закрыть оценку"/></header>
  {!a?<div className="emptyState gradeEmpty">Черновик ещё не создан.{teacher&&<><br/><button className="primary" disabled={busy} onClick={()=>void ensureDraft()}>Рассчитать сейчас</button></>}</div>:<>
   <div className={'gradeScoreHero '+a.status}><strong>{formatGradeScore(v)}</strong><div><span className="gradeScoreCaption">Оценка за этап · из 3 баллов</span><b>{v===null?'Ожидает проверки':level(v)}</b><span>{a.status==='final'?'Итоговая оценка преподавателя':a.public_rationale?.startsWith('ВСН 2.0.')?'ВСН 2.0 · ожидает проверки':'Автоматический черновик'}</span></div></div>
{!a.public_rationale?.startsWith('ВСН 2.0.')&&<BlitzKnowledgeScore gameId={g.game?.id||''} userId={selected.userId} stageNo={selected.stageNo}/>}
{canSeeEvidence&&<>
   {!a.public_rationale?.startsWith('ВСН 2.0.')&&<div className="gradeCriteria"><span className={a.criterion_law?'ok':'miss'}><b>{a.criterion_law?'✓':'○'}</b> Право и правила</span><span className={a.criterion_strategy?'ok':'miss'}><b>{a.criterion_strategy?'✓':'○'}</b> Стратегия и интересы</span><span className={a.criterion_debrief?'ok':'miss'}><b>{a.criterion_debrief?'✓':'○'}</b> Анализ этапа</span></div>}
   {teacher&&a.public_rationale?.startsWith('ВСН 2.0.')&&a.status==='final'&&<section className="gradeApproval"><div><button onClick={()=>void reopen()} disabled={busy}>Переоткрыть оценку ВСН 2.0</button></div></section>}
   {teacher&&!a.public_rationale?.startsWith('ВСН 2.0.')&&<section className="gradeApproval"><label className="gradeScoreInput">Итоговый балл<input type="text" inputMode="decimal" autoComplete="off" maxLength={4} value={editScore} onChange={e=>setEditScore(e.target.value)} aria-describedby="grade-score-hint" aria-invalid={editScore!==''&&parseTeacherGradeInput(editScore)===null} placeholder="Например, 1,40"/><small id="grade-score-hint">От 0 до 3, до двух знаков после запятой. Допустимы 0,5 и 1,4.</small></label><label>Комментарий<textarea rows={3} value={note} onChange={e=>setNote(e.target.value)} placeholder="Почему вы подтверждаете или меняете автооценку"/></label><div>{a.status==='final'?<button onClick={()=>void reopen()} disabled={busy}>Переоткрыть оценку</button>:<><button onClick={()=>void recalc()} disabled={busy}>Пересчитать сейчас</button><button className="primary" onClick={()=>void finalize()} disabled={busy||parseTeacherGradeInput(editScore)===null}>Утвердить как итоговую</button></>}</div></section>}
   {a.public_rationale?.startsWith('ВСН 2.0.')?<section className="gradeRationale gradeRationaleExplained"><header className="gradeRationaleHeading"><small>ВСН 2.0</small><h3>{a.status==='final'?'Утверждённый расчёт':'Расчёт ожидает проверки'}</h3></header><p>{a.public_rationale}</p></section>:<section className="gradeRationale gradeRationaleExplained">
    <header className="gradeRationaleHeading"><small>ПОЯСНЕНИЕ ОЦЕНКИ</small><h3>За что начисляются баллы</h3>
     <p className="gradeRationaleIntro">За этап учитываются три направления: соблюдение законов, участие в принятии решений и анализ результатов. Правовые знания могут давать дробные баллы. Окончательную оценку утверждает преподаватель.</p>
    </header>
    <AssessmentExplanation assessment={a} paragraphs={assessmentRationaleParagraphs(a.public_rationale)}/>
    <footer><span>Пересчёт: {when(a.last_auto_at)}</span><span>{assessmentRunLabel(a.last_run_type)}</span><span>Версия {a.revision_count}</span></footer>
   </section>}
   {a.teacher_note&&<section className="gradeTeacherNote"><small>КОММЕНТАРИЙ ПРЕПОДАВАТЕЛЯ</small><p>{a.teacher_note}</p></section>}
</>}

  </>}
  {a&&runs?.length>0&&<details className="gradeRunHistory"><summary>История автоматических пересчётов <span>{runs.length}</span></summary><div>{runs.map((r:Run)=><article key={r.id}><time className="gradeRunTime">{when(r.created_at)}</time><b className="gradeRunScore">{formatGradeScore(r.auto_score)}/3 · {level(r.auto_score)}</b><span className="gradeRunTrigger">{assessmentRunLabel(r.run_type)}</span><em className="gradeRunCriteria">{r.criterion_law?'Право ✓':'Право ○'} · {r.criterion_strategy?'Стратегия ✓':'Стратегия ○'} · {r.criterion_debrief?'Анализ ✓':'Анализ ○'}</em></article>)}</div></details>}
  {teacher&&<section className="gradeEvidence" aria-label="Анализ этапа студента">
   <div className="gradeEvidenceHead"><div><small>ЛИЧНЫЙ АНАЛИЗ</small><h3>Анализ этапа студента</h3></div></div>
   {loading?<p>Загрузка анализа…</p>:selectedDebrief?<p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{selectedDebrief}</p>:<p>Анализ этапа ещё не отправлен.</p>}
  </section>}
  {teacher&&a?.status==='draft'&&<Vsn2ReviewPanel key={a.id} assessmentId={a.id} onApproved={p.onVsn2Approved}/>}
  {canSeeEvidence&&<section className="gradeEvidence"><div className="gradeEvidenceHead"><div><small>ДОКАЗАТЕЛЬСТВА</small><h3>Все зафиксированные действия на этапе</h3></div></div>{loading?<div className="emptyState">Собираю данные…</div>:evidence?<Evidence evidence={evidence}/>:<div className="emptyState">Доказательства ещё не загружены.</div>}</section>}
  {!canSeeEvidence&&<div className="gradePrivacy">Подробные тексты и действия доступны только самому студенту и преподавателю.</div>}
 </article></div>;
}

type AssessmentCriterionKey='law'|'strategy'|'debrief';
const CRITERION_EXPLANATIONS:{
 key:AssessmentCriterionKey;title:string;meaning:string;next:string
}[]=[
 {key:'law',title:'Законность решений и соблюдение процедур',
  meaning:'Учитываются правовые документы, действия в пределах полномочий, голосования по НПА и применение правовых норм. Кейсы и блиц-вопросы входят в правовую часть оценки.',
  next:'Чтобы улучшить результат, выполняйте правомерные действия и правильно решайте назначенные кейсы и блиц-вопросы.'},
 {key:'strategy',title:'Политическая стратегия и участие',
  meaning:'Учитываются предложения, публикации, голосования, обоснованные решения, партийные инициативы и участие в политическом процессе.',
  next:'Чтобы улучшить результат, предлагайте решения, учитывайте интересы участников и используйте доступные полномочия.'},
 {key:'debrief',title:'Обоснованный анализ результатов этапа',
  meaning:'Оценивается объяснение причин и последствий решений, интересов сторон и применённых правил. Также учитывается содержательное обсуждение.',
  next:'Подготовьте анализ этапа: объясните причины, последствия, интересы и правовые основания. Для автоматического подтверждения разбор должен содержать не менее 80 знаков и раскрывать хотя бы три из этих четырёх тем; другой путь — два аналитических высказывания в обсуждении.'}
];

function AssessmentExplanation({assessment:a,paragraphs}:{assessment:Assessment;paragraphs:string[]}){
 // Keep the original rationale as the only source of factual counters.
 const raw=paragraphs.join(' ');
 const groups=assessmentRationaleSections(raw);
 const fulfilled:Record<AssessmentCriterionKey,boolean>={
  law:a.criterion_law,strategy:a.criterion_strategy,debrief:a.criterion_debrief
 };
 const otherRows=[
  {key:'automatic' as const,title:'Предварительный расчёт',
   description:'Система рассчитала результат по зафиксированным действиям. Это не дополнительный критерий и не утверждённая преподавателем оценка.'},
  {key:'events' as const,title:'Решения в событиях',
   description:'Отдельно учитываются правомерные решения в рамках полномочий и зафиксированные нарушения.'},
  {key:'blitz' as const,title:'Правовые знания и блиц',
   description:'Входят в первый критерий: кейсы (до 0,30), правомерные действия (до 0,30), правильные ответы блица (до 0,30) и полнота ответов (до 0,10).'},
  {key:'legal' as const,title:'Правовая часть',
   description:'Это уточнение к первому критерию, а не четвёртая оценка. Подробная сумма за знания и правоприменение показана выше.'}
 ];
 return <div className="gradeExplanation">
  <div className="gradeExplanationCriteria">
   {CRITERION_EXPLANATIONS.map((item,i)=>{
    const detail=groups[item.key];
    return <article key={item.key} className={'gradeExplanationCriterion '+(fulfilled[item.key]?'isMet':'isPending')}>
     <div className="gradeExplanationTop"><span className="gradeExplanationNumber">{i+1}</span>
      <div className="gradeExplanationName"><h4>{item.title}</h4><span className="gradeExplanationStatus">{fulfilled[item.key]?'Критерий подтверждён':'Пока не подтверждён'}</span></div>
     </div>
     <p>{item.meaning}</p>
     {!fulfilled[item.key]&&<p className="gradeExplanationNext">{item.next}</p>}
     {!!detail.length&&<details className="gradeExplanationDetails"><summary>Что зафиксировано системой</summary>
      {detail.map((part,j)=><p key={j}>{assessmentRationaleDetail(part)}</p>)}
     </details>}
    </article>
   })}
  </div>
  <div className="gradeExplanationExtras">
   <h4>Дополнительные сведения о расчёте</h4>
   <p>Они помогают понять результат, но не добавляют новых критериев к трём перечисленным.</p>
   {otherRows.filter(item=>groups[item.key].length>0).map(item=>
    <div key={item.key} className="gradeExplanationExtra">
     <h5>{item.title}</h5><p>{item.description}</p>
     <details><summary>Показать показатели системы</summary>
      {groups[item.key].map((part,j)=><p className="gradeExplanationRaw" key={j}>{assessmentRationaleDetail(part)}</p>)}
     </details>
    </div>
   )}
   {groups.other.length>0&&<details className="gradeExplanationExtra">
    <summary>Другие сведения, сохранённые системой</summary>
    {groups.other.map((part,j)=><p className="gradeExplanationRaw" key={j}>{assessmentDisplaySentence(part)}</p>)}
   </details>}
  </div>
 </div>;
}

function Evidence({evidence}:{evidence:Evidence}){
 const defs:[string,string,string][]=[['Чат и медиа','chat','text'],['Политический процесс','political_posts','body'],['Голосования','ballots','choice'],['НПА','formal_documents','body_text'],['Действия с НПА','formal_actions','note'],['Игровые документы','game_documents','body'],['Партийные документы','party_documents','note'],['Партийные действия','party_actions','status'],['Итоговый разбор','debrief','body'],['Активность','activity','label']];
 return <div className="gradeEvidenceGroups">{defs.map(([title,key,textKey])=>{const arr=(evidence[key]||[]) as any[];if(!arr.length)return null;return <details key={key} open={key==='debrief'||key==='formal_documents'}><summary>{title}<span>{arr.length}</span></summary><div>{arr.map((x,i)=><article key={x.id||i}><small>{when(x.created_at||x.submitted_at||x.updated_at)}</small><b>{x.title||x.channel||gameValueLabel(x.action||x.action_type||x.event_type,title)}</b><p>{(['choice','status'].includes(textKey)?gameValueLabel(x[textKey]):String(x[textKey]||x.text||x.label||x.file_name||gameValueLabel(x.kind,''))).slice(0,3000)}</p>{x.weight!=null&&<em>Вес голоса: {x.weight}</em>}</article>)}</div></details>})}</div>;
}
