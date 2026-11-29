'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const shell=fs.readFileSync('components/GameClient.tsx','utf8');
const grades=fs.readFileSync('components/game/GradesView.tsx','utf8');
const crisis=fs.readFileSync('components/game/CrisisRoom.tsx','utf8');
const governance=fs.readFileSync('components/game/GovernanceStageWorkspace.tsx','utf8');
assert(shell.includes("g.members.find(m=>m.kind==='student'&&!m.roster_archived_at)"),
 'Generic student preview must use a real active participant, not an invented role');
assert(shell.includes("offices.filter(o=>o.user_id===m.user_id&&o.status==='active')"),
 'Secondary offices must determine visual access');
assert(shell.includes("previewUserId={previewMode&&teacher&&previewStudent?.kind==='student'"),
 'Grade journal must identify the selected actual student');
assert(grades.includes("eq('user_id',safePreviewUserId).order('stage_no').limit(16)"),
 'One bounded student read per selected assessment type');
assert(grades.includes("useGameTableSync(authId===null||safePreviewUserId?undefined:game?.id"),
 'No recurring grade subscription during preview');
assert(grades.includes("const students=members.filter(m=>m.kind==='student'&&(!safePreviewUserId||m.user_id===safePreviewUserId))"),
 'Do not fake zero scores for other students in preview');
assert(shell.includes("<CrisisRoom g={vg} readOnly={previewMode||observer}/>"),
 'An active crisis must remain visible in student preview');
assert(crisis.includes('value={readOnly?myResponse?.action_plan||\'\':plan} disabled={readOnly}'),
 'Actual selected response text is shown without mutating it');
assert(governance.includes('<CrisisRoom g={g} readOnly={viewer}/>'),
 'Closed stage must not write through nested crisis panel');
assert(shell.includes("<ChatPanel g={vg} readOnly={previewMode||observer||!!previewGuest}"),
 'Preview chats cannot write messages under teacher identity');
for(const key of ['manageStage','voteForPartyChair','updatePartyStatistics','teacherManagePartyMember','deleteVote','deletePartyDocument','deleteFormalDocument','editChatMessage','setChatPin','markChatRead','setChatChannelPinned','sendRecordingPreview']){
 assert(new RegExp('\\b'+key+':blocked').test(shell),'Student preview must block inherited mutator '+key);
}
assert(shell.includes('chatOverview:[]'),'Teacher unread counts may not masquerade as student read state');
assert(shell.includes("const sectionBadge=(key:string)=>viewAs?0:"),'Preview does not display teacher badge counts');
console.log('PASS: teacher preview uses real student, role-aware read-only views, bounded grade reads, no new subscriptions or privileged writes');


const documents=fs.readFileSync('components/game/DocumentsView.tsx','utf8');
const start=documents.indexOf(' function canPreviewManage(doc:FormalDocument){');
const end=documents.indexOf('\n const canSeeManagement=',start);
assert(start>=0&&end>start,'Read-only visibility must be separate from live authorization');
const previewSource=documents.slice(start,end).replace('doc:FormalDocument','doc');
const visible=new Function('readOnly','me','activeRoles','doc',previewSource+';return canPreviewManage(doc);');
const student={kind:'student',user_id:'chair',role_title:'Председатель Государственной Думы'};
const doc={status_code:'registered',current_owner_key:'gd_staff',workflow_key:'bill',doc_type:'fz_bill',author_id:'author'};
assert(visible(true,student,[],doc),'Duma chair sees routing action');
assert(visible(true,{...student,role_title:'Председатель Правительства Российской Федерации'},['Заместитель Председателя Государственной Думы №1'],doc),'Deputy chair secondary office is visible');
assert(!visible(true,{...student,role_title:'Депутат Государственной Думы'},[],doc),'Ordinary deputy cannot see chair routing');
assert(!visible(true,{...student,role_title:'Депутат Государственной Думы'},['Председатель Правительства Российской Федерации'],doc),'Words from unrelated offices cannot be combined');
assert(!visible(true,{...student,kind:'observer'},[],doc),'Guest cannot see management actions');
assert(!visible(true,{...student,roster_archived_at:'2026-11-30'},[],doc),'Archived student cannot see management actions');
assert(!visible(true,student,[],{...doc,status_code:'rejected'}),'Terminal document has no routing action');
assert(!visible(false,student,[],doc),'Live rights are not replaced by preview hints');
assert(visible(true,student,[],{...doc,status_code:'council',current_owner_key:'gd_council'}),'Chair sees next council action');
assert(!visible(true,student,['Сенатор'],{...doc,status_code:'sf',current_owner_key:'sf'}),'Teacher-only Senate branch stays unavailable');
assert(documents.includes('currentAction?canSeeManagement(selected)?'),'Procedure controls use visual permissions');
assert(documents.includes("if(readOnly)return;setBusy(true);await advanceFormalDocument(selected.id,'advance')"),'Preview advance handler cannot execute');
assert(documents.includes("if(readOnly)return;void advanceFormalDocument(selected.id,'return'"),'Preview return handler cannot execute');
assert(documents.includes("if(readOnly)return;if(confirm('Отклонить документ?'))"),'Preview reject handler cannot execute');
assert(documents.includes('disabled={busy||readOnly||billSecondReadingBlocked}'),'Preview buttons are disabled');
assert(shell.includes('advanceFormalDocument:blocked as typeof g.advanceFormalDocument'),'Preview also blocks inherited mutation');
console.log('PASS: NPA chair/deputy/guest preview visibility and mutation guards');
