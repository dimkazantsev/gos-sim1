'use client';
import '../../app/2026-bill-dossier-design.css';
import {userError} from '@/lib/userError';
import {useEffect,useMemo,useRef,useState} from 'react';
import {supabase} from '@/lib/supabase';
import {resolveStoredAsset} from '@/lib/resolveStoredAsset';
import {createScopedSignedAssetCache} from './scopedSignedAssetCache';
import {createDocumentMetadataCache} from './documentMetadataCache';
import type {ReturnTypeRepublic} from './viewTypes';
import type {FormalDocument} from './types';
import {FORMAL_SUBJECTS,FORMAL_TYPES,inferFormal,formalSignature,ownerLabel,formalDocumentTypeLabel,formalDocumentTitle,formalSubjectDisplayLabel} from './formalInstitutions';
import {chairVotingBodies,canReferenceVoteDocument,referenceDocumentMatchesBody,chairReferencePreset,votePresetForDocument} from './proceduralVoting';
import {documentSigningAuthority} from './documentSignerTitle';
import {ArrowLeft,BookOpen,CheckCircle2,ChevronDown,CircleAlert,CircleDot,Clock3,ClipboardList,FilePlus2,FileText,Paperclip,Plus,Printer,Route,Search,Trash2,Undo2,Upload,Vote,X,XCircle} from 'lucide-react';
import StyledSelect from '../ui/StyledSelect';
import DocumentPaper from './DocumentPaper';
import {printOfficialDocument} from './officialDocumentPrint';
import BudgetDocumentAnnex from './BudgetDocumentAnnex';
import {DOCUMENT_TEMPLATES} from './documentTemplates';
import {actingOfficeOptions} from './contextualOffices';
import {useSavedGameState,savedChoice,savedString,savedBoolean} from './useSavedGameState';
import {DocumentTools,DocumentInbox,type DocumentAccess} from './DocumentTools';
import CivicDiscussion from './CivicDiscussion';
import CloudDocumentPicker from './CloudDocumentPicker';
import BillAmendmentsPanel,{type BillAmendmentGate} from './BillAmendmentsPanel';
import BudgetLawAmendmentsPanel from './BudgetLawAmendmentsPanel';
import {useGameTableSync} from './useGameTableSync';

function typeLabel(key:string){return formalDocumentTypeLabel(key)}
function shortDate(v:string){return new Date(v).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'})}
function fmtDateTime(v:string){return new Date(v).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})}
function statusTone(code:string){if(['published','signed','adopted'].includes(code))return 'ok';if(['rejected','revision'].includes(code))return 'bad';if(code==='draft')return 'draft';return 'progress'}
type BillProfile={document_id:string;requires_financial_justification:boolean;requires_government_opinion:boolean;committee_key:string|null;representative_user_id:string|null;note:string|null};
type BillFile={id:string;document_id:string;file_kind:string;title:string;storage_path:string;file_name:string;status:'submitted'|'accepted'|'revision';note:string|null;url?:string|null};
type BillConclusion={document_id:string;rapporteur_user_id:string|null;legal_compliance:string;internal_logic:string;affected_acts_completeness:string;recommendation:'draft'|'proceed'|'return'|'reject';finalized:boolean};
type BillReadiness={submission_ready:boolean;committee_ready:boolean;issues:string[];review_issues:string[];required_files:string[];committee_key:string|null;committee_recommendation:string|null;committee_finalized:boolean};
type BudgetPreliminaryReview={document_id:string;documents_compliant:boolean;sent_to_all_committees:boolean;accounts_chamber_reviewed:boolean;committee_conclusion:string;decision:'draft'|'accept'|'return';note:string|null;updated_at:string};
type SupportDocument={id:string;document_id:string;stage_code:string;category:string;title:string;note:string|null;storage_path:string|null;file_name:string|null;mime_type:string|null;file_size:number|null;created_by:string|null;created_at:string;url?:string|null};
const billFileLabels:Record<string,string>={explanatory_note:'Пояснительная записка',affected_acts:'Перечень затрагиваемых актов',financial_economic:'Финансово-экономическое обоснование',government_opinion:'Заключение Правительства РФ',collegial_decision:'Решение коллегиального субъекта о внесении',other_review:'Отзыв иного субъекта законодательной инициативы'};
const supportCategoryLabels:Record<string,string>={committee_conclusion:'Заключение комитета',decision:'Решение органа',protocol:'Протокол',opinion:'Заключение / отзыв',letter:'Сопроводительное письмо',review:'Экспертный отзыв',amendment:'Поправки',other:'Иной документ'};
function readableBillIssue(issue:string){
 let text=issue;
 for(const [key,label] of Object.entries(billFileLabels))text=text.replaceAll(key,label);
 return text
  .replace('Не заполнена карточка внесения законопроекта','Не заполнена карточка внесения: выберите профильный комитет и сохраните карточку')
  .replace('Профильный комитет не завершил мотивированное заключение','Профильный комитет ещё не зафиксировал итоговое заключение');
}

type HistoricalRevisionHeader={id:string;revision:number;title:string;created_at:string};
function HistoricalRevisionItem({revision,documentId,canRestore,onRestore}:{revision:HistoricalRevisionHeader;documentId:string;canRestore:boolean;onRestore:(title:string,body:string,revision:number)=>void}){
 const [opened,setOpened]=useState(false),[body,setBody]=useState<string|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const cached=useRef<string|null>(null),pending=useRef<Promise<string|null>|null>(null),active=useRef(true);
 useEffect(()=>{active.current=true;return()=>{active.current=false}},[]);
 function fetchRevisionText():Promise<string|null>{
  if(cached.current!==null)return Promise.resolve(cached.current);
  if(pending.current)return pending.current;
  setLoading(true);setError('');
  const request=Promise.resolve(supabase.from('formal_document_revisions').select('body_text').eq('document_id',documentId).eq('id',revision.id).maybeSingle())
   .then(({data,error:readError})=>{
    if(readError)throw readError;
    if(!data)throw new Error('Редакция недоступна.');
    const value=data.body_text||'';
    cached.current=value;
    if(active.current)setBody(value);
    return value;
   })
   .catch(readError=>{if(active.current)setError(userError(readError));return null})
   .finally(()=>{pending.current=null;if(active.current)setLoading(false)});
  pending.current=request;
  return request;
 }
 return <article><div><b>Редакция {revision.revision}</b><time>{fmtDateTime(revision.created_at)}</time></div><h3>{revision.title}</h3>
  <details onToggle={e=>{setOpened(e.currentTarget.open);if(e.currentTarget.open)void fetchRevisionText()}}>
   <summary>Показать текст редакции</summary>
   {opened&&<p>{loading?'Загрузка текста редакции…':error||body||'Текст отсутствует'}</p>}
  </details>
  {canRestore&&<button type="button" className="secondary" disabled={loading} onClick={()=>void fetchRevisionText().then(value=>{if(value!==null&&active.current)onRestore(revision.title,value,revision.revision)})}>Использовать текст в новой редакции</button>}
 </article>;
}

