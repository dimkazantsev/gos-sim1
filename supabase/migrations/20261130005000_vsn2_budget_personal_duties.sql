-- Stage 13: immutable attribution of validated amendment and review actions.
-- No change to the budget procedure, formula, client calls or historic stages.
alter table private.vsn2_personal_action_proofs
 drop constraint vsn2_personal_action_proofs_stage_no_check,
 add constraint vsn2_personal_action_proofs_stage_no_check check(stage_no in (1,3,4,6,10,13,14));

create or replace function private.vsn2_record_personal_action(p_game uuid,p_stage integer,p_key text,p_label text,p_alias text default null)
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
    or not private.is_game_member(p_game) or not private.role_is_available(p_game,u) then return;end if;
 insert into private.vsn2_personal_action_proofs(game_id,stage_no,user_id,duty_key,label,alias)
 values(p_game,p_stage,u,lower(p_key),p_label,lower(p_alias))
 on conflict(game_id,stage_no,user_id,duty_key) do nothing;
end
$record$;

CREATE OR REPLACE FUNCTION public.submit_budget_law_amendment(p_document_id uuid, p_revision integer, p_subject_key text, p_title text, p_rationale text, p_from text, p_to text, p_amount numeric, p_competence_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare d formal_documents%rowtype;gid uuid;a uuid;preview jsonb;
begin
 select game_id into gid from formal_documents where id=p_document_id;
 perform private.lock_budget_actor(gid);perform pg_advisory_xact_lock(hashtextextended('budget:'||gid::text,0));
 select * into d from formal_documents where id=p_document_id for update;
 if d.id is null or d.workflow_key<>'budget' or d.doc_type<>'federal_budget' or not private.budget_law_subject_available(d.game_id,p_subject_key) then raise exception 'Внести поправку может действующий субъект законодательной инициативы этой игры.';end if;
 if d.status_code not in ('amendments','reading2') then raise exception 'Поправки бюджета вносятся при подготовке и проведении II чтения.';end if;
 if p_revision is distinct from coalesce((d.metadata->>'revision')::integer,1) then raise exception 'Редакция бюджета изменилась. Обновите проект перед внесением поправки.';end if;
 if exists(select 1 from game_votes where formal_document_id=d.id and status='open') or exists(select 1 from budget_law_amendment_packs where document_id=d.id and status in ('opening','voting')) then raise exception 'Сначала завершите открытое голосование по проекту или пакету.';end if;
 if p_title is null or length(trim(p_title)) not between 3 and 160 or p_rationale is null or length(trim(p_rationale)) not between 30 and 4000 or length(coalesce(p_competence_note,''))>4000 then raise exception 'Укажите название (3–160 знаков) и обоснование (30–4000 знаков).';end if;
 if p_subject_key in ('ks','vs') and length(trim(coalesce(p_competence_note,'')))<10 then raise exception 'Суд обосновывает связь поправки с вопросами своего ведения.';end if;
 perform private.ensure_budget_law_first_reading(d.id);
 preview:=private.preview_budget_law_reallocation(d.metadata->'budget_snapshot',d.metadata->'budget_draft',p_from,p_to,p_amount);
 insert into budget_law_amendments(game_id,document_id,author_id,subject_key,title,rationale,competence_note,from_section,to_section,amount,source_revision,source_calculation,source_body_text)
 values(d.game_id,d.id,auth.uid(),p_subject_key,trim(p_title),trim(p_rationale),trim(coalesce(p_competence_note,'')),p_from,p_to,p_amount,p_revision,d.metadata->'budget_snapshot',coalesce(d.body_text,'')) returning id into a;
 insert into formal_document_history(document_id,game_id,actor_id,action,from_status,to_status,from_owner,to_owner,note)
 values(d.id,d.game_id,auth.uid(),'Внесена бюджетная поправка ко II чтению',d.status_code,d.status_code,d.current_owner_key,d.current_owner_key,trim(p_title)||' · '||trim(p_rationale));
 if d.stage_no=13 then
  perform private.vsn2_record_personal_action(d.game_id,13,'budget_law_amendments:'||a::text,
    'Личное внесение бюджетной поправки ко II чтению','budget_law_amendments:'||a::text);
 end if;
 return a;
end;$function$;

CREATE OR REPLACE FUNCTION public.save_budget_preliminary_review(p_document_id uuid, p_documents_compliant boolean, p_sent_to_all_committees boolean, p_accounts_chamber_reviewed boolean, p_committee_conclusion text, p_decision text, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare d public.formal_documents%rowtype;v_uid uuid:=(select auth.uid());
begin
 select * into d from public.formal_documents where id=p_document_id;
 if d.id is null or d.workflow_key<>'budget' then raise exception 'Federal budget document not found'; end if;
 if not private.can_review_budget_preliminary(d.id,v_uid) then raise exception 'Budget Committee / Duma staff / teacher access required'; end if;
 if p_decision not in ('draft','accept','return') then raise exception 'Unsupported preliminary review decision'; end if;
 if p_decision='accept' and (
   not coalesce(p_documents_compliant,false)
   or not coalesce(p_sent_to_all_committees,false)
   or not coalesce(p_accounts_chamber_reviewed,false)
   or length(trim(coalesce(p_committee_conclusion,'')))<10
 ) then raise exception 'Complete compliance review, committee distribution, Accounts Chamber review and committee conclusion before acceptance'; end if;

 insert into public.budget_preliminary_reviews(
  document_id,game_id,documents_compliant,sent_to_all_committees,accounts_chamber_reviewed,
  committee_conclusion,decision,note,updated_by,updated_at
 ) values(
  d.id,d.game_id,coalesce(p_documents_compliant,false),coalesce(p_sent_to_all_committees,false),
  coalesce(p_accounts_chamber_reviewed,false),trim(coalesce(p_committee_conclusion,'')),
  p_decision,nullif(trim(coalesce(p_note,'')),''),v_uid,now()
 )
 on conflict(document_id) do update set
  documents_compliant=excluded.documents_compliant,
  sent_to_all_committees=excluded.sent_to_all_committees,
  accounts_chamber_reviewed=excluded.accounts_chamber_reviewed,
  committee_conclusion=excluded.committee_conclusion,
  decision=excluded.decision,note=excluded.note,updated_by=v_uid,updated_at=now();
 -- Drafts are not completion. Record the authorized student's actual decision,
 -- not the last editor of this mutable review row.
 if d.stage_no=13 and p_decision in ('accept','return')
   and length(trim(coalesce(p_committee_conclusion,'')))>=10 then
  perform private.vsn2_record_personal_action(d.game_id,13,'budget_preliminary_reviews:'||d.id::text,
    'Личное предварительное заключение по проекту бюджета','budget_preliminary_reviews:'||d.id::text);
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
      when p.stage_no=13 and p.duty_key like 'budget_law_amendments:%'
      then 'budget_law_amendments:submission'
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
