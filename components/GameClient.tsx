'use client';
import {userError} from '@/lib/userError';
import {CHAT_PAUSED} from '@/lib/featureFreeze';
import {IconAction} from './ui/IconAction';
import {BrandIdentity,BrandName} from './ui/BrandIdentity';
import ChatToggleButton from './game/ChatToggleButton';
import {useEffect,useRef,useState} from 'react';
import dynamic from 'next/dynamic';
import {ArrowRight,ArrowUpRight,BookOpenText,CalendarDays,ChevronDown,ChevronLeft,ChevronRight,Eye,FileText,GraduationCap,GripVertical,Landmark,LayoutDashboard,LogOut,Menu,MessageCircle,Radio,Settings2,Share2,ShieldCheck,UserRound,Wallet,Vote as VoteIcon} from 'lucide-react';
import {useRepublicGame} from './game/useRepublicGame';
import {firstPresenceWriteDelay} from './game/firstPresenceWriteDelay';
import {usePresenceHeartbeat} from './game/usePresenceHeartbeat';
import {stageAnalysisPhase} from './game/stageAnalysisWindow';
import {useActionErrorPlacement} from './game/useActionErrorPlacement';
import {TurnCountdownPill} from './game/TurnClock';
import type {Member,View,Vote} from './game/types';
import type {ReturnTypeRepublic} from './game/viewTypes';
import {initials} from './game/constants';
import {activeGameRoleTitles} from './game/stageRoles';
import DashboardView from './game/DashboardView';
import {useDialog} from './ui/useDialog';








import ProfileView from './game/ProfileView';
import {PROFILE_SETUP_FIELDS,PROFILE_SETUP_LABELS,validProfileSetupStatus,type ProfileSetupStatus} from './game/profileSetup';
import RepublicComic from './game/RepublicComic';
import StageComics from './game/StageComics';
import GuidedTour,{getTourSteps,type TourTarget} from './game/GuidedTour';
import {useIntroProgress} from './game/introProgress';



import {AchievementCelebration} from './game/Achievements';
import {BlitzOverlay} from './game/Blitz';
import {fetchBlitzInboxCounts,invalidateBlitzInboxCounts} from './game/blitzRequest';

import {useSectionUpdates} from './game/useSectionUpdates';
import {EVENT_PENDING_COUNT_EVENT,GAME_DATA_REFRESH_EVENT,notifyGameDataRefresh,useGameTableSync} from './game/useGameTableSync';
import {supabase} from '@/lib/supabase';
import MobileDock from './game/MobileDock';
import GameHeader,{TeacherNavigationProvider} from './game/GameHeader';
import {useSavedGameState,savedString} from './game/useSavedGameState';
import {useBrowserSectionHistory} from './game/useBrowserSectionHistory';
import type {SectionHistory} from './game/browserSectionHistory';

// Keep the main overview, session/role gate and always-mounted live overlays
// immediately available. Inactive panels must not inflate initial JavaScript
// transferred to every student, teacher and observer.
const sectionLoading=()=> <div className="emptyState" role="status">Открываем раздел…</div>;
const ChatPanel=dynamic(()=>import('./game/ChatPanel'),{loading:sectionLoading});
const MandatoryStageAnalysis=dynamic(()=>import('./game/MandatoryStageAnalysis'),{loading:()=>null});
const PoliticalWallView=dynamic(()=>import('./game/PoliticalWallView'),{loading:sectionLoading});
const CrisisRoom=dynamic(()=>import('./game/CrisisRoom'),{loading:sectionLoading});
const StagesView=dynamic(()=>import('./game/StagesView'),{loading:sectionLoading});
const PartiesView=dynamic(()=>import('./game/PartiesView'),{loading:sectionLoading});
const VotesView=dynamic(()=>import('./game/VotesView'),{loading:sectionLoading});
const DocumentsView=dynamic(()=>import('./game/DocumentsView'),{loading:sectionLoading});
const GradesView=dynamic(()=>import('./game/GradesView'),{loading:sectionLoading});
const TeacherView=dynamic(()=>import('./game/TeacherView'),{loading:sectionLoading});

const EventWorkspace=dynamic(()=>import('./game/EventWorkspace'),{loading:sectionLoading});
const BudgetView=dynamic(()=>import('./game/BudgetView'),{loading:sectionLoading});

const GENERIC_STUDENT='__generic_student_preview__';
const GENERIC_GUEST='__generic_guest_preview__';
type ScreenLocation={view:View;stageNo:number;documentId:string;voteId?:string;templateKey?:string;browserPosition?:number};
const SCREEN_VIEWS=['dashboard','stages','parties','votes','documents','grades','actions','profile','events','teacher','budget'];
function validScreen(value:unknown):value is ScreenLocation{
 if(!value||typeof value!=='object')return false;
 const e=value as ScreenLocation;
 return SCREEN_VIEWS.includes(e.view)&&Number.isInteger(e.stageNo)&&e.stageNo>=0&&e.stageNo<=16&&typeof e.documentId==='string'&&e.documentId.length<=100&&(!e.voteId||typeof e.voteId==='string'&&e.voteId.length<=100)&&(!e.templateKey||typeof e.templateKey==='string'&&e.templateKey.length<=80)&&(e.browserPosition===undefined||Number.isSafeInteger(e.browserPosition)&&e.browserPosition>=0);
}
function validScreenHistory(value:unknown){
 if(!value||typeof value!=='object')return false;
 const history=value as SectionHistory<ScreenLocation>;
 return Array.isArray(history.entries)&&history.entries.length>0&&history.entries.length<=60&&Number.isInteger(history.index)&&history.index>=0&&history.index<history.entries.length&&history.entries.every(validScreen);
}
function sameScreen(a:ScreenLocation,b:ScreenLocation){
 return a.view===b.view&&a.stageNo===b.stageNo&&a.documentId===b.documentId&&(a.voteId||'')===(b.voteId||'')&&(a.templateKey||'')===(b.templateKey||'');
}
function initialGameScreen(saved:ScreenLocation):ScreenLocation{
 const q=new URLSearchParams(window.location.search),section=q.get('section');
 if(!section||!SCREEN_VIEWS.includes(section)||section==='teacher')return saved;
 const id=q.get('document')||'',vote=q.get('vote')||'',step=Number(q.get('stage')||0);
 return {view:section as View,stageNo:Number.isInteger(step)&&step>=1&&step<=16?step:0,documentId:/^[0-9a-f-]{36}$/i.test(id)?id:'',voteId:/^[0-9a-f-]{36}$/i.test(vote)?vote:''};
}
function gameScreenUrl(screen:ScreenLocation){
 const u=new URL(window.location.href);
 u.searchParams.set('section',screen.view);
 for(const [key,value] of [['stage',screen.stageNo?String(screen.stageNo):''],['document',screen.documentId],['vote',screen.voteId||'']]){
  if(value)u.searchParams.set(key,value);else u.searchParams.delete(key);
 }
 return u.pathname+u.search+u.hash;
}
function adjacentScreen(entries:ScreenLocation[],index:number,direction:-1|1,skipTeacher:boolean){
 for(let next=index+direction;next>=0&&next<entries.length;next+=direction){
  if(!skipTeacher||entries[next].view!=='teacher')return next;
 }
 return -1;
}

function actorsForStudent(m:Member,offices:ReturnTypeRepublic['officeAssignments']){
 const titles=[m.role_title,...offices.filter(o=>o.user_id===m.user_id&&o.status==='active').map(o=>o.role_title)]
  .filter((value):value is string=>!!value).map(value=>value.toLowerCase());
 const role=titles.join(' | ');
 const x:{key:string;label:string}[]=[{key:'participant',label:m.full_name}];
 if(m.team)x.push({key:'party',label:m.team});
 if(role.includes('президент'))x.push({key:'president',label:'Президент Российской Федерации'});
 if(role.includes('правительств')||role.includes('министр'))x.push({key:'government',label:'Правительство Российской Федерации'});
 if(role.includes('депутат')||(role.includes('государственн')&&role.includes('дум')))x.push({key:'gd',label:'Государственная Дума'});
 if(role.includes('совет федерац')||role.includes('сенатор'))x.push({key:'sf',label:'Совет Федерации'});
 if(role.includes('министр'))x.push({key:'ministry',label:m.role_title||'Федеральный орган исполнительной власти'});
 if(role.includes('муницип')||role.includes('глава города'))x.push({key:'municipality',label:'Орган местного самоуправления'});
 if(role.includes('сми')||role.includes('журналист'))x.push({key:'media',label:'Средства массовой информации'});
 return x;
}

function memberMatchesInstitution(m:Member|undefined,institution:string,offices:ReturnTypeRepublic['officeAssignments']){
 if(!m||m.kind==='observer')return false;
 const role=[m.role_title,...offices.filter(o=>o.user_id===m.user_id&&o.status==='active').map(o=>o.role_title)]
  .filter(Boolean).join(' | ').toLowerCase();
 if(institution==='all'||institution==='factions')return m.kind==='student'||(m.kind==='teacher'&&!['','руководитель симуляции','преподаватель','администратор'].includes(role.trim()));
 if(institution==='gd')return role.includes('депутат')||(role.includes('государственн')&&role.includes('дум'));
 if(institution==='government')return role.includes('правительств')||role.includes('министр');
 if(institution==='sf')return role.includes('совет федерац')||role.includes('сенатор');
 if(institution==='committee')return role.includes('комитет')||role.includes('депутат');
 if(institution==='municipality')return role.includes('муницип')||role.includes('администрац')||role.includes('глава города');
 return false;
}

