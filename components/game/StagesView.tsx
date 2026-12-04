'use client';
import {ArrowRight,ArrowUpRight,BookOpenText,Building2,CalendarClock,ChartNoAxesCombined,CheckCircle2,ChevronRight,CircleDot,ClipboardCheck,ClipboardList,Landmark,Layers3,LockKeyhole,Map,MapPin,Network,Search,Scale,ShieldAlert,SlidersHorizontal,Target,RotateCcw,TriangleAlert,UserRoundX,UsersRound,Vote,Wallet,X} from 'lucide-react';
import {useEffect,useState,type CSSProperties} from 'react';
import {useDialog} from '../ui/useDialog';
import {IconAction} from '../ui/IconAction';
import {isStageWorkOpen,stageWorkLabel} from './stageWorkStatus';
import {supabase} from '@/lib/supabase';
import {GAME_DATA_REFRESH_EVENT} from './useGameTableSync';
import type {ReturnTypeRepublic} from './viewTypes';
import type {Stage} from './types';
import {formatDeadline} from './constants';
import {STAGE_DETAILS} from './stageDetails';
import {GAME_PHASES,gamePhaseForStage} from './stageSystem';
import StageWorkspace from './StageWorkspace';
import {useSavedGameState} from './useSavedGameState';

// A consistent icon language for the sixteen institutions and decisions.
const STAGE_ICONS=[UsersRound,SlidersHorizontal,Map,Landmark,UserRoundX,ClipboardCheck,Vote,Building2,Network,Target,ClipboardList,Scale,Wallet,MapPin,ShieldAlert,ChartNoAxesCombined] as const;
type StageFilter='all'|'open'|'voting'|'completed'|'locked';