export default function DocumentsView({g,focusId,createTemplate,createStageNo,onOpenVotes,onSelectDocument,onOpenBudget,readOnly=false,initialDetailTab='text'}:{g:ReturnTypeRepublic;initialDetailTab?:'text'|'procedure';focusId?:string;createTemplate?:string;createStageNo?:number;onOpenVotes:(voteId?:string)=>void;onSelectDocument?:(id?:string)=>void;onOpenBudget?:()=>void;readOnly?:boolean}){
 const {formalDocuments,formalHistory,votes,members,me,teacher,currentStage,createFormalDocument,deleteFormalDocument,advanceFormalDocument,updateFormalDraft,vetoFormalDocument,resolveBudgetConciliation,startBudgetRejectionBranch,createVote}=g;
 const signedAsset=useMemo(()=>createScopedSignedAssetCache(async path=>{
  const location=resolveStoredAsset('game-assets',path);
    const {data,error}=await supabase.storage.from(location.bucket).createSignedUrl(location.path,3600);
  return error?null:data?.signedUrl||null;
 }),[g.game?.id,me?.user_id]);
 const [mode,setMode]=useSavedGameState<'registry'|'create'>(g.game?.id,g.me?.user_id,'documents-mode','registry',savedChoice('registry','create')),[selectedId,setSelectedId,documentSelectionHydrated]=useSavedGameState(g.game?.id,g.me?.user_id,'documents-selected',focusId||'',savedString),[query,setQuery]=useState(''),[filterSubject,setFilterSubject]=useState(''),[filterStatus,setFilterStatus]=useState(''),[sortOrder,setSortOrder]=useState('updated');
 const [detailOpen,setDetailOpen,documentDetailHydrated]=useSavedGameState(g.game?.id,g.me?.user_id,'documents-detail',!!focusId,savedBoolean),[detailTab,setDetailTab]=useSavedGameState<'text'|'procedure'|'package'>(g.game?.id,g.me?.user_id,'documents-tab',initialDetailTab,savedChoice('text','procedure','package'));
 const [detailReturn,setDetailReturn]=useState<'registry'|'create'>('registry');
 const [scrollOpenedDocument,setScrollOpenedDocument]=useState(false);
 const [title,setTitle]=useState(''),[body,setBody]=useState(''),[subjectKey,setSubjectKey]=useState('gd_deputy'),[docType,setDocType]=useState('fz_bill'),[file,setFile]=useState<File|null>(null),[extracting,setExtracting]=useState(false),[recognized,setRecognized]=useState(''),[busy,setBusy]=useState(false);
 const [templateKey,setTemplateKey]=useState('fz_bill'),[issuer,setIssuer]=useState(''),[place,setPlace]=useState('Москва'),[actingOfficeChoice,setActingOfficeChoice]=useState('');
 const [editing,setEditing]=useState(false),[editTitle,setEditTitle]=useState(''),[editBody,setEditBody]=useState('');
 const [documentAccess,setDocumentAccess]=useState<DocumentAccess|null>(null),[accessError,setAccessError]=useState(''),[editNote,setEditNote]=useState(''),[editRevision,setEditRevision]=useState(1);
 const activeRoles=useMemo(()=>(g.officeAssignments||[]).filter(o=>o.user_id===me?.user_id&&o.status==='active').map(o=>o.role_title),[g.officeAssignments,me?.user_id]);
 const [subjectPermissions,setSubjectPermissions]=useState<string[]|null>(null),[revisions,setRevisions]=useState<HistoricalRevisionHeader[]>([]);
 // Revisions are immutable; permission tools are intentionally never cached.
 // Replace the cache when the game, user, role or readonly context changes.
 const revisionHeaders=useMemo(()=>createDocumentMetadataCache<HistoricalRevisionHeader[]>(),
  [g.game?.id,me?.user_id,me?.role_title,readOnly,activeRoles.join('|')]);
 const [billProfile,setBillProfile]=useState<BillProfile|null>(null),[billFiles,setBillFiles]=useState<BillFile[]>([]),[billConclusion,setBillConclusion]=useState<BillConclusion|null>(null),[billReadiness,setBillReadiness]=useState<BillReadiness|null>(null);
 const [billFinancial,setBillFinancial]=useState(false),[billGovernmentOpinion,setBillGovernmentOpinion]=useState(false),[billCommittee,setBillCommittee]=useState(''),[billRepresentative,setBillRepresentative]=useState(''),[billNote,setBillNote]=useState('');
 const [billFileKind,setBillFileKind]=useState('explanatory_note'),[billFile,setBillFile]=useState<File|null>(null),[billReviewNote,setBillReviewNote]=useState<Record<string,string>>({}),[billDossierOpen,setBillDossierOpen]=useState(false);
 const [createBillFinancial,setCreateBillFinancial]=useState(false),[createBillGovernmentOpinion,setCreateBillGovernmentOpinion]=useState(false),[createBillCommittee,setCreateBillCommittee]=useState(''),[createBillRepresentative,setCreateBillRepresentative]=useState(''),[createBillNote,setCreateBillNote]=useState('');
 const [createBillFiles,setCreateBillFiles]=useState<Record<string,File|null>>({});
 const [committeeRapporteur,setCommitteeRapporteur]=useState(''),[committeeLegal,setCommitteeLegal]=useState(''),[committeeLogic,setCommitteeLogic]=useState(''),[committeeActs,setCommitteeActs]=useState(''),[committeeRecommendation,setCommitteeRecommendation]=useState<'draft'|'proceed'|'return'|'reject'>('draft');
 const [budgetReview,setBudgetReview]=useState<BudgetPreliminaryReview|null>(null),[budgetDocsOk,setBudgetDocsOk]=useState(false),[budgetDistributed,setBudgetDistributed]=useState(false),[budgetAccounts,setBudgetAccounts]=useState(false),[budgetConclusion,setBudgetConclusion]=useState(''),[budgetDecision,setBudgetDecision]=useState<'draft'|'accept'|'return'>('draft'),[budgetReviewNote,setBudgetReviewNote]=useState('');
 const [localRefresh,setLocalRefresh]=useState(0);
 const [vetoSfNote,setVetoSfNote]=useState('');
 const [cutoffSfNote,setCutoffSfNote]=useState('');
 const [billAmendmentGate,setBillAmendmentGate]=useState<BillAmendmentGate|null>(null);
 const [institutionSigners,setInstitutionSigners]=useState<{required:{user_id:string;office:string;display_name?:string|null;signed:boolean;facsimile_url?:string|null}[];can_sign:boolean}|null>(null);
 const [documentSignatures,setDocumentSignatures]=useState<{id:string;signer_id:string;signed_at:string;history_id:number;url:string|null}[]>([]);
 const [supportDocuments,setSupportDocuments]=useState<SupportDocument[]>([]),[supportCategory,setSupportCategory]=useState('opinion'),[supportTitle,setSupportTitle]=useState(''),[supportNote,setSupportNote]=useState(''),[supportFile,setSupportFile]=useState<File|null>(null),[supportFormOpen,setSupportFormOpen]=useState(false);

 const editorScope=JSON.stringify([g.game?.id,me?.user_id,readOnly]),scope=useRef(editorScope),alive=useRef(true),extractionRequest=useRef(0),extractionAbort=useRef<AbortController|null>(null);
 const draftFields=useRef({title,body}),draftVersions=useRef({title:0,body:0,requisites:0});
 const dossierDirty=useRef({profile:0,committee:0,budget:0}),dossierSaved=useRef({profile:0,committee:0,budget:0}),selectedDocument=useRef('');
 scope.current=editorScope;draftFields.current={title,body};
 function cancelExtraction(){extractionRequest.current++;extractionAbort.current?.abort();extractionAbort.current=null;setExtracting(false)}
 function changeTitle(value:string){draftVersions.current.title++;draftFields.current.title=value;setTitle(value)}
 function changeBody(value:string){draftVersions.current.body++;draftFields.current.body=value;setBody(value)}
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;extractionRequest.current++;extractionAbort.current?.abort()}},[]);
 useEffect(()=>{cancelExtraction();setBusy(false);setTitle('');setBody('');setFile(null);setRecognized('');setEditing(false);setEditTitle('');setEditBody('');setEditNote('');setIssuer('');setActingOfficeChoice('');setPlace('Москва');setSubjectKey('gd_deputy');setDocType('fz_bill');setDocumentAccess(null);setSubjectPermissions(null);setCommitteeUnits([]);resetPreparedBillPackage()},[editorScope]);

 const role=[me?.role_title||'',...activeRoles].join(' ').toLowerCase();
 const availableSubjects=useMemo(()=>subjectPermissions?FORMAL_SUBJECTS.filter(s=>subjectPermissions.includes(s.key)):teacher?FORMAL_SUBJECTS:FORMAL_SUBJECTS.filter(s=>s.roleHints.some(h=>role.includes(h))),[teacher,role,subjectPermissions]);
 const officeOptions=actingOfficeOptions(g,subjectKey);
 const actingOffice=officeOptions.find(x=>x.value===actingOfficeChoice)||officeOptions[0];
 const createType=FORMAL_TYPES.find(x=>x.key===docType),creatingBill=createType?.workflow==='bill';
 const createBillRepresentativeRequired=['government','sf','region','ks','vs'].includes(subjectKey);
 const createBillRequiredKinds=['explanatory_note','affected_acts',...(createBillFinancial?['financial_economic']:[]),...(createBillGovernmentOpinion?['government_opinion']:[]),...(createBillRepresentativeRequired?['collegial_decision']:[])];
 const createBillPreparedCount=createBillRequiredKinds.filter(k=>!!createBillFiles[k]).length;
 const createBillReady=!!createBillCommittee&&(!createBillRepresentativeRequired||!!createBillRepresentative)&&createBillPreparedCount===createBillRequiredKinds.length;
 const createDocumentReady=title.trim().length>=3&&(body.trim().length>=20||!!file);
 const createRequisitesReady=!!subjectKey&&!!docType&&issuer.trim().length>=2&&place.trim().length>=2;
 const createFinalReady=creatingBill?createBillReady:createDocumentReady&&createRequisitesReady;
 const subjectsRequest=useRef(0);
 useGameTableSync(readOnly||mode!=='create'?undefined:g.game?.id,['game_office_assignments','game_members','institution_assignments','institution_units','game_stages'],async()=>{
  if(!g.game?.id)return;
  const ticket=++subjectsRequest.current,requestedScope=editorScope;
  const r=await supabase.rpc('get_formal_subjects',{p_game_id:g.game.id});
  if(alive.current&&ticket===subjectsRequest.current&&scope.current===requestedScope&&!r.error&&Array.isArray(r.data))setSubjectPermissions(r.data);
 },editorScope+':'+(me?.role_title||'')+':'+activeRoles.join('|'),undefined,750,120000);
 const filtered=useMemo(()=>formalDocuments.filter(d=>{
  const q=query.trim().toLowerCase();
  const voting=votes.some(v=>v.formal_document_id===d.id&&v.status==='open');
  const statusOk=!filterStatus
   ||filterStatus==='__voting__'&&voting
   ||filterStatus==='__active__'&&!['published','rejected'].includes(d.status_code)
   ||filterStatus==='__accepted__'&&['published','signed','adopted'].includes(d.status_code)
   ||(!filterStatus.startsWith('__')&&d.status_code===filterStatus);
  return(!q||[d.registry_no,formalDocumentTitle(d.title,d.doc_type),formalSubjectDisplayLabel(d.subject_key,d.subject_label),typeLabel(d.doc_type),d.status_label,members.find(m=>m.user_id===d.author_id)?.full_name,String(d.metadata?.acting_role_name||'')].join(' ').toLowerCase().includes(q))&&(!filterSubject||d.subject_key===filterSubject)&&statusOk
 }).sort((a,b)=>sortOrder==='title'?formalDocumentTitle(a.title,a.doc_type).localeCompare(formalDocumentTitle(b.title,b.doc_type),'ru'):Date.parse(b[sortOrder==='created'?'created_at':'updated_at'])-Date.parse(a[sortOrder==='created'?'created_at':'updated_at'])),[formalDocuments,votes,members,query,filterSubject,filterStatus,sortOrder]);
 // No document-detail RPCs, signed URLs or heavy document body while showing the registry.
 const selectedSummary=useMemo(()=>detailOpen?(filtered.find(d=>d.id===selectedId)||filtered[0]):undefined,[filtered,selectedId,detailOpen]);
 const detailPending=!!selectedSummary&&typeof g.formalDocumentReady==='function'&&!g.formalDocumentReady(selectedSummary.id,selectedSummary.updated_at);
 const selected=detailPending?undefined:selectedSummary;
 const [detailLoadError,setDetailLoadError]=useState('');
 useEffect(()=>{
  setDetailLoadError('');
  if(!detailOpen||!selectedSummary||typeof g.ensureFormalDocument!=='function')return;
  let active=true;
  void g.ensureFormalDocument(selectedSummary.id,selectedSummary.updated_at).then(ok=>{
   if(active&&!ok)setDetailLoadError('Не удалось получить текст документа. Повторите загрузку.');
  });
  return()=>{active=false};
 },[detailOpen,selectedSummary?.id,selectedSummary?.updated_at,g.game?.id,me?.user_id]);
 const billSecondReadingBlocked=!!selected&&['bill','budget'].includes(selected.workflow_key)&&['amendments','reading2'].includes(selected.status_code)&&
  (billAmendmentGate?.documentId!==selected.id||!billAmendmentGate.checked||billAmendmentGate.pending);
 selectedDocument.current=selected?.id||'';
 useEffect(()=>{
  dossierDirty.current={profile:0,committee:0,budget:0};dossierSaved.current={profile:0,committee:0,budget:0};
  setBillProfile(null);setBillFiles([]);setBillConclusion(null);setBillReadiness(null);setBillFinancial(false);setBillGovernmentOpinion(false);setBillCommittee('');setBillRepresentative('');setBillNote('');
  setCommitteeRapporteur('');setCommitteeLegal('');setCommitteeLogic('');setCommitteeActs('');setCommitteeRecommendation('draft');
  setBudgetReview(null);setBudgetDocsOk(false);setBudgetDistributed(false);setBudgetAccounts(false);setBudgetConclusion('');setBudgetDecision('draft');setBudgetReviewNote('');
 },[selected?.id,editorScope]);
 useEffect(()=>{
  setDocumentAccess(null);setAccessError('');setRevisions([]);
  if(!selected?.id)return;
  let active=true;
  const id=selected.id,version=id+':'+selected.updated_at+':'+localRefresh;
  const headers=revisionHeaders(version,async()=>{
   const result=await supabase.from('formal_document_revisions')
    .select('id,revision,title,created_at').eq('document_id',id).order('revision',{ascending:false});
   if(result.error)throw result.error;
   return (result.data||[]) as HistoricalRevisionHeader[];
  }).then(data=>({data,error:null}),error=>({data:null,error}));
  // Keep the access decision fresh on every open, including after a role change.
  void Promise.all([supabase.rpc('get_formal_document_tools',{p_document_id:id}),headers]).then(([a,r])=>{
   if(!active)return;
   if(a.error)setAccessError(userError(a.error));else setDocumentAccess(a.data as DocumentAccess);
   if(!r.error&&r.data)setRevisions(r.data);
  });
  return()=>{active=false};
 },[selected?.id,selected?.updated_at,localRefresh,editorScope,revisionHeaders]);
 useEffect(()=>{
  if(!selected?.id){setDocumentSignatures([]);return}
  let current=true;
  void (async()=>{
   const res=await supabase.from('formal_document_signatures')
    .select('id,signer_id,signed_at,history_id,signature_path').eq('document_id',selected.id).order('signed_at',{ascending:false});
   if(res.error||!current)return;
   const items=await Promise.all((res.data||[]).map(async row=>({
    ...row,url:await signedAsset(row.signature_path)
   })));
   if(current)setDocumentSignatures(items);
  })();
  return()=>{current=false};
 },[selected?.id,selected?.updated_at,formalHistory.length]);
 useEffect(()=>{
  if(!selected?.id){setSupportDocuments([]);return}
  let active=true;
  void (async()=>{
   const r=await supabase.from('formal_support_documents').select('*').eq('document_id',selected.id).order('created_at',{ascending:true});
   if(r.error||!active)return;
   const items=await Promise.all(((r.data||[]) as SupportDocument[]).map(async row=>({...row,url:row.storage_path?await signedAsset(row.storage_path):null})));
   if(active)setSupportDocuments(items);
  })();
  return()=>{active=false};
 },[selected?.id,selected?.updated_at,localRefresh]);
 useEffect(()=>{
  if(!selected?.id||!['gd','ksrf','central_bank'].includes(selected.subject_key)&&!['meeting_agenda','minutes'].includes(selected.doc_type)){setInstitutionSigners(null);return}
  let alive=true;
  void (async()=>{
   try{
    const {data,error}=await supabase.rpc('get_institution_document_signers',{p_document_id:selected.id});
    if(error||!data||!Array.isArray(data.required)){if(alive)setInstitutionSigners(null);return}
    const raw=data.required as {user_id:string;office:string;display_name?:string|null;signed:boolean;facsimile_path?:string|null}[];
    const required=await Promise.all(raw.map(async item=>({
     user_id:item.user_id,office:item.office,display_name:item.display_name,signed:item.signed,
     facsimile_url:item.facsimile_path?await signedAsset(item.facsimile_path):null
    })));
    if(alive)setInstitutionSigners({required,can_sign:!!data.can_sign});
   }catch{if(alive)setInstitutionSigners(null)}
  })();
  return()=>{alive=false};
 },[selected?.id,selected?.updated_at,localRefresh,formalHistory.length,signedAsset]);
 const lastSigned=documentSignatures[0];
 const [committeeUnits,setCommitteeUnits]=useState<{unit_key:string;title:string;head_user_id:string|null}[]>([]);
 // Registry browsing does not require a committee directory. Fetch it only
 // for a bill editor or an opened bill whose committee label is displayed.
 const needsCommitteeUnits=mode==='create'&&!readOnly&&creatingBill||mode==='registry'&&selected?.workflow_key==='bill';
 useEffect(()=>{
  if(!needsCommitteeUnits||!me||!g.game)return;
  let active=true;
  void supabase.from('institution_units').select('unit_key,title,head_user_id').eq('game_id',g.game.id).eq('unit_kind','committee')
   .then(r=>{if(active&&!r.error)setCommitteeUnits(r.data||[])});
  return()=>{active=false};
 },[needsCommitteeUnits,editorScope,me?.role_title,activeRoles.join('|')]);
 const focusedDocumentExists=!!focusId&&formalDocuments.some(d=>d.id===focusId);
 useEffect(()=>{
  if(!documentSelectionHydrated||!documentDetailHydrated||focusId===undefined)return;
  if(!focusId){setDetailOpen(false);setSelectedId('');return;}
  if(focusedDocumentExists){setQuery('');setFilterSubject('');setFilterStatus('');setSelectedId(focusId);setDetailReturn('registry');setDetailOpen(true);setMode('registry')}
 },[focusId,focusedDocumentExists,documentSelectionHydrated,documentDetailHydrated]);
 useEffect(()=>{
  if(!selected||selected.workflow_key!=='bill'){setBillProfile(null);setBillFiles([]);setBillConclusion(null);setBillReadiness(null);return}
  let active=true;const documentId=selected.id,current=()=>active&&alive.current&&scope.current===editorScope&&selectedDocument.current===documentId;
  void (async()=>{
   try{
   const [p,f,cc,r]=await Promise.all([
    supabase.from('bill_submission_profiles').select('*').eq('document_id',selected.id).maybeSingle(),
    supabase.from('bill_package_files').select('*').eq('document_id',selected.id).order('created_at'),
    supabase.from('bill_committee_conclusions').select('*').eq('document_id',selected.id).maybeSingle(),
    supabase.rpc('get_bill_dossier_readiness',{p_document_id:selected.id})
   ]);
   if(!current())return;
   const failed=[p,f,cc,r].find(result=>result.error);if(failed?.error)throw failed.error;
   const bp=(p.data||null) as BillProfile|null;setBillProfile(bp);
   if(dossierDirty.current.profile===dossierSaved.current.profile){setBillFinancial(!!bp?.requires_financial_justification);setBillGovernmentOpinion(!!bp?.requires_government_opinion);setBillCommittee(bp?.committee_key||'');setBillRepresentative(bp?.representative_user_id||'');setBillNote(bp?.note||'')}
   if(!f.error){
    const rows=(f.data||[]) as BillFile[];
    const withUrls=await Promise.all(rows.map(async x=>({...x,url:await signedAsset(x.storage_path)})));
    if(!current())return;
    setBillFiles(withUrls);
   }
   const bc=(cc.data||null) as BillConclusion|null;setBillConclusion(bc);
   if(dossierDirty.current.committee===dossierSaved.current.committee){setCommitteeRapporteur(bc?.rapporteur_user_id||'');setCommitteeLegal(bc?.legal_compliance||'');setCommitteeLogic(bc?.internal_logic||'');setCommitteeActs(bc?.affected_acts_completeness||'');setCommitteeRecommendation(bc?.recommendation||'draft')}
   if(!r.error)setBillReadiness(r.data as BillReadiness);
   }catch(error){if(current())g.setError(error)}
  })();
  return()=>{active=false};
 },[selected?.id,selected?.updated_at,localRefresh,editorScope]);
 useEffect(()=>{
  if(!selected||selected.workflow_key!=='budget'){setBudgetReview(null);return}
  let active=true;const documentId=selected.id,current=()=>active&&alive.current&&scope.current===editorScope&&selectedDocument.current===documentId;
  void Promise.resolve(supabase.from('budget_preliminary_reviews').select('*').eq('document_id',selected.id).maybeSingle()).then(r=>{
   if(!current())return;
   if(r.error){g.setError(r.error);return}
   const x=(r.data||null) as BudgetPreliminaryReview|null;setBudgetReview(x);
   if(dossierDirty.current.budget===dossierSaved.current.budget){setBudgetDocsOk(!!x?.documents_compliant);setBudgetDistributed(!!x?.sent_to_all_committees);setBudgetAccounts(!!x?.accounts_chamber_reviewed);setBudgetConclusion(x?.committee_conclusion||'');setBudgetDecision(x?.decision||'draft');setBudgetReviewNote(x?.note||'')}
  }).catch(error=>{if(current())g.setError(error)});
  return()=>{active=false};
 },[selected?.id,selected?.updated_at,localRefresh,editorScope]);

 useEffect(()=>{if(!createTemplate||readOnly)return;const t=DOCUMENT_TEMPLATES.find(x=>x.key===createTemplate);if(!t)return;cancelExtraction();setTemplateKey(t.key);setTitle(t.title);setBody(t.body);setDocType(t.docType);setSubjectKey(t.subject);setFile(null);setRecognized('Образец для этапа '+(createStageNo||currentStage?.stage_no||1)+'. Проверьте субъект и заполните поля в квадратных скобках.');setDetailOpen(false);setMode('create')},[createTemplate,createStageNo,readOnly]);
 const history=selected?formalHistory.filter(h=>h.document_id===selected.id).slice().reverse():[];
 const author=selected?members.find(m=>m.user_id===selected.author_id):undefined;
 const subject=selected?FORMAL_SUBJECTS.find(s=>s.key===selected.subject_key):undefined;
 const personalSigner=selected&&['gd_deputy','sf_member','region','ks','vs'].includes(selected.subject_key);
 const attributedUser=selected?.metadata?.acting_user_id?members.find(m=>m.user_id===String(selected.metadata.acting_user_id)):undefined;
 const signatureHolder=selected?(attributedUser||(personalSigner?author:(members.find(m=>subject?.roleHints.some(h=>(m.role_title||'').toLowerCase().includes(h)))||author))):undefined;
 const signature=selected?formalSignature(selected.subject_key,signatureHolder?.full_name||author?.full_name||'________________'):null;

 function canDeleteDocument(doc:FormalDocument){return !readOnly&&!!me&&(teacher||(doc.doc_type!=='bank_rate_decision'&&doc.metadata?.cutoff_price_proposal!==true&&doc.author_id===me.user_id))}
 async function removeRegistryDocument(doc:FormalDocument){
  if(busy||!canDeleteDocument(doc))return;
  const warning=teacher?'Удалить документ «'+formalDocumentTitle(doc.title,doc.doc_type)+'»? Связанные открытые голосования будут отменены. Завершённые голосования и уже применённые игровые последствия сохранятся.':'Удалить этот НПА? История документа и связанные записи будут удалены.';
  if(!confirm(warning))return;setBusy(true);
  try{const ok=await deleteFormalDocument(doc.id);if(ok&&selectedId===doc.id){setSelectedId('');setDetailOpen(false);onSelectDocument?.();setEditing(false);}}finally{setBusy(false)}
 }
 function canManage(doc:FormalDocument){
  if(doc.status_code==='sf'&&doc.current_owner_key==='sf'&&['bill','budget'].includes(doc.workflow_key))return false;
  if(doc.id===selected?.id&&documentAccess)return !readOnly&&documentAccess.can_manage;
  if(readOnly||!me)return false;if(doc.current_owner_key==='author')return doc.author_id===me.user_id;if(teacher)return false;
  const rt=role;
  if(doc.current_owner_key==='president')return rt.includes('президент');
  if(doc.current_owner_key==='gd')return rt.includes('депутат')||(rt.includes('государственн')&&rt.includes('дум'));
  if(doc.current_owner_key==='gd_staff'||doc.current_owner_key==='gd_council')return (rt.includes('председател')&&rt.includes('дум'))||(rt.includes('совет')&&rt.includes('дум'));
  if(doc.current_owner_key==='committee')return rt.includes('комитет')||rt.includes('депутат');
  if(doc.current_owner_key==='sf')return rt.includes('совет федерац')||rt.includes('сенатор');
  if(doc.current_owner_key==='government')return rt.includes('правительств')||rt.includes('министр');
  if(doc.current_owner_key==='ministry')return rt.includes('министр')||rt.includes('министерств');
  if(doc.current_owner_key==='municipality')return rt.includes('муницип')||rt.includes('глава города')||rt.includes('администрац');
  return false;
 }

 // Visibility in the teacher's student preview is not an authorization check.
 // The normal RPC is bound to the actual session (the teacher), not g.me.
 // Use already-loaded assignments, never grant or execute actions here.
 function canPreviewManage(doc:FormalDocument){
  if(!readOnly||me?.kind!=='student'||me.roster_archived_at)return false;
  if(['rejected','superseded','withdrawn'].includes(doc.status_code)||doc.doc_type==='bank_rate_decision')return false;
  if(doc.status_code==='sf'&&doc.current_owner_key==='sf'&&['bill','budget'].includes(doc.workflow_key))return false;
  if(doc.current_owner_key==='author')return doc.author_id===me.user_id;
  return [me.role_title||'',...activeRoles].some(value=>{
   const rt=value.toLowerCase();
   switch(doc.current_owner_key){
    case 'gd_staff':return rt.includes('председател')&&rt.includes('дум');
    case 'gd_council':return (rt.includes('председател')||rt.includes('совет'))&&rt.includes('дум');
    case 'gd':return rt.includes('депутат')||(rt.includes('государственн')&&rt.includes('дум'));
    case 'committee':return rt.includes('комитет')||rt.includes('депутат');
    case 'president':return rt.includes('президент');
    case 'sf':return rt.includes('совет федерац')||rt.includes('сенатор');
    case 'government':return rt.includes('правительств')||rt.includes('министр');
    case 'ministry':return rt.includes('министр')||rt.includes('министерств');
    case 'municipality':return rt.includes('муницип')||rt.includes('глава города')||rt.includes('администрац');
    case 'ksrf':return rt.includes('ксрф');
    case 'ks':return rt.includes('конституционн')&&rt.includes('суд');
    case 'vs':return rt.includes('верховн')&&rt.includes('суд');
    case 'region':return rt.includes('законодательн')||rt.includes('регион');
    default:return false;
   }
  });
 }
 const canSeeManagement=(doc:FormalDocument)=>readOnly?canPreviewManage(doc):canManage(doc);

 function applyInference(nextBody=body,nextTitle=title){
  draftVersions.current.requisites++;
  const found=inferFormal(nextBody,nextTitle,me?.role_title);
  if(teacher||availableSubjects.some(s=>s.key===found.subject.key))setSubjectKey(found.subject.key);else if(availableSubjects[0])setSubjectKey(availableSubjects[0].key);
  setDocType(found.type.key);setRecognized('Распознано: '+found.type.label+' · '+found.subject.short);
 }

 async function extractFile(next:File){
  if(readOnly||busy)return;
  cancelExtraction();
  const version=++extractionRequest.current,controller=new AbortController(),fields={...draftVersions.current};
  extractionAbort.current=controller;
  const current=()=>alive.current&&scope.current===editorScope&&extractionRequest.current===version;
  setFile(next);setExtracting(true);setRecognized('');
  try{
   const fd=new FormData();fd.append('file',next);
   const session=await supabase.auth.getSession();
   if(!current())return;
   if(!session.data.session){setRecognized('Войдите в игру для распознавания документа. Файл можно прикрепить вручную.');return}
   if(session.data.session.user?.id&&session.data.session.user.id!==me?.user_id){setRecognized('Учётная запись изменилась. Откройте документ заново.');return}
   const res=await fetch((process.env.NEXT_PUBLIC_GAME_API_ORIGIN||'')+'/api/extract-document',{method:'POST',headers:{Authorization:'Bearer '+session.data.session.access_token},body:fd,signal:controller.signal});const data=await res.json();
   if(!current())return;
   if(!res.ok){setRecognized(data.error||'Не удалось распознать текст. Файл всё равно можно прикрепить.');return}
   const baseTitle=draftFields.current.title||next.name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ');
   if(!draftFields.current.title&&draftVersions.current.title===fields.title){draftFields.current.title=baseTitle;setTitle(baseTitle)}
   const extracted=typeof data.text==='string'?data.text:'';
   const bodyUnchanged=draftVersions.current.body===fields.body,requisitesUnchanged=draftVersions.current.requisites===fields.requisites;
   if(extracted&&bodyUnchanged){draftFields.current.body=extracted;setBody(extracted)}
   if(!bodyUnchanged){setRecognized('✓ Файл прикреплён. Введённый текст сохранён. Для проверки реквизитов нажмите «Распознать реквизиты».');return}
   if(!requisitesUnchanged){setRecognized(extracted?'✓ Текст извлечён. Введённые реквизиты сохранены.':'✓ Файл прикреплён. Введённые реквизиты сохранены.');return}
   const found=inferFormal(extracted,baseTitle,me?.role_title);
   if(teacher||availableSubjects.some(s=>s.key===found.subject.key))setSubjectKey(found.subject.key);else if(availableSubjects[0])setSubjectKey(availableSubjects[0].key);
   setDocType(found.type.key);
   setRecognized(extracted?('✓ Текст извлечён'+(data.pages?' · '+data.pages+' стр.':'')+' · '+found.type.label+' · '+found.subject.short):('✓ Файл прикреплён · предварительно: '+found.type.label+' · '+found.subject.short+'. Вставьте текст ниже для точного распознавания.'));
  }catch(e){if(current()&&!controller.signal.aborted)setRecognized(userError(e)||'Ошибка распознавания')}
  finally{if(current()){extractionAbort.current=null;setExtracting(false)}}
 }

 function chooseSubject(key:string){draftVersions.current.requisites++;setSubjectKey(key);const s=FORMAL_SUBJECTS.find(x=>x.key===key);if(s){const current=FORMAL_TYPES.find(x=>x.key===docType);if(!current||current.workflow==='generic'||current.key==='other')setDocType(s.defaultType)}}

 async function savePreparedBillPackage(documentId:string){
  const errors:string[]=[];
  const profile=await supabase.rpc('save_bill_submission_profile',{p_document_id:documentId,p_requires_financial_justification:createBillFinancial,p_requires_government_opinion:createBillGovernmentOpinion,p_committee_key:createBillCommittee||null,p_representative_user_id:createBillRepresentative||null,p_note:createBillNote.trim()||null});
  if(profile.error)errors.push('Карточка внесения: '+userError(profile.error));
  if(!g.game)return [...errors,'Игра недоступна для загрузки приложений'];
  for(const [kind,nextFile] of Object.entries(createBillFiles)){
   if(!nextFile)continue;
   const ext=(nextFile.name.split('.').pop()||'bin').toLowerCase();
   const storagePath=g.game.id+'/formal/'+documentId+'/package/'+crypto.randomUUID()+'.'+ext;
   const up=await supabase.storage.from('game-assets').upload(storagePath,nextFile,{contentType:nextFile.type||'application/octet-stream'});
   if(up.error){errors.push((billFileLabels[kind]||'Материал законопроекта')+': '+userError(up.error));continue}
   const added=await supabase.rpc('add_bill_package_file',{p_document_id:documentId,p_file_kind:kind,p_title:billFileLabels[kind]||nextFile.name,p_storage_path:storagePath,p_file_name:nextFile.name,p_mime_type:nextFile.type||null,p_file_size:nextFile.size});
   if(added.error)errors.push((billFileLabels[kind]||'Материал законопроекта')+': '+userError(added.error));
  }
  return errors;
 }
 function resetPreparedBillPackage(){setCreateBillFinancial(false);setCreateBillGovernmentOpinion(false);setCreateBillCommittee('');setCreateBillRepresentative('');setCreateBillNote('');setCreateBillFiles({})}

 async function create(submit=false){
  if(readOnly||busy||extracting)return;
  const s=FORMAL_SUBJECTS.find(x=>x.key===subjectKey),t=FORMAL_TYPES.find(x=>x.key===docType);if(!s||!t||title.trim().length<3)return;
  const personalSigner=['gd_deputy','sf_member','region','ks','vs'].includes(s.key);
  const holder=personalSigner?me:(members.find(m=>s.roleHints.some(h=>(m.role_title||'').toLowerCase().includes(h)))||me);const signatureMeta=formalSignature(s.key,holder?.full_name||me?.full_name||'');
  setBusy(true);
  const id=await createFormalDocument({stageNo:createStageNo||currentStage?.stage_no||12,title:title.trim(),docType:t.key,subjectKey:s.key,subjectLabel:s.label,bodyText:body,workflowKey:t.workflow,metadata:{institution:s.label,issuer_name:issuer.trim()||s.label,acting_office_id:actingOffice?.id||null,acting_office_title:actingOffice?.role||null,acting_user_id:actingOffice?.userId||null,place:place.trim()||'Москва',template_key:templateKey,recognized:recognized||null,created_in_editor:!file,registry_independent:!createStageNo&&!createTemplate}},file||undefined);
  let packageErrors:string[]=[];
  if(id&&t.workflow==='bill')packageErrors=await savePreparedBillPackage(id);
  if(id&&submit&&!packageErrors.length){await advanceFormalDocument(id,'advance','Документ создан и направлен на рассмотрение');}
  setBusy(false);
  if(id){cancelExtraction();setSelectedId(id);onSelectDocument?.(id);setDetailReturn('create');setDetailOpen(true);setMode('registry');setDetailTab('procedure');setTitle('');setBody('');setFile(null);setRecognized('');resetPreparedBillPackage();if(packageErrors.length)g.setError('Документ зарегистрирован, но комплект внесения сохранён не полностью: '+packageErrors.join(' · '))}
 }

 useEffect(()=>{setEditing(false);setBillDossierOpen(false)},[selected?.id]);
 useEffect(()=>{
  if(!scrollOpenedDocument||!detailOpen||!selectedId)return;
  const frame=requestAnimationFrame(()=>{
   document.getElementById('npa-document-workspace')?.scrollIntoView({behavior:'smooth',block:'start'});
   setScrollOpenedDocument(false);
  });
  return()=>cancelAnimationFrame(frame);
 },[scrollOpenedDocument,detailOpen,selectedId]);
 function startEdit(doc:FormalDocument){setEditRevision(Number(doc.metadata?.revision||1));setEditTitle(formalDocumentTitle(doc.title,doc.doc_type));setEditBody(doc.body_text||'');setEditNote('');setEditing(true)}
 async function saveEdit(){if(!selected)return;setBusy(true);const ok=await updateFormalDraft(selected.id,editTitle,editBody,{edit_note:editNote,expected_revision:editRevision});setBusy(false);if(ok){setEditing(false);setLocalRefresh(n=>n+1)}}
 // All ballots are already loaded by the game store; no new requests/subscriptions.
 // The RPC is authoritative on open, and the existing ballot cache hides the
 // button immediately if another participant casts while this screen is open.
 const castVoteIds=useMemo(()=>new Set(g.ballots.map(b=>b.vote_id)),[g.ballots]);
 const hasCastVoteForSelected=!!selected&&votes.some(v=>v.formal_document_id===selected.id&&castVoteIds.has(v.id));
 const canEditSelected=!readOnly&&!!selected&&selected.metadata?.cutoff_price_proposal!==true&&documentAccess?.can_edit===true&&!hasCastVoteForSelected;

 const isTerminalDocument=!!selected&&['rejected','superseded','withdrawn'].includes(selected.status_code);
 const terminalDocumentText=selected?.status_code==='rejected'?'Документ отклонён. Дальнейшее рассмотрение, голосование и подписание прекращены.':selected?.status_code==='superseded'?'Проект утратил актуальность после принятия альтернативного решения. Дальнейшее рассмотрение прекращено.':'Документ отозван. Дальнейшее рассмотрение прекращено.';
 const isBillForPresidentialSignature=!!selected&&['fz_bill','fkz_bill','federal_budget'].includes(selected.doc_type)
  &&['president','veto_overridden'].includes(selected.status_code);
 const isMeetingProcedureDocument=!!selected&&['meeting_agenda','minutes'].includes(selected.doc_type)
  &&['institution_meeting_agenda','duma_session_agenda','institution_meeting_minutes'].includes(String(selected.metadata?.document_kind||''));
 // Meeting records are prepared/approved by their institution's meeting workspace,
 // never by the generic Council-submission action of a Duma resolution.
 const currentAction=isTerminalDocument||isMeetingProcedureDocument?null:selected?.workflow_steps[selected.current_step]?.action;
 const meetingProcedureHint=isMeetingProcedureDocument
  ?selected?.status_code==='published'
    ?'Документ утверждён. Его процедура завершена.'
    :'Документ утверждается в разделе заседания соответствующего органа.'
  :null;
 const progress=selected?Math.round((selected.current_step/Math.max(1,selected.workflow_steps.length-1))*100):0;
 const showBudgetPreliminary=!!selected&&selected.workflow_key==='budget'&&['budget_registered','budget_committee','budget_council','revision'].includes(selected.status_code);
 const votePreset=selected&&!isTerminalDocument?votePresetForDocument(selected):null;
 const chairBodies=me?.kind==='student'&&!me.roster_archived_at?chairVotingBodies([me.role_title||'',...activeRoles]):[];
 const referenceBody=selected&&!votePreset&&canReferenceVoteDocument(selected,g.game?.current_round||0)?chairBodies.find(b=>referenceDocumentMatchesBody(selected,b)):undefined;
 const canOpenSelectedVote=!!votePreset&&!!selected&&(canSeeManagement(selected)||chairBodies.includes(votePreset.institutionKey)||(teacher&&selected.status_code==='sf_veto'));
 const isSfVetoConfirmation=selected?.workflow_key==='bill'&&selected?.doc_type==='fz_bill'&&selected.status_code==='veto_sf_pending';
 const isMandatorySignature=selected?.status_code==='veto_overridden';
 const linkedOpenVote=selected?votes.find(v=>v.formal_document_id===selected.id&&v.status==='open'&&(v.formal_step_code===selected.status_code||v.formal_step_code==='reference')):undefined;
 const lastStepVote=selected?[...votes].filter(v=>v.formal_document_id===selected.id&&v.formal_step_code===selected.status_code).sort((a,b)=>new Date(b.opened_at).getTime()-new Date(a.opened_at).getTime())[0]:undefined;
 const budgetReading1Rejected=!!selected&&selected.workflow_key==='budget'&&selected.status_code==='reading1'&&lastStepVote?.status==='closed'&&lastStepVote.result_code==='rejected';
 const billReadinessRelevant=!!selected&&selected.workflow_key==='bill'&&['draft','revision','committee'].includes(selected.status_code);
 const procedureReadinessPending=billReadinessRelevant&&billReadiness===null;
 const procedureIssues=selected?.workflow_key==='bill'&&['draft','revision'].includes(selected.status_code)?(billReadiness?.issues||[]):selected?.workflow_key==='bill'&&selected.status_code==='committee'?(billReadiness?.review_issues||[]):[];
 const procedureBlocked=procedureReadinessPending||procedureIssues.length>0;
 const packageIssueCount=billReadiness?[...billReadiness.issues,...billReadiness.review_issues].length:0;
 const requiredBillKinds=billReadiness?.required_files||['explanatory_note','affected_acts'];
 const requiredBillPresent=requiredBillKinds.filter(kind=>billFiles.some(file=>file.file_kind===kind)).length;
 const billRepresentativeRequired=!!selected&&['government','sf','region','ks','vs'].includes(selected.subject_key);
 const billProfileReady=!!billCommittee&&(!billRepresentativeRequired||!!billRepresentative);
 const billMaterialsReady=requiredBillPresent===requiredBillKinds.length;
 const billSubmissionReady=!!billReadiness?.submission_ready;
 const billCommitteeLabel=committeeUnits.find(unit=>unit.unit_key===billCommittee)?.title||'Не выбран';
 const billRepresentativeLabel=members.find(member=>member.user_id===billRepresentative)?.full_name||'Не указан';
 const missingBillMaterialLabels=requiredBillKinds.filter(kind=>!billFiles.some(file=>file.file_kind===kind)).map(kind=>billFileLabels[kind]||'Материал законопроекта');
 const billCommitteeStepIndex=selected?.workflow_key==='bill'?selected.workflow_steps.findIndex(step=>step.code==='committee'):-1;
 const showBillCommitteeReadiness=!!selected&&billCommitteeStepIndex>=0&&selected.current_step>=billCommitteeStepIndex;
 const billReadinessStepsTotal=showBillCommitteeReadiness?3:2;
 const billReadinessStepsDone=Number(billProfileReady)+Number(billMaterialsReady)+Number(showBillCommitteeReadiness&&!!billReadiness?.committee_ready);
 const billReadinessPercent=Math.round(billReadinessStepsDone/billReadinessStepsTotal*100);
 const canMaintainBillPackage=!!selected&&!readOnly&&(teacher||selected.author_id===me?.user_id||canManage(selected));
 const editingInitialPackage=!!selected&&selected.current_owner_key==='author'&&['draft','revision'].includes(selected.status_code);
 const canAddSupportDocument=!!selected&&!readOnly&&(teacher||canManage(selected));
 function focusBillPackage(){setBillDossierOpen(true);requestAnimationFrame(()=>document.getElementById('bill-submission-package')?.scrollIntoView({behavior:'smooth',block:'start'}))}
 async function confirmVetoSenate(approved:boolean){
  if(readOnly||!teacher||!selected||selected.status_code!=='veto_sf_pending'||busy)return;
  if(!approved&&!confirm('Подтвердить, что Совет Федерации не преодолел вето? Закон будет отклонён.'))return;
  setBusy(true);
  try{
   const {error}=await supabase.rpc('confirm_fz_veto_sf_review',{p_document_id:selected.id,p_approved:approved,p_note:vetoSfNote.trim()||null});
   if(error)throw error;
   setVetoSfNote('');
   await g.refresh();setLocalRefresh(n=>n+1);
  }catch(error){g.setError(userError(error))}
  finally{setBusy(false)}
 }
 async function confirmCutoffSf(approved:boolean){
  if(!selected||!(selected.metadata?.cutoff_price_proposal===true||selected.workflow_key==='budget'&&selected.doc_type==='federal_budget')||
   selected.status_code!=='sf'||readOnly||!teacher||busy)return;
  const note=cutoffSfNote.trim();
  if(note.length<8||note.length>1500){g.setError('Укажите основание решения Совета Федерации (8–1500 символов).');return;}
  setBusy(true);
  try{
   const {error}=await supabase.rpc(selected.workflow_key==='budget'?'confirm_budget_sf_review':'confirm_cutoff_sf_review',{
    p_document_id:selected.id,p_approved:approved,p_note:note
   });
   if(error)throw error;
   await g.refreshDocuments(selected.id);
   setLocalRefresh(n=>n+1);setCutoffSfNote('');
  }catch(error){g.setError(userError(error))}
  finally{setBusy(false)}
 }
 async function openReferenceVote(){
  if(!selected||!referenceBody||busy||readOnly||linkedOpenVote)return;
  setBusy(true);try{if(await createVote(chairReferencePreset(selected,referenceBody)))onOpenVotes()}finally{setBusy(false)}
 }
 async function openProceduralVote(){
  if(!selected||!votePreset||busy||readOnly||!canOpenSelectedVote||billSecondReadingBlocked)return;
  setBusy(true);
  try{
   const ok=await createVote({...votePreset,formalDocumentId:selected.id});
   if(ok){const r=await supabase.from('game_votes').select('id').eq('formal_document_id',selected.id).eq('formal_step_code',selected.status_code).eq('status','open').maybeSingle();onOpenVotes(r.data?.id)}
  }finally{setBusy(false)}
 }
 const requiresVote=(doc:FormalDocument)=>doc.workflow_steps.some(step=>!!votePresetForDocument({...doc,status_code:step.code}));
 async function saveBillProfile(){
  if(readOnly||busy||!selected)return;
  const documentId=selected.id,version=dossierDirty.current.profile,current=()=>alive.current&&scope.current===editorScope&&selectedDocument.current===documentId;
  setBusy(true);
  try{
   const r=await supabase.rpc('save_bill_submission_profile',{p_document_id:documentId,p_requires_financial_justification:billFinancial,p_requires_government_opinion:billGovernmentOpinion,p_committee_key:billCommittee||null,p_representative_user_id:billRepresentative||null,p_note:billNote.trim()||null});
   if(!current())return;
   if(r.error)g.setError(r.error.message);else{if(dossierDirty.current.profile===version)dossierSaved.current.profile=version;setLocalRefresh(x=>x+1)}
  }catch(error){if(current())g.setError(error)}
  finally{if(alive.current&&scope.current===editorScope)setBusy(false)}
 }
 async function uploadBillFile(){
  if(readOnly)return;
  if(!selected||!billFile)return;
  const ext=(billFile.name.split('.').pop()||'bin').toLowerCase();const storagePath=g.game!.id+'/formal/'+selected.id+'/package/'+crypto.randomUUID()+'.'+ext;
  setBusy(true);const up=await supabase.storage.from('game-assets').upload(storagePath,billFile,{contentType:billFile.type||'application/octet-stream'});
  if(up.error){g.setError(up.error.message);setBusy(false);return}
  const r=await supabase.rpc('add_bill_package_file',{p_document_id:selected.id,p_file_kind:billFileKind,p_title:billFileLabels[billFileKind]||billFile.name,p_storage_path:storagePath,p_file_name:billFile.name,p_mime_type:billFile.type||null,p_file_size:billFile.size});
  if(r.error)g.setError(r.error.message);else{setBillFile(null);setLocalRefresh(x=>x+1)}setBusy(false);
 }
 async function reviewBillFile(id:string,status:'accepted'|'revision'){
  if(readOnly)return;
  setBusy(true);const r=await supabase.rpc('review_bill_package_file',{p_file_id:id,p_status:status,p_note:(billReviewNote[id]||'').trim()||null});
  if(r.error)g.setError(r.error.message);else if(selected)setLocalRefresh(x=>x+1);setBusy(false);
 }
 async function saveCommitteeConclusion(finalize:boolean){
  if(readOnly||busy||!selected)return;
  const documentId=selected.id,version=dossierDirty.current.committee,current=()=>alive.current&&scope.current===editorScope&&selectedDocument.current===documentId;
  setBusy(true);
  try{
   const r=await supabase.rpc('save_bill_committee_conclusion',{p_document_id:documentId,p_rapporteur_user_id:committeeRapporteur||null,p_legal_compliance:committeeLegal,p_internal_logic:committeeLogic,p_affected_acts_completeness:committeeActs,p_recommendation:committeeRecommendation,p_finalize:finalize});
   if(!current())return;
   if(r.error)g.setError(r.error.message);
   else{
    if(dossierDirty.current.committee===version)dossierSaved.current.committee=version;
    setLocalRefresh(x=>x+1);
    if(finalize){setBillDossierOpen(false);await g.refresh()}
   }
  }catch(error){if(current())g.setError(error)}
  finally{if(alive.current&&scope.current===editorScope)setBusy(false)}
 }
 async function addSupportDocument(){
  if(readOnly||!selected||!g.game||supportTitle.trim().length<3)return;
  setBusy(true);
  let storagePath:string|null=null;
  if(supportFile){
   const ext=(supportFile.name.split('.').pop()||'bin').toLowerCase();
   storagePath=g.game.id+'/formal/'+selected.id+'/support/'+crypto.randomUUID()+'.'+ext;
   const up=await supabase.storage.from('game-assets').upload(storagePath,supportFile,{contentType:supportFile.type||'application/octet-stream'});
   if(up.error){g.setError(up.error.message);setBusy(false);return}
  }
  const r=await supabase.rpc('add_formal_support_document',{
   p_document_id:selected.id,p_category:supportCategory,p_title:supportTitle.trim(),p_note:supportNote.trim()||null,
   p_storage_path:storagePath,p_file_name:supportFile?.name||null,p_mime_type:supportFile?.type||null,p_file_size:supportFile?.size||null
  });
  if(r.error)g.setError(r.error.message);
  else{
   setSupportTitle('');setSupportNote('');setSupportFile(null);setSupportFormOpen(false);setLocalRefresh(x=>x+1);
  }
  setBusy(false);
 }
 async function saveBudgetPreliminary(){
  if(readOnly||busy||!selected)return;
  const documentId=selected.id,version=dossierDirty.current.budget,current=()=>alive.current&&scope.current===editorScope&&selectedDocument.current===documentId;
  setBusy(true);
  try{
   const r=await supabase.rpc('save_budget_preliminary_review',{
    p_document_id:documentId,p_documents_compliant:budgetDocsOk,p_sent_to_all_committees:budgetDistributed,
    p_accounts_chamber_reviewed:budgetAccounts,p_committee_conclusion:budgetConclusion,p_decision:budgetDecision,p_note:budgetReviewNote.trim()||null
   });
   if(!current())return;
   if(r.error)g.setError(r.error.message);else{if(dossierDirty.current.budget===version)dossierSaved.current.budget=version;setLocalRefresh(x=>x+1)}
  }catch(error){if(current())g.setError(error)}
  finally{if(alive.current&&scope.current===editorScope)setBusy(false)}
 }

 function openRegistryDocument(id:string){
  setSelectedId(id);
  onSelectDocument?.(id);
  setDetailReturn('registry');
  setDetailOpen(true);
  setDetailTab('text');
  setEditing(false);
  setScrollOpenedDocument(true);
 }

 return <div className="formalPage legalPortal">
  <section className="formalHero"><div><small>Правовая информация игры</small><h1>Официальный интернет-портал правовой информации</h1><p>Документы органов власти, их тексты, стадии рассмотрения и связанные голосования.</p></div><div className="formalHeroActions"><a href="https://sozd.duma.gov.ru/" target="_blank" rel="noreferrer">СОЗД ГД ↗</a><a href="https://publication.pravo.gov.ru/" target="_blank" rel="noreferrer">Официальное опубликование ↗</a></div></section>

  <section className="formalStats"><article><small>Всего в реестре</small><strong>{formalDocuments.length}</strong><span>документов</span></article><article><small>В процессе</small><strong>{formalDocuments.filter(d=>!['published','rejected'].includes(d.status_code)).length}</strong><span>движутся по процедуре</span></article><article><small>Принято</small><strong>{formalDocuments.filter(d=>['published','signed','adopted'].includes(d.status_code)).length}</strong><span>принятых актов</span></article><article><small>Мои документы</small><strong>{formalDocuments.filter(d=>d.author_id===me?.user_id).length}</strong><span>инициировано вами</span></article></section>

  <DocumentInbox gameId={g.game?.id} userId={me?.user_id} members={members} documents={formalDocuments} onOpen={id=>{setSelectedId(id);onSelectDocument?.(id);setQuery('');setFilterSubject('');setFilterStatus('');setDetailReturn('registry');setMode('registry');setDetailOpen(true);setDetailTab('text')}}/>
  <nav className="formalTabs legalPrimaryNav" aria-label="Разделы правового портала"><button className={mode==='create'?'active':''} onClick={()=>setMode('create')}><FilePlus2 size={20}/> Создать / загрузить</button><button className={mode==='registry'?'active':''} onClick={()=>{setMode('registry');setDetailOpen(false);onSelectDocument?.()}}><BookOpen size={20}/> Реестр НПА <span>{formalDocuments.length}</span></button></nav>

  {mode==='create'&&<section className="formalCreate legalCreateV2" aria-labelledby="create-document-title">
   <header className="legalCreateIntro"><div><small>Новый НПА</small><h2 id="create-document-title">Создать или загрузить документ</h2><p>Добавьте текст, проверьте реквизиты, подготовьте обязательные материалы и зарегистрируйте документ. Официальное движение по процедуре начнётся уже из карточки НПА.</p></div><ol className="legalCreateSteps" aria-label="Готовность создания документа"><li className={createDocumentReady?'ready':'pending'}><b>{createDocumentReady?<CheckCircle2 size={15}/>:1}</b><span><strong>Документ</strong><small>{createDocumentReady?'Готово':'Нужно заполнить'}</small></span></li><li className={createRequisitesReady?'ready':'pending'}><b>{createRequisitesReady?<CheckCircle2 size={15}/>:2}</b><span><strong>Реквизиты</strong><small>{createRequisitesReady?'Готово':'Нужно заполнить'}</small></span></li><li className={createFinalReady?'ready':'pending'}><b>{createFinalReady?<CheckCircle2 size={15}/>:3}</b><span><strong>{creatingBill?'Комплект внесения':'Регистрация'}</strong><small>{createFinalReady?'Готово':creatingBill?'Нужно заполнить':'Ожидает готовности'}</small></span></li></ol></header>
   <div className="formalCreateForm">
    <section className="legalCreateSection"><header><span>1</span><div><small>Исходный материал</small><h3>Документ</h3><p>Импортируйте файл, используйте образец или вставьте текст вручную.</p></div></header>
     <CloudDocumentPicker gameId={g.game?.id} userId={me?.user_id} disabled={readOnly||busy} onImport={(nextTitle,text,url)=>{cancelExtraction();setTitle(nextTitle);setBody(text);setFile(null);applyInference(text,nextTitle);setRecognized('Текст импортирован из '+url)}}/>
     <div className="legalTemplatePicker"><StyledSelect label="Образец документа" value={templateKey} onChange={setTemplateKey} options={DOCUMENT_TEMPLATES.map(t=>({value:t.key,label:t.title}))}/><button type="button" className="secondary" onClick={()=>{const t=DOCUMENT_TEMPLATES.find(x=>x.key===templateKey);if(t){cancelExtraction();setTitle(t.title);setBody(t.body);setDocType(t.docType);if(t.key.startsWith('party_'))setIssuer(me?.team||'Политическая партия [наименование]');else setIssuer(t.subject==='ministry'?(me?.role_title?.replace(/^Министр/,'Министерство')||'Федеральное министерство'):'');if(teacher||availableSubjects.some(x=>x.key===t.subject))setSubjectKey(t.subject);setRecognized('Образец загружен. Заполните поля в квадратных скобках.')}}}>Использовать образец</button></div>
     <div className="formalFileDrop"><input aria-label="Загрузить документ для распознавания" type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" onChange={e=>{const x=e.target.files?.[0];if(x)void extractFile(x)}}/><div><span>⇧</span><b>{file?file.name:'Загрузить PDF, DOCX или TXT'}</b><small>{extracting?'Извлекаю текст…':'Исходный файл сохранится вместе с НПА'}</small></div></div>
     <div className="formalEditorHead"><label>Текст документа</label><button type="button" onClick={()=>applyInference()}>◇ Распознать реквизиты</button></div><textarea aria-label="Текст документа" className="formalTextEditor" value={body} onChange={e=>changeBody(e.target.value)} placeholder="Вставьте полный текст документа…"/>
    </section>
    <section className="legalCreateSection"><header><span>2</span><div><small>Карточка НПА</small><h3>Реквизиты и маршрут</h3><p>Вид акта и субъект определяют официальный маршрут документа.</p></div></header>
     {recognized&&<div className="recognitionResult">{recognized}</div>}<div className="formalInputBlock"><label>Название документа</label><input aria-label="Название документа" value={title} onChange={e=>changeTitle(e.target.value)} placeholder="Например: О внесении изменений в Федеральный закон…"/></div>
     <div className="formalRecognitionGrid"><StyledSelect label="Субъект" value={subjectKey} onChange={chooseSubject} options={availableSubjects.map(x=>({value:x.key,label:x.label}))}/><StyledSelect label="Вид документа" value={docType} onChange={value=>{draftVersions.current.requisites++;setDocType(value)}} options={FORMAL_TYPES.map(x=>({value:x.key,label:x.label}))}/></div>
     <div className="formalRecognitionGrid"><StyledSelect label="От чьего имени оформляется документ" value={actingOffice?.value||''} onChange={setActingOfficeChoice} options={officeOptions.map(x=>({value:x.value,label:x.label}))}/><p className="legalEditorNote">Выбор действует только для этого документа. Остальные государственные полномочия остаются активными.</p></div>
     {!teacher&&!officeOptions.length&&<p role="status" className="legalEditorNote">Для выбранного субъекта нет действующего назначения. Проверьте должности в профиле.</p>}
     <div className="legalIssuerFields"><label>Наименование органа<input value={issuer} onChange={e=>setIssuer(e.target.value)} placeholder={FORMAL_SUBJECTS.find(x=>x.key===subjectKey)?.label}/></label><label>Место издания<input value={place} onChange={e=>setPlace(e.target.value)}/></label></div>
     <p className="legalEditorNote"><Route size={16}/> Номер и дата присваиваются при регистрации. После регистрации официальные переходы выполняются в блоке управления процедурой рядом с документом.</p>
    </section>
    {creatingBill&&<section className="legalCreateSection billCreatePackage"><header><span>3</span><div><small>Законопроект · Комплект внесения</small><h3>Материалы для Государственной Думы</h3><p>Это прежнее «досье законопроекта», встроенное туда, где оно реально нужно — в подготовку законопроекта.</p></div><strong className={createBillReady?'ready':'draft'}>{createBillReady?<><CheckCircle2 size={16}/> Готов к внесению</>:<><CircleAlert size={16}/> Черновик комплекта</>}</strong></header>
     <div className="billCreateChecks"><label><input type="checkbox" checked={createBillFinancial} onChange={e=>setCreateBillFinancial(e.target.checked)}/> Требуется финансово-экономическое обоснование</label><label><input type="checkbox" checked={createBillGovernmentOpinion} onChange={e=>setCreateBillGovernmentOpinion(e.target.checked)}/> Требуется заключение Правительства РФ</label></div>
     <div className="billCreateFields"><StyledSelect label="Профильный комитет" value={createBillCommittee} onChange={setCreateBillCommittee} options={[{value:'',label:'Выберите комитет'},...committeeUnits.map(x=>({value:x.unit_key,label:x.title}))]}/><StyledSelect label={createBillRepresentativeRequired?'Представитель в Государственной Думе':'Представитель в ГД (необязательно)'} value={createBillRepresentative} onChange={setCreateBillRepresentative} options={[{value:'',label:createBillRepresentativeRequired?'Выберите представителя':'Не указан'},...members.filter(m=>m.kind==='student').map(m=>({value:m.user_id,label:m.full_name}))]}/></div>
     <label className="billCreateNote">Комментарий к внесению<textarea rows={2} maxLength={2000} value={createBillNote} onChange={e=>setCreateBillNote(e.target.value)} placeholder="Кратко укажите цель внесения"/></label>
     <div className="billCreateAttachments"><div className="billCreateAttachmentsHead"><div><Paperclip size={18}/><b>Обязательные приложения</b></div><span>{createBillPreparedCount} из {createBillRequiredKinds.length} выбрано</span></div>{createBillRequiredKinds.map(kind=>{const nextFile=createBillFiles[kind];return <label key={kind} className={nextFile?'has-file':''}><span><b>{billFileLabels[kind]||'Материал законопроекта'}</b><small>{nextFile?nextFile.name:'PDF, DOC/DOCX или TXT'}</small></span><input type="file" accept=".pdf,.doc,.docx,.txt" onChange={e=>setCreateBillFiles(v=>({...v,[kind]:e.target.files?.[0]||null}))}/><em>{nextFile?'Заменить':'Выбрать файл'}</em></label>})}</div>
     <p className="billCreateRule"><ClipboardList size={17}/> Зарегистрировать черновик можно и с неполным комплектом. Но официальный переход «Внести в Государственную Думу» будет доступен только после заполнения обязательных материалов.</p>
    </section>}
    <div className="formalCreateFooter"><div className="legalStageValue"><span>Регистрация в Реестре НПА</span></div><button type="button" className="primary" disabled={readOnly||busy||extracting||title.trim().length<3||(!teacher&&(!availableSubjects.length||!actingOffice))} onClick={()=>void create()}>{busy?'Регистрирую и сохраняю комплект…':'Зарегистрировать документ →'}</button>{['fz_bill','fkz_bill','government_resolution','government_order','gd_resolution','sf_resolution','municipal_act'].includes(docType)&&<button type="button" className="secondary" disabled={readOnly||busy||extracting||title.trim().length<3||(!teacher&&(!availableSubjects.length||!actingOffice))} onClick={()=>void create(true)}>Создать и направить на рассмотрение →</button>}</div>
   </div>
  </section>}

  {mode==='registry'&&<section className="formalWorkspace"><aside className="formalRegistry registryDashboard" hidden={detailOpen}>
    <header className="formalRegistryHead registryDashboardHead">
     <div><small>Реестр НПА</small><h2>Реестр нормативных правовых актов</h2><p>Единое рабочее пространство для поиска, контроля стадии и открытия нормативных документов.</p></div>
     <button type="button" className="primary legalNewDocumentButton" onClick={()=>setMode('create')}><Plus size={17}/> Новый документ</button>
    </header>

    <div className="registryToolbar">
     <label className="registrySearch"><Search size={18} aria-hidden="true"/><input aria-label="Поиск в реестре НПА" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Номер, название, орган или автор"/>{query&&<button type="button" aria-label="Очистить поиск" onClick={()=>setQuery('')}><X size={16}/></button>}</label>
     <div className="registryFilterGrid">
      <StyledSelect label="Субъект" value={filterSubject} onChange={setFilterSubject} options={[{value:'',label:'Все субъекты'},...FORMAL_SUBJECTS.map(x=>({value:x.key,label:x.short}))]}/>
      <StyledSelect label="Стадия" value={filterStatus} onChange={setFilterStatus} options={[{value:'',label:'Все стадии'},{value:'__active__',label:'В процессе'},{value:'__voting__',label:'Идёт голосование'},{value:'__accepted__',label:'Принято'},{value:'draft',label:'Черновик'},{value:'registered',label:'Регистрация'},{value:'committee',label:'Комитет'},{value:'reading1',label:'I чтение'},{value:'reading2',label:'II чтение'},{value:'reading3',label:'III чтение'},{value:'president',label:'Президент'},{value:'published',label:'Опубликован'},{value:'rejected',label:'Отклонён'}]}/>
      <StyledSelect label="Порядок" value={sortOrder} onChange={setSortOrder} options={[{value:'updated',label:'Сначала обновлённые'},{value:'created',label:'Сначала новые'},{value:'title',label:'По названию'}]}/>
     </div>
    </div>

    <div className="registryResultsHead">
     <div><small>Результаты</small><b>{filtered.length} из {formalDocuments.length}</b><span>{filterStatus||filterSubject||query?'Показаны документы по выбранным условиям':'Все документы реестра'}</span></div>
     {(query||filterSubject||filterStatus||sortOrder!=='updated')&&<button type="button" className="secondary" onClick={()=>{setQuery('');setFilterSubject('');setFilterStatus('');setSortOrder('updated')}}>Сбросить фильтры</button>}
    </div>

    <div className="formalRegistryList legalRegistryRows registryCards">{filtered.length?filtered.map(d=>{
     const voting=votes.some(v=>v.formal_document_id===d.id&&v.status==='open');
     const totalSteps=Math.max(1,d.workflow_steps.length);
     const step=Math.min(totalSteps,Math.max(1,d.current_step+1));
     const completion=Math.round(step/totalSteps*100);
     return <article key={d.id} className={selected?.id===d.id?'formalRegistryRow legalDocumentRow registryCard active':'formalRegistryRow legalDocumentRow registryCard'} onClick={e=>{if((e.target as HTMLElement).closest('button,a,input,select'))return;openRegistryDocument(d.id)}}>
      <header className="registryCardHead"><div className="registryCardIdentity"><span>{d.registry_no}</span><small>{typeLabel(d.doc_type)}</small></div><em className={'formalStatus '+statusTone(d.status_code)}>{d.status_label}</em></header>
      <div className="registryCardTitle"><h3>{formalDocumentTitle(d.title,d.doc_type)}</h3><p>{formalSubjectDisplayLabel(d.subject_key,d.subject_label)}</p></div>
      <div className="registryCardProgress"><div><span>Шаг {step} из {totalSteps}</span><b>{ownerLabel(d.current_owner_key)}</b></div><div className="registryCardProgressTrack" aria-label={'Прогресс документа '+completion+'%'}><i style={{width:completion+'%'}}/></div></div>
      <div className="registryCardMeta"><span><Clock3 size={14}/> Обновлён {shortDate(d.updated_at)}</span>{voting&&<strong><Vote size={14}/> Идёт голосование</strong>}</div>
       <footer className="formalRegistryRowActions"><span>Ответственный: {ownerLabel(d.current_owner_key)}</span><div className="formalRegistryActions">{votes.find(v=>v.formal_document_id===d.id&&v.status==='open')&&<button type="button" className="legalVoteShortcut" onClick={()=>onOpenVotes(votes.find(v=>v.formal_document_id===d.id&&v.status==='open')?.id)}>Голосование</button>}{canDeleteDocument(d)&&<button type="button" className="legalDeleteDocument" aria-label={'Удалить НПА «'+formalDocumentTitle(d.title,d.doc_type)+'»'} title="Удалить НПА" disabled={busy} onClick={()=>void removeRegistryDocument(d)}><Trash2 size={16}/><span>Удалить</span></button>}<button type="button" className="legalOpenDocument" onClick={()=>openRegistryDocument(d.id)}>Открыть документ →</button></div></footer>
     </article>
    }):<div className="registryEmptyState"><Search size={26}/><div><b>Документы не найдены</b><span>Измените запрос или сбросьте фильтры.</span></div><button type="button" className="secondary" onClick={()=>{setQuery('');setFilterSubject('');setFilterStatus('')}}>Показать все</button></div>}</div>
   </aside>

   <article id="npa-document-workspace" className="formalDetail" hidden={!detailOpen} data-tab="unified"><div className="legalDetailToolbar legalUnifiedToolbar"><button type="button" className="secondary legalBackToRegistry" onClick={()=>{setDetailOpen(false);setSelectedId('');onSelectDocument?.();setEditing(false);setScrollOpenedDocument(false);if(detailReturn==='create')setMode('create')}}>{detailReturn==='create'?<FilePlus2 size={18}/>:<ArrowLeft size={18}/>} {detailReturn==='create'?'Создать документ':'Реестр НПА'}</button><div className="legalWorkspaceLabel"><small>Реестр НПА</small><b>Документ и процедура</b></div>{canEditSelected&&!editing?<button className="secondary legalEditDocument" onClick={()=>startEdit(selected)}>Редактировать текст</button>:editing?<span className="legalEditingBadge">Редактирование включено</span>:null}{selected&&teacher&&canDeleteDocument(selected)&&<button type="button" className="legalDeleteDocument" disabled={busy} onClick={()=>void removeRegistryDocument(selected)}><Trash2 size={16}/><span>Удалить</span></button>}</div>{!selected?detailPending?<div className="formalEmptyBig" role="status"><span>▤</span><h2>{detailLoadError?'Не удалось открыть документ':'Загрузка документа…'}</h2><p>{detailLoadError||'Получаем текст и историю выбранного НПА.'}</p>{detailLoadError&&<button type="button" className="secondary" onClick={()=>{if(!selectedSummary||typeof g.ensureFormalDocument!=='function')return;setDetailLoadError('');void g.ensureFormalDocument(selectedSummary.id,selectedSummary.updated_at).then(ok=>{if(!ok)setDetailLoadError('Не удалось получить текст документа. Повторите загрузку.')})}}>Повторить загрузку</button>}</div>:<div className="formalEmptyBig"><span>▤</span><h2>{formalDocuments.length?'Документы не найдены':'Реестр пока пуст'}</h2><p>{formalDocuments.length?'Измените запрос или фильтры, чтобы выбрать документ.':'Создайте нормативный документ — здесь будут текст, стадии и связанные голосования.'}</p>{formalDocuments.length>0&&<button className="secondary" onClick={()=>{setQuery('');setFilterSubject('');setFilterStatus('')}}>Сбросить фильтры</button>}<button className="primary" onClick={()=>setMode('create')}>Создать документ</button></div>:<>
    <header className="documentSummaryHeader"><div><span>{selected.registry_no}</span><b>{typeLabel(selected.doc_type)}</b><small>Редакция {String(selected.metadata?.revision||1)} · {formalSubjectDisplayLabel(selected.subject_key,selected.subject_label)}</small></div><div className="documentSummaryState"><span className={'formalStatus '+statusTone(selected.status_code)}>{selected.status_label}</span><small>Ответственный: {ownerLabel(selected.current_owner_key)}</small></div></header>
    {accessError&&<p className="error" role="alert">{accessError}</p>}
    {selected.workflow_key==='bill'&&<BillAmendmentsPanel g={g} document={selected} onOpenVotes={onOpenVotes} readOnly={readOnly} onPendingChange={gate=>setBillAmendmentGate(previous=>previous?.documentId===gate.documentId&&previous.pending===gate.pending&&previous.checked===gate.checked?previous:gate)}/>}
    {selected.workflow_key==='budget'&&<BudgetLawAmendmentsPanel g={g} document={selected} onOpenVotes={onOpenVotes} readOnly={readOnly} onPendingChange={gate=>setBillAmendmentGate(previous=>previous?.documentId===gate.documentId&&previous.pending===gate.pending&&previous.checked===gate.checked?previous:gate)}/>}
    <section className="legalUnifiedWorkspace" aria-label="Рабочее пространство нормативного документа">
     <section className="legalDocumentColumn" aria-label="Текст и материалы документа">
      <DocumentPaper document={selected} history={history} members={members} signature={editing?undefined:lastSigned} signatures={editing?[]:documentSignatures} requiredSigners={editing?[]:institutionSigners?.required||[]} footerSlot={<button type="button" className="secondary legalPrintButton" disabled={editing} title={editing?'Завершите редактирование перед печатью':undefined} onClick={()=>{if(!printOfficialDocument())g.setError('Не удалось открыть окно печати. Разрешите всплывающие окна для ГОС.ID.')}}><Printer size={17} aria-hidden="true"/> Печать</button>} titleSlot={editing?<input aria-label="Название редактируемого документа" className="formalEditTitle" value={editTitle} onChange={e=>setEditTitle(e.target.value)}/>:undefined}>{editing?<><label className="documentEditBodyLabel">Текст документа<textarea aria-label="Редактируемый текст документа" className="formalEditBody" value={editBody} onChange={e=>setEditBody(e.target.value)}/></label><label className="documentEditNote">Основание изменения<input value={editNote} onChange={e=>setEditNote(e.target.value)} maxLength={2000} placeholder="Например: Поправка к статье 2"/></label><div className="formalEditActions">{hasCastVoteForSelected&&<p className="error" role="status">Редактирование заблокировано: по документу уже подан голос.</p>}<button className="primary" disabled={busy||editTitle.trim().length<3||hasCastVoteForSelected} onClick={saveEdit}>Сохранить текст</button><button className="secondary" disabled={busy} onClick={()=>setEditing(false)}>Отмена</button></div></>:<div className="formalPaperBody">{selected.body_text?<p>{selected.body_text}</p>:<p className="muted">Текст в системе не сохранён. Используйте прикреплённый оригинал.</p>}</div>}</DocumentPaper>
      {institutionSigners&&institutionSigners.required.length>0&&!editing&&<div className="formalInstitutionSigning" role="group" aria-label="Официальные подписи">
       <b>{['meeting_agenda','minutes'].includes(selected.doc_type)?'Подписи уполномоченных лиц':'Подписи документа'}: {institutionSigners.required.filter(s=>selected.doc_type==='meeting_agenda'?s.signed:s.signed||s.facsimile_url).length} из {institutionSigners.required.length}</b>
       <span>{selected.doc_type==='meeting_agenda'?(institutionSigners.required.every(s=>s.signed)?'Все уполномоченные лица лично подписали текущую редакцию.':'Повестка ожидает личных подписей всех уполномоченных лиц. Изображение из профиля не является подписью документа.'):selected.doc_type==='minutes'?'Игровые подписи размещаются автоматически. Это не личная электронная подпись.':institutionSigners.required.every(s=>s.signed)?'Все уполномоченные лица подписали документ.':'Для оформления необходимо личное подтверждение каждого уполномоченного подписанта.'}</span>
       {institutionSigners.can_sign&&!readOnly&&<button type="button" className="primary" disabled={busy} onClick={async()=>{
        setBusy(true);
        try{
         // Check the authenticated account only when signing; the server still enforces auth.uid().
         if(selected.doc_type==='meeting_agenda'){
          const {data:identity,error:identityError}=await supabase.auth.getUser();
          if(identityError||!identity.user||identity.user.id!==me?.user_id){g.setError('Учётная запись входа не совпадает с текущим участником игры. Войдите под своими данными перед подписанием.');return;}
         }
         const {error}=await supabase.rpc(selected.doc_type==='meeting_agenda'?'sign_institution_meeting_agenda':'sign_institution_document',{p_document_id:selected.id});
         if(error)g.setError(userError(error));
         else{await g.refreshDocuments(selected.id);setLocalRefresh(n=>n+1);}
        }catch(error){g.setError(userError(error))}finally{setBusy(false)}
       }}>{selected.doc_type==='meeting_agenda'?'Сохранить и подписать':'Подписать документ моей подписью'}</button>}
      </div>}
      <DocumentTools document={selected} access={documentAccess} members={members} readOnly={readOnly||editing} onRefresh={async()=>{await g.refreshDocuments(selected.id);setLocalRefresh(n=>n+1)}}/>
     </section>
     <aside className="legalControlRail" aria-label="Управление документом">
      <article className="surface formalActions"><div className="surfaceHead"><div><small>Текущая стадия</small><h2>Что нужно сделать сейчас</h2></div></div>
       <div className="documentNextStep"><span>{isTerminalDocument?'Рассмотрение завершено':`${selected.current_step+1} из ${selected.workflow_steps.length}`}</span><h3>{isTerminalDocument?selected.status_label:selected.workflow_steps[selected.current_step]?.label||selected.status_label}</h3><p>Ответственный: <b>{selected.status_code==='sf'&&['bill','budget'].includes(selected.workflow_key)?'Совет Федерации (преподаватель)':ownerLabel(selected.current_owner_key)}</b>.</p>{!isTerminalDocument&&<p>Документ подписывает: <b>{selected.status_code==='sf'&&['bill','budget'].includes(selected.workflow_key)?'Преподаватель (решение Совета Федерации)':documentSigningAuthority(selected,institutionSigners?.required||[])}</b>.</p>}<p>{isTerminalDocument?terminalDocumentText:isMandatorySignature?'Вето преодолено обеими палатами. Президент обязан подписать закон без повторного вето.':isSfVetoConfirmation||selected.status_code==='sf'&&['bill','budget'].includes(selected.workflow_key)?'Ожидается решение Совета Федерации, которое принимает преподаватель. Закон ещё не опубликован.':isBillForPresidentialSignature?'Закон ожидает подписи Президента Российской Федерации. До назначения Президента подписание невозможно, документ сохраняет текущую стадию.':linkedOpenVote?(linkedOpenVote.formal_step_code==='reference'?"Завершите ознакомительное голосование. Его результат не изменит стадию документа.":"Завершите открытое голосование — его результат будет учтён по установленной процедуре."):votePreset?"Для перехода дальше требуется решение голосованием.":procedureBlocked?"Сначала подготовьте обязательный комплект законопроекта.":meetingProcedureHint|| (currentAction?"Доступное действие: "+currentAction+".":"Процедура завершена.")}</p>{!canSeeManagement(selected)&&currentAction&&!linkedOpenVote&&<small>Действие выполняет ответственный орган. Для ознакомления документ можно отправить из блока под его текстом.</small>}</div>
       {readOnly&&me?.kind==='student'&&(canSeeManagement(selected)||canOpenSelectedVote||referenceBody)&&<p className="formalWaiting" role="status">Режим просмотра: действия показаны по назначенным должностям участника. Выполнение заблокировано; фактические права проверяются сервером при входе участника.</p>}
        {selected.metadata?.source_type==='ghost_voting_policies'&&Boolean(selected.metadata?.source_vote_id)&&<div className="formalVoteLink active" role="status"><small>● Решение этапа 05 принято</small><b>Постановление связано с итогами Goust Voting</b><span>Повторное голосование не требуется. Уполномоченное лицо оформляет и публикует постановление.</span><button type="button" className="secondary" onClick={()=>onOpenVotes(String(selected.metadata?.source_vote_id))}>Посмотреть принятое решение →</button></div>}
       {(selected.metadata?.cutoff_price_proposal===true||selected.workflow_key==='budget'&&selected.doc_type==='federal_budget')&&selected.status_code==='sf'&&teacher&&!readOnly&&<div className="formalBranchPanel" aria-label="Подтверждение решения Совета Федерации">
        <small>Совет Федерации · финансовое регулирование</small>
        <b>Подтверждение рассмотрения преподавателем</b>
        <p>По правилам ГОС.ID Совет Федерации моделирует преподаватель. Он принимает и фиксирует решение палаты; отдельное назначение сенаторов и голосование студентов не требуются.</p>
        <label className="documentEditNote">Основание решения Совета Федерации
         <textarea rows={3} maxLength={1500} value={cutoffSfNote} disabled={busy}
          onChange={e=>setCutoffSfNote(e.target.value)}
          placeholder="Укажите решение и основание его подтверждения"/>
        </label>
        <div>
         <button type="button" className="primary" disabled={busy||!!linkedOpenVote||cutoffSfNote.trim().length<8}
          onClick={()=>void confirmCutoffSf(true)}>Подтвердить одобрение Советом Федерации</button>
         <button type="button" className="secondary" disabled={busy||!!linkedOpenVote||cutoffSfNote.trim().length<8}
          onClick={()=>void confirmCutoffSf(false)}>Подтвердить отклонение</button>
        </div>
       </div>}
       {referenceBody&&!linkedOpenVote&&<div className="formalVoteLink"><small>Голосование своего органа</small><span>Документ будет доступен участникам. Ознакомительное голосование не заменяет обязательную процедуру или подпись.</span><button className="secondary" disabled={busy||readOnly} onClick={()=>void openReferenceVote()}>Направить на голосование</button></div>}
       {linkedOpenVote?<div className="formalVoteLink active"><small>{linkedOpenVote.formal_step_code==='reference'?'● Идёт ознакомительное голосование':'● Идёт голосование'}</small><b>{linkedOpenVote.title}</b><span>{linkedOpenVote.formal_step_code==='reference'?'Результат не меняет правовой статус НПА.':'Результат учитывается по установленной процедуре.'}</span><button className="primary" onClick={()=>onOpenVotes(linkedOpenVote.id)}>Перейти к голосованию →</button></div>
       :selected.status_code==='budget_conciliation'?<div className="formalBranchPanel"><small>Согласительная комиссия</small><b>Президент отклонил закон о федеральном бюджете</b><p>В соответствии с правилами игры необходимо выработать согласованный вариант либо вернуть проект Правительству на доработку.</p>{canSeeManagement(selected)||teacher?<div><button className="primary" disabled={busy||readOnly} onClick={async()=>{if(readOnly)return;setBusy(true);await resolveBudgetConciliation(selected.id,'agreed','Согласованный вариант выработан');setBusy(false)}}>✓ Согласованный вариант готов</button><button className="secondary" disabled={busy||readOnly} onClick={async()=>{if(readOnly)return;setBusy(true);await resolveBudgetConciliation(selected.id,'government_revision','Возвращено Правительству');setBusy(false)}}>↺ Вернуть Правительству</button></div>:<span>Ожидается решение согласительной комиссии.</span>}</div>
       :isSfVetoConfirmation?<div className="formalBranchPanel" aria-label="Решение Совета Федерации о преодолении вето">
         <small>Повторное рассмотрение ФЗ · Статья 107 Конституции РФ</small>
         <b>Ожидается решение Совета Федерации</b>
         <p>ГД одобрила прежнюю редакцию не менее чем 300 голосами. Для преодоления вето в СФ требуется не менее 2/3 от общего числа сенаторов. По правилам игры решение Совета Федерации подтверждает преподаватель.</p>
         {teacher&&!readOnly?<div>
          <label className="documentEditNote">Основание решения Совета Федерации
           <textarea rows={3} value={vetoSfNote} onChange={e=>setVetoSfNote(e.target.value)} maxLength={2000} placeholder="Укажите принятое решение и подтверждение большинства не менее двух третей сенаторов."/>
          </label>
          <button type="button" className="primary" disabled={busy||!vetoSfNote.trim()} onClick={()=>void confirmVetoSenate(true)}>Подтвердить одобрение Совета Федерации</button>
          <button type="button" className="secondary" disabled={busy} onClick={()=>void confirmVetoSenate(false)}>Совет Федерации не одобрил — отклонить</button>
         </div>:<span>Решение фиксирует преподаватель. До подтверждения переход к подписи невозможен.</span>}
        </div>
        :(selected.status_code==='president'||isMandatorySignature)&&canSeeManagement(selected)?<div className="presidentialDecision"><small>Решение Президента РФ</small><b>{isMandatorySignature?'Обязательное подписание после преодоления вето':selected.workflow_key==='budget'?'Федеральный бюджет поступил Президенту':'Закон поступил на промульгацию'}</b><p>{isMandatorySignature?'Повторное одобрение обеих палат подтверждено. Президент обязан подписать и опубликовать федеральный закон; повторное вето не допускается.':selected.doc_type==='fkz_bill'?'ФКЗ подлежит подписанию и опубликованию. Президентское вето по статье 107 к нему неприменимо.':selected.workflow_key==='budget'?'Президент может подписать закон о бюджете либо отклонить его; при отклонении запускается согласительная процедура.':'Президент может подписать федеральный закон либо отклонить его. При вето Государственная Дума сможет поставить вопрос о преодолении вето.'}</p><div><button className="primary" disabled={busy||readOnly} onClick={async()=>{if(readOnly)return;setBusy(true);await advanceFormalDocument(selected.id,'advance','Подписано Президентом Российской Федерации');setBusy(false)}}>{isMandatorySignature?'Подписать и опубликовать →':'Подписать →'}</button>{!isMandatorySignature&&selected.doc_type!=='fkz_bill'&&<button className="vetoButton" disabled={busy||readOnly} onClick={async()=>{if(readOnly)return;if(!confirm('Отклонить документ Президентом Российской Федерации?'))return;setBusy(true);await vetoFormalDocument(selected.id,'Отклонено Президентом Российской Федерации');setBusy(false)}}>Наложить вето</button>}</div></div>
       :selected.status_code==='sf_fkz_blocked'?<div className="formalBranchPanel warning" role="status"><small>Совет Федерации · ФКЗ</small><b>Одобрение приостановлено</b><p>При правовой устойчивости ниже 30% Совет Федерации автоматически не одобряет федеральный конституционный закон. Государственная Дума не вправе преодолеть это решение голосованием 2/3. После восстановления устойчивости до 30% ограничение снимается автоматически.</p></div>
       :budgetReading1Rejected&&canSeeManagement(selected)?<div className="formalBranchPanel warning"><small>Бюджет отклонён в I чтении</small><b>Выберите дальнейшую процедуру</b><p>Правила допускают согласительную комиссию, возврат проекта Правительству на доработку либо постановку вопроса о доверии Правительству.</p><div><button className="primary" disabled={busy||readOnly} onClick={async()=>{if(readOnly)return;setBusy(true);await startBudgetRejectionBranch(selected.id,'conciliation','После отклонения в I чтении');setBusy(false)}}>Согласительная комиссия</button><button className="secondary" disabled={busy||readOnly} onClick={async()=>{if(readOnly)return;setBusy(true);await startBudgetRejectionBranch(selected.id,'government_revision','Возврат бюджета Правительству после I чтения');setBusy(false)}}>Вернуть Правительству</button><button className="secondary" onClick={()=>onOpenVotes()}>Вопрос о доверии →</button></div></div>
       :votePreset?<div className={'formalVoteLink legal-'+votePreset.legalMode}><small>{votePreset.badge}</small><b>Требуется решение голосованием</b><span>{votePreset.rule}</span><p className="formalLegalBasis"><i>{votePreset.legalMode==='law'?'Действующее право':votePreset.legalMode==='reduction'?'Право + игровое упрощение':'Правило игры'}</i>{votePreset.legalBasis}</p><>{canOpenSelectedVote&&selected.workflow_key==='bill'&&['reading1','reading2','reading3'].includes(selected.status_code)?<span>Законопроект направлен на соответствующее чтение. Голосование откроется на заседании Государственной Думы после начала рассмотрения этого вопроса и обсуждения.</span>:canOpenSelectedVote?<button className="primary" disabled={busy||readOnly||billSecondReadingBlocked} onClick={openProceduralVote}>{busy?'Открывается…':selected.status_code==='president_veto'?'Открыть голосование по преодолению вето Президента':selected.status_code==='sf_veto'?'Открыть голосование по преодолению отклонения СФ':'Направить на голосование'}</button>:<span>Голосование открывает ответственный институт или преподаватель.</span>}</></div>
       :selected.doc_type==='bank_rate_decision'&&selected.status_code==='adopted'?<div className="formalWaiting" role="status">Решение Совета директоров Банка России принято, новая ключевая ставка действует. Подписание выполняет Председатель Банка России кнопкой «Подписать документ моей подписью» рядом с текстом НПА.</div>
       :isTerminalDocument?<div className="formalWaiting">{terminalDocumentText}</div>:isMeetingProcedureDocument?<div className="formalWaiting">{meetingProcedureHint}</div>:currentAction?canSeeManagement(selected)?procedureBlocked?<div className="documentActionGate" role="status"><CircleAlert size={20}/><div><b>{procedureReadinessPending?'Проверяю комплект…':'Комплект внесения не готов'}</b><p>{procedureReadinessPending?'Система проверяет обязательные материалы.':'Недостающие пункты показаны ниже в едином блоке «Комплект внесения».'}</p></div>{!procedureReadinessPending&&<button type="button" className="secondary" onClick={focusBillPackage}>Исправить комплект</button>}</div>:<><button className="primary" disabled={busy||readOnly||billSecondReadingBlocked} onClick={async()=>{if(readOnly)return;setBusy(true);await advanceFormalDocument(selected.id,'advance');setBusy(false)}}>{currentAction} →</button>{selected.current_owner_key!=='author'&&<div className="formalSecondaryActions"><button disabled={busy||readOnly||billSecondReadingBlocked} onClick={()=>{if(readOnly)return;void advanceFormalDocument(selected.id,'return','Возвращено на доработку')}}><Undo2 size={16}/> Вернуть автору</button><button disabled={busy||readOnly||billSecondReadingBlocked} onClick={()=>{if(readOnly)return;if(confirm('Отклонить документ?'))void advanceFormalDocument(selected.id,'reject','Документ отклонён')}}><XCircle size={16}/> Отклонить</button></div>}</>:<div className="formalWaiting">Ожидается действие другого института. Все участники видят изменение стадии автоматически.</div>
       :<div className="formalWaiting done">Процедура завершена.</div>}</article>
      
      <article className="surface formalPassport"><div className="surfaceHead"><div><small>Паспорт документа</small><h2>Карточка</h2></div></div><dl><div><dt>Номер</dt><dd>{selected.registry_no}</dd></div><div><dt>Субъект</dt><dd>{formalSubjectDisplayLabel(selected.subject_key,selected.subject_label)}</dd></div><div><dt>Автор</dt><dd>{selected.metadata?.acting_role_name&&String(selected.metadata.acting_user_id||'')===selected.author_id?String(selected.metadata.acting_role_name):author?.full_name||'—'}</dd></div><div><dt>Создан</dt><dd>{fmtDateTime(selected.created_at)}</dd></div><div><dt>Ответственный сейчас</dt><dd>{ownerLabel(selected.current_owner_key)}</dd></div></dl>{selected.file_url&&<a className="formalSourceFile" href={selected.file_url} target="_blank" rel="noreferrer">Открыть исходный файл ↗<small>{selected.source_file_name}</small></a>}</article>
      
     </aside>
    </section>
    <section className={'legalProcedureBottomGrid'+(showBudgetPreliminary?'':' single')} aria-label="Процедура документа">
     {showBudgetPreliminary&&<div className="legalProcedureBottomCol legalBudgetReviewCol"><article className="surface budgetPreliminary"><div className="surfaceHead"><div><small>Статья 192 Бюджетного кодекса Российской Федерации</small><h2>Предварительная проверка бюджета</h2></div><span className={budgetReview?.decision==='accept'?'ok':budgetReview?.decision==='return'?'bad':'warn'}>{budgetReview?.decision==='accept'?'Принят к рассмотрению':budgetReview?.decision==='return'?'Возврат':'Проверка'}</span></div>
       <p className="budgetPreliminaryIntro">До I чтения Комитет по бюджету проверяет комплектность проекта. После принятия к рассмотрению проект и материалы направляются комитетам ГД и Счётной палате.</p>
       <div className="budgetPreliminaryChecks"><label><input type="checkbox" checked={budgetDocsOk} onChange={e=>{dossierDirty.current.budget++;setBudgetDocsOk(e.target.checked)}}/> Документы и материалы соответствуют требованиям</label><label><input type="checkbox" checked={budgetDistributed} onChange={e=>{dossierDirty.current.budget++;setBudgetDistributed(e.target.checked)}}/> Проект направлен во все комитеты ГД</label><label><input type="checkbox" checked={budgetAccounts} onChange={e=>{dossierDirty.current.budget++;setBudgetAccounts(e.target.checked)}}/> Получено/смоделировано заключение Счётной палаты</label></div>
       <label className="budgetPreliminaryText">Заключение Комитета по бюджету<textarea rows={4} value={budgetConclusion} onChange={e=>{dossierDirty.current.budget++;setBudgetConclusion(e.target.value)}} placeholder="Оцените соответствие комплекта требованиям, полноту материалов и готовность проекта к рассмотрению Государственной Думой."/></label>
       <label className="budgetPreliminaryText">Примечание<textarea rows={2} value={budgetReviewNote} onChange={e=>{dossierDirty.current.budget++;setBudgetReviewNote(e.target.value)}} placeholder="Замечания, условия возврата или организационные сведения"/></label>
       <div className="budgetPreliminaryDecision"><StyledSelect label="Предварительная проверка бюджета" value={budgetDecision} onChange={v=>{dossierDirty.current.budget++;setBudgetDecision(v as 'draft'|'accept'|'return')}} options={[{value:'draft',label:'Черновик решения'},{value:'accept',label:'Принять к рассмотрению'},{value:'return',label:'Вернуть Правительству'}]}/><button className="primary" disabled={busy} onClick={()=>void saveBudgetPreliminary()}>Зафиксировать проверку</button></div>
      </article></div>}
     <div className="legalProcedureBottomCol legalDocumentRouteCol"><section className="formalProgress legalRouting legalRouteBoard" aria-labelledby="legal-document-route-title">
      <header className="legalRouteBoardHead">
       <div><small>Процедурная карта</small><h2 id="legal-document-route-title">Маршрут документа</h2><p>Полная последовательность движения документа по установленной процедуре.</p></div>
       <div className="legalRouteBoardStatus"><span>{selected.current_step+1} из {selected.workflow_steps.length}</span><b>{selected.status_label}</b></div>
      </header>
      <div className="legalRouteProgress" aria-label={'Процедура выполнена на '+progress+'%'}>
       <div><span>Начало процедуры</span><strong>{progress}%</strong><span>{progress===100?'Завершено':'Текущая стадия'}</span></div>
       <div className="legalRouteProgressTrack"><i style={{width:progress+'%'}}/></div>
      </div>
      <ol className="legalRouteTimeline" aria-label="Стадии маршрута документа">
       {selected.workflow_steps.map((s,i)=>{
        const routeFinished=progress===100;
        const done=i<selected.current_step||(routeFinished&&i===selected.current_step);
        const current=!routeFinished&&i===selected.current_step;
        const event=[...history].reverse().find(h=>h.to_status===s.code);
        const eventDate=event?.created_at||(i===0?selected.created_at:null);
        const actor=event?.actor_id?members.find(m=>m.user_id===event.actor_id)?.full_name:null;
        return <li key={s.code} className={'legalRouteStep '+(done?'done':current?'current':'pending')}>
         <div className="legalRouteRail" aria-hidden="true"><span>{done?<CheckCircle2 size={20}/>:i+1}</span>{i<selected.workflow_steps.length-1&&<i/>}</div>
         <div className="legalRouteStepBody">
          <div className="legalRouteStepTitle"><small>Шаг {i+1}</small><h3>{s.label}</h3></div>
          <div className="legalRouteStepDetails">
           <span><b>Ответственный</b>{ownerLabel(s.owner)}</span>
           {actor&&<span><b>Действие выполнил</b>{actor}</span>}
          </div>
         </div>
         <div className="legalRouteStepState">
          <span>{done?'Завершено':current?'Текущая стадия':'Ожидается'}</span>
          {eventDate&&<time dateTime={eventDate}><Clock3 size={13}/>{new Date(eventDate).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'})}</time>}
         </div>
        </li>
       })}
      </ol>
      <footer className="legalRouteBoardFoot">
       <div><Route size={18}/><span><b>{progress===100?'Процедура завершена':'Документ находится в процедуре'}</b><small>{progress===100?'Все предусмотренные стадии пройдены.':'Сейчас документ находится у: '+ownerLabel(selected.current_owner_key)+'.'}</small></span></div>
       <strong>{selected.workflow_steps.length} {selected.workflow_steps.length===1?'стадия':selected.workflow_steps.length<5?'стадии':'стадий'}</strong>
      </footer>
     </section></div>
    </section>
    <div className="legalBudgetAnnexSlot"><BudgetDocumentAnnex document={selected} onOpenBudget={onOpenBudget} onOpenVotes={onOpenVotes}/></div>
    {selected.workflow_key==='bill'&&<section id="bill-submission-package" className="surface billDossierCompact billReadinessPanel">
      <header className="billDossierCompactHead billReadinessHead">
       <div><small>Комплект законопроекта</small><h2>Комплект внесения</h2><p>Перед движением законопроекта проверьте обязательные блоки ниже. Здесь показано только то, что влияет на готовность документа.</p></div>
       <span className={billReadiness?.committee_ready?'ok':billSubmissionReady?'progress':'bad'}>{billReadiness?.committee_ready?'Готов полностью':billSubmissionReady?'Готов к внесению':'Не готов к внесению'}</span>
      </header>

      <div className="billReadinessProgress">
       <div><span>Готовность комплекта</span><b>{billReadinessStepsDone} из {billReadinessStepsTotal} блоков</b></div>
       <div className="billReadinessProgressTrack" role="progressbar" aria-label="Готовность комплекта законопроекта" aria-valuemin={0} aria-valuemax={100} aria-valuenow={billReadinessPercent}><i style={{width:billReadinessPercent+'%'}}/></div>
      </div>

      <div className="billReadinessSteps">
       <article className={billProfileReady?'ready':'needs-action'}>
        <span className="billReadinessStepNo">{billProfileReady?<CheckCircle2 size={19}/>:1}</span>
        <div className="billReadinessStepCopy">
         <small>Шаг 1</small><h3>Карточка внесения</h3>
         <p>{billProfileReady?'Основные реквизиты заполнены.':'Заполните обязательные реквизиты законопроекта.'}</p>
         <dl><div><dt>Профильный комитет</dt><dd className={billCommittee?'':'missing'}>{billCommitteeLabel}</dd></div><div><dt>Представитель в ГД</dt><dd className={billRepresentativeRequired&&!billRepresentative?'missing':''}>{billRepresentativeRequired?billRepresentativeLabel:(billRepresentative||'Не требуется')}</dd></div></dl>
        </div>
        <span className="billReadinessStepState">{billProfileReady?'Готово':'Нужно заполнить'}</span>
       </article>

       <article className={billMaterialsReady?'ready':'needs-action'}>
        <span className="billReadinessStepNo">{billMaterialsReady?<CheckCircle2 size={19}/>:2}</span>
        <div className="billReadinessStepCopy">
         <small>Шаг 2</small><h3>Обязательные материалы</h3>
         <p>{billMaterialsReady?'Все обязательные приложения загружены.':'Добавьте недостающие приложения к законопроекту.'}</p>
         <div className="billMaterialSummary"><b>{requiredBillPresent} из {requiredBillKinds.length}</b><span>{missingBillMaterialLabels.length?'Не хватает: '+missingBillMaterialLabels.join(', '):'Комплект приложений собран'}</span></div>
        </div>
        <span className="billReadinessStepState">{billMaterialsReady?'Готово':requiredBillPresent+' / '+requiredBillKinds.length}</span>
       </article>

       {showBillCommitteeReadiness&&<article className={billReadiness?.committee_ready?'ready':'needs-action'}>
        <span className="billReadinessStepNo">{billReadiness?.committee_ready?<CheckCircle2 size={19}/>:3}</span>
        <div className="billReadinessStepCopy">
         <small>Шаг 3</small><h3>Заключение профильного комитета</h3>
         <p>{billReadiness?.committee_ready?'Итоговое заключение зафиксировано.':'После проверки материалов комитет должен зафиксировать итоговое заключение.'}</p>
         {billConclusion&&<div className="billMaterialSummary"><b>{billConclusion.finalized?'Зафиксировано':'Черновик'}</b><span>{billConclusion.recommendation==='proceed'?'Рекомендовано продолжить процедуру':billConclusion.recommendation==='return'?'Рекомендовано вернуть на доработку':billConclusion.recommendation==='reject'?'Рекомендовано отклонить':'Итоговая рекомендация ещё не выбрана'}</span></div>}
        </div>
        <span className="billReadinessStepState">{billReadiness?.committee_ready?'Готово':'Требует решения'}</span>
       </article>}
      </div>

      <footer className="billReadinessFooter">
       <div><b>{billSubmissionReady?'Комплект для внесения сформирован':'Следующее действие'}</b><span>{billSubmissionReady?(showBillCommitteeReadiness&&!billReadiness?.committee_ready?'Ожидается заключение профильного комитета.':'Документ может двигаться дальше по процедуре.'):(billProfileReady?'Добавьте обязательные материалы.':'Заполните карточку внесения.')}</span></div>
       {(canMaintainBillPackage||canAddSupportDocument)&&<button type="button" className={billSubmissionReady?'secondary':'primary'} aria-expanded={billDossierOpen} onClick={()=>setBillDossierOpen(open=>!open)}><ClipboardList size={17}/>{billDossierOpen?'Закрыть панель':editingInitialPackage?(billSubmissionReady?'Изменить комплект':'Заполнить комплект'):'Открыть сопровождение'}</button>}
      </footer>

      {billDossierOpen&&<div className="billDossierEditor">
       <div className="billDossierEditorHead"><div><small>{editingInitialPackage?'ИСХОДНЫЙ КОМПЛЕКТ':'СОПРОВОЖДЕНИЕ ДОКУМЕНТА'}</small><h3>{editingInitialPackage?'Карточка и материалы инициатора':'Документы, поступающие по ходу процедуры'}</h3></div><span>{editingInitialPackage?'До внесения законопроекта':'Все заключения, решения, отзывы и письма сохраняются в хронологии НПА'}</span></div>

       {editingInitialPackage?<div className="billDossierLayout">
        <section className="billDossierCard"><div className="billDossierCardHead"><b>Карточка внесения</b><small>Комитет, представитель и параметры исходного комплекта</small></div><div className="billProfileForm"><label><input type="checkbox" checked={billFinancial} onChange={e=>{dossierDirty.current.profile++;setBillFinancial(e.target.checked)}}/> Требуется ФЭО</label><label><input type="checkbox" checked={billGovernmentOpinion} onChange={e=>{dossierDirty.current.profile++;setBillGovernmentOpinion(e.target.checked)}}/> Требуется заключение Правительства</label><StyledSelect label="Профильный комитет" value={billCommittee} onChange={value=>{dossierDirty.current.profile++;setBillCommittee(value)}} options={[{value:'',label:'Не выбран'},...committeeUnits.map(x=>({value:x.unit_key,label:x.title}))]}/><StyledSelect label="Представитель в ГД" value={billRepresentative} onChange={value=>{dossierDirty.current.profile++;setBillRepresentative(value)}} options={[{value:'',label:'Не указан'},...members.filter(m=>m.kind==='student').map(m=>({value:m.user_id,label:m.full_name}))]}/><textarea rows={2} value={billNote} onChange={e=>{dossierDirty.current.profile++;setBillNote(e.target.value)}} placeholder="Комментарий к внесению"/>{(selected.author_id===me?.user_id||teacher)&&<button className="secondary" disabled={busy} onClick={()=>void saveBillProfile()}>{busy?'Сохраняю…':'Сохранить карточку'}</button>}</div></section>
        <section className="billDossierCard"><div className="billDossierCardHead"><b>Материалы субъекта инициативы</b><small>Только документы, обязательные при первоначальном внесении</small></div><div className="billPackageList billPackageListCanonical">{requiredBillKinds.map(kind=>{const bf=billFiles.find(x=>x.file_kind===kind);return <div key={kind} className={bf?.status||'missing'}><span className="billPackageStatusIcon">{bf?.status==='accepted'?<CheckCircle2 size={18}/>:bf?.status==='revision'?<CircleAlert size={18}/>:bf?<CircleDot size={18}/>:<FileText size={18}/>}</span><div><b>{billFileLabels[kind]||'Материал законопроекта'}</b>{bf&&<a href={bf.url||'#'} target="_blank" rel="noreferrer">{bf.file_name}</a>}{bf?.note&&<small>{bf.note}</small>}</div></div>})}</div>{selected.author_id===me?.user_id&&<div className="billPackageUpload"><StyledSelect label="Добавить материал" value={billFileKind} onChange={setBillFileKind} options={Object.entries(billFileLabels).map(([k,v])=>({value:k,label:v}))}/><label><Upload size={17}/>{billFile?.name||'Выберите файл'}<input type="file" accept=".pdf,.doc,.docx,.txt" onChange={e=>setBillFile(e.target.files?.[0]||null)}/></label><button disabled={busy||!billFile} onClick={()=>void uploadBillFile()}>{busy?'Загрузка…':'Загрузить'}</button></div>}</section>
       </div>:<section className="supportLedger">
        <header className="supportLedgerHead"><div><small>Накопительное сопровождение</small><h3>Сопроводительные документы</h3><p>Каждый орган процесса может добавить документ на своей стадии. Уже добавленные материалы не исчезают при дальнейшем движении НПА.</p></div><span>{supportDocuments.length}</span></header>
        <div className="supportLedgerList">{supportDocuments.length?supportDocuments.map(item=>{
         const stepLabel=selected.workflow_steps.find(step=>step.code===item.stage_code)?.label||item.stage_code;
         const creator=item.created_by?members.find(m=>m.user_id===item.created_by)?.full_name||'Участник':'Система';
         return <article key={item.id} className="supportDocumentRow"><span className="supportDocumentIcon"><FileText size={19}/></span><div><small>{supportCategoryLabels[item.category]||item.category} · {stepLabel}</small><h4>{item.title}</h4>{item.note&&<p>{item.note}</p>}<span>{creator} · {fmtDateTime(item.created_at)}</span></div>{item.url&&<a href={item.url} target="_blank" rel="noreferrer">Открыть файл ↗</a>}</article>
        }):<div className="supportLedgerEmpty"><FileText size={24}/><div><b>Сопроводительных документов пока нет</b><span>Они появятся здесь по мере работы комитетов, палат и других участников процедуры.</span></div></div>}</div>
        {canAddSupportDocument&&<div className="supportLedgerActions">{!supportFormOpen?<button type="button" className="secondary" onClick={()=>setSupportFormOpen(true)}><Plus size={17}/> Добавить сопроводительный документ</button>:<div className="supportDocumentForm"><StyledSelect label="Тип документа" value={supportCategory} onChange={setSupportCategory} options={Object.entries(supportCategoryLabels).filter(([key])=>key!=='committee_conclusion').map(([value,label])=>({value,label}))}/><label>Название<input value={supportTitle} onChange={e=>setSupportTitle(e.target.value)} placeholder="Например: Заключение Правового управления"/></label><label>Комментарий<textarea rows={2} value={supportNote} onChange={e=>setSupportNote(e.target.value)} placeholder="Кратко укажите содержание или основание"/></label><label className="supportFilePicker"><Upload size={17}/>{supportFile?.name||'Прикрепить файл (необязательно)'}<input type="file" accept=".pdf,.doc,.docx,.txt,.xlsx,.xls" onChange={e=>setSupportFile(e.target.files?.[0]||null)}/></label><div><button type="button" className="secondary" onClick={()=>{setSupportFormOpen(false);setSupportFile(null)}}>Отмена</button><button type="button" className="primary" disabled={busy||supportTitle.trim().length<3} onClick={()=>void addSupportDocument()}>{busy?'Добавляю…':'Добавить в сопровождение'}</button></div></div>}</div>}
       </section>}

       {(selected.status_code==='committee'||billConclusion)&&<section className="billCommitteeConclusion billDossierCard">
        <div className="billDossierCardHead"><b>Заключение профильного комитета</b><small>{billConclusion?.finalized?'Заключение уже включено в сопровождение документа':'После фиксации заключение попадёт в сопровождение и сразу изменит дальнейший маршрут'}</small></div>
        {billConclusion?.finalized?<div className="committeeConclusionFinal"><CheckCircle2 size={22}/><div><b>Заключение зафиксировано</b><span>{billConclusion.recommendation==='proceed'?'Документ передан в Совет Государственной Думы.':billConclusion.recommendation==='return'?'Документ возвращён автору на доработку.':'Документ отклонён по итоговой рекомендации.'}</span></div></div>:<>
         <StyledSelect label="Докладчик" value={committeeRapporteur} onChange={value=>{dossierDirty.current.committee++;setCommitteeRapporteur(value)}} options={[{value:'',label:'Не выбран'},...members.filter(m=>m.kind==='student').map(m=>({value:m.user_id,label:m.full_name}))]}/>
         <label>Соответствие Конституции, ФКЗ и ФЗ<textarea rows={3} value={committeeLegal} onChange={e=>{dossierDirty.current.committee++;setCommitteeLegal(e.target.value)}}/></label>
         <label>Внутренняя логика и противоречия<textarea rows={3} value={committeeLogic} onChange={e=>{dossierDirty.current.committee++;setCommitteeLogic(e.target.value)}}/></label>
         <label>Полнота перечня изменяемых актов<textarea rows={3} value={committeeActs} onChange={e=>{dossierDirty.current.committee++;setCommitteeActs(e.target.value)}}/></label>
         <StyledSelect label="Рекомендация" value={committeeRecommendation} onChange={v=>{dossierDirty.current.committee++;setCommitteeRecommendation(v as typeof committeeRecommendation)}} options={[{value:'draft',label:'Черновик'},{value:'proceed',label:'Передать в Совет ГД'},{value:'return',label:'Вернуть субъекту инициативы'},{value:'reject',label:'Рекомендовать отклонить'}]}/>
         <div className="committeeConclusionOutcome"><CircleAlert size={17}/><span>{committeeRecommendation==='proceed'?'После фиксации документ автоматически перейдёт на этап «Совет Государственной Думы».':committeeRecommendation==='return'?'После фиксации документ автоматически вернётся автору на доработку.':committeeRecommendation==='reject'?'После фиксации документ будет переведён в статус «Отклонён».':'Выберите итоговую рекомендацию, чтобы система могла завершить этап комитета.'}</span></div>
         {canSeeManagement(selected)&&<div className="committeeConclusionActions"><button className="secondary" disabled={busy||readOnly} onClick={()=>{if(!readOnly)void saveCommitteeConclusion(false)}}>Сохранить черновик</button><button className="primary" disabled={busy||readOnly||committeeRecommendation==='draft'} onClick={()=>{if(!readOnly)void saveCommitteeConclusion(true)}}>{committeeRecommendation==='proceed'?'Зафиксировать и передать в Совет ГД':committeeRecommendation==='return'?'Зафиксировать и вернуть автору':committeeRecommendation==='reject'?'Зафиксировать и отклонить':'Зафиксировать заключение'}</button></div>}
        </>}
       </section>}
      </div>}
     </section>}
    <details className="surface formalHistoryDisclosure"><summary className="formalHistorySummary"><div className="formalHistorySummaryMain"><div><small>Журнал действий</small><h2>История изменений</h2></div><span className="formalHistoryCount">{history.length} записей</span></div><span className="formalHistoryChevron" aria-hidden="true"><ChevronDown size={18}/></span></summary><div className="formalHistoryBody"><div className="formalLinkedVotes">{votes.filter(v=>v.formal_document_id===selected.id).map(v=><button type="button" key={v.id} onClick={()=>onOpenVotes(v.id)}><b>{v.title}</b><span>{v.formal_step_code==='reference'?'Ознакомительное · ':''}{v.status==='open'?'Голосование открыто':v.result_label||'Голосование завершено'}</span></button>)}</div><div>{history.length?history.map(h=><div className="formalHistoryRow" key={h.id}><span/><div><time>{fmtDateTime(h.created_at)}</time><b>{h.action}</b><small>{h.actor_id?members.find(m=>m.user_id===h.actor_id)?.full_name||'Участник':'Система'}{h.note?' · '+h.note:''}</small></div></div>):<div className="emptyState">История пока пуста.</div>}</div></div></details>
    <CivicDiscussion key={selected.id} kind="document" targetId={selected.id} g={g} readOnly={readOnly}/>
    {revisions.length>0&&<details className="documentRevisionList"><summary>Предыдущие редакции · {revisions.length}</summary>{revisions.map(r=><HistoricalRevisionItem key={r.id} revision={r} documentId={selected.id} canRestore={canEditSelected&&!editing} onRestore={(title,body,revision)=>{if(selectedDocument.current!==selected.id)return;setEditTitle(title);setEditBody(body);setEditNote('Восстановлен текст редакции '+revision);setEditRevision(Number(selected.metadata?.revision||1));setEditing(true)}}/>)}</details>}
   </>}</article>
  </section>}

  <section className="formalLawBase"><div><small>Правовые ориентиры</small><h2>Как устроена процедура</h2></div><div className="formalLawLinks"><a href="https://www.consultant.ru/document/cons_doc_LAW_28399/" target="_blank" rel="noreferrer"><b>Конституция РФ</b><span>Ст. 104–107 · законодательная инициатива и принятие законов ↗</span></a><a href="https://sozd.duma.gov.ru/" target="_blank" rel="noreferrer"><b>СОЗД Государственной Думы</b><span>Образцы и реальное движение законопроектов ↗</span></a><a href="https://publication.pravo.gov.ru/" target="_blank" rel="noreferrer"><b>Официальное опубликование</b><span>Официальные тексты принятых актов ↗</span></a></div></section>
 <a className="legalEmblemSources" href="/emblems/sources.json" target="_blank" rel="noreferrer">Источники эмблем и условия использования</a>
 </div>;
}