function buildStudentPreview(g:ReturnTypeRepublic,student:Member){
 const party=g.parties.find(p=>p.name===student.team);
 const evaluations=g.evaluations.filter(e=>e.user_id===student.user_id);
 const average=evaluations.length?evaluations.reduce((a,b)=>a+b.score,0)/evaluations.length:0;
 const visibleChannels=g.channels.filter(c=>c.kind==='public'||(c.kind==='team'&&!!student.team&&c.name==='Фракция · '+student.team));
 const visibleInvites=g.partyInvitations.filter(inv=>
  inv.invited_user_id===student.user_id||
  (!!party&&party.leader_user_id===student.user_id&&inv.party_id===party.id)
 );
 const visiblePartyDocs=party?g.partyDocuments.filter(d=>d.party_id===party.id):[];

 function canVote(v:Vote){
  if(student.kind==='observer')return false;
  if(v.electorate_snapshot?.weights){
   return Number(v.electorate_snapshot.weights[student.user_id]||0)>0
    &&(v.institution_key!=='gd'||g.gdMandateCapacity(student.user_id)>0);
  }
  if(v.voting_mode==='member')return memberMatchesInstitution(student,v.institution_key||'all',g.officeAssignments);
  if(!party)return false;
  if(v.voting_mode==='faction')return party.leader_user_id===student.user_id;
  return (g.partyMandates.find(x=>x.user_id===student.user_id&&x.party_id===party.id)?.effective_mandates||0)>0;
 }

 const blocked=async()=>{
  g.setError('Это безопасный режим просмотра студента. Действия от его имени заблокированы. Вернитесь в режим преподавателя, чтобы управлять игрой.');
  return false;
 };
 const blockedNull=async()=>{
  g.setError('Это безопасный режим просмотра студента. Действия от его имени заблокированы.');
  return null;
 };
 const blockedVoid=async()=>{
  g.setError('Это безопасный режим просмотра студента. Действия от его имени заблокированы.');
 };
 const blockedMaybe=async()=>{
  g.setError('Это безопасный режим просмотра студента. Действия от его имени заблокированы.');
  return undefined;
 };
 const blockedDelete=async()=>{
  g.setError('В режиме просмотра удаление документов запрещено.');
  return {deleted:false};
 };

 return {
  ...g,
  me:student,
  teacher:false,
  // Teacher-only controls and chat read/write state must never leak into
  // a student's visual snapshot or mutate the teacher's own chat account.
  chatOverview:[],
  chatUnreadCount:0,
  chatMentionCount:0,
  channels:visibleChannels,
  partyInvitations:visibleInvites,
  partyDocuments:visiblePartyDocs,
  myEvaluations:evaluations,
  averageVsn:average,
  availableActors:()=>student.kind==='observer'?[]:actorsForStudent(student,g.officeAssignments),
  canVote,
  logout:blockedVoid,
  setTurn:blockedVoid,
  manageStage:blocked as typeof g.manageStage,
  updatePoliticalPost:blocked as typeof g.updatePoliticalPost,
  voteForPartyChair:blocked as typeof g.voteForPartyChair,
  updatePartyStatistics:blocked as typeof g.updatePartyStatistics,
  teacherManagePartyMember:blocked as typeof g.teacherManagePartyMember,
  deleteVote:blocked as typeof g.deleteVote,
  deletePartyDocument:blockedDelete as typeof g.deletePartyDocument,
  deleteFormalDocument:blocked as typeof g.deleteFormalDocument,
  editChatMessage:blocked as typeof g.editChatMessage,
  setChatPin:blocked as typeof g.setChatPin,
  markChatRead:blockedVoid as typeof g.markChatRead,
  setChatChannelPinned:blocked as typeof g.setChatChannelPinned,
  sendRecordingPreview:blocked as typeof g.sendRecordingPreview,
  logActivity:blockedVoid as typeof g.logActivity,
  touchPresence:blockedVoid as typeof g.touchPresence,
  setTurnMinutes:blockedVoid,
  openStage:blockedVoid,
  nextStage:blockedVoid,
  resetStageProgress:blocked as typeof g.resetStageProgress,
  setStageDeadline:blockedVoid,
  judgeAction:blockedVoid,
  createPoliticalPost:blockedNull as typeof g.createPoliticalPost,
  addMediaToPoliticalPost:blocked as typeof g.addMediaToPoliticalPost,
  acceptPoliticalPost:blocked as typeof g.acceptPoliticalPost,
  rejectPoliticalPost:blocked as typeof g.rejectPoliticalPost,
  approvePostImpact:blocked as typeof g.approvePostImpact,
  createVoteFromPost:blockedNull as typeof g.createVoteFromPost,
  updateImpactRule:blocked as typeof g.updateImpactRule,
  revertImpactEntry:blocked as typeof g.revertImpactEntry,
  createParty:blocked as typeof g.createParty,
  updateParty:blockedVoid as typeof g.updateParty,
  setPartyLeader:blocked as typeof g.setPartyLeader,
  setPartyMandates:blocked as typeof g.setPartyMandates,
  inviteToParty:blocked as typeof g.inviteToParty,
  respondPartyInvitation:blocked as typeof g.respondPartyInvitation,
  cancelPartyInvitation:blocked as typeof g.cancelPartyInvitation,
  removePartyMember:blocked as typeof g.removePartyMember,
  proposePartyAgreement:blocked as typeof g.proposePartyAgreement,
  respondPartyAgreement:blocked as typeof g.respondPartyAgreement,
  submitPartyRegistration:blocked as typeof g.submitPartyRegistration,
  reviewPartyRegistration:blocked as typeof g.reviewPartyRegistration,
  applyPartyGhostLoss:blocked as typeof g.applyPartyGhostLoss,
  drawGhostVoting:blockedNull as typeof g.drawGhostVoting,
  clearPartyGhostLoss:blocked as typeof g.clearPartyGhostLoss,
  applyGhostVotingBatch:blocked as typeof g.applyGhostVotingBatch,
  deleteParty:blocked as typeof g.deleteParty,
  configureStageDeadline:blocked as typeof g.configureStageDeadline,
  updateMember:blocked as typeof g.updateMember,
  createVote:blocked as typeof g.createVote,
  castVote:blocked as typeof g.castVote,
  castVoteAllocation:blocked as typeof g.castVoteAllocation,
  setStudentMandates:blocked as typeof g.setStudentMandates,
  closeVote:blockedNull as typeof g.closeVote,
  setEvaluation:blockedVoid as typeof g.setEvaluation,
  publishEvent:blocked as typeof g.publishEvent,
  triggerCrisis:blockedVoid,
  ghostVoting:blockedMaybe as typeof g.ghostVoting,
  createDocument:blocked as typeof g.createDocument,
  updateMetric:blockedVoid as typeof g.updateMetric,
  saveProfile:blocked as typeof g.saveProfile,
  saveSignature:blocked as typeof g.saveSignature,
  savePartyIdentity:blocked as typeof g.savePartyIdentity,
  renameParty:blocked as typeof g.renameParty,
  uploadPartyDocument:blocked as typeof g.uploadPartyDocument,
  reviewPartyDocument:blocked as typeof g.reviewPartyDocument,
  createFormalDocument:blockedNull as typeof g.createFormalDocument,
  advanceFormalDocument:blocked as typeof g.advanceFormalDocument,
  updateFormalDraft:blocked as typeof g.updateFormalDraft,
  vetoFormalDocument:blocked as typeof g.vetoFormalDocument,
  resolveBudgetConciliation:blocked as typeof g.resolveBudgetConciliation,
  startBudgetRejectionBranch:blocked as typeof g.startBudgetRejectionBranch,
  sendText:blocked as typeof g.sendText,
  sendChatFile:blocked as typeof g.sendChatFile,
  toggleRecording:blockedVoid as typeof g.toggleRecording
 } as ReturnTypeRepublic;
}

