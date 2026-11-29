-- VSN2: validated committee allocation, elected mayor appointments and immutable bill conclusions.
-- No extra client requests, no retroactive grade changes, no new service.
alter table private.vsn2_personal_action_proofs
 drop constraint vsn2_personal_action_proofs_stage_no_check,
 add constraint vsn2_personal_action_proofs_stage_no_check check(stage_no in (1,3,4,6,10,14));

CREATE OR REPLACE FUNCTION public.allocate_committee_mandates(p_unit_id uuid, p_user_id uuid, p_mandates integer)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
 u public.institution_units%rowtype;
 uid uuid:=auth.uid();v_party uuid;v_actor_party uuid;
 v_capacity integer;v_person_total integer;v_unit_total integer;
 v_party_total integer;v_quota integer;v_id uuid;
begin
 if uid is null then raise exception 'Необходим вход в игру';end if;
 select * into u from public.institution_units where id=p_unit_id;
 if u.id is null or u.unit_kind<>'committee' then raise exception 'Комитет не найден';end if;
 if not private.is_game_member(u.game_id) or private.is_game_observer(u.game_id)
 then raise exception 'Недостаточно прав для формирования комитета';end if;
 -- Serializes all committee allocations within the game, including 40 simultaneous deputies.
 perform pg_advisory_xact_lock(hashtextextended('committee-mandates:'||u.game_id::text,0));
 select * into u from public.institution_units where id=p_unit_id for update;
 if u.head_user_id is null then raise exception 'Сначала изберите председателя комитета';end if;
 if p_mandates is null or p_mandates<0 or p_mandates>coalesce(u.mandate_capacity,90)
 then raise exception 'Некорректное количество мандатов';end if;
 if not exists(select 1 from public.game_members m where m.game_id=u.game_id
   and m.user_id=p_user_id and m.kind='student' and m.roster_archived_at is null)
 then raise exception 'Депутат не найден среди действующих участников';end if;
 v_party:=private.member_party_id(u.game_id,p_user_id);
 if v_party is null then raise exception 'Депутат должен состоять во фракции';end if;
 if not private.is_game_teacher(u.game_id) and uid is distinct from u.head_user_id then
   v_actor_party:=private.member_party_id(u.game_id,uid);
   if v_actor_party is distinct from v_party OR not exists(
      select 1 from public.game_parties gp where gp.id=v_party and gp.game_id=u.game_id
      and gp.leader_user_id=uid)
   then raise exception 'Назначать депутатов своей фракции может её председатель';end if;
 end if;
 v_capacity:=private.gd_member_capacity(u.game_id,p_user_id);
 if v_capacity<=0 then raise exception 'У депутата нет действующих мандатов';end if;
 if p_mandates=0 and not exists(
   select 1 from public.institution_assignments a where a.unit_id=p_unit_id
     and a.user_id=p_user_id and a.assignment_role='head')
 then raise exception 'Для участия необходимо выделить хотя бы один мандат';end if;
 select coalesce(sum(a.mandates_allocated),0)::integer into v_person_total
 from public.institution_assignments a
 where a.game_id=u.game_id and a.unit_kind='committee' and a.user_id=p_user_id
 and a.unit_id<>p_unit_id;
 if v_person_total+p_mandates>v_capacity then
  raise exception 'Превышено количество мандатов депутата: доступно %',greatest(0,v_capacity-v_person_total);
 end if;
 select coalesce(sum(a.mandates_allocated),0)::integer into v_unit_total
 from public.institution_assignments a where a.unit_id=p_unit_id
 and a.user_id<>p_user_id;
 if v_unit_total+p_mandates>coalesce(u.mandate_capacity,90) then
  raise exception 'Комитет не может иметь более 90 мандатов';end if;
 select coalesce(sum(a.mandates_allocated),0)::integer into v_party_total
 from public.institution_assignments a where a.unit_id=p_unit_id
 and a.party_id=v_party and a.user_id<>p_user_id;
 select (j->>'quota')::integer into v_quota
 from jsonb_array_elements(public.get_committee_matrix(u.game_id)) j
 where j->>'unit_id'=u.id::text and j->>'party_id'=v_party::text;
 if v_quota is null then raise exception 'Фракционная квота не определена';end if;
 if v_party_total+p_mandates>v_quota then
  raise exception 'Превышена квота фракции в комитете: %',v_quota;end if;
 insert into public.institution_assignments(
  game_id,unit_id,unit_kind,user_id,party_id,mandates_allocated,created_by)
 values(u.game_id,u.id,'committee',p_user_id,v_party,p_mandates,uid)
 on conflict(unit_id,user_id) do update set
  mandates_allocated=excluded.mandates_allocated,
  party_id=excluded.party_id,created_by=excluded.created_by,
  created_at=now()
 returning id into v_id;
 -- Positive allocation by the authorized actor, not by the assigned deputy.
 if p_mandates>0 then
  perform private.vsn2_record_personal_action(u.game_id,4,'institution_assignments:'||v_id::text,
    'Личное участие в формировании комитета','institution_assignments:'||v_id::text);
 end if;
 return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.appoint_municipal_district_head(p_district_id uuid, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare d public.municipal_districts%rowtype;v_uid uuid:=(select auth.uid());v_mayor uuid;
begin
 select * into d from public.municipal_districts where id=p_district_id for update;
 if d.id is null then raise exception 'District not found'; end if;
 select winner_user_id into v_mayor from public.municipal_mayor_elections where game_id=d.game_id and status='finished' order by closed_at desc limit 1;
 if not private.is_game_teacher(d.game_id) and v_uid is distinct from v_mayor then raise exception 'Mayor / teacher access required'; end if;
 if not exists(select 1 from public.game_members where game_id=d.game_id and user_id=p_user_id and kind='student') then raise exception 'District head must be a student member'; end if;

 -- a district head cannot head two districts, but can replace a prior ordinary membership.
 delete from public.municipal_district_members where game_id=d.game_id and user_id=p_user_id;
 update public.municipal_districts set head_user_id=p_user_id where id=d.id;
 insert into public.municipal_district_members(game_id,district_id,user_id,assignment_role,created_by)
 values(d.game_id,d.id,p_user_id,'head',v_uid);
 update public.game_members set role_title='Глава администрации · '||d.title where game_id=d.game_id and user_id=p_user_id;
 -- Attribute the appointment to the elected mayor, never to a teacher or appointee.
 if v_uid=v_mayor and not private.is_game_teacher(d.game_id) then
  perform private.vsn2_record_personal_action(d.game_id,14,'municipal_districts:'||d.id::text||':head_appointment',
    'Назначение главы районной администрации','municipal_districts:'||d.id::text||':head_appointment');
 end if;
end;$function$;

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
   select case when p.stage_no=3 and p.duty_key like 'party_agreements:%'
      then 'party_agreements:negotiation'
      when p.stage_no=4 and p.duty_key like 'institution_assignments:%'
      then 'committee_formation:allocation'
      when p.stage_no=14 and p.duty_key like 'municipal_districts:%:head_appointment'
      then 'municipal_districts:head_appointment'
      else p.duty_key end key,
     p.label label,coalesce(p.alias,p.duty_key) alias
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
   -- Immutable workflow history: actual finalization by the actor, not the named rapporteur.
   select 'bill_committee_conclusion:'||h.document_id::text,
     'Оформление итогового заключения по законопроекту',
     'formal_document_history:'||h.document_id::text||':'||lower(h.action)
   from public.formal_document_history h join public.formal_documents d on d.id=h.document_id and d.game_id=h.game_id
   where p_stage=12 and d.stage_no=p_stage and d.workflow_key='bill' and h.game_id=p_game and h.actor_id=p_user
     and h.from_status='committee' and (
        (h.action='Заключение комитета зафиксировано и документ передан далее' and h.to_status not in ('committee','revision','rejected'))
        or (h.action='Заключение комитета: вернуть на доработку' and h.to_status='revision')
        or (h.action='Заключение комитета: рекомендовано отклонить' and h.to_status='rejected'))
     and h.created_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,h.created_at,h.created_at)
     and private.vsn2_role_unrestricted_throughout(p_game,p_user,h.created_at,h.created_at)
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
