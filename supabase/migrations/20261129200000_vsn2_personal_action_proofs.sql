-- Immutable minimal evidence for validated RPC actions and restrictions.
-- Existing stages retain their formula; no new polling, no historical guesses.
alter table private.vsn2_authority_events drop constraint vsn2_authority_events_source_check;
alter table private.vsn2_authority_events add constraint vsn2_authority_events_source_check check(source in ('member','office','institution','municipal','access','consequence'));
alter table private.vsn2_authority_epoch add column consequences_captured_at timestamptz;
CREATE OR REPLACE FUNCTION private.vsn2_authority_projection(p_source text, p_row jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 select case p_source
 when 'member' then jsonb_build_object('kind',p_row->'kind','role',p_row->'role_title','team',p_row->'team','archived_at',p_row->'roster_archived_at','party_joined_at',p_row->'party_joined_at')
 when 'office' then jsonb_build_object('role',p_row->'role_title','status',p_row->'status')
 when 'institution' then jsonb_build_object('unit',p_row->'unit_id','unit_kind',p_row->'unit_kind','role',p_row->'assignment_role','party',p_row->'party_id','mandates',p_row->'mandates_allocated')
 when 'municipal' then jsonb_build_object('project',p_row->'project_id')
 when 'access' then jsonb_build_object('action',p_row->'action','blocked_at',p_row->'blocked_at')
 when 'consequence' then jsonb_build_object('status',p_row->'status','until_at',p_row->'until_at') end
$function$;
lock table public.game_role_consequences in share row exclusive mode;
update private.vsn2_authority_epoch set consequences_captured_at=clock_timestamp();
insert into private.vsn2_authority_events(game_id,user_id,source,entity_key,observed_at,state)
select c.game_id,c.user_id,'consequence','consequence',e.consequences_captured_at,
 private.vsn2_authority_projection('consequence',to_jsonb(c))
from public.game_role_consequences c cross join private.vsn2_authority_epoch e;
create trigger zz_vsn2_consequence_history after insert or update of status,until_at or delete on public.game_role_consequences
for each row execute function private.vsn2_record_authority_change('consequence');

create function private.vsn2_role_unrestricted_throughout(p_game uuid,p_user uuid,p_start timestamptz,p_end timestamptz)
returns boolean language sql stable set search_path=pg_catalog,private,pg_temp
as $restriction$
 select coalesce(p_end>=p_start and p_start>=(select consequences_captured_at from private.vsn2_authority_epoch)
 and not coalesce((select state is not null and state->>'status'<>'active'
   and ((state->>'until_at') is null or (state->>'until_at')::timestamptz>p_start)
   from private.vsn2_authority_events where game_id=p_game and user_id=p_user and source='consequence' and observed_at<=p_start
   order by observed_at desc,id desc limit 1),false)
 and not exists(select 1 from private.vsn2_authority_events where game_id=p_game and user_id=p_user and source='consequence'
   and observed_at>p_start and observed_at<=p_end and state is not null and state->>'status'<>'active'
   and ((state->>'until_at') is null or (state->>'until_at')::timestamptz>observed_at)),false)
$restriction$;
revoke all on function private.vsn2_role_unrestricted_throughout(uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;

create table private.vsn2_personal_action_proofs (
 game_id uuid not null references public.games(id) on delete cascade,
 stage_no integer not null check(stage_no in (1,6,10,14)),
 user_id uuid not null references auth.users(id) on delete cascade,
 duty_key text not null check(length(duty_key) between 1 and 200),
 label text not null check(length(label) between 1 and 200),
 alias text,
 occurred_at timestamptz not null default now(),
 primary key(game_id,stage_no,user_id,duty_key)
);
alter table private.vsn2_personal_action_proofs enable row level security;
revoke all on private.vsn2_personal_action_proofs from public,anon,authenticated;

create function private.vsn2_record_personal_action(p_game uuid,p_stage integer,p_key text,p_label text,p_alias text default null)
returns void language plpgsql security definer set search_path=pg_catalog,public,private,pg_temp
as $record$
declare u uuid:=auth.uid();
begin
 if u is null or not private.vsn2_stage_is_active(p_game,p_stage) then return;end if;
 if not exists(select 1 from public.game_stages s where s.game_id=p_game and s.stage_no=p_stage and s.status='open'
    and s.opened_at<=now() and (s.deadline is null or s.deadline>now())) then return;end if;
 -- Concurrent stages 10/11: do not misattribute a stage-11 revision to stage 10.
 if p_stage=10 and exists(select 1 from public.game_stages s where s.game_id=p_game and s.stage_no=11 and s.status='open') then return;end if;
 if not exists(select 1 from public.game_members m where m.game_id=p_game and m.user_id=u and m.kind='student' and m.roster_archived_at is null)
    or not private.role_is_available(p_game,u) then return;end if;
 insert into private.vsn2_personal_action_proofs(game_id,stage_no,user_id,duty_key,label,alias)
 values(p_game,p_stage,u,lower(p_key),p_label,lower(p_alias))
 on conflict(game_id,stage_no,user_id,duty_key) do nothing;
end
$record$;
revoke all on function private.vsn2_record_personal_action(uuid,integer,text,text,text) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION private.vsn2_tracked_duty_statuses(p_game uuid, p_user uuid, p_stage integer, p_start timestamp with time zone, p_end timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'private', 'pg_temp'
AS $function$
 with original as materialized (
   select value->>'key' key,value->>'label' label,'fulfilled'::text status
   from jsonb_array_elements(private.vsn2_verified_special_duties(p_game,p_user,p_stage,p_start,p_end))
 ), confirmed as (
   select 'party_chair_ballots:'||b.party_id::text key,'Личный бюллетень выборов председателя партии'::text label,'fulfilled'::text status
   from public.party_chair_ballots b
   where p_stage=1 and b.game_id=p_game and b.voter_id=p_user and b.voted_at between p_start and p_end
     and exists(select 1 from public.game_stages s where s.game_id=p_game and s.stage_no=p_stage and s.status='completed')
   union all
   select 'government_sessions:'||s.id::text,'Утверждение повестки Правительства','fulfilled'
   from public.government_sessions s where p_stage=11 and s.game_id=p_game and s.stage_no=p_stage
     and s.agenda_approved_by=p_user and s.agenda_approved_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,s.agenda_approved_at,s.agenda_approved_at)
   union all
   select 'state_programs:'||d.id::text,'Подписание принятой государственной программы','fulfilled'
   from public.state_programs d join public.game_votes v on v.id=d.government_vote_id and v.game_id=d.game_id
   where p_stage=11 and d.game_id=p_game and d.signed_by=p_user and d.signed_at between p_start and p_end
     and v.stage_no=p_stage and v.status='closed' and v.procedure_key='state_program' and v.result_code='passed' and v.result_quorum_met
     and v.closed_at<=d.signed_at
     and private.vsn2_student_eligible_throughout(p_game,p_user,d.signed_at,d.signed_at)
   union all
   select 'presidential_addresses:'||d.id::text,'Публикация послания Президента и утверждённых целей','fulfilled'
   from public.presidential_addresses d
   where p_stage=10 and d.game_id=p_game and d.stage_no=p_stage and d.status='published'
     and d.published_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,d.published_at,d.published_at)
     and exists(select 1 from public.formal_documents f
       where f.game_id=p_game and f.stage_no=p_stage and f.author_id=p_user
       and f.metadata->>'presidential_address_id'=d.id::text
       and f.metadata->>'approved_by'=p_user::text and f.metadata->>'document_kind'='presidential_address'
       and exists(select 1 from public.formal_document_history h where h.document_id=f.id and h.game_id=p_game
         and h.actor_id=p_user and h.action='Зарегистрировано послание Президента' and h.created_at between p_start and p_end))
   union all
   select 'government_program_speaker_questions:'||q.id::text,'Личный ответ на вопрос к государственной программе','fulfilled'
   from public.government_program_speaker_questions q join public.government_sessions s on s.id=q.session_id and s.game_id=q.game_id
   where p_stage=11 and q.game_id=p_game and s.stage_no=p_stage and q.answered_by=p_user
     and q.answered_at between p_start and p_end and nullif(btrim(q.answer_text),'') is not null
     and private.vsn2_student_eligible_throughout(p_game,p_user,q.answered_at,q.answered_at)
   union all
   select 'institution_meeting_records:'||m.institution_key||':agenda','Утверждение повестки Государственной Думы','fulfilled'
   from public.institution_meeting_records m where p_stage=12 and m.game_id=p_game and m.stage_no=p_stage and m.institution_key='gd'
     and m.agenda_approved_by=p_user and m.agenda_approved_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,m.agenda_approved_at,m.agenda_approved_at)

 ), missed as (
   select 'presidential_student_system_votes:'||p_user::text key,'Личное голосование по системе выборов Президента'::text label,'unfulfilled'::text status
   from public.presidential_student_system_result r join public.presidential_election_schedule s using(game_id)
   where p_stage=6 and r.game_id=p_game and r.finalized_at between p_start and p_end
     and r.finalized_at>greatest(p_start,s.updated_at)
     and private.vsn2_student_eligible_throughout(p_game,p_user,greatest(p_start,s.updated_at),r.finalized_at)
     and private.vsn2_role_unrestricted_throughout(p_game,p_user,greatest(p_start,s.updated_at),r.finalized_at)
     and not exists(select 1 from public.presidential_student_system_votes b where b.game_id=p_game and b.user_id=p_user)
   union all
   select 'presidential_poll_decision_votes:'||p_user::text,'Личное голосование о проведении опроса','unfulfilled'
   from public.presidential_poll_decision r where p_stage=6 and r.game_id=p_game and r.status='closed'
     and r.opened_at>=p_start and r.closed_at<=p_end and r.closed_at>r.opened_at
     and private.vsn2_student_eligible_throughout(p_game,p_user,r.opened_at,r.closed_at)
     and private.vsn2_role_unrestricted_throughout(p_game,p_user,r.opened_at,r.closed_at)
     and not exists(select 1 from public.presidential_poll_decision_votes b where b.game_id=p_game and b.user_id=p_user)
   union all
   select 'game_final_surveys:'||p_user::text,'Итоговая анкета и предложение','unfulfilled'
   where p_stage=16 and p_end>p_start
     and exists(select 1 from public.game_stages s where s.game_id=p_game and s.stage_no=16 and s.status='completed' and s.completed_at=p_end)
     and private.vsn2_student_eligible_throughout(p_game,p_user,p_start,p_end)
     and private.vsn2_role_unrestricted_throughout(p_game,p_user,p_start,p_end)
     and not exists(select 1 from public.game_final_surveys b where b.game_id=p_game and b.user_id=p_user)

 ), extra_actions as (
   select p.duty_key key,p.label label,coalesce(p.alias,p.duty_key) alias
   from private.vsn2_personal_action_proofs p
   where p.game_id=p_game and p.stage_no=p_stage and p.user_id=p_user and p.occurred_at between p_start and p_end
   union all
   select 'government_appointment:'||n.office_key,'Оформление назначения на должность · '||n.office_key,
     'formal_documents:'||d.id::text
   from public.government_nominations n join public.formal_documents d on d.id=n.appointment_document_id and d.game_id=n.game_id
   where p_stage in (8,9) and n.game_id=p_game and n.stage_no=p_stage and n.status='appointed'
     and n.office_kind<>'central_bank_chair' and d.stage_no=p_stage and d.author_id=p_user
     and d.metadata->>'purpose'='government_appointment' and d.metadata->>'nomination_id'=n.id::text
     and n.appointed_at between p_start and p_end
     and exists(select 1 from public.formal_document_history h where h.document_id=d.id and h.game_id=p_game
         and h.actor_id=p_user and h.action='Акт оформлен автоматически по результату процедуры этапа '||p_stage and h.created_at between p_start and p_end)
     and private.vsn2_student_eligible_throughout(p_game,p_user,n.appointed_at,n.appointed_at)
   union all
   -- A category is one duty, not one point per repeated submission. Each source
   -- alias is retained so it cannot be added a second time during manual review.
   select 'ksrf:electoral_proposal' key,'Личное представление предложения об избирательной системе'::text label,
     'parliamentary_election_rules:'||d.id::text alias
   from public.parliamentary_election_rules d
   where p_stage=2 and d.game_id=p_game and d.proposed_by=p_user
     and d.created_at between p_start and p_end and d.queued_at between d.created_at and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,d.created_at,d.created_at)
   union all
   select 'ksrf:regional_proposal','Личное представление предложения о распределении регионов',
     'regional_election_rules:'||d.id::text
   from public.regional_election_rules d
   where p_stage=3 and d.game_id=p_game and d.proposed_by=p_user
     and d.created_at between p_start and p_end and d.queued_at between d.created_at and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,d.created_at,d.created_at)
   union all
   select 'presidential_campaign:submission','Личная подача агитационного материала кандидатом',
     'presidential_campaign_materials:'||m.id::text
   from public.presidential_campaign_materials m
   join public.presidential_candidates c on c.id=m.candidate_id and c.game_id=m.game_id
   where p_stage=7 and m.game_id=p_game and m.author_id=p_user and c.user_id=p_user
     and m.created_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,m.created_at,m.created_at)
   union all
   select 'government_nomination:'||n.office_key,'Внесение кандидатуры на должность · '||n.office_key,
     case when n.formal_document_id is not null then 'formal_documents:'||n.formal_document_id::text
          else 'government_nominations:'||n.id::text end
   from public.government_nominations n
   where p_stage in (8,9) and n.stage_no=p_stage and n.game_id=p_game and n.nominated_by=p_user
     and ((p_stage=8 and n.office_kind in ('prime_minister','central_bank_chair')) or
          (p_stage=9 and n.office_kind in ('deputy_pm','duma_minister','security_minister')))
     and n.created_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,n.created_at,n.created_at)
   union all
   select 'government_structure:submission','Представление структуры Правительства',
     'government_structures:'||s.game_id::text||':submission'
   from public.government_structures s
   where p_stage=8 and s.game_id=p_game and s.proposed_by=p_user and s.status in ('submitted','approved','revision')
     and s.submitted_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,s.submitted_at,s.submitted_at)
   union all
   select 'government_structure:decision','Решение по представленной структуре Правительства',
     case when s.formal_document_id is not null then 'formal_documents:'||s.formal_document_id::text
          else 'government_structures:'||s.game_id::text||':decision' end
   from public.government_structures s
   where p_stage=8 and s.game_id=p_game and s.reviewed_by=p_user and s.status in ('approved','revision')
     and s.reviewed_at between p_start and p_end and s.submitted_at<=s.reviewed_at
     and private.vsn2_student_eligible_throughout(p_game,p_user,s.reviewed_at,s.reviewed_at)
   union all
   select 'institution_meeting_records:'||m.institution_key||':minutes_approval','Утверждение протокола заседания',
     'institution_meeting_records:'||m.institution_key||':minutes_approval'
   from public.institution_meeting_records m
   where m.game_id=p_game and m.stage_no=p_stage
     and ((p_stage in (2,3) and m.institution_key='ksrf') or (p_stage in (4,5,12) and m.institution_key='gd'))
     and m.minutes_approved_by=p_user and m.minutes_document_id is not null
     and m.minutes_approved_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,m.minutes_approved_at,m.minutes_approved_at)
   union all
   select 'formal_document_history:'||h.document_id::text||':направлен в профильный комитет',
     'Направление зарегистрированного законопроекта в профильный комитет',
     'formal_document_history:'||h.document_id::text||':направлен в профильный комитет'
   from public.formal_document_history h join public.formal_documents d on d.id=h.document_id and d.game_id=h.game_id
   where p_stage=12 and d.stage_no=p_stage and d.workflow_key='bill' and h.game_id=p_game and h.actor_id=p_user
     and h.action='Направлен в профильный комитет' and h.from_status='registered' and h.to_status='committee'
     and h.created_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,h.created_at,h.created_at)
   union all
   select 'budget_transfer:submission','Личное представление бюджетной заявки',
     'budget_transfer_requests:'||r.id::text
   from public.budget_transfer_requests r join public.formal_documents d on d.id=r.document_id and d.game_id=r.game_id
   where p_stage=13 and d.stage_no=p_stage and r.game_id=p_game and r.created_by=p_user and r.event_case_id is null
     and r.created_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,r.created_at,r.created_at)
   union all
   select 'crisis_responses:'||r.id::text,'Личный ответ на кризис, рассмотренный преподавателем',
     'crisis_responses:'||r.id::text
   from public.crisis_responses r join public.game_crises c on c.id=r.crisis_id and c.game_id=r.game_id
   where p_stage=15 and c.stage_no=p_stage and r.game_id=p_game and r.user_id=p_user
     and r.status='reviewed' and r.reviewed_by is not null and r.created_at between p_start and p_end
     and r.reviewed_at between r.created_at and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,r.created_at,r.created_at)
 ), extra as (
   select key,min(label) label,'fulfilled'::text status,
     jsonb_agg(distinct lower(alias) order by lower(alias)) aliases
   from extra_actions group by key
 ), dedup as (
   select distinct on(key) key,label,status,aliases
   from (
     select key,label,status,'[]'::jsonb aliases from original
     union all select key,label,status,'[]'::jsonb from confirmed
     union all select key,label,status,'[]'::jsonb from missed
     union all select key,label,status,aliases from extra
   ) q order by key,status
 )
 select coalesce(jsonb_agg(jsonb_build_object('key',key,'label',label,'status',status,'aliases',aliases) order by key),'[]'::jsonb) from dedup
