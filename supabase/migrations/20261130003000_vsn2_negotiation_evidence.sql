-- Stage 3: validated RPC actions, with immutable attribution and alias deduplication.
-- No historical backfill, client requests, new indexes, or changes to the grading formula.
alter table private.vsn2_personal_action_proofs
  drop constraint vsn2_personal_action_proofs_stage_no_check,
  add constraint vsn2_personal_action_proofs_stage_no_check check(stage_no in (1,3,6,10,14));

CREATE OR REPLACE FUNCTION public.propose_party_agreement(p_game_id uuid, p_counterparty_party_id uuid, p_title text, p_terms text, p_target_vote_id uuid DEFAULT NULL::uuid, p_proposer_choice text DEFAULT NULL::text, p_counterparty_choice text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
 v_uid uuid:=(select auth.uid());
 v_party uuid;
 v_stage integer;
 v_id uuid;
begin
 if v_uid is null or not private.is_game_member(p_game_id) then raise exception 'Game access required'; end if;
 v_party:=private.party_led_by(p_game_id,v_uid);
 if v_party is null and not private.is_game_teacher(p_game_id) then raise exception 'Party leader access required'; end if;

 if private.is_game_teacher(p_game_id) then
   raise exception 'Teacher does not propose agreements on behalf of factions';
 end if;

 select stage_no into v_stage
 from public.game_stages
 where game_id=p_game_id and status='open'
 order by stage_no desc limit 1;

 if coalesce(v_stage,1)>=4 then
   raise exception 'Binding faction agreements apply only before Parliament is formed';
 end if;

 if p_counterparty_party_id=v_party or not exists(
   select 1 from public.game_parties where id=p_counterparty_party_id and game_id=p_game_id
 ) then raise exception 'Counterparty party not found'; end if;

 if length(trim(coalesce(p_title,'')))<3 or length(trim(coalesce(p_terms,'')))<10 then
   raise exception 'Agreement title and terms are required';
 end if;
 if p_proposer_choice is not null and p_proposer_choice not in ('yes','no') then raise exception 'Unsupported proposer choice'; end if;
 if p_counterparty_choice is not null and p_counterparty_choice not in ('yes','no') then raise exception 'Unsupported counterparty choice'; end if;

 if p_target_vote_id is not null and not exists(
   select 1 from public.game_votes
   where id=p_target_vote_id and game_id=p_game_id and stage_no<4 and voting_mode='faction'
 ) then raise exception 'Binding agreement can target only a pre-parliamentary faction vote'; end if;

 insert into public.party_agreements(
   game_id,proposer_party_id,counterparty_party_id,title,terms,target_vote_id,
   proposer_choice,counterparty_choice,created_by
 ) values(
   p_game_id,v_party,p_counterparty_party_id,trim(p_title),trim(p_terms),p_target_vote_id,
   p_proposer_choice,p_counterparty_choice,v_uid
 ) returning id into v_id;

 insert into public.game_events(game_id,round_no,category,severity,title,body,created_by)
 values(p_game_id,coalesce(v_stage,1),'Переговоры','notice','Предложено межфракционное соглашение',trim(p_title),v_uid);

 -- Count only a validated negotiation in the actual third stage.
 if v_stage=3 and (p_target_vote_id is null or exists(
   select 1 from public.game_votes where id=p_target_vote_id and game_id=p_game_id and stage_no=3
 )) then
   perform private.vsn2_record_personal_action(p_game_id,3,'party_agreements:'||v_id::text,
     'Личное участие в межфракционных переговорах','party_agreements:'||v_id::text);
 end if;
 return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.respond_party_agreement(p_agreement_id uuid, p_accept boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
 v_uid uuid:=(select auth.uid());
 a public.party_agreements%rowtype;
 v_stage integer;
begin
 select * into a from public.party_agreements where id=p_agreement_id for update;
 if a.id is null then raise exception 'Agreement not found'; end if;
 if a.status<>'proposed' then raise exception 'Agreement is already resolved'; end if;
 if not exists(
   select 1 from public.game_parties
   where id=a.counterparty_party_id and leader_user_id=v_uid
 ) then raise exception 'Counterparty leader access required'; end if;

 select max(stage_no) into v_stage from public.game_stages where game_id=a.game_id and status='open';
 if p_accept then
   update public.party_agreements
      set status='accepted',accepted_by=v_uid,accepted_at=now()
    where id=a.id;
   insert into public.game_events(game_id,round_no,category,severity,title,body,created_by)
   select a.game_id,coalesce(v_stage,1),
     'Переговоры','notice','Межфракционное соглашение принято',a.title,v_uid;
 else
   update public.party_agreements
      set status='rejected',accepted_by=v_uid,resolved_at=now()
    where id=a.id;
 end if;
 -- Accepting or rejecting is a decision, not evidence of the outcome's quality.
 -- Do not credit an agreement belonging to an earlier stage.
 if p_accept is not null and v_stage=3 and exists(
   select 1 from public.game_stages s where s.game_id=a.game_id and s.stage_no=3
     and s.status='open' and a.created_at>=s.opened_at
 ) and (a.target_vote_id is null or exists(
   select 1 from public.game_votes where id=a.target_vote_id and game_id=a.game_id and stage_no=3
 )) then
   perform private.vsn2_record_personal_action(a.game_id,3,'party_agreements:'||a.id::text,
     'Личное участие в межфракционных переговорах','party_agreements:'||a.id::text);
 end if;
end;
$function$;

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
      then 'party_agreements:negotiation' else p.duty_key end key,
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
