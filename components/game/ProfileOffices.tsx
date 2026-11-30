'use client';
import {userError} from '@/lib/userError';
import {useEffect,useRef,useState} from 'react';
import {Landmark,ShieldCheck,Clock3} from 'lucide-react';
import {supabase} from '@/lib/supabase';
import type {ReturnTypeRepublic} from './viewTypes';
import type {RoleGroup} from './gameOfficeCatalog';
import {hasActiveGameRole} from './stageRoles';
type Office={id:string;role_title:string;status:string};
type Membership={id:string;title:string;unit_kind:'committee'|'ministry';assignment_role:'head'|'member'|'deputy';linked_office_id:string|null;mandates?:number};
type ProfileAppointments={offices:Office[];memberships:Membership[]};
const EMPTY_APPOINTMENTS:ProfileAppointments={offices:[],memberships:[]};
function membershipTitle(m:Membership){
 const prefix=m.unit_kind==='ministry'?'Министерство':'Комитет';
 const suffix=m.title.replace(new RegExp('^'+prefix+'\\s*','u'),'').trim();
 if(!suffix||suffix===m.title)return (m.assignment_role==='head'?'Руководитель':m.assignment_role==='deputy'?'Заместитель руководителя':'Член')+' — '+m.title;
 if(m.unit_kind==='ministry')return (m.assignment_role==='head'?'Руководитель Министерства':m.assignment_role==='deputy'?'Заместитель министра':'Член Министерства')+' '+suffix;
 return (m.assignment_role==='head'?'Председатель комитета':m.assignment_role==='deputy'?'Заместитель председателя комитета':'Член комитета')+' Государственной Думы '+suffix;
}
function membershipCaption(m:Membership){
 const label=m.assignment_role==='head'?'Руководитель органа':m.assignment_role==='deputy'?'Заместитель руководителя':'Член органа';
 return label+(m.unit_kind==='committee'&&Number(m.mandates)>0?' · Мандатов: '+m.mandates:'');
}
export default function ProfileOffices({g,userId,readOnly=false,roleGroups,catalogReady,catalogError}:{g:ReturnTypeRepublic;userId:string;readOnly?:boolean;roleGroups:RoleGroup[];catalogReady:boolean;catalogError:string}){
 const students=g.members.filter(m=>m.kind==='student');
 const initialTarget=students.some(m=>m.user_id===userId)?userId:g.teacher?students[0]?.user_id||'':userId;
 const [targetId,setTargetId]=useState(initialTarget),[snapshot,setSnapshot]=useState<{scope:string;data:ProfileAppointments}|null>(null),[roleChoice,setRoleChoice]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const request=useRef(0);
 const scope=(g.game?.id||'')+':'+targetId;
 const loaded=snapshot?.scope===scope;
 const {offices,memberships}=loaded?snapshot.data:EMPTY_APPOINTMENTS;
 const extraMemberships=memberships.filter(m=>!m.linked_office_id||!offices.some(o=>o.id===m.linked_office_id&&o.status==='active'));
 const role=roleChoice.trim();
 const roleAllowed=roleGroups.some(group=>group.roles.includes(role));
 const target=g.members.find(m=>m.user_id===targetId),active=offices.filter(o=>o.status==='active');
 const canInitiate=!readOnly&&(g.teacher||hasActiveGameRole(g,/президент|председатель.*правительств|глава/i));
 async function load(){
  const token=++request.current;
  if(!g.game||!targetId){setSnapshot(null);return}
  const r=await supabase.rpc('get_profile_offices_and_memberships',{p_game:g.game.id,p_user:targetId});
  if(token!==request.current)return;
  if(r.error)setNotice(userError(r.error));else setSnapshot({scope,data:(r.data||EMPTY_APPOINTMENTS) as ProfileAppointments});
 }
 useEffect(()=>{setTargetId(initialTarget);setNotice('')},[userId,g.teacher]);
 useEffect(()=>{setRoleChoice('')},[targetId,roleGroups]);
 useEffect(()=>{if(g.teacher&&!students.some(m=>m.user_id===targetId))setTargetId(students[0]?.user_id||'')},[g.members,targetId,g.teacher]);
 useEffect(()=>{void load();return()=>{request.current++}},[g.game?.id,targetId,g.members]);
 async function appoint(){
  if(readOnly||!g.game||busy||!target||target.kind!=='student'||!catalogReady||!roleAllowed||offices.some(o=>o.role_title.toLocaleLowerCase('ru-RU')===role.toLocaleLowerCase('ru-RU')))return;
  setBusy(true);setNotice('');
  const r=await supabase.rpc('appoint_game_office',{p_game:g.game.id,p_user:targetId,p_role:role.trim(),p_basis:g.teacher?'Назначение должности в органе публичной власти':'Представление о назначении должностного лица',p_exception:g.teacher});
  setNotice(r.error?userError(r.error):g.teacher?'Должность назначена. Полномочия доступны автоматически.':'Представление направлено преподавателю.');
  if(!r.error){setRoleChoice('');await Promise.all([load(),g.refresh()])}setBusy(false);
 }
 async function review(id:string,approve:boolean){
  if(readOnly||busy)return;setBusy(true);
  const r=await supabase.rpc('review_game_office',{p_id:id,p_approve:approve});
  setNotice(r.error?userError(r.error):approve?'Роль назначена.':'Роль снята.');
  if(!r.error)await Promise.all([load(),g.refresh()]);setBusy(false);
 }
 return <section className="profileOffices"><header><div><small>Полномочия участника</small><h2>Государственные должности и полномочия</h2></div><Landmark size={24}/></header>
  <p className="officeRoleExplanation">Здесь отображаются должности и назначения в составе министерств и комитетов. При оформлении документа выбирается уполномоченная должность. Членство само по себе не заменяет должность руководителя; полномочия определяются правилами игры.</p>
  {g.teacher&&<p className="officeRoleExplanation">Преподаватель управляет назначениями. Выбор должности при оформлении документа не изменяет права участника и не ограничивает административный доступ.</p>}
  {g.teacher&&<label className="officeStudentPicker">Студент<select aria-label="Студент для назначения роли" value={targetId} onChange={e=>{setTargetId(e.target.value);setNotice('')}}>{!students.length&&<option value="">В игре пока нет студентов</option>}{students.map(m=><option key={m.user_id} value={m.user_id}>{m.full_name}</option>)}</select></label>}
  {target?.kind==='student'&&<>
   {loaded?<p className="officeRoleExplanation">Назначений: <strong>{active.length+extraMemberships.length}</strong>. Действующих должностей: {active.length}; дополнительных назначений в органах: {extraMemberships.length}.</p>:<p className="officeRoleExplanation" role="status">Сведения о назначениях загружаются.</p>}
   <div className="officeCards">{offices.map(o=><article key={o.id} className={o.status==='pending'?'pending':''}><span className="officeIcon">{o.status==='active'?<ShieldCheck/>:<Clock3/>}</span><div><h3>{o.role_title}</h3><p>{o.status==='pending'?'Ожидает утверждения':'Полномочия действуют'}{memberships.filter(m=>m.linked_office_id===o.id).map(m=><span key={m.id}> · {membershipCaption(m)}</span>)}</p></div>{g.teacher&&!readOnly&&<div className="officeActions">{o.status==='pending'&&<button disabled={busy} onClick={()=>void review(o.id,true)}>Назначить</button>}<button disabled={busy} onClick={()=>void review(o.id,false)}>{o.status==='pending'?'Отклонить':'Снять'}</button></div>}</article>)}{extraMemberships.map(m=><article key={'membership:'+m.id}><span className="officeIcon"><ShieldCheck/></span><div><h3>{membershipTitle(m)}</h3><p>Назначение в составе органа{m.unit_kind==='committee'&&Number(m.mandates)>0?' · Мандатов: '+m.mandates:''}</p></div></article>)}{loaded&&!offices.length&&!extraMemberships.length&&<p>Назначенных ролей пока нет.</p>}</div>
   {canInitiate&&loaded&&<div className="officeAssignmentForm officeAssignmentFormRefined">
    <div className="officeAssignmentPicker">
     <label>Добавить должность
      <select aria-label="Роль для назначения" value={roleChoice} onChange={e=>setRoleChoice(e.target.value)} disabled={busy||!catalogReady}>
       <option value="">{catalogReady?'Выберите должность из списка':'Загружаем должности игры…'}</option>
       {roleGroups.map(group=><optgroup key={group.label} label={group.label}>
        {group.roles.map(r=>{const assigned=offices.some(o=>o.role_title.toLocaleLowerCase('ru-RU')===r.toLocaleLowerCase('ru-RU'));return <option key={r} value={r} disabled={assigned}>{r}{assigned?' — уже назначена':''}</option>})}
       </optgroup>)}
      </select>
     </label>
    </div>
    <button type="button" disabled={busy||!catalogReady||!roleAllowed||offices.some(o=>o.role_title.toLocaleLowerCase('ru-RU')===role.toLocaleLowerCase('ru-RU'))} onClick={()=>void appoint()}>{busy?'Назначение…':g.teacher?'Назначить должность':'Предложить назначение'}</button>
    {catalogError&&<small role="alert">{catalogError}</small>}
    <small>Перечень соответствует правилам ГОС.ID. Состав министерств и комитетов изменяется в разделе формирования соответствующих органов. Полномочия проверяются сервером.</small>
   </div>}
  </>}
  {!g.teacher&&target?.kind==='teacher'&&<p>Преподаватель имеет полный административный доступ.</p>}
  {notice&&<p role="status">{notice}</p>}
 </section>;
}