export default function GameClient({gameId,initialMobileMenuOpen=false}:{gameId:string;initialMobileMenuOpen?:boolean}){
 const g=useRepublicGame(gameId);
 const [screenHistory,setScreenHistory,navigationHydrated,navigationRestored]=useSavedGameState<SectionHistory<ScreenLocation>>(gameId,g.me?.user_id,'navigation',{
  entries:[{view:'dashboard',stageNo:0,documentId:''}],index:0
 },validScreenHistory);
 const sharedChatHandled=useRef(false);
 useEffect(()=>{
  if(sharedChatHandled.current||!navigationHydrated||!g.me||g.me.kind==='observer'||typeof window==='undefined'||typeof URLSearchParams==='undefined')return;
  const q=new URLSearchParams(window.location.search);
  if(CHAT_PAUSED||q.get('openChat')!=='1')return;
  if(!g.channels.length)return;
  const desired=q.get('channel')||'';
  if(desired&&g.channels.some(c=>c.id===desired))g.setChannelId(desired);
  g.setChatOpen(true);
  sharedChatHandled.current=true;
 },[navigationHydrated,g.me?.user_id,g.channels,gameId]);
 const [shareUrl,setShareUrl]=useState('');
 const [inviteUrl,setInviteUrl]=useState('');
 const [shareNotice,setShareNotice]=useState('');
 const shareDialog=useDialog(!!shareUrl,()=>setShareUrl(''));
 function shareCurrentScreen(){
  const u=new URL(window.location.href);
  // GitHub Pages serves one static HTML for all ?section=... links. Share the
  // dedicated public preview page, which forwards users to the same section.
  if(u.hostname==='dimkazantsev.github.io'&&u.pathname.startsWith('/gos-sim1/'))u.pathname='/gos-sim1/visit/';
  u.search='';u.hash='';u.searchParams.set('section',currentScreen.view);
  if(currentScreen.stageNo)u.searchParams.set('stage',String(currentScreen.stageNo));
  if(currentScreen.documentId)u.searchParams.set('document',currentScreen.documentId);
  if(currentScreen.voteId)u.searchParams.set('vote',currentScreen.voteId);
  // Game-scoped entry link; never place an invitation secret or password in a URL.
  const landing=new URL(u.origin+(u.hostname==='dimkazantsev.github.io'?'/gos-sim1/visit/':'/'));
  landing.searchParams.set('section','profile');
  landing.searchParams.set('game',gameId);
  if(g.game?.game_code)landing.searchParams.set('gameCode',g.game.game_code);
  setShareNotice('');setShareUrl(u.toString());setInviteUrl(landing.toString());
 }
 async function copySharedLink(url:string,kind:'section'|'profile'){
  try{
   await navigator.clipboard.writeText(url);
   setShareNotice(kind==='section'?'Основная ссылка скопирована.':'Приглашение в игру скопировано.');
  }catch{
   setShareNotice('Выделите ссылку в соответствующем поле и скопируйте вручную.');
  }
 }
 const currentScreen=screenHistory.entries[screenHistory.index];
 const view=currentScreen.view;
 useEffect(()=>{g.setActiveView?.(view)},[g.setActiveView,view]);
 const focusFormalId=currentScreen.documentId;
 const focusStage=currentScreen.stageNo;
 // Keep the last stage (including an explicit return to the map) outside the mounted view.
 const [lastStageNo,setLastStageNo,stageLocationHydrated]=useSavedGameState(gameId,g.me?.user_id,'stage-selected',0,value=>Number.isInteger(value)&&Number(value)>=0&&Number(value)<=16);
 const [viewAs,setViewAs]=useState('');
 const [viewAsOpen,setViewAsOpen]=useState(false);
 const viewAsRef=useRef<HTMLDivElement>(null);
 const [mobileMenuOpen,setMobileMenuOpen]=useState(initialMobileMenuOpen);
 const [mobileDockEditing,setMobileDockEditing]=useState(false);
 const [sidebarOrder,setSidebarOrder]=useState<string[]>([]);
 const sidebarDrag=useRef('');
 useEffect(()=>{try{setSidebarOrder(JSON.parse(window.localStorage.getItem('gos-sims-sidebar:'+gameId)||'[]'))}catch{setSidebarOrder([])}},[gameId]);
 const [crisisExpanded,setCrisisExpanded]=useState(false);
 const [chatDrafts,setChatDrafts]=useState<Record<string,string>>({});
 const [expandChatFromTop,setExpandChatFromTop]=useState(false);
 useEffect(()=>{if(!g.chatOpen)setExpandChatFromTop(false)},[g.chatOpen]);
 const mobileDialogRef=useDialog(mobileMenuOpen,()=>setMobileMenuOpen(false));
 const [pendingEvents,setPendingEvents]=useState(0);
 const [pendingBlitz,setPendingBlitz]=useState(0);
 const counterScope=gameId+':'+g.me?.user_id+':'+g.me?.kind+':'+!!viewAs;
 const counterScopeRef=useRef(counterScope);counterScopeRef.current=counterScope;
 useEffect(()=>{setPendingEvents(0);setPendingBlitz(0)},[counterScope]);
 const sectionUpdates=useSectionUpdates(g.coreLoaded?gameId:undefined,g.me?.user_id,view,!!viewAs);
 const sectionBadge=(key:string)=>viewAs?0:Math.min(999,Math.max(sectionUpdates?.[key]||0,key==='events'?pendingEvents:key==='profile'?pendingBlitz:0));
 const [selectedProfileId,setSelectedProfileId]=useSavedGameState(gameId,g.me?.user_id,'profile-selected','',savedString);
 const [completingProfile,setCompletingProfile]=useState(false);
 const [onboardingNotice,setOnboardingNotice]=useState('');
 const [setupStatus,setSetupStatus]=useState<ProfileSetupStatus|null>(null);
 const [setupStatusScope,setSetupStatusScope]=useState('');
 const [verifiedSetupScope,setVerifiedSetupScope]=useState('');
 const autoFinalizeAttempt=useRef('');
 const pendingProfileNavigation=useRef<{view:View;target?:{stageNo?:number;documentId?:string;voteId?:string;templateKey?:string}}|null>(null);
 const profileScope=gameId+':'+(g.me?.user_id||'');
 const [setupChecking,setSetupChecking]=useState(false);
 const [setupPromptBusy,setSetupPromptBusy]=useState(false);
 const [setupWelcomeActive,setSetupWelcomeActive]=useState(false);
 const setupPromptScope=useRef('');
 const [setupFocusVersion,setSetupFocusVersion]=useState(0);
 const [tourMode,setTourMode]=useState<'idle'|'choice'|'tour'>('idle');
 const [tourIndex,setTourIndex]=useState(0);
 const [stageComicOpen,setStageComicOpen]=useState(false);
 const tourOfferedScope=useRef('');
 const setupRequest=useRef(0);
 useEffect(()=>{
  if(!viewAsOpen)return;
  function onPointerDown(event:PointerEvent){
   if(!viewAsRef.current?.contains(event.target as Node))setViewAsOpen(false);
  }
  function onEscape(event:KeyboardEvent){
   if(event.key!=='Escape')return;
   event.preventDefault();
   setViewAsOpen(false);
   viewAsRef.current?.querySelector<HTMLButtonElement>('.viewAsTrigger')?.focus();
  }
  document.addEventListener('pointerdown',onPointerDown);
  document.addEventListener('keydown',onEscape);
  const frame=requestAnimationFrame(()=>viewAsRef.current?.querySelector<HTMLButtonElement>('.viewAsMenu [aria-checked="true"]')?.focus());
  return()=>{
   cancelAnimationFrame(frame);
   document.removeEventListener('pointerdown',onPointerDown);
   document.removeEventListener('keydown',onEscape);
  };
 },[viewAsOpen]);
 function selectViewAs(next:string){
  setViewAs(next);
  setSelectedProfileId('');
  setViewAsOpen(false);
  requestAnimationFrame(()=>viewAsRef.current?.querySelector<HTMLButtonElement>('.viewAsTrigger')?.focus());
 }
 function onPreviewMenuKeyDown(event:React.KeyboardEvent<HTMLDivElement>){
  if(event.key!=='ArrowDown'&&event.key!=='ArrowUp'&&event.key!=='Home'&&event.key!=='End')return;
  const options=Array.from(viewAsRef.current?.querySelectorAll<HTMLButtonElement>('.viewAsMenu [role="menuitemradio"]')||[]);
  if(!options.length)return;
  event.preventDefault();
  const current=options.indexOf(document.activeElement as HTMLButtonElement);
  const index=event.key==='Home'?0:event.key==='End'?options.length-1:
   event.key==='ArrowDown'?(current+1)%options.length:(current+options.length-1)%options.length;
  options[index]?.focus();
 }
 function finishScreenNavigation(resetScroll=true){
  setMobileMenuOpen(false);
  if(window.matchMedia('(max-width:1099px)').matches)g.setChatOpen(false);
  requestAnimationFrame(()=>{
   document.getElementById('game-main')?.focus({preventScroll:true});
   if(resetScroll){
    document.querySelector?.<HTMLElement>('.simContentFlow')?.scrollTo?.({top:0});
    document.querySelector?.<HTMLElement>('#game-main')?.scrollTo?.({top:0});
    window.scrollTo?.({top:0});
   }
  });
 }
 function navigate(next:View,target?:{stageNo?:number;documentId?:string;voteId?:string;templateKey?:string},profileVerified=false,fromTourClick=false){
  const owner=g.me;
  const p=g.profiles.find(row=>row.user_id===owner?.user_id);
  if(!profileVerified&&owner&&owner.kind!=='observer'&&navigationHydrated&&g.profilesLoaded&&!p?.onboarding_completed_at&&verifiedSetupScope!==profileScope&&!introOpen&&next!=='profile'&&tourMode!=='tour'){
   // All fields can be ready while the server completion flag is still absent.
   // Preserve the requested section until the existing secure RPC validates it.
   if(setupStatusScope===profileScope&&setupStatus&&!setupStatus.completed&&setupStatus.missing.length===0){
    pendingProfileNavigation.current={view:next,target};
    setOnboardingNotice('Проверяем завершение профиля. После проверки откроется выбранный раздел.');
    return;
   }
   pendingProfileNavigation.current=null;
   const missing=setupStatusScope===profileScope&&setupStatus?.missing.length?setupStatus.missing.map(key=>PROFILE_SETUP_LABELS[key]).join(', '):'обязательные сведения';
   setOnboardingNotice('Чтобы открыть разделы игры, завершите настройку профиля. Требуется: '+missing+'.');
   setSelectedProfileId('');
   next='profile';
  }
  if(fromTourClick&&tourMode==='tour'){
   const steps=getTourSteps(!!g.teacher);
   if(steps[tourIndex]?.target===next){
    if(tourIndex===steps.length-1){rememberTourChoice('completed');setTourMode('idle')}
    else setTourIndex(value=>value+1);
   }
  }
  const destination:ScreenLocation={view:next,stageNo:target?.stageNo??(next==='stages'?(view==='stages'?focusStage:lastStageNo):0),documentId:target?.documentId??'',voteId:target?.voteId??'',templateKey:target?.templateKey??''};
  browserNavigation.push(destination);
  finishScreenNavigation();
 }
 function navigateProfile(id:string){setSelectedProfileId(id);navigate('profile')}
 function rememberDocument(id?:string){
  if(currentScreen.view==='documents')browserNavigation.push({...currentScreen,documentId:id||'',templateKey:''});
 }
 function rememberStage(stageNo:number){
  if(currentScreen.view==='stages')browserNavigation.push({...currentScreen,stageNo});
 }
 function clearVoteFocus(){
  if(currentScreen.view==='votes')browserNavigation.push({...currentScreen,voteId:''});
 }
 const {game,me,currentStage,teacher,chatOpen,setChatOpen,loading,error,setError,logout,touchPresence,logActivity}=g;
 // The global turn deadline is the earliest of all open stages, not the stage in the header.
 const headerStage=(view==='stages'&&focusStage?g.stages.find(stage=>stage.stage_no===focusStage):undefined)||currentStage;
 const headerStageOpen=headerStage?.status==='open';
 const headerStageState=headerStageOpen?'Ход открыт':headerStage?.status==='completed'?'Этап завершён':'Этап не открыт';
 const actionError=useActionErrorPlacement(error,view,()=>setError(''));

 const genericStudent:Member|undefined=teacher&&game?{
  game_id:game.id,user_id:GENERIC_STUDENT,full_name:'Студент · предпросмотр',group_name:null,
  kind:'student',role_title:'Участник',team:null,score:0,joined_at:new Date(0).toISOString(),party_joined_at:null
 }:undefined;
 const genericGuest:Member|undefined=teacher&&game?{
  game_id:game.id,user_id:GENERIC_GUEST,full_name:'Гость · предпросмотр',group_name:null,
  kind:'observer',role_title:'Гость',team:null,score:0,joined_at:new Date(0).toISOString(),party_joined_at:null
 }:undefined;
 // A synthetic participant has no votes, party, offices or assignments.
 // The generic Student choice previews a REAL active participant from the
 // already-loaded roster, without identity substitution or any extra reads.
 const defaultPreviewStudent=g.members.find(m=>m.kind==='student'&&!m.roster_archived_at)
  ||g.members.find(m=>m.kind==='student');
 const previewStudent=teacher&&viewAs
  ? viewAs===GENERIC_STUDENT
    ? defaultPreviewStudent||genericStudent
    : viewAs===GENERIC_GUEST
      ? genericGuest
      : g.members.find(m=>m.user_id===viewAs&&m.kind==='student')
  : undefined;
 const previewMode=!!previewStudent;
 const previewGuest=previewStudent?.kind==='observer';
 const observer=me?.kind==='observer';
 const myProfile=g.profiles.find(p=>p.user_id===me?.user_id);
 const {open:introOpen,seen:introSeen,finish:closeIntro,syncError:introSyncError}=useIntroProgress({
  gameId:game?.id||'',userId:me?.user_id||'',ready:!loading&&g.profilesLoaded&&game?.id===gameId,
  observer:!!observer,serverSeen:!!(g.introAccountSeen||myProfile?.intro_seen_at||myProfile?.onboarding_completed_at),
  persist:async()=>{
   if(!game)throw new Error('Игра ещё загружается');
   const r=await supabase.rpc('mark_my_intro_seen',{p_game:game.id});
   if(r.error)throw r.error;
   await g.refresh();
  }
 });
 const onboardingRequired=!!me&&!observer&&!myProfile?.onboarding_completed_at&&verifiedSetupScope!==profileScope;
 function rememberTourChoice(choice:'accepted'|'skipped'|'completed'){
  if(!game||!me)return;
  try{window.localStorage.setItem('gos-id:tour-choice:v1:'+game.id+':'+me.user_id,choice)}catch{/* The tutorial is optional. */}
 }
 function beginTour(){
  rememberTourChoice('accepted');
  setTourIndex(0);setTourMode('tour');setMobileMenuOpen(false);setSelectedProfileId('');
  setChatOpen(false);navigate('dashboard',undefined,true);
 }
 function skipTour(){
  rememberTourChoice('skipped');setTourMode('idle');setMobileMenuOpen(false);setChatOpen(false);
  if(onboardingRequired)navigate('profile',undefined,true);
 }
 function toggleTourChat(){
  if(CHAT_PAUSED)return;
  setExpandChatFromTop(false);
  const opening=!chatOpen;
  setChatOpen(opening);
  if(tourMode==='tour'&&opening&&getTourSteps(!!teacher)[tourIndex]?.target==='chat')setTourIndex(x=>x+1);
 }
 function expandTopChat(){
  if(CHAT_PAUSED)return;
  setExpandChatFromTop(true);
  setChatOpen(true);
  if(tourMode==='tour'&&!chatOpen&&getTourSteps(!!teacher)[tourIndex]?.target==='chat')setTourIndex(x=>x+1);
 }
 useEffect(()=>{
  if(!game||!me||observer||previewMode||g.loading||!g.profilesLoaded||!navigationHydrated||introOpen||!introSeen||!onboardingRequired)return;
  const scope=game.id+':'+me.user_id;
  if(tourOfferedScope.current===scope)return;
  let seen=false;
  try{seen=!!window.localStorage.getItem('gos-id:tour-choice:v1:'+scope)}catch{}
  if(seen)return;
  tourOfferedScope.current=scope;
  setTourMode('choice');
  navigate('dashboard',undefined,true);
 },[game?.id,me?.user_id,observer,previewMode,g.loading,g.profilesLoaded,navigationHydrated,introOpen,introSeen,onboardingRequired]);

 async function loadProfileSetup(){
  if(!game||!me||observer)return;
  const token=++setupRequest.current;
  setSetupChecking(true);
  const r=await supabase.rpc('get_my_game_profile_setup',{p_game:game.id});
  if(token!==setupRequest.current)return;
  if(r.error||!validProfileSetupStatus(r.data)){
   setOnboardingNotice('Не удалось проверить полноту профиля. Повторите проверку в профиле.');
  }else{
   setSetupStatus(r.data);
   setSetupStatusScope(game.id+':'+me.user_id);
   if(r.data.completed)setVerifiedSetupScope(game.id+':'+me.user_id);
  }
  setSetupChecking(false);
 }
 useEffect(()=>{
  if(!game||!me||observer||g.loading||!g.profilesLoaded||!navigationHydrated||!introSeen||previewMode){
   setupRequest.current++;setSetupStatus(null);setSetupStatusScope('');return;
  }
  void loadProfileSetup();
  return()=>{setupRequest.current++};
 },[game?.id,me?.user_id,g.profilesLoaded,navigationHydrated,introSeen,observer,previewMode,myProfile?.onboarding_completed_at]);
 // If all six mandatory fields have already been filled, the participant
 // must not get trapped in Profile merely because they missed the final button.
 // Only the existing server RPC can mark the profile completed.
 useEffect(()=>{
  if(!game||!me||observer||previewMode||introOpen||!introSeen||g.loading||!g.profilesLoaded||
   !navigationHydrated||setupChecking||setupStatusScope!==profileScope||
   !setupStatus||setupStatus.completed||setupStatus.missing.length!==0||
   myProfile?.onboarding_completed_at||autoFinalizeAttempt.current===profileScope)return;
  autoFinalizeAttempt.current=profileScope;
  const gameAtRequest=game.id,userAtRequest=me.user_id;
  void (async()=>{
   let errorText='';
   try{
    const r=await supabase.rpc('complete_my_game_profile',{p_game:gameAtRequest});
    if(r.error)errorText=userError(r.error);
   }catch(e){errorText=(userError(e)||'Сетевая ошибка при проверке профиля');}
   if(gameId!==gameAtRequest||g.me?.user_id!==userAtRequest)return;
   if(errorText){
    pendingProfileNavigation.current=null;
    setOnboardingNotice('Не удалось подтвердить завершение профиля: '+errorText+'. Проверьте обязательные сведения и повторите попытку.');
    navigate('profile',undefined,true);
    return;
   }
   setVerifiedSetupScope(profileScope);
   setSetupStatus({completed:true,prompt_seen:true,missing:[]});
   setOnboardingNotice('');
   const pending=pendingProfileNavigation.current;
   pendingProfileNavigation.current=null;
   if(pending)navigate(pending.view,pending.target,true);
   void g.refresh();
  })();
 },[game?.id,me?.user_id,observer,previewMode,introOpen,introSeen,g.loading,g.profilesLoaded,navigationHydrated,setupChecking,setupStatusScope,setupStatus?.completed,setupStatus?.missing.length,myProfile?.onboarding_completed_at]);
 useEffect(()=>{
  setupWelcomeActive&&setSetupWelcomeActive(false);
  setupPromptScope.current='';
 },[game?.id,me?.user_id]);
 useEffect(()=>{
  if(!game||!me||!introSeen||introOpen||previewMode||tourMode!=='idle'||!onboardingRequired||!setupStatus||setupChecking||setupStatus.completed||setupStatus.prompt_seen)return;
  const scope=game.id+':'+me.user_id;
  if(setupPromptScope.current===scope)return;
  setupPromptScope.current=scope;
  setSetupWelcomeActive(true);
  // Record the FIRST display, not every login or each click. The dialog stays
  // open until the person explicitly proceeds to the missing profile fields.
  void supabase.rpc('mark_my_game_profile_setup_prompt_seen',{p_game:game.id}).then(r=>{
   if(r.error){setOnboardingNotice('Не удалось сохранить первое знакомство: '+userError(r.error));setupPromptScope.current='';return}
   setSetupStatus(prev=>prev?{...prev,prompt_seen:true}:prev);
  });
 },[game?.id,me?.user_id,introSeen,introOpen,previewMode,tourMode,onboardingRequired,setupStatus?.completed,setupStatus?.prompt_seen,setupChecking]);
 const showSetupWelcome=!!onboardingRequired&&setupWelcomeActive&&!!setupStatus&&setupStatusScope===profileScope&&!setupStatus.completed&&setupStatus.missing.length>0&&introSeen&&!introOpen&&!previewMode&&tourMode==='idle';
 const setupDialogRef=useDialog(showSetupWelcome,()=>{});
 const tourChoiceDialogRef=useDialog(tourMode==='choice'&&!introOpen,()=>{});
 async function goToIncompleteProfile(){
  if(!game||!me||setupPromptBusy)return;
  setSetupPromptBusy(true);
  if(!setupStatus?.prompt_seen){
   const r=await supabase.rpc('mark_my_game_profile_setup_prompt_seen',{p_game:game.id});
   if(r.error){
    setOnboardingNotice('Не удалось сохранить первое знакомство: '+userError(r.error));
    setSetupPromptBusy(false);return;
   }
   setSetupStatus(prev=>prev?{...prev,prompt_seen:true}:prev);
  }
  setSetupWelcomeActive(false);
  setSelectedProfileId('');
  navigate('profile');
  setSetupFocusVersion(x=>x+1);
  setSetupPromptBusy(false);
 }

 // Initial unread badges are secondary to opening the authorised first screen.
 // Stable, independently salted jitter prevents a 12–100-device burst.
 const firstEventBadgeDelay=me?.user_id?firstPresenceWriteDelay(me.user_id+':event-badge')+3000:0;
 const firstBlitzBadgeDelay=me?.user_id?firstPresenceWriteDelay(me.user_id+':blitz-badge')+3000:0;
 // The visible Events screen already loads assigned IDs and calculates the
 // unread badge. Keep only one in-flight per-student read on that screen.
 useGameTableSync(!previewMode&&g.coreLoaded&&me?.kind==='student'&&view!=='events'?game?.id:undefined,['event_assignments','event_collaboration_invites'],async()=>{
  if(!game||!me||previewMode)return;
  const requestedScope=counterScope;
  // Single indexed RLS-protected read, instead of two separate HTTP requests.
  const result=await supabase.rpc('get_my_pending_event_count',{p_game_id:game.id});
  if(counterScopeRef.current===requestedScope&&!result.error&&typeof result.data==='number')
   setPendingEvents(Math.max(0,Math.trunc(result.data)));
 },counterScope,undefined,750,60000,firstEventBadgeDelay);
 useEffect(()=>{
  if(!game||!me||previewMode||me.kind!=='student')return;
  const fromFeed=(event:Event)=>{
   const detail=(event as CustomEvent<{gameId:string;userId:string;count:number}>).detail;
   if(detail?.gameId===game.id&&detail.userId===me.user_id&&Number.isFinite(detail.count))
    setPendingEvents(Math.max(0,Math.trunc(detail.count)));
  };
  window.addEventListener(EVENT_PENDING_COUNT_EVENT,fromFeed);
  return()=>window.removeEventListener(EVENT_PENDING_COUNT_EVENT,fromFeed);
 },[game?.id,me?.user_id,me?.kind,previewMode]);


 useGameTableSync(!previewMode&&g.coreLoaded&&me?.kind==='student'?game?.id:undefined,['blitz_assignments'],async()=>{
  if(!game||!me||previewMode||me.kind!=='student')return;
  const requestedScope=counterScope;
  const result=await fetchBlitzInboxCounts(game.id,me.user_id);
  if(counterScopeRef.current===requestedScope&&result)setPendingBlitz(Number(result.pending||0));
 },counterScope,undefined,750,60000,firstBlitzBadgeDelay);
 useEffect(()=>{
  if(!game||!me||previewMode||me.kind!=='student')return;
  const changed=()=>notifyGameDataRefresh(game.id,'blitz_assignments');
  const invalidate=(event:Event)=>{
   const detail=(event as CustomEvent<{gameId:string;table?:string}>).detail;
   if(detail?.gameId===game.id&&detail.table==='blitz_assignments')invalidateBlitzInboxCounts(game.id,me.user_id);
  };
  window.addEventListener('blitz:updated',changed);
  window.addEventListener(GAME_DATA_REFRESH_EVENT,invalidate);
  return()=>{
   window.removeEventListener('blitz:updated',changed);
   window.removeEventListener(GAME_DATA_REFRESH_EVENT,invalidate);
  };
 },[game?.id,me?.user_id,previewMode,me?.kind]);

 const browserNavigation=useBrowserSectionHistory<ScreenLocation>({
  scope:profileScope,enabled:navigationHydrated&&stageLocationHydrated&&!!me?.user_id,state:screenHistory,setState:setScreenHistory,
  valid:validScreen,same:sameScreen,initial:initialGameScreen,url:gameScreenUrl,
  normalize:(screen,fromPop)=>{
   if(screen.view==='teacher'&&(!teacher||previewMode))return {view:'dashboard',stageNo:0,documentId:''};
   if(fromPop&&onboardingRequired&&!introOpen&&tourMode!=='tour')return {view:'profile',stageNo:0,documentId:''};
   return screen;
  },onPop:()=>finishScreenNavigation(false)
 });
 // Record deep links and browser Back/Forward as well as ordinary stage clicks.
 useEffect(()=>{if(browserNavigation.ready&&stageLocationHydrated&&view==='stages'&&lastStageNo!==focusStage)setLastStageNo(focusStage)},[browserNavigation.ready,stageLocationHydrated,view,focusStage,lastStageNo]);
 const backIndex=onboardingRequired?-1:adjacentScreen(screenHistory.entries,screenHistory.index,-1,previewMode);
 const forwardIndex=onboardingRequired?-1:adjacentScreen(screenHistory.entries,screenHistory.index,1,previewMode);
 function moveHistory(index:number){
  if(index<0||onboardingRequired)return;
  browserNavigation.move(index);
 }
 const vg=previewStudent?buildStudentPreview(g,previewStudent):observer&&me?{...buildStudentPreview(g,me),logout:g.logout} as ReturnTypeRepublic:g;
 const shownMe=vg.me||me;
 const activeTitles=shownMe?.kind==='student'?activeGameRoleTitles(g,shownMe.user_id):[];
 const pmTitle=activeTitles.find(title=>/^председатель\s+правительства(?:\s|$)/iu.test(title));
 const orderedTitles=pmTitle?[pmTitle,...activeTitles.filter(title=>title!==pmTitle)]:activeTitles;
 const completeRoleTitle=activeTitles.join(' · ')||shownMe?.role_title|| (teacher?'Преподаватель':'Участник');
 const compactRoleTitle=orderedTitles.length?orderedTitles.map(title=>title
  .replace('Российской Федерации','РФ')
  .replace('Депутат Государственной Думы','Депутат ГД')
  .replace('Заместитель Председателя Государственной Думы','Зампред ГД')).join(' · '):completeRoleTitle;
 const chatDraftKey=(shownMe?.user_id||'')+':'+g.channelId;
 useEffect(()=>{
  // Never interpret a temporarily missing profile row during initial loading
  // as an incomplete onboarding. Doing so overwrites the restored screen on F5.
  if(!game||!me||g.loading||!g.profilesLoaded||!navigationHydrated||navigationRestored||me.kind==='observer'||introOpen||!introSeen||tourMode!=='idle'||!onboardingRequired||setupChecking||setupStatusScope!==profileScope||!setupStatus||setupStatus.completed||setupStatus.missing.length===0)return;
  if(view!=='profile')navigate('profile');
 },[game?.id,me?.user_id,g.loading,g.profilesLoaded,navigationHydrated,navigationRestored,introSeen,onboardingRequired,setupChecking,setupStatusScope,setupStatus?.missing.length,setupStatus?.completed,introOpen,tourMode,view]);
 async function completeOnboarding(){
  if(!game||!me||completingProfile)return;
  setCompletingProfile(true);setOnboardingNotice('');
  const r=await supabase.rpc('complete_my_game_profile',{p_game:game.id});
  if(r.error){setOnboardingNotice('Проверьте обязательные поля: '+userError(r.error));await loadProfileSetup();setSetupFocusVersion(x=>x+1)}
  else{setOnboardingNotice('Профиль заполнен. Добро пожаловать в игру!');setVerifiedSetupScope(profileScope);setSetupStatus({completed:true,prompt_seen:true,missing:[]});pendingProfileNavigation.current=null;await g.refresh();navigate('dashboard',undefined,true)}
  setCompletingProfile(false);
 }
 function finishIntro(){
  closeIntro();setTourMode('choice');navigate('dashboard',undefined,true);
 }
 

 usePresenceHeartbeat({gameId,userId:me?.user_id,view,enabled:g.coreLoaded&&!previewMode,touchPresence});

 useEffect(()=>{
  if(!previewMode)return;
  if(view==='teacher')navigate('dashboard');
  const visible=vg.channels;
  if(visible.length&&!visible.some(c=>c.id===g.channelId))g.setChannelId(visible[0].id);
 },[previewStudent?.user_id]);


 if(loading||!game||!me||!shownMe||!navigationHydrated||!browserNavigation.ready)return <main className="connectionPage"><section className="connectionCard" aria-live="polite"><span className="wordmark"><BrandName/></span>{!error&&<div className="spinner"/>}<h1>{error?'Не удалось открыть игру':'Подключаемся к республике'}</h1><p>{error||'Загружаем этапы, команды и последние события.'}</p>{error&&<div><button className="primary" onClick={()=>window.location.reload()}>Попробовать снова</button><a className="secondary" href="/">Вернуться ко входу</a></div>}</section></main>;

 const nav:[View,string][]=[['dashboard','Обзор игры'],['stages','Этапы и задачи'],['actions','Политический процесс'],['parties',teacher&&!previewMode?'Партии':'Моя партия'],['votes','Голосования'],['documents','Реестр НПА'],['budget','Бюджет'],['grades','Оценки и разбор'],['events','События и ситуации'],...(teacher&&!previewMode?[['teacher','Управление'] as [View,string]]:[]),['profile','Мой профиль']];

 const navIcon=(key:View)=>{
  const P=key==='events'?CalendarDays:key==='teacher'?Settings2:key==='dashboard'?LayoutDashboard:key==='actions'?Radio:key==='parties'?Landmark:key==='votes'?VoteIcon:key==='documents'?FileText:key==='stages'?BookOpenText:key==='grades'?GraduationCap:key==='budget'?Wallet:UserRound;
  return <P aria-hidden="true" strokeWidth={1.9}/>;
 };
 const mobilePrimary:View[]=teacher&&!previewMode?['teacher','dashboard','stages','votes']:['dashboard','stages','parties','votes'];
 const mobileSecondary=nav.filter(([k])=>!mobilePrimary.includes(k));
 const dockShortLabels:Record<View,string>={dashboard:'Обзор',stages:'Этапы',actions:'Процесс',parties:'Партии',votes:'Голоса',documents:'НПА',grades:'Оценки',events:'События',budget:'Бюджет',teacher:'Пульт',profile:'Профиль'};
 const dockItems=[...mobilePrimary,...mobileSecondary.map(([k])=>k)].map(key=>({key,label:nav.find(([k])=>k===key)![1],shortLabel:dockShortLabels[key],icon:sectionBadge(key)>0?<span className="eventDockIcon">{navIcon(key)}<i className="eventDockBadge">{sectionBadge(key)}</i></span>:navIcon(key)}));

 function openTeacherGameChooser(){
  if(!teacher||previewMode)return;
  if(window.location.hostname.endsWith('.github.io'))window.location.assign('/gos-sim1/teacher/');
  else window.location.assign('/teacher');
 }
 function sidebarKeys(){return [...sidebarOrder,...nav.map(x=>x[0]).filter(x=>!sidebarOrder.includes(x))].filter(x=>nav.some(n=>n[0]===x))}
 function reorderSidebar(from:string,to:string){
  const order=sidebarKeys(),fromIndex=order.indexOf(from),toIndex=order.indexOf(to);
  if(fromIndex<0||toIndex<0||from===to)return;
  order.splice(fromIndex,1);order.splice(toIndex,0,from);setSidebarOrder(order);
  try{window.localStorage.setItem('gos-sims-sidebar:'+gameId,JSON.stringify(order))}catch{}
 }
 return <div className={'simShell '+(previewMode?'studentPreviewShell':'')+(observer||previewGuest?' observerShell':'')}>
  <a className="skipLink" href="#game-main">Перейти к содержимому</a>
  <aside className="simSidebar">
   <div className="sidebarBrand">
    <BrandIdentity tagline/>
   </div>

   <section className="sidebarStage">
    <div className="sidebarStageNumber">{String(currentStage?.stage_no||game.current_round||1).padStart(2,'0')}</div>
    <div><small>ТЕКУЩИЙ ЭТАП</small><b>{currentStage?.title||game.title}</b></div>
    <span className={game.turn_open?'open':'paused'}>{game.turn_open?'Ход открыт':'Пауза'}</span>
   </section>

   <nav className="focusNav" aria-label="Разделы игры">
    <div className="focusNavInner">
     {[...nav].sort((a,b)=>{const rank=(key:string)=>sidebarOrder.includes(key)?sidebarOrder.indexOf(key):sidebarOrder.length+nav.findIndex(x=>x[0]===key);return rank(a[0])-rank(b[0])}).map(([k,label])=><button key={k} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();const from=sidebarDrag.current;if(from)reorderSidebar(from,k);sidebarDrag.current=''}} className={view===k?'active':''} data-tour-view={k} onClick={()=>{if(k==='profile')setSelectedProfileId('');navigate(k,undefined,false,true)}} aria-current={view===k?'page':undefined}>
      <span className="sidebarDragHandle" draggable tabIndex={0} role="button" aria-label={'Переместить раздел «'+label+'». Стрелки вверх и вниз меняют порядок.'} title="Перетащите для изменения порядка" onClick={e=>e.stopPropagation()} onDragStart={e=>{sidebarDrag.current=k;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',k)}} onDragEnd={()=>{sidebarDrag.current=''}} onKeyDown={e=>{if(e.key!=='ArrowUp'&&e.key!=='ArrowDown')return;e.preventDefault();e.stopPropagation();const order=sidebarKeys(),i=order.indexOf(k),to=i+(e.key==='ArrowUp'?-1:1);if(to>=0&&to<order.length)reorderSidebar(k,order[to])}}><GripVertical size={15} aria-hidden="true"/></span>
      {navIcon(k)}<span className="sidebarRouteLabel">{label}</span>{sectionBadge(k)>0&&<i className="navBadge" aria-label={'Новых: '+sectionBadge(k)}>{sectionBadge(k)}</i>}</button>)}
    </div>
   </nav>

   <div className="sidebarFooter">
    <div className={'sidebarUser'+(teacher&&!previewMode?' sidebarUserTeacher':'')}>
     <div className="simAvatar">{initials(shownMe.full_name)}</div>
     <div className="simUserText"><b title={shownMe.full_name}>{shownMe.full_name}</b><span title={completeRoleTitle} aria-label={completeRoleTitle}>{previewMode?'Просмотр · '+compactRoleTitle:compactRoleTitle}</span></div>
     {teacher&&!previewMode&&<button type="button" aria-label="Открыть постоянную нулевую игру" title="Нулевая игра · Постоянный кабинет" className="sidebarIconButton" onClick={openTeacherGameChooser}><Landmark aria-hidden="true"/></button>}
     {previewMode?<button aria-label="Вернуться к преподавателю" className="sidebarIconButton" onClick={()=>setViewAs('')}><ChevronLeft/></button>:<button aria-label="Выйти" className="sidebarIconButton" onClick={logout}><LogOut/></button>}
    </div>
   </div>
  </aside>

  <TeacherNavigationProvider><div className={'simWorkspace '+(chatOpen?'chatOpen':'')}>
   <GameHeader teacherNavigation={view==='teacher'&&(g.coreLoaded||teacher)&&teacher&&!previewMode}>
   <header className="simTop">
    <div className="mobileBrand"><BrandIdentity tagline/></div>
    <nav className="topScreenHistory" aria-label="История разделов">
     <button type="button" className="screenHistoryButton" onClick={()=>moveHistory(backIndex)} disabled={backIndex<0} aria-label="Вернуться к предыдущему экрану" title="Назад"><ChevronLeft aria-hidden="true"/></button>
     <button type="button" className="screenHistoryButton" onClick={()=>moveHistory(forwardIndex)} disabled={forwardIndex<0} aria-label="Перейти к следующему экрану" title="Вперёд"><ChevronRight aria-hidden="true"/></button>
    </nav>
    <div className="simTopCenter">
     <div className="topStageCopy"><small>ЭТАП {String(headerStage?.stage_no||game.current_round||1).padStart(2,'0')}</small><strong>{nav.find(([key])=>key===view)?.[1]||game.title}</strong></div>
     <div className="topIndicators">
      <span className={`livePill ${headerStageOpen?'on':'off'}`} aria-label={headerStageState} title={headerStageState}><Radio aria-hidden="true"/><span className="livePillText">{headerStageState}</span></span>
      <button type="button" className="gameShareScreen" onClick={()=>void shareCurrentScreen()} title="Поделиться текущим разделом или документом" aria-label="Поделиться текущим разделом"><Share2 size={17} aria-hidden="true"/><span>Поделиться</span></button>
      {headerStageOpen&&headerStage?.deadline&&<TurnCountdownPill endAt={headerStage.deadline}/>}
     </div>
    </div>

    {teacher&&<div className={'viewAsSwitcher '+(previewMode?'active':'')} ref={viewAsRef}>
     <button type="button" className="viewAsTrigger" aria-haspopup="menu" aria-expanded={viewAsOpen} aria-controls={viewAsOpen?'game-view-as-menu':undefined} aria-label={'Режим просмотра: '+(!viewAs?'Преподаватель':viewAs===GENERIC_STUDENT?'Студент · '+(previewStudent?.full_name||'без участников'):viewAs===GENERIC_GUEST?'Гость':previewStudent?.full_name||'Студент')} onClick={()=>setViewAsOpen(open=>!open)}>
      <Eye className="viewAsMobileIcon" aria-hidden="true"/><span className="viewAsTriggerText">
       <span className="viewAsLabel">РЕЖИМ ПРОСМОТРА</span>
       <strong className="viewAsValue">{!viewAs?'Преподаватель':viewAs===GENERIC_STUDENT?'Студент · '+(previewStudent?.full_name||'без участников'):viewAs===GENERIC_GUEST?'Гость':previewStudent?.full_name||'Студент'}</strong>
      </span>
      <ChevronDown className="viewAsChevron" aria-hidden="true"/>
     </button>
     {viewAsOpen&&<div className="viewAsMenu" id="game-view-as-menu" role="menu" aria-label="Выбрать режим просмотра" onKeyDown={onPreviewMenuKeyDown}>
      <button type="button" role="menuitemradio" aria-checked={!viewAs} className={!viewAs?'selected':''} onClick={()=>selectViewAs('')}>Преподаватель</button>
      <button type="button" role="menuitemradio" aria-checked={viewAs===GENERIC_STUDENT} className={viewAs===GENERIC_STUDENT?'selected':''} onClick={()=>selectViewAs(GENERIC_STUDENT)}>Студент · действующий участник</button>
      <button type="button" role="menuitemradio" aria-checked={viewAs===GENERIC_GUEST} className={viewAs===GENERIC_GUEST?'selected':''} onClick={()=>selectViewAs(GENERIC_GUEST)}>Гость</button>
      {g.members.some(m=>m.kind==='student')&&<div role="separator" className="viewAsMenuDivider">Конкретный студент</div>}
      {g.members.filter(m=>m.kind==='student').map(m=><button type="button" key={m.user_id} role="menuitemradio" aria-checked={viewAs===m.user_id} className={viewAs===m.user_id?'selected':''} title={m.full_name+(m.role_title?' · '+m.role_title:'')} onClick={()=>selectViewAs(m.user_id)}>{m.full_name}{m.role_title&&<small>{m.role_title}</small>}</button>)}
     </div>}
    </div>}

     <ChatToggleButton chatOpen={chatOpen} onToggle={toggleTourChat} onExpand={expandTopChat} unreadCount={previewMode?0:g.chatUnreadCount} mentionCount={previewMode?0:g.chatMentionCount}/>
   </header>
   </GameHeader>

   {previewMode&&<div className="studentPreviewBanner">
    <div><Eye aria-hidden="true"/><p><b>{previewGuest?'Режим гостя:':'Режим студента:'}</b> {shownMe.full_name}{shownMe.team?' · '+shownMe.team:''}{completeRoleTitle?' · '+completeRoleTitle:''}. <strong>Только просмотр. Личные действия недоступны.</strong>{viewAs===GENERIC_STUDENT&&!previewGuest&&' Выберите конкретного студента в меню для проверки другого набора должностей.'}</p></div>
    <button onClick={()=>setViewAs('')}>Вернуться к преподавателю</button>
   </div>}

   <div className="simContentFlow">
    {g.crises.some(c=>c.status==='active')&&<section className="crisisNotice"><div><b>В республике активен кризис</b><span>{g.crises.find(c=>c.status==='active')?.crisis_type}</span></div><button className="secondary" aria-expanded={crisisExpanded} onClick={()=>setCrisisExpanded(!crisisExpanded)}>{crisisExpanded?'Свернуть штаб':'Открыть кризисный штаб'}</button>{crisisExpanded&&<div className="crisisNoticeBody"><CrisisRoom g={vg} readOnly={previewMode||observer}/></div>}</section>}

    <main id="game-main" tabIndex={-1} onClickCapture={actionError.onClickCapture} onSubmitCapture={actionError.onSubmitCapture} onChangeCapture={actionError.onChangeCapture} className={`simMain ${chatOpen?'chatOpen':''} ${previewMode?'studentPreviewMain':''}`}>
     {!teacher&&!previewMode&&me.kind==='student'&&g.coreLoaded&&
      g.stages.some(s=>stageAnalysisPhase(s,Date.now())==='active')&&
      <MandatoryStageAnalysis gameId={gameId} userId={me.user_id} stages={g.stages}/>}
     {error&&!actionError.localized&&<div className="errorBox closable" role="alert"><span>{error}</span><IconAction onClick={()=>setError('')} label="Закрыть сообщение об ошибке"/></div>}
      {actionError.notice}
     {view==='dashboard'&&(g.coreLoaded||teacher
      ?<DashboardView g={vg} onOpenProfile={navigateProfile} onNavigate={v=>navigate(v,v==='stages'?{stageNo:currentStage?.stage_no||game.current_round}:undefined)}/>
      :<div className="overviewPage quickEntryOverview" aria-label="Быстрый вход в игру">
       <section className="missionCard" aria-labelledby="fast-entry-title">
        <div className="missionTop"><span className="overline">ЭТАП / {String(game.current_round||1).padStart(2,'0')}</span>
         <span className={'missionState '+(game.turn_open?'open':'paused')}><span/>{game.turn_open?'Ход открыт':'Пауза'}</span></div>
        <h2 id="fast-entry-title">Выберите, что хотите открыть</h2>
        <p>Данные разделов загружаются только при переходе в них. Это снижает нагрузку при одновременном входе участников.</p>
        <div className="missionBottom">
         <div className="quickEntryPrimaryActions">
          <button type="button" className="missionButton" onClick={()=>navigate('stages')}>Этапы и задачи <ArrowUpRight aria-hidden="true"/></button>
          <button type="button" className="missionButton" onClick={()=>g.openDetailedDashboard()}>Полный обзор игры <ArrowUpRight aria-hidden="true"/></button>
         </div>
         <span className="missionNumber" aria-hidden="true">{String(game.current_round||1).padStart(2,'0')}</span>
        </div>
       </section>
       <section className="agendaCard quickEntrySections" aria-label="Разделы игры">
        <div className="sectionTop"><span className="overline">РАЗДЕЛЫ ИГРЫ</span></div>
        <div className="quickEntrySectionLinks">
         <button type="button" className="agendaAction" onClick={()=>navigate('profile')}>
          <span className="agendaIcon blue"><UserRound aria-hidden="true"/></span>
          <span><b>Мой профиль</b><small>Личные данные и документы</small></span>
          <ArrowRight aria-hidden="true"/>
         </button>
         <button type="button" className="agendaAction" onClick={()=>navigate('actions')}>
          <span className="agendaIcon blue"><Landmark aria-hidden="true"/></span>
          <span><b>Политический процесс</b><small>Публикации, органы и государственные решения</small></span>
          <ArrowRight aria-hidden="true"/>
         </button>
        </div>
       </section>
      </div>)}
     {view!=='dashboard'&&!g.coreLoaded&&!teacher&&sectionLoading()}
     {view==='stages'&&(g.coreLoaded||teacher)&&<StagesView g={vg} readOnly={previewMode||observer} focusStageNo={focusStage} onSelectStage={rememberStage} onOpenVotes={voteId=>navigate('votes',voteId?{voteId}:undefined)} onOpenDocument={id=>navigate('documents',{documentId:id})} onCreateDocument={(templateKey,stageNo)=>navigate('documents',{templateKey,stageNo})} onNavigate={v=>navigate(v)}/>}
     {view==='parties'&&(g.coreLoaded||teacher)&&<PartiesView g={vg}/>}
     {view==='votes'&&(g.coreLoaded||teacher)&&<VotesView g={vg} focusId={currentScreen.voteId} onClearFocus={clearVoteFocus} onOpenDocument={id=>navigate('documents',{documentId:id})} onOpenStages={()=>navigate('stages')}/>}
     {view==='budget'&&(g.coreLoaded||teacher)&&<BudgetView g={vg} readOnly={previewMode||observer} onOpenDocument={id=>navigate('documents',{documentId:id})} onOpenEvents={()=>navigate('events')} onOpenVotes={voteId=>navigate('votes',{voteId})} onOpenStage={stageNo=>navigate('stages',{stageNo})}/>}
     {view==='documents'&&(g.coreLoaded||teacher)&&<DocumentsView g={vg} readOnly={previewMode||observer} focusId={focusFormalId} createTemplate={currentScreen.templateKey} createStageNo={focusStage} onSelectDocument={rememberDocument} onOpenBudget={()=>navigate('budget')} onOpenVotes={voteId=>navigate('votes',{voteId})}/>}
     {view==='grades'&&(g.coreLoaded||teacher)&&<GradesView g={vg} previewUserId={previewMode&&teacher&&previewStudent?.kind==='student'&&previewStudent.user_id!==GENERIC_STUDENT?previewStudent.user_id:undefined} onOpenProfile={navigateProfile}/>}
     {view==='actions'&&(g.coreLoaded||teacher)&&<PoliticalWallView g={vg} readOnly={previewMode||observer} focusPending={true} onOpenVotes={voteId=>navigate('votes',voteId?{voteId}:undefined)} onOpenDocument={id=>navigate('documents',{documentId:id})} onNavigate={navigate}/>}
     {view==='profile'&&(g.coreLoaded||teacher)&&<ProfileView g={vg} targetUserId={selectedProfileId} readOnly={previewMode||observer} onStartTutorial={beginTour} previewAchievementsUserId={teacher&&previewMode&&previewStudent?.kind==='student'&&previewStudent.user_id!==GENERIC_STUDENT?previewStudent.user_id:undefined} onOpenProfile={navigateProfile} onOwnProfile={()=>{setSelectedProfileId('');navigate('profile')}} setupStatus={setupStatus} setupNotice={onboardingNotice} setupFocusVersion={setupFocusVersion} onProfileChanged={()=>void loadProfileSetup()} onFinishSetup={()=>void completeOnboarding()} pendingBlitz={pendingBlitz}/>}
     {view==='events'&&(g.coreLoaded||teacher)&&<EventWorkspace g={vg} readOnly={previewMode||observer}/>}
     {view==='teacher'&&teacher&&!previewMode&&<TeacherView g={g} onStartTutorial={beginTour} onNavigate={destination=>navigate(destination)} onOpenProcesses={()=>navigate('actions')} onOpenStages={stageNo=>navigate('stages',{stageNo})}
       onOpenChat={channelId=>{g.setChannelId(channelId);g.setChatOpen(true)}}/>}
    </main>
   </div>

   {!CHAT_PAUSED&&chatOpen&&<ChatPanel g={vg} readOnly={previewMode||observer||!!previewGuest} expandOnOpen={expandChatFromTop} draft={chatDrafts[chatDraftKey]||''} onDraftChange={text=>setChatDrafts(current=>({...current,[chatDraftKey]:text}))} onOpenMember={uid=>{g.setChatOpen(false);navigateProfile(uid)}}/>}
  </div></TeacherNavigationProvider>

  {mobileMenuOpen&&<div className="mobileMoreBackdrop" onClick={()=>setMobileMenuOpen(false)}>
   <section ref={mobileDialogRef} tabIndex={-1} className="mobileMoreSheet" role="dialog" aria-modal="true" onClick={e=>e.stopPropagation()} aria-label="Все разделы">
    <header><div><small>НАВИГАЦИЯ</small><b>Все разделы игры</b></div><IconAction onClick={()=>setMobileMenuOpen(false)} label="Закрыть меню"/></header>
    <div className="mobileAllGrid">{teacher&&!previewMode&&<button type="button" onClick={openTeacherGameChooser}><Landmark aria-hidden="true"/><span>Мои игры</span></button>}{nav.map(([k,label])=><button key={k} type="button" aria-current={view===k?'page':undefined} className={view===k?'active':''} data-tour-view={k} onClick={()=>navigate(k,undefined,false,true)}>{navIcon(k)}<span>{label}</span></button>)}<button type="button" data-tour-view="chat" className={chatOpen?'active':''} disabled={CHAT_PAUSED} title={CHAT_PAUSED?'Чат временно приостановлен':'Открыть чат'} aria-haspopup="dialog" onClick={()=>{setMobileMenuOpen(false);toggleTourChat()}}><span className="mobileMenuChatIcon"><MessageCircle aria-hidden="true"/>{g.chatUnreadCount>0&&<i className={g.chatMentionCount>0?'hasMention':''}>{g.chatUnreadCount>99?'99+':g.chatUnreadCount}</i>}</span><span>Чат</span></button></div>
    <footer className="mobileAccount"><div><b>{shownMe.full_name}</b><span title={completeRoleTitle}>{completeRoleTitle}</span></div>{previewMode?<button className="secondary" onClick={()=>{setViewAs('');setMobileMenuOpen(false)}}>К преподавателю</button>:<button className="secondary" onClick={logout}><LogOut aria-hidden="true"/>Выйти</button>}</footer>
   </section>
  </div>}
  {shareUrl&&<div className="eventCaseBackdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setShareUrl('')}}>
   <section className="eventCaseModal" ref={shareDialog} role="dialog" tabIndex={-1} aria-modal="true" aria-label="Ссылка и QR-код на текущий раздел">
    <header className="eventModalHeader"><h2>Поделиться разделом</h2><button type="button" className="secondary" onClick={()=>setShareUrl('')}>Закрыть</button></header>
    <div className="eventModalBody gosShareModalBody">
     <img width={192} height={192} alt="QR-код ссылки на текущий раздел ГОС.ID" src={'https://api.qrserver.com/v1/create-qr-code/?size=192x192&data='+encodeURIComponent(shareUrl)}/>
     <div className="gosShareLinkList">
      <div className="gosShareLinkRow">
       <label htmlFor="gos-share-section">Основная ссылка на раздел</label>
       <div className="gosShareLinkControl">
        <input id="gos-share-section" aria-label="Основная ссылка на текущий раздел" readOnly value={shareUrl} onFocus={e=>e.target.select()}/>
        <button type="button" className="secondary" onClick={()=>void copySharedLink(shareUrl,'section')}>Копировать</button>
       </div>
      </div>
      <div className="gosShareLinkRow">
       <label htmlFor="gos-share-profile">Приглашение в игру · Мой профиль</label>
       <div className="gosShareLinkControl">
        <input id="gos-share-profile" aria-label="Пригласительная ссылка в личный профиль участника" readOnly value={inviteUrl} onFocus={e=>e.target.select()}/>
        <button type="button" className="primary" onClick={()=>void copySharedLink(inviteUrl,'profile')}>Копировать</button>
       </div>
       <p className="gosShareLinkHint">Обычная ссылка: открывает личный профиль при действующем доступе. Для ранее удалённого студента преподаватель создаёт персональную ссылку в разделе «Участники и доступ».</p>
      </div>
     </div>
     {shareNotice&&<p className="gosShareNotice" role="status">{shareNotice}</p>}
    </div>
   </section>
  </div>}
  {tourMode==='choice'&&!introOpen&&!previewMode&&<div className="tourChoiceBackdrop">
    <section ref={tourChoiceDialogRef} role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby="tour-choice-title" className="tourChoice">
     <small>ГОС.ID · НАЧАЛО РАБОТЫ</small>
     <h2 id="tour-choice-title">Познакомимся с Республикой?</h2>
     <p>Пролог закончился. Предлагаем пройти интерактивное обучение: интерфейс затемнится, а подсказки по очереди покажут основные разделы. Нажимайте на выделенные кнопки, чтобы открыть их и перейти к следующему шагу.</p>
     <p>После экскурсии вы завершите оформление профиля. Если пропустите экскурсию, профиль всё равно потребуется заполнить. Обучение можно повторить в любой момент через личный профиль.</p>
     <div className="tourChoiceActions"><button type="button" className="tourStart" onClick={beginTour}>Пройти обучение</button><button type="button" className="tourLater" onClick={skipTour}>Пропустить</button></div>
     <span className="tourChoiceNote">Экскурсия не меняет игровые данные, оценки и решения.</span>
    </section>
   </div>}
  {tourMode==='tour'&&!introOpen&&!previewMode&&<GuidedTour key={mobileMenuOpen?'all-sections':'navigation'} step={getTourSteps(!!teacher)[tourIndex]} index={tourIndex} total={getTourSteps(!!teacher).length} onSkip={skipTour} onFallback={(target:TourTarget)=>target==='chat'?toggleTourChat():navigate(target,undefined,true,true)}/>}
  {showSetupWelcome&&setupStatus&&<div className="profileSetupBackdrop">
    <section ref={setupDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="profile-setup-title" aria-describedby="profile-setup-description" className="profileSetupWelcome">
     <div className="profileSetupWelcomeIcon"><UserRound size={26} aria-hidden="true"/></div>
     <small className="profileSetupEyebrow">ГОС.ID · ПЕРВОЕ ЗНАКОМСТВО</small>
     <h2 id="profile-setup-title">Первое знакомство с Республикой</h2>
     <p id="profile-setup-description">Подготовьте личный профиль участника: заполните обязательные сведения, подтвердите почту и установите пароль.</p>
     <div className="profileSetupProgress"><span>Заполнено {PROFILE_SETUP_FIELDS.length-setupStatus.missing.length} из {PROFILE_SETUP_FIELDS.length}</span><div className="profileSetupProgressTrack"><i style={{width:String((PROFILE_SETUP_FIELDS.length-setupStatus.missing.length)/PROFILE_SETUP_FIELDS.length*100)+'%'}}/></div></div>
     <div className="profileSetupChecklist">{PROFILE_SETUP_FIELDS.map(field=><span key={field} className={!setupStatus.missing.includes(field)?'isDone':''}><span aria-hidden="true">{setupStatus.missing.includes(field)?'○':'✓'}</span>{PROFILE_SETUP_LABELS[field]}</span>)}</div>
     {(onboardingNotice||introSyncError)&&<p role="alert" className="profileSetupModalError">{onboardingNotice||introSyncError}</p>}
     <button type="button" className="primary profileSetupStart" disabled={setupPromptBusy} onClick={()=>void goToIncompleteProfile()}>{setupPromptBusy?'Открываем профиль…':'Перейти к заполнению'}</button>
    </section>
   </div>} <BlitzOverlay gameId={gameId} userId={me.user_id} stageKey={g.currentStage?g.currentStage.stage_no+':'+g.currentStage.status+':'+(g.currentStage.opened_at||''):''} enabled={g.coreLoaded&&me?.kind==='student'&&!previewMode&&!introOpen&&!onboardingRequired&&tourMode==='idle'&&!stageComicOpen}/>
  <AchievementCelebration gameId={gameId} userId={me?.user_id} enabled={g.coreLoaded&&me?.kind==='student'&&!previewMode&&!introOpen&&!stageComicOpen}/>
  <StageComics key={gameId+':'+me?.user_id} gameId={gameId} userId={me?.user_id||''} stages={g.stages} enabled={g.coreLoaded&&!g.loading&&!previewMode&&!introOpen&&!onboardingRequired&&tourMode==='idle'} onOpenChange={setStageComicOpen}/>
  <RepublicComic gameId={gameId} intro open={introOpen} onClose={()=>void finishIntro()}/>
  <MobileDock items={dockItems} activeView={view} storageKey={'gos-sims-dock:'+shownMe.user_id+(teacher&&!previewMode?':teacher':':student')} editing={mobileDockEditing} setEditing={setMobileDockEditing} tourTarget={tourMode==='tour'?getTourSteps(!!teacher)[tourIndex]?.target:undefined} onNavigate={k=>{if(k==='profile')setSelectedProfileId('');navigate(k,undefined,false,true)}} onChat={()=>{setMobileMenuOpen(false);toggleTourChat()}} chatOpen={chatOpen} chatPaused={CHAT_PAUSED} chatUnreadCount={previewMode?0:g.chatUnreadCount} chatMentionCount={previewMode?0:g.chatMentionCount} allOpen={mobileMenuOpen} onAll={()=>{setChatOpen(false);setMobileMenuOpen(true)}}/></div>;
}