export default function StagesView({g,onOpenVotes,onOpenDocument,onCreateDocument,onNavigate,onSelectStage,focusStageNo,readOnly=false}:{g:ReturnTypeRepublic;onOpenVotes:(voteId?:string)=>void;onOpenDocument?:(id:string)=>void;onCreateDocument?:(key:string,stageNo:number)=>void;onNavigate?:(view:import('./types').View)=>void;focusStageNo?:number;onSelectStage?:(stageNo:number)=>void;readOnly?:boolean}){
 const {stages,votes,teacher,nextStage}=g;
 const [openMaterialsForStage,setOpenMaterialsForStage]=useState(0);
 const [documentHolds,setDocumentHolds]=useState<{source_stage:number;blocked_stage:number;missing_documents:{title:string}[];penalty_points:number}[]>([]);
 const [holdError,setHoldError]=useState('');
 const [focusProgramId,setFocusProgramId]=useState('');
 const [selectedStageNo,setSelectedStageNo,stageSelectionHydrated]=useSavedGameState(g.game?.id,g.me?.user_id,'stage-selected',0,value=>Number.isInteger(value)&&Number(value)>=0&&Number(value)<=16);
 const selected=stages.find(s=>s.stage_no===selectedStageNo)||null;
 function setSelected(stage:Stage|null,scroll=true){
  setSelectedStageNo(stage?.stage_no||0);
  if(scroll)onSelectStage?.(stage?.stage_no||0);
  setOpenMaterialsForStage(0);
  if(scroll&&typeof window!=='undefined')requestAnimationFrame(()=>{
   document.querySelector?.<HTMLElement>('.simContentFlow')?.scrollTo?.({top:0});
   window.scrollTo?.({top:0});
  });
 }
 const [resetTarget,setResetTarget]=useState<number|'all'|null>(null);
 const [resetConfirmation,setResetConfirmation]=useState('');
 const [resetBusy,setResetBusy]=useState(false);
 const [resetNotice,setResetNotice]=useState('');
 const resetDialogRef=useDialog(resetTarget!==null,()=>{if(!resetBusy){setResetTarget(null);setResetConfirmation('')}});

 const [stageFilter,setStageFilter]=useState<StageFilter>('all');
 const [phaseFilter,setPhaseFilter]=useState<string|null>(null);
 const [stageSearch,setStageSearch]=useState('');
 useEffect(()=>{if(stageSelectionHydrated&&focusStageNo!==undefined&&focusStageNo!==selectedStageNo){setSelectedStageNo(focusStageNo);setOpenMaterialsForStage(0)}},[focusStageNo,stageSelectionHydrated]);
 const detail=selected?STAGE_DETAILS[selected.stage_no]:null;
 const stageStatuses=stages.map(s=>s.stage_no+':'+s.status).join('|');
 const documentStates=g.formalDocuments.map(d=>d.id+':'+d.status_code).sort().join('|');
 useEffect(()=>{
  if(!g.game||teacher||readOnly||g.me?.kind!=='student'||selectedStageNo===16){setDocumentHolds([]);setHoldError('');return}
  const gameId=g.game.id;let live=true;
  const refresh=async()=>{
   const result=await supabase.rpc('get_my_stage_document_holds',{p_game_id:gameId});
   if(!live)return;
   if(result.error){setHoldError('Не удалось проверить задолженности по итоговым документам.');return}
   setHoldError('');
   setDocumentHolds(Array.isArray(result.data)?result.data:[]);
  };
  void refresh();
  let pending:ReturnType<typeof setTimeout>|undefined;
  const onRefresh=(event:Event)=>{
   const detail=(event as CustomEvent<{gameId?:string;table?:string}>).detail;
   if(detail?.gameId!==gameId||
      (detail.table&&!['game_stages','formal_documents','game_votes'].includes(detail.table))||
      pending!==undefined)return;
   pending=setTimeout(()=>{pending=undefined;if(live)void refresh()},900);
  };
  window.addEventListener(GAME_DATA_REFRESH_EVENT,onRefresh);
  return()=>{live=false;clearTimeout(pending);window.removeEventListener(GAME_DATA_REFRESH_EVENT,onRefresh)}
 },[g.game?.id,g.me?.user_id,g.me?.kind,teacher,readOnly,stageStatuses,documentStates,selectedStageNo===16]);
 const selectedHold=selected&&selected.stage_no!==16&&!teacher?documentHolds.find(h=>h.blocked_stage<=selected.stage_no):null;
 const current=stages.find(s=>isStageWorkOpen(g.game,s))||stages.find(s=>s.status!=='completed')||stages.at(-1);

 const completedCount=stages.filter(s=>s.status==='completed').length;
 const openCount=stages.filter(s=>isStageWorkOpen(g.game,s)).length;
 const votingStageNos=new Set(votes.filter(v=>v.status==='open').map(v=>v.stage_no));
 const votingCount=stages.filter(s=>votingStageNos.has(s.stage_no)).length;
 const completionPercent=stages.length?Math.round(completedCount/stages.length*100):0;
 const resetStage=resetTarget==='all'?null:resetTarget;
 const resetStageRecord=typeof resetTarget==='number'?stages.find(s=>s.stage_no===resetTarget):null;
 const resetIsAll=resetTarget==='all';
 const canConfirmReset=resetTarget!==null&&!resetBusy&&resetConfirmation.trim()==='СБРОСИТЬ';
 function requestReset(target:number|'all'){
  if(!teacher||readOnly)return;
  setResetNotice('');
  setResetConfirmation('');
  setResetTarget(target);
 }
 async function confirmReset(){
  if(!canConfirmReset||!teacher||readOnly)return;
  setResetBusy(true);
  try{
   const ok=await g.resetStageProgress(resetStage);
   if(ok){
    setResetNotice(resetIsAll?'Статусы и сроки всех этапов сброшены. Игровой таймер остановлен.':('Этап '+resetStage+': связанные результаты аннулированы.'));
    setResetTarget(null);
    setResetConfirmation('');
    if(resetIsAll){setStageFilter('all');setPhaseFilter(null);setStageSearch('')}
    if(selected&&resetStage!==null&&selected.stage_no===resetStage)setSelected(null);
   }
  }finally{setResetBusy(false)}
 }

 const stageFilters:{id:StageFilter;label:string;count:number}[]=[
  {id:'all',label:'Все этапы',count:stages.length},
  {id:'open',label:'Текущие',count:openCount},
  {id:'voting',label:'Голосования',count:votingCount},
  {id:'completed',label:'Завершённые',count:completedCount},
  {id:'locked',label:'Закрытые',count:stages.filter(s=>s.status==='locked').length}
 ];
 const selectedPhase=phaseFilter?GAME_PHASES.find(p=>p.id===phaseFilter):null;
 const normalizedSearch=stageSearch.trim().toLocaleLowerCase('ru-RU');
 const visibleStages=stages.filter(s=>
  (!selectedPhase||(s.stage_no>=selectedPhase.range[0]&&s.stage_no<=selectedPhase.range[1]))&&
  (stageFilter==='all'||(stageFilter==='voting'?votingStageNos.has(s.stage_no):s.status===stageFilter))&&
  (!normalizedSearch||[String(s.stage_no),String(s.stage_no).padStart(2,'0'),s.title,s.summary,s.mode].some(part=>part.toLocaleLowerCase('ru-RU').includes(normalizedSearch)))
 );
 if(selected&&detail){
  return <>
   {selectedHold&&<section className="stageDocumentDebtBanner" role="alert">
    <strong>Этап {selected.stage_no} временно недоступен</strong>
    <p>После завершения этапа {selectedHold.source_stage} остались обязательные итоговые документы. Пока они не оформлены, работа на следующих этапах заблокирована, даже если они открыты для других участников.</p>
    <p>Необходимо оформить: {selectedHold.missing_documents.map(d=>d.title).join('; ')}. {selectedHold.penalty_points>0?'Предварительная оценка снижена на 1 балл до устранения задолженности.':'Оценочный срок закончился, и новые баллы за действия на этом этапе не начисляются.'}</p>
    <button type="button" className="primary" onClick={()=>{setSelected(stages.find(x=>x.stage_no===selectedHold.source_stage)||null);setOpenMaterialsForStage(selectedHold.source_stage)}}>Перейти к документам этапа {selectedHold.source_stage}</button>
   </section>}
   {holdError&&!teacher&&selected.stage_no!==16&&<p className="stageOperationsNotice" role="alert">{holdError}</p>}
   <StageWorkspace
   g={g}
   stage={selected}
   initialTab={openMaterialsForStage===selected.stage_no?'materials':'work'}
   readOnly={readOnly||(!teacher&&selected.status!=='completed'&&(!isStageWorkOpen(g.game,selected)||Boolean(selectedHold)))}
   onBack={()=>setSelected(null)}
   onOpenStage={stageNo=>setSelected(stages.find(item=>item.stage_no===stageNo)||null)}
   focusProgramId={focusProgramId}
   onEditStateProgram={id=>{setFocusProgramId(id);setSelected(stages.find(item=>item.stage_no===10)||null)}}
   onOpenVotes={onOpenVotes}
   onOpenDocument={onOpenDocument}
   onCreateDocument={onCreateDocument}
   onNavigate={onNavigate}
  />
  </>;
 }
 return <div className="stagesPage stagesAtlas">
  <section className="stageAtlasHero" aria-labelledby="stage-atlas-title">
   <div className="stageAtlasHeading">
    <span className="stageAtlasOverline"><Layers3 size={16} strokeWidth={2} aria-hidden="true"/> КАРТА ИГРЫ · {stages.length} ЭТАПОВ</span>
    <h1 id="stage-atlas-title">Этапы и задачи</h1>
    <p>Путь от создания партий до управления государством. Выберите этап, чтобы изучить его правила и выполнить задачи.</p>
   </div>
   <div className="stageAtlasHeroAside">
    <div className="stageAtlasProgressBox">
     <div className="stageAtlasProgressTop"><span>Прогресс республики</span><strong>{completedCount} <span>/ {stages.length}</span></strong></div>
     <div className="stageAtlasProgressTrack" role="progressbar" aria-label="Пройдено этапов" aria-valuemin={0} aria-valuemax={stages.length} aria-valuenow={completedCount}>
      <span style={{width:completionPercent+'%'}}/>
     </div>
     <div className="stageAtlasProgressBottom"><span>{completionPercent}% выполнено</span><span>{openCount?openCount+' сейчас активно':'Активных этапов нет'}</span></div>
    </div>
    {teacher&&!readOnly&&<div className="stageAtlasTeacherActions">
     <button type="button" className="stageAtlasResetAll" onClick={()=>requestReset('all')} disabled={resetBusy}><RotateCcw size={16} strokeWidth={2} aria-hidden="true"/> Сбросить все этапы</button>
     <button type="button" className="primary stageAtlasNext" onClick={nextStage} disabled={completedCount===stages.length}>Открыть следующий этап <ArrowRight size={17} aria-hidden="true"/></button>
    </div>}
   </div>
  </section>

  {resetNotice&&<div className="stageAtlasResetNotice" role="status"><CheckCircle2 size={17} aria-hidden="true"/>{resetNotice}<IconAction onClick={()=>setResetNotice('')} label="Скрыть сообщение"/></div>}
  <section className="stageAtlasPhases" aria-label="Фазы государственного строительства">
   <div className="stageAtlasSectionHead">
    <div><span className="stageAtlasEyebrow">МАРШРУТ</span><h2>Шесть фаз игры</h2></div>
    {phaseFilter&&<button type="button" className="stageAtlasClear" onClick={()=>setPhaseFilter(null)}>Показать все фазы <X size={15} aria-hidden="true"/></button>}
   </div>
   <div className="stageAtlasPhaseList">
    {GAME_PHASES.map(p=>{
     const done=stages.filter(s=>s.stage_no>=p.range[0]&&s.stage_no<=p.range[1]&&s.status==='completed').length;
     const total=p.range[1]-p.range[0]+1;
     const isCurrent=!!current&&current.stage_no>=p.range[0]&&current.stage_no<=p.range[1];
     const isSelected=phaseFilter===p.id;
     return <button type="button" key={p.id} className={'stageAtlasPhase'+(isCurrent?' isCurrent':'')+(isSelected?' isSelected':'')} aria-pressed={isSelected} title={p.title} onClick={()=>setPhaseFilter(isSelected?null:p.id)} style={{'--phase-accent':p.accent} as CSSProperties}>
      <span className="stageAtlasPhaseRange">{String(p.range[0]).padStart(2,'0')}{p.range[1]!==p.range[0]?' — '+String(p.range[1]).padStart(2,'0'):''}</span>
      <span className="stageAtlasPhaseTitle">{p.short}</span>
      <span className="stageAtlasPhaseBottom"><span>{done}/{total} пройдено</span>{done===total?<CheckCircle2 size={15} aria-hidden="true"/>:isCurrent?<CircleDot size={15} aria-hidden="true"/>:<ChevronRight size={15} aria-hidden="true"/>}</span>
      <span className="stageAtlasPhaseMeter" aria-hidden="true"><span style={{width:Math.round(done/total*100)+'%'}}/></span>
     </button>;
    })}
   </div>
  </section>

  <section className="stageAtlasDirectory" aria-label="Каталог этапов">
   <div className="stageAtlasDirectoryHead">
    <div><span className="stageAtlasEyebrow">РАБОЧАЯ КАРТА</span><h2>{selectedPhase?selectedPhase.title:'Все этапы'}</h2></div>
    <span className="stageAtlasVisibleCount">{visibleStages.length} из {stages.length}</span>
   </div>
   <div className="stageAtlasToolbar">
    <div className="stageAtlasFilters" role="group" aria-label="Фильтр этапов">
     {stageFilters.map(filter=><button type="button" key={filter.id} className={'stageAtlasFilter'+(stageFilter===filter.id?' isActive':'')} aria-pressed={stageFilter===filter.id} onClick={()=>setStageFilter(filter.id)}>
      {filter.label}<span>{filter.count}</span>
     </button>)}
    </div>
    <label className="stageAtlasSearch">
     <Search size={18} strokeWidth={2} aria-hidden="true"/>
     <input type="search" placeholder="Поиск по этапам" aria-label="Поиск по этапам" value={stageSearch} onChange={e=>setStageSearch(e.target.value)}/>
    </label>
   </div>
   {visibleStages.length>0?<div className="stageAtlasGrid">
    {visibleStages.map(s=>{
     const StageIcon=STAGE_ICONS[s.stage_no-1]||BookOpenText;
     const effectiveStatus=s.status==='completed'?'completed':isStageWorkOpen(g.game,s)?'open':'locked';
     const documentExtension=s.status==='open'&&Boolean(s.score_closed_at);
     const StatusIcon=effectiveStatus==='completed'?CheckCircle2:effectiveStatus==='open'?CircleDot:LockKeyhole;
     const hasOpenVote=votingStageNos.has(s.stage_no);
     const openDetails=()=>setSelected(s);
     return <article className={'stageAtlasCard is-'+effectiveStatus} key={s.id}>
      <div className="stageAtlasCardMain">
       <div className="stageAtlasCardGlyph" aria-hidden="true"><StageIcon size={22} strokeWidth={1.8}/><span>{String(s.stage_no).padStart(2,'0')}</span></div>
       <div className="stageAtlasCardContent">
        <div className="stageAtlasCardTopline">
         <span className="stageAtlasCardMode">{s.mode}</span>
         <span className={'stageAtlasCardStatus is-'+effectiveStatus}><StatusIcon size={15} strokeWidth={2.1} aria-hidden="true"/>{isStageWorkOpen(g.game,s)?'Текущий этап':stageWorkLabel(g.game,s)}</span>
        </div>
        <h3>{s.title}</h3>
        <p>{s.summary}</p>
       </div>
      </div>
      <div className="stageAtlasCardFooter">
       <div className="stageAtlasCardDeadline">{documentExtension?<><CalendarClock size={15} aria-hidden="true"/>Баллы закрыты · оформление документов</>:s.deadline?<><CalendarClock size={15} aria-hidden="true"/>До {formatDeadline(s.deadline)}</>:hasOpenVote?<span className="stageAtlasVoteIndicator"><span/>Требует внимания</span>:<span className="stageAtlasCardStageName">Этап {String(s.stage_no).padStart(2,'0')}</span>}</div>
       <div className="stageAtlasCardActions">
        {documentExtension&&<button type="button" className="stageAtlasVoteAction" onClick={()=>{setSelected(s);setOpenMaterialsForStage(s.stage_no)}} aria-label={'Оформить итоговые документы этапа '+s.stage_no}><ClipboardList size={16} aria-hidden="true"/>Оформить документы</button>}
        {hasOpenVote&&<button type="button" className="stageAtlasVoteAction" onClick={()=>onOpenVotes()} aria-label={'Открыть голосования этапа '+s.stage_no}><Vote size={16} aria-hidden="true"/>Голосование</button>}
        <button type="button" className="stageAtlasDetailAction" onClick={openDetails} aria-label={'Подробнее об этапе '+s.stage_no+': '+s.title}>Подробнее <ArrowUpRight size={16} strokeWidth={2} aria-hidden="true"/></button>
        {teacher&&!readOnly&&<button type="button" className="stageAtlasTeacherAction" aria-label={s.status==='open'?'Завершить этап '+s.stage_no:'Открыть этап '+s.stage_no} onClick={()=>void g.manageStage(s.stage_no,s.status==='open'?'close':'open',30)}><span className="stageAtlasActionFull" aria-hidden="true">{s.status==='open'?'Завершить этап':'Открыть этап'}</span><span className="stageAtlasActionShort" aria-hidden="true">{s.status==='open'?'Завершить':'Открыть'}</span></button>}
        {teacher&&!readOnly&&s.status==='open'&&<button type="button" className="stageAtlasTeacherAction" aria-label={'Продлить этап '+s.stage_no+' на 30 минут'} onClick={()=>void g.manageStage(s.stage_no,'extend',30)}><span className="stageAtlasActionFull" aria-hidden="true">Продлить на 30 мин</span><span className="stageAtlasActionShort" aria-hidden="true">+30 мин</span></button>}
        {teacher&&!readOnly&&<button type="button" className="stageAtlasResetStage" title={'Сбросить этап '+s.stage_no} aria-label={'Сбросить этап '+s.stage_no+': '+s.title} onClick={()=>requestReset(s.stage_no)} disabled={resetBusy}><RotateCcw size={17} strokeWidth={1.9} aria-hidden="true"/></button>}
       </div>
      </div>
     </article>;
    })}
   </div>:<div className="stageAtlasEmpty" role="status">
    <Search size={24} aria-hidden="true"/>
    <strong>Этапы не найдены</strong>
    <p>Измените поисковый запрос или сбросьте фильтры.</p>
    <button type="button" onClick={()=>{setStageSearch('');setStageFilter('all');setPhaseFilter(null)}}>Сбросить фильтры</button>
   </div>}
  </section>


  {resetTarget!==null&&teacher&&!readOnly&&<div className="stageResetBackdrop" onMouseDown={e=>{if(e.target===e.currentTarget&&!resetBusy)setResetTarget(null)}}>
   <section className="stageResetDialog" ref={resetDialogRef} role="alertdialog" aria-modal="true" aria-labelledby="stage-reset-title" aria-describedby="stage-reset-description" tabIndex={-1}>
    <div className="stageResetDialogIcon"><TriangleAlert size={25} strokeWidth={1.9} aria-hidden="true"/></div>
    <h2 id="stage-reset-title">{resetIsAll?'Сбросить все этапы?':'Сбросить этап '+resetTarget+'?'}</h2>
    <p id="stage-reset-description">{resetIsAll
     ?'Все 16 этапов вернутся в закрытое состояние. Текущий этап будет сброшен, а игровой таймер остановится.'
     :'Сбросить этап «'+(resetStageRecord?.title||'')+'» вместе с его голосованиями, документами, оценками и связанными результатами? Действие необратимо.'}</p>
    <div className="stageResetKeep"><BookOpenText size={17} aria-hidden="true"/><span>{resetIsAll?'Все этапы будут закрыты, но работы и оценки студентов сохранятся.':'Данные других этапов сохранятся. Начисленные автоматические эффекты выбранного этапа будут отменены.'}</span></div>
    <label className="stageResetConfirmLabel">Для подтверждения введите <strong>СБРОСИТЬ</strong>
     <input type="text" value={resetConfirmation} onChange={e=>setResetConfirmation(e.target.value)} autoComplete="off" spellCheck={false} placeholder="СБРОСИТЬ" disabled={resetBusy}/>
    </label>
    <div className="stageResetDialogActions">
     <button type="button" className="stageResetCancel" disabled={resetBusy} onClick={()=>{setResetTarget(null);setResetConfirmation('')}}>Отмена</button>
     <button type="button" className="stageResetConfirm" disabled={!canConfirmReset} onClick={()=>void confirmReset()}>{resetBusy?'Выполняется…':resetIsAll?'Сбросить все этапы':'Сбросить этап'}</button>
    </div>
   </section>
  </div>}
 </div>;
}