$function$;

CREATE OR REPLACE FUNCTION public.submit_party_registration(p_party_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare p public.game_parties%rowtype;v_uid uuid:=(select auth.uid());v_missing text;
begin
 select * into p from public.game_parties where id=p_party_id for update;
 if p.id is null then raise exception 'Party not found'; end if;
 if not private.is_game_teacher(p.game_id) and p.leader_user_id is distinct from v_uid then raise exception 'Party leader access required'; end if;
 if nullif(trim(coalesce(p.name,'')),'') is null or nullif(trim(coalesce(p.ideology,'')),'') is null then raise exception 'Party name and ideology are required'; end if;
 select string_agg(x.kind,', ') into v_missing
 from (values('application'),('charter'),('program'),('fee'),('symbol'),('congress_minutes')) x(kind)
 where not exists(select 1 from public.party_documents d where d.party_id=p.id and d.doc_kind=x.kind);
 if v_missing is not null then raise exception 'Registration package is incomplete: %',v_missing; end if;
 update public.game_parties set registration_status='submitted',registration_note=null,registration_submitted_at=now() where id=p.id;
 insert into public.game_events(game_id,round_no,category,severity,title,body,created_by)
 values(p.game_id,1,'Регистрация партии','notice','Партия подала пакет на регистрацию',p.name,v_uid);
 if p.leader_user_id=v_uid then
  perform private.vsn2_record_personal_action(p.game_id,1,'party_registration:'||p.id::text,'Личная подача регистрационного пакета председателем партии');
 end if;
end;$function$;

CREATE OR REPLACE FUNCTION public.submit_presidential_candidate_to_cec(p_candidate_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare c public.presidential_candidates%rowtype;v_uid uuid:=(select auth.uid());v_review jsonb;v_was_submitted boolean;
begin
 select * into c from public.presidential_candidates where id=p_candidate_id and archived_at is null for update;
 if c.id is null then raise exception 'Candidate not found';end if;
 if not (
   private.can_manage_presidential_candidate(c.id,v_uid)
   or (c.cec_submitted_at is not null
       and private.can_upload_presidential_candidate_document(c.id,v_uid)
       and exists(
        select 1 from public.presidential_candidate_documents d
        where d.candidate_id=c.id and d.archived_at is null
         and d.status='submitted' and not d.is_submitted
       ))
  ) or private.is_game_teacher(c.game_id) and c.created_by<>v_uid then
   raise exception 'Candidate dossier owner access required';
 end if;
 if c.registration_status in ('registered','withdrawn') then raise exception 'Candidate dossier is locked';end if;
 if c.photo_path is null or length(trim(c.photo_path))<3 then raise exception 'Upload candidate photo before submission';end if;
 v_review:=private.presidential_submission_review_json(c.id);
 if exists(select 1 from jsonb_array_elements(v_review->'items') x where x->>'state'='missing') then
   raise exception 'Complete the required document list before submission';
 end if;
 if coalesce((v_review->>'program_points')::int,0)<10 and c.nomination_type<>'fictional' then raise exception 'Program must contain at least 10 points';end if;
 if c.nomination_type='self' and (coalesce((v_review->>'support_group')::int,0)<5 or coalesce((v_review->>'signatures')::int,0)<15)
 then raise exception 'Self-nomination support requirements are incomplete';end if;
 v_was_submitted:=c.cec_submitted_at is not null;
 if v_was_submitted
    and c.registration_status <> 'revision'
    and not exists(
      select 1 from public.presidential_candidate_documents d
      where d.candidate_id=c.id and d.archived_at is null
        and d.status='submitted' and not d.is_submitted
    ) then
   raise exception 'Нет исправленных документов для повторной подачи';
 end if;
 update public.presidential_candidate_documents set is_submitted=true,submitted_at=now(),status='submitted',updated_at=now()
 where candidate_id=c.id and archived_at is null
  and (not v_was_submitted or (status='submitted' and not is_submitted));
 update public.presidential_candidates set cec_submitted_at=now(),cec_submission_version=cec_submission_version+1,
   registration_status='submitted',registration_attempts=registration_attempts+case when v_was_submitted then 1 else 0 end,updated_at=now()
 where id=c.id;
 if c.user_id=v_uid then
  perform private.vsn2_record_personal_action(c.game_id,6,'presidential_candidates:'||c.id::text,'Личная подача документов кандидатом в ЦИК');
 end if;
 return private.presidential_submission_review_json(c.id);
end;$function$;

CREATE OR REPLACE FUNCTION public.advance_state_program(p_program_id uuid, p_action text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare p public.state_programs%rowtype;v_uid uuid:=(select auth.uid());v_is_pm boolean;v_ready jsonb;
begin
 perform private.lock_active_program_actor((select game_id from public.state_programs where id=p_program_id));
 select * into p from public.state_programs where id=p_program_id for update;
 if p.id is null then raise exception 'Program not found'; end if;
 if v_uid is null or not private.is_game_member(p.game_id) or private.is_game_observer(p.game_id) then raise exception 'Game participant access required';end if;
 if not private.is_game_teacher(p.game_id) and not private.role_is_available(p.game_id,v_uid) then raise exception 'Участник недоступен для согласования';end if;
 PERFORM set_config('app.gos_stage11_program_edit_id',p.id::text,true);
 select exists(select 1 from private.formal_user_roles(p.game_id,v_uid) r where r ~* '^председатель[[:space:]]+правительства([[:space:]]|$)') into v_is_pm;
 if p_action='pm_ready' and p.signed_at is not null then
  if not private.can_submit_government_program(p.game_id,v_uid) then raise exception 'Недостаточно полномочий для внесения в повестку';end if;
  return;
 end if;
 if p_action='submit_minister' then
  if p.status not in ('draft','revision') then raise exception 'Program is not awaiting submission';end if;
  if not private.can_edit_state_program(p.id,v_uid) then raise exception 'Program editing access required'; end if;
  v_ready:=private.state_program_readiness_json(p.id);
  if not coalesce((v_ready->>'ready')::boolean,false) then raise exception 'Program is not ready: %',array_to_string(array(select jsonb_array_elements_text(v_ready->'issues')),'; '); end if;
  update public.state_programs set status=case when p.status='revision' and nullif(btrim(p.pm_revision_reason),'') is not null then 'pm_review' else 'minister_review' end,updated_at=now() where id=p.id;
 elsif p_action in ('minister_approve','minister_revision') then
  if p.status<>'minister_review' then raise exception 'Program is not awaiting minister review';end if;
  if not private.is_game_teacher(p.game_id) and p.responsible_minister_id is distinct from v_uid then raise exception 'Responsible minister access required'; end if;
  if p_action='minister_approve' then
   v_ready:=private.state_program_readiness_json(p.id);
   if not coalesce((v_ready->>'ready')::boolean,false) then raise exception 'Программа не готова: %',v_ready->'issues';end if;
  end if;
  update public.state_programs set status=case when p_action='minister_approve' then 'pm_review' else 'revision' end,updated_at=now() where id=p.id;
 elsif p_action in ('pm_ready','pm_revision') then
  if p_action='pm_revision' then raise exception 'Укажите причину возврата в форме Председателя Правительства';end if;
  if p.status<>'pm_review' then raise exception 'Program is not awaiting Prime Minister review';end if;
  if not private.can_submit_government_program(p.game_id,v_uid) then raise exception 'Внести программу в повестку вправе Председатель Правительства или его заместитель'; end if;
  if p_action='pm_ready' then
   v_ready:=private.state_program_readiness_json(p.id);
   if not coalesce((v_ready->>'ready')::boolean,false) then raise exception 'Программа не готова к подписи: %',v_ready->'issues';end if;
  end if;
  update public.state_programs set status=case when p_action='pm_ready' then 'ready' else 'revision' end,updated_at=now() where id=p.id;
  IF p_action='pm_ready' AND NOT EXISTS(SELECT 1 FROM public.government_program_agenda a JOIN public.government_sessions s ON s.id=a.session_id AND s.game_id=a.game_id WHERE a.program_id=p.id AND a.game_id=p.game_id AND s.status<>'closed' AND a.status IN ('pending','presenting','decision')) THEN
   RAISE EXCEPTION 'Не удалось внести ГП в повестку. Проверьте назначение Председателя Правительства и наличие места в проекте повестки';END IF;
  -- Preliminary PM approval transfers the unsigned programme to the Government agenda.
  -- The PM signs and publishes only after a passed vote.
 else raise exception 'Unsupported program action'; end if;
 if p_action='submit_minister' then
  perform private.vsn2_record_personal_action(p.game_id,10,'state_programs:'||p.id::text||':submission','Личное представление государственной программы на согласование','state_programs:'||p.id::text);
 elsif p_action in ('minister_approve','minister_revision') then
  perform private.vsn2_record_personal_action(p.game_id,10,'state_programs:'||p.id::text||':minister_review','Решение министра по представленной государственной программе');
 elsif p_action='pm_ready' then
  perform private.vsn2_record_personal_action(p.game_id,10,'state_programs:'||p.id::text||':pm_review','Предварительное согласование государственной программы');
 end if;
end;$function$;

CREATE OR REPLACE FUNCTION public.submit_municipal_project(p_project_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare p public.municipal_projects%rowtype;v_uid uuid:=(select auth.uid());v_images integer;v_videos integer;v_members integer;
begin
 select * into p from public.municipal_projects where id=p_project_id for update;
 if p.id is null then raise exception 'Project not found'; end if;
 if not private.can_edit_municipal_project(p.id,v_uid) then raise exception 'Project editing access required'; end if;
 if p.status not in ('fieldwork','draft') then raise exception 'Project is already submitted'; end if;
 if p.district_key is null then raise exception 'Assign the project to one of the five Barnaul districts'; end if;
 select count(*) filter(where media_kind='image'),count(*) filter(where media_kind='video')
 into v_images,v_videos from public.municipal_project_evidence where project_id=p.id;
 if v_images<10 then raise exception 'Field research requires at least 10 photographs; current: %',v_images; end if;
 if v_videos<5 then raise exception 'Field research requires at least 5 videos; current: %',v_videos; end if;
 select count(*) into v_members from public.municipal_project_members where project_id=p.id;
 if v_members<1 then raise exception 'Project team is empty'; end if;
 if exists(
   select 1 from public.municipal_project_members pm
   left join public.municipal_district_members dm on dm.game_id=p.game_id and dm.user_id=pm.user_id
   left join public.municipal_districts d on d.id=dm.district_id
   where pm.project_id=p.id and (d.district_key is null or d.district_key<>p.district_key)
 ) then raise exception 'Every project member must belong to the selected district administration'; end if;
 update public.municipal_projects set status='submitted',submitted_at=now(),updated_at=now() where id=p.id;
 perform private.vsn2_record_personal_action(p.game_id,14,'municipal_projects:'||p.id::text||':submission','Личное представление муниципального проекта','municipal_projects:'||p.id::text);
end;$function$;
