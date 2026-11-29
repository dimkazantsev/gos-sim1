-- Shadow only: no existing grade, trigger, schedule, RPC or frontend is replaced.
-- Teacher reviews are explicit evidence, not inferred from a current role or chat.
-- Release policy for absent components and grading rubrics is not yet approved.
create table private.vsn2_reviews (
  assessment_id uuid primary key references public.stage_assessments(id) on delete cascade,
  reviewer_id uuid not null,
  duty_items jsonb not null check (jsonb_typeof(duty_items)='array' and jsonb_array_length(duty_items)<=200),
  duties_complete boolean not null default false,
  applicability jsonb not null default '{}'::jsonb check (jsonb_typeof(applicability)='object'),
  rubric jsonb not null default '{}'::jsonb check(jsonb_typeof(rubric)='object'),
  strategy numeric(3,2) check (strategy between 0 and 1),
  strategy_reason text check (char_length(strategy_reason)<=2000),
  debrief numeric(3,2) check (debrief between 0 and 1),
  debrief_reason text check (char_length(debrief_reason)<=2000),
  debrief_id uuid,
  debrief_revision timestamptz,
  reviewed_at timestamptz not null default now()
);
alter table private.vsn2_reviews enable row level security;
revoke all on private.vsn2_reviews from public, anon, authenticated;

-- Canonical arithmetic with fixed approved weights. NULL means unresolved,
-- not a zero and not a free point. No normalization policy is invented.
create function private.vsn2_total(
  p_case numeric, p_duty numeric, p_quiz_correct numeric, p_quiz_coverage numeric,
  p_strategy numeric, p_debrief numeric
) returns numeric language sql immutable
set search_path = pg_catalog
as $$
  select case when p_case between 0 and 1 and p_duty between 0 and 1
    and p_quiz_correct between 0 and 1 and p_quiz_coverage between 0 and 1
    and p_strategy between 0 and 1 and p_debrief between 0 and 1
    and p_quiz_correct<=p_quiz_coverage
  then round(0.30*p_case+0.30*p_duty+0.30*p_quiz_correct+0.10*p_quiz_coverage+p_strategy+p_debrief,2)
  else null end
$$;
revoke all on function private.vsn2_total(numeric,numeric,numeric,numeric,numeric,numeric) from public, anon, authenticated;

-- Proposed method only. Not used by legacy calculator or finalization.
create function private.vsn2_proposed_normalized_total(
 p_case numeric,p_duty numeric,p_correct numeric,p_coverage numeric,
 p_strategy numeric,p_debrief numeric,p_case_na boolean,p_duty_na boolean,p_quiz_na boolean
) returns numeric language sql immutable set search_path = pg_catalog
as $normalize$
select case when
  p_strategy between 0 and 1 and p_debrief between 0 and 1
  and ((p_case_na and p_case is null) or (not p_case_na and p_case between 0 and 1))
  and ((p_duty_na and p_duty is null) or (not p_duty_na and p_duty between 0 and 1))
  and ((p_quiz_na and p_correct is null and p_coverage is null)
    or (not p_quiz_na and p_correct between 0 and 1 and p_coverage between 0 and 1 and p_correct<=p_coverage))
then round((0.30*coalesce(p_case,0)+0.30*coalesce(p_duty,0)
  +0.30*coalesce(p_correct,0)+0.10*coalesce(p_coverage,0))/
  nullif((case when p_case_na then 0 else 0.30 end)
        +(case when p_duty_na then 0 else 0.30 end)
        +(case when p_quiz_na then 0 else 0.40 end),0)
  +p_strategy+p_debrief,2) else null end
$normalize$;
revoke all on function private.vsn2_proposed_normalized_total(numeric,numeric,numeric,numeric,numeric,numeric,boolean,boolean,boolean) from public,anon,authenticated;

create function private.vsn2_rubric_total(p_items jsonb)
returns numeric language sql immutable set search_path=pg_catalog
as $rubric$
 select case when jsonb_typeof(p_items)='array' then
  case when jsonb_array_length(p_items)=5 and not exists(
    select 1 from jsonb_array_elements(p_items) e where e not in ('0'::jsonb,'1'::jsonb,'2'::jsonb)
  ) then (select sum((e#>>'{}')::numeric)/10 from jsonb_array_elements(p_items) e) end
 end
$rubric$;
revoke all on function private.vsn2_rubric_total(jsonb) from public,anon,authenticated;

-- Use explicit stage window and existing indexed evidence sources.
-- Teacher-confirmed duties are additive to historical eligible votes, not a replacement.
create function private.vsn2_review_preview(p_assessment_id uuid)
returns jsonb language sql stable
set search_path = pg_catalog, public, private, pg_temp
as $$
with a as (
  select a.id,a.game_id,a.user_id,a.stage_no,w.start_at,w.end_at,s.completed_at,s.status
  from public.stage_assessments a
  join public.game_stages s using(game_id,stage_no)
  join public.game_members m using(game_id,user_id)
  cross join lateral private.vsn_stage_window(a.game_id,a.stage_no) w
  where a.id=p_assessment_id and a.status='draft' and s.score_closed_at is null
  and s.status in ('open','completed') and s.opened_at is not null
  and m.kind='student' and m.roster_archived_at is null
), raw as (
  select a.*,r.duties_complete,r.applicability,r.strategy,r.debrief,r.debrief_id,r.debrief_revision,
    private.vsn2_case_preview(a.game_id,a.user_id,a.stage_no,a.end_at) cases,
    v.due,v.done,q.total,q.correct,q.answered,d.known_due,d.known_done,d.unknown_count,
    exists(select 1 from public.stage_debriefs z where z.id=r.debrief_id
      and z.game_id=a.game_id and z.user_id=a.user_id and z.stage_no=a.stage_no
      and coalesce(z.updated_at,z.created_at)=r.debrief_revision
      and r.debrief_revision>=a.completed_at and r.debrief_revision<a.completed_at+interval '1 hour') as current_debrief
  from a left join private.vsn2_reviews r on r.assessment_id=a.id
  cross join lateral (
    select count(*) due,count(*) filter(where exists(
      select 1 from public.game_ballots b where b.vote_id=g.id and b.voter_id=a.user_id
      and b.created_at>=g.opened_at and b.created_at<=g.closed_at
    )) done
    from public.game_votes g where g.game_id=a.game_id and g.stage_no=a.stage_no
    and g.status='closed' and g.opened_at>=a.start_at and g.closed_at<=a.end_at
    and case when jsonb_typeof(g.electorate_snapshot->'weights'->(a.user_id::text))='number'
      then (g.electorate_snapshot->'weights'->>(a.user_id::text))::numeric>0 else false end
  ) v
  cross join lateral (
    select count(*) total,
      count(*) filter(where q.is_correct and q.chosen_index is not null and q.answered_at between q.available_at and a.end_at) correct,
      count(*) filter(where q.chosen_index is not null and q.answered_at between q.available_at and a.end_at) answered
    from public.blitz_assignments q where q.game_id=a.game_id and q.user_id=a.user_id
      and q.stage_no=a.stage_no and q.available_at<=a.end_at
  ) q
  cross join lateral (
    select count(*) filter(where x->>'status' in ('fulfilled','unfulfilled')) known_due,
      count(*) filter(where x->>'status'='fulfilled') known_done,
      count(*) filter(where x->>'status'='unknown') unknown_count
    from jsonb_array_elements(coalesce(r.duty_items,'[]'::jsonb)) x
  ) d
), components as (
  select *,
    (cases->>'credits')::numeric/nullif((cases->>'total')::numeric,0) case_ratio,
    case when duties_complete and unknown_count=0 then
      (done+known_done)::numeric/nullif(due+known_due,0) end duty_ratio,
    correct::numeric/nullif(total,0) correct_ratio,
    answered::numeric/nullif(total,0) coverage_ratio,
    case when current_debrief then debrief end debrief_score
  from raw
)
select jsonb_build_object('version',2,'mode','shadow','cases',cases,
  'duties',jsonb_build_object('votes_due',due,'votes_done',done,'other_due',known_due,
    'other_done',known_done,'unknown',unknown_count,'review_complete',coalesce(duties_complete,false)),
  'quiz',jsonb_build_object('total',total,'correct',correct,'answered',answered),
  'ratios',jsonb_build_object('cases',case_ratio,'duties',duty_ratio,
    'quiz_correct',correct_ratio,'quiz_coverage',coverage_ratio),
  'strategy',strategy,'debrief',debrief_score,
  'applicability_options',jsonb_build_object(
    'cases',case_ratio is null,
    'duties',coalesce(duties_complete and unknown_count=0 and due+known_due=0,false),
    'quiz',total=0),
  'proposed_total',private.vsn2_proposed_normalized_total(case_ratio,duty_ratio,correct_ratio,coverage_ratio,
    strategy,debrief_score,
    coalesce(applicability->>'cases'='true' and case_ratio is null,false),
    coalesce(applicability->>'duties'='true' and duties_complete and unknown_count=0 and due+known_due=0,false),
    coalesce(applicability->>'quiz'='true' and total=0,false)),
  'total',private.vsn2_total(case_ratio,duty_ratio,correct_ratio,coverage_ratio,strategy,debrief_score))
from components
$$;
revoke all on function private.vsn2_review_preview(uuid) from public, anon, authenticated;
-- Candidate evidence only: activity is not proof of duty, quality or authority.
-- No source body or unrelated participant information is returned.
create function private.vsn2_personal_evidence(p_game uuid,p_user uuid,p_stage integer,p_start timestamptz,p_end timestamptz)
returns jsonb language sql stable set search_path = pg_catalog, public, private, pg_temp
as $evidence$
with evidence as (
select 'party_documents:'||d.id::text as key,'Загрузка партийного документа'::text as label,d.created_at as at from public.party_documents d where p_stage=1 and d.game_id=p_game and d.uploaded_by=p_user and d.created_at between p_start and p_end
union all
select 'party_chair_ballots:'||d.party_id::text as key,'Голосование за председателя партии'::text as label,d.voted_at as at from public.party_chair_ballots d where p_stage=1 and d.game_id=p_game and d.voter_id=p_user and d.voted_at between p_start and p_end
union all
select 'parliamentary_election_rules:'||d.id::text as key,'Предложение избирательной системы'::text as label,d.created_at as at from public.parliamentary_election_rules d where p_stage=2 and d.game_id=p_game and d.proposed_by=p_user and d.created_at between p_start and p_end
union all
select 'regional_election_rules:'||d.id::text as key,'Предложение о распределении регионов'::text as label,d.created_at as at from public.regional_election_rules d where p_stage=3 and d.game_id=p_game and d.proposed_by=p_user and d.created_at between p_start and p_end
union all
select 'party_agreements:'||d.id::text as key,'Предложение межпартийного соглашения'::text as label,d.created_at as at from public.party_agreements d where p_stage=3 and d.game_id=p_game and d.created_by=p_user and d.created_at between p_start and p_end
union all
select 'office_ballots:'||d.election_id::text as key,'Отправка бюллетеня выборов должностного лица'::text as label,d.updated_at as at from public.office_ballots d where p_stage=4 and d.game_id=p_game and d.submitted_by=p_user and d.updated_at between p_start and p_end and exists(select 1 from public.office_elections e where e.id=d.election_id and e.game_id=p_game and e.stage_no=p_stage)
union all
select 'presidential_student_system_votes:'||d.user_id::text as key,'Личное голосование по системе выборов Президента'::text as label,d.created_at as at from public.presidential_student_system_votes d where p_stage=6 and d.game_id=p_game and d.user_id=p_user and d.created_at between p_start and p_end
union all
select 'presidential_poll_decision_votes:'||d.user_id::text as key,'Личное голосование о проведении опроса'::text as label,d.created_at as at from public.presidential_poll_decision_votes d where p_stage=6 and d.game_id=p_game and d.user_id=p_user and d.created_at between p_start and p_end
union all
select 'presidential_candidates:'||d.id::text as key,'Подача документов кандидата в ЦИК'::text as label,d.cec_submitted_at as at from public.presidential_candidates d where p_stage=6 and d.game_id=p_game and d.user_id=p_user and d.cec_submitted_at between p_start and p_end
union all
select 'presidential_campaign_materials:'||d.id::text as key,'Представление агитационного материала'::text as label,d.created_at as at from public.presidential_campaign_materials d where p_stage=7 and d.game_id=p_game and d.author_id=p_user and d.created_at between p_start and p_end
union all
select 'presidential_addresses:'||d.id::text as key,'Публикация послания Президента'::text as label,d.published_at as at from public.presidential_addresses d where p_stage=10 and d.game_id=p_game and d.created_by=p_user and d.published_at between p_start and p_end and d.stage_no=p_stage
union all
select 'state_program_review_proposals:'||d.id::text as key,'Предложение по государственной программе'::text as label,d.created_at as at from public.state_program_review_proposals d where p_stage=10 and d.game_id=p_game and d.created_by=p_user and d.created_at between p_start and p_end
union all
select 'state_programs:'||d.id::text as key,'Создание государственной программы'::text as label,d.created_at as at from public.state_programs d where p_stage=10 and d.game_id=p_game and d.created_by=p_user and d.created_at between p_start and p_end and d.stage_no=p_stage
union all
select 'government_sessions:'||d.id::text as key,'Утверждение повестки Правительства'::text as label,d.agenda_approved_at as at from public.government_sessions d where p_stage=11 and d.game_id=p_game and d.agenda_approved_by=p_user and d.agenda_approved_at between p_start and p_end and d.stage_no=p_stage
union all
select 'government_program_speaker_questions:'||d.id::text as key,'Ответ докладчика на вопрос'::text as label,d.answered_at as at from public.government_program_speaker_questions d where p_stage=11 and d.game_id=p_game and d.answered_by=p_user and d.answered_at between p_start and p_end
union all
select 'state_programs:'||d.id::text as key,'Подписание государственной программы'::text as label,d.signed_at as at from public.state_programs d where p_stage=11 and d.game_id=p_game and d.signed_by=p_user and d.signed_at between p_start and p_end
union all
select 'budget_workstreams:'||d.id::text as key,'Представление расчётов по направлению бюджета'::text as label,d.updated_at as at from public.budget_workstreams d where p_stage=13 and d.game_id=p_game and d.submitted_by=p_user and d.updated_at between p_start and p_end
union all
select 'budget_transfer_requests:'||d.id::text as key,'Представление бюджетной заявки'::text as label,d.created_at as at from public.budget_transfer_requests d where p_stage=13 and d.game_id=p_game and d.created_by=p_user and d.created_at between p_start and p_end
union all
select 'budget_preliminary_reviews:'||d.document_id::text as key,'Предварительное рассмотрение бюджета'::text as label,d.updated_at as at from public.budget_preliminary_reviews d where p_stage=13 and d.game_id=p_game and d.updated_by=p_user and d.updated_at between p_start and p_end
union all
select 'municipal_mayor_ballots:'||d.election_id::text as key,'Голосование на муниципальных выборах'::text as label,d.created_at as at from public.municipal_mayor_ballots d where p_stage=14 and d.game_id=p_game and d.voter_user_id=p_user and d.created_at between p_start and p_end
union all
select 'municipal_projects:'||d.id::text as key,'Создание муниципального проекта'::text as label,d.created_at as at from public.municipal_projects d where p_stage=14 and d.game_id=p_game and d.created_by=p_user and d.created_at between p_start and p_end and d.stage_no=p_stage
union all
select 'municipal_project_evidence:'||d.id::text as key,'Представление материала муниципального проекта'::text as label,d.created_at as at from public.municipal_project_evidence d where p_stage=14 and d.game_id=p_game and d.uploaded_by=p_user and d.created_at between p_start and p_end
union all
select 'crisis_responses:'||d.id::text as key,'Рассмотренный ответ на кризис'::text as label,d.reviewed_at as at from public.crisis_responses d where p_stage=15 and d.game_id=p_game and d.user_id=p_user and d.reviewed_at between p_start and p_end
union all
select 'game_final_surveys:'||d.user_id::text as key,'Итоговая анкета и предложение'::text as label,d.submitted_at as at from public.game_final_surveys d where p_stage=16 and d.game_id=p_game and d.user_id=p_user and d.submitted_at between p_start and p_end and d.word_count>=300
union all
select 'formal_documents:'||d.id::text,'Создание официального документа',d.created_at from public.formal_documents d where d.game_id=p_game and d.stage_no=p_stage and d.author_id=p_user and d.created_at between p_start and p_end
union all
select 'formal_document_history:'||h.document_id::text||':'||h.action,'Процедурное действие с документом',h.created_at from public.formal_document_history h join public.formal_documents d on d.id=h.document_id and d.game_id=h.game_id where h.game_id=p_game and d.stage_no=p_stage and h.actor_id=p_user and h.created_at between p_start and p_end
union all
select 'institution_meeting_records:'||d.institution_key||':agenda','Утверждение повестки заседания',d.agenda_approved_at from public.institution_meeting_records d where d.game_id=p_game and d.stage_no=p_stage and d.agenda_approved_by=p_user and d.agenda_approved_at between p_start and p_end
union all
select 'institution_meeting_records:'||d.institution_key||':minutes','Подготовка протокола заседания',d.minutes_saved_at from public.institution_meeting_records d where d.game_id=p_game and d.stage_no=p_stage and d.minutes_prepared_by=p_user and d.minutes_saved_at between p_start and p_end
union all
select 'institution_assignments:'||d.id::text,'Зафиксированное назначение',d.created_at from public.institution_assignments d where p_stage in (4,8,9,14) and d.game_id=p_game and d.created_by=p_user and d.created_at between p_start and p_end
), dedup as (select key,max(label) label,max(at) at from evidence group by key), limited as (select * from dedup order by at desc,key limit 201) select jsonb_build_object('items',coalesce((select jsonb_agg(jsonb_build_object('key',key,'label',label,'at',at) order by at desc,key) from (select * from limited limit 200) s),'[]'::jsonb),'truncated',(select count(*)>200 from limited))
$evidence$;
revoke all on function private.vsn2_personal_evidence(uuid,uuid,integer,timestamptz,timestamptz) from public,anon,authenticated;

-- Teacher-only on-demand endpoint: no broad list or public raw evidence.
create function public.get_vsn2_review(p_assessment_id uuid)
returns jsonb language plpgsql volatile security definer
set search_path = pg_catalog, public, private, pg_temp
as $function$
declare a public.stage_assessments%rowtype; result jsonb; r private.vsn2_reviews%rowtype;
begin
  if auth.uid() is null then raise exception 'Недостаточно прав' using errcode='42501'; end if;
  select * into a from public.stage_assessments where id=p_assessment_id;
  if not found or not private.is_game_teacher(a.game_id) then
    raise exception 'Недостаточно прав' using errcode='42501';
  end if;
  result:=private.vsn2_review_preview(a.id);
  if result is null then return null; end if;
  select * into r from private.vsn2_reviews where assessment_id=a.id;
  return result || jsonb_build_object('personal_evidence',(select private.vsn2_personal_evidence(a.game_id,a.user_id,a.stage_no,w.start_at,w.end_at) from private.vsn_stage_window(a.game_id,a.stage_no) w),'review',jsonb_build_object(
    'duty_items',coalesce(r.duty_items,'[]'::jsonb),
    'duties_complete',coalesce(r.duties_complete,false),'applicability',coalesce(r.applicability,'{}'::jsonb),
    'rubric',coalesce(r.rubric,'{}'::jsonb),'strategy',r.strategy,'strategy_reason',r.strategy_reason,
    'debrief',r.debrief,'debrief_reason',r.debrief_reason,
    'debrief_id',r.debrief_id,'debrief_revision',r.debrief_revision,'reviewed_at',r.reviewed_at
  ),'debrief_source',(select jsonb_build_object('id',d.id,'revision',coalesce(d.updated_at,d.created_at))
    from public.stage_debriefs d join public.game_stages s using(game_id,stage_no)
    where d.game_id=a.game_id and d.user_id=a.user_id and d.stage_no=a.stage_no
      and coalesce(d.updated_at,d.created_at)>=s.completed_at
      and coalesce(d.updated_at,d.created_at)<s.completed_at+interval '1 hour' order by coalesce(d.updated_at,d.created_at) desc,d.id limit 1));
end;
$function$;
revoke all on function public.get_vsn2_review(uuid) from public, anon, authenticated;
-- One teacher-only write, replacing a complete snapshot atomically.
-- Non-vote duties require a unique historical source identifier and reason.
-- Votes from game_votes are counted separately by immutable electorate evidence.
create function public.save_vsn2_review(
  p_assessment_id uuid, p_duty_items jsonb, p_duties_complete boolean,
  p_strategy numeric, p_strategy_reason text,
  p_debrief numeric, p_debrief_reason text, p_debrief_id uuid,
  p_debrief_revision timestamptz, p_expected_reviewed_at timestamptz, p_applicability jsonb,p_rubric jsonb
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, private, pg_temp
as $function$
declare a public.stage_assessments%rowtype; uid uuid := auth.uid();
  s public.game_stages%rowtype; d public.stage_debriefs%rowtype; previous_review timestamptz; preview jsonb;
begin
  if uid is null then raise exception 'Требуется авторизация' using errcode='42501'; end if;
  select * into a from public.stage_assessments where id=p_assessment_id;
  if not found or not private.is_game_teacher(a.game_id) then
    raise exception 'Недостаточно прав' using errcode='42501';
  end if;
  -- Match stage-then-assessment locking order of submit_stage_debrief.
  select * into s from public.game_stages where game_id=a.game_id and stage_no=a.stage_no for share;
  if not found then raise exception 'Этап недоступен'; end if;
  select * into a from public.stage_assessments where id=p_assessment_id for update;
  if not found or not private.is_game_teacher(a.game_id) or a.status <> 'draft' then
    raise exception 'Оценка недоступна для изменения' using errcode='42501';
  end if;
  select reviewed_at into previous_review from private.vsn2_reviews where assessment_id=a.id;
  if previous_review is distinct from p_expected_reviewed_at then
    raise exception 'Проверка была изменена. Откройте её заново.' using errcode='40001';
  end if;
  select * into s from public.game_stages where game_id=a.game_id and stage_no=a.stage_no;
  if not found or s.score_closed_at is not null or s.opened_at is null
    or s.status not in ('open','completed') or (s.status='open' and s.deadline is not null and s.deadline<=now()) or not exists (
    select 1 from public.game_members m where m.game_id=a.game_id and m.user_id=a.user_id
    and m.kind='student' and m.roster_archived_at is null
  ) then raise exception 'Окно оценки закрыто или участник недоступен'; end if;
  if p_duty_items is null or jsonb_typeof(p_duty_items)<>'array' or p_duties_complete is null then
    raise exception 'Некорректный перечень обязанностей'; end if;
  if jsonb_array_length(p_duty_items)>200 or pg_column_size(p_duty_items)>65536 then
    raise exception 'Слишком большой перечень обязанностей'; end if;
  if exists (select 1 from jsonb_array_elements(p_duty_items) x
    where jsonb_typeof(x)<>'object' or coalesce(jsonb_typeof(x->'key'),'')<>'string'
    or coalesce(length(trim(x->>'key')),0) not between 1 and 200
    or lower(trim(x->>'key')) like 'vote:%'
    or coalesce(jsonb_typeof(x->'reason'),'')<>'string'
    or coalesce(length(trim(x->>'reason')),0) not between 1 and 500
    or coalesce(x->>'status','') not in ('fulfilled','unfulfilled','not_applicable','unknown'))
    or (select count(*) from jsonb_array_elements(p_duty_items))
       <> (select count(distinct lower(trim(x->>'key'))) from jsonb_array_elements(p_duty_items) x)
    then raise exception 'Обязанности должны иметь уникальное доказательство и статус'; end if;
  if p_applicability is null or jsonb_typeof(p_applicability)<>'object' or pg_column_size(p_applicability)>8192 then
    raise exception 'Некорректная применимость';
  end if;
  if exists(select 1 from jsonb_each(p_applicability) e where e.key not in ('cases','duties','quiz','reason')
    or (e.key in ('cases','duties','quiz') and jsonb_typeof(e.value)<>'boolean')
    or (e.key='reason' and jsonb_typeof(e.value)<>'string'))
    or (coalesce(p_applicability->>'cases'='true',false) or coalesce(p_applicability->>'duties'='true',false)
      or coalesce(p_applicability->>'quiz'='true',false)) and coalesce(length(trim(p_applicability->>'reason')),0) not between 1 and 1000
    then raise exception 'Для неприменимости необходимо обоснование'; end if;
  if p_rubric is null or jsonb_typeof(p_rubric)<>'object' or pg_column_size(p_rubric)>2048 then raise exception 'Некорректная шкала'; end if;
  if exists(select 1 from jsonb_each(p_rubric) e where e.key not in ('strategy','debrief')) then raise exception 'Некорректная шкала'; end if;
  if p_strategy is distinct from private.vsn2_rubric_total(p_rubric->'strategy') or p_debrief is distinct from private.vsn2_rubric_total(p_rubric->'debrief') then raise exception 'Баллы не соответствуют шкале'; end if;
  if p_strategy is not null and (p_strategy not between 0 and 1 or p_strategy<>round(p_strategy,2)
    or coalesce(length(trim(p_strategy_reason)),0) not between 1 and 2000) then
    raise exception 'Стратегия: балл 0–1 и содержательное обоснование'; end if;
  if p_debrief is not null then
    if p_debrief not between 0 and 1 or p_debrief<>round(p_debrief,2)
      or coalesce(length(trim(p_debrief_reason)),0) not between 1 and 2000 then
      raise exception 'Разбор: балл 0–1 и содержательное обоснование'; end if;
    select * into d from public.stage_debriefs where id=p_debrief_id
      and game_id=a.game_id and user_id=a.user_id and stage_no=a.stage_no;
    if not found or p_debrief_revision is distinct from coalesce(d.updated_at,d.created_at)
      or s.completed_at is null or p_debrief_revision<s.completed_at or p_debrief_revision>=s.completed_at+interval '1 hour'
      then raise exception 'Версия разбора изменилась или недоступна'; end if;
  elsif p_debrief_id is not null or p_debrief_revision is not null then
    raise exception 'Разбор без оценки не должен иметь привязку к версии';
  end if;
  insert into private.vsn2_reviews(assessment_id,reviewer_id,duty_items,duties_complete,applicability,rubric,
    strategy,strategy_reason,debrief,debrief_reason,debrief_id,debrief_revision,reviewed_at)
  values(a.id,uid,p_duty_items,p_duties_complete,p_applicability,p_rubric,p_strategy,p_strategy_reason,
    p_debrief,p_debrief_reason,p_debrief_id,p_debrief_revision,clock_timestamp())
  on conflict(assessment_id) do update set reviewer_id=excluded.reviewer_id,
    duty_items=excluded.duty_items,duties_complete=excluded.duties_complete,applicability=excluded.applicability,rubric=excluded.rubric,
    strategy=excluded.strategy,strategy_reason=excluded.strategy_reason,
    debrief=excluded.debrief,debrief_reason=excluded.debrief_reason,
    debrief_id=excluded.debrief_id,debrief_revision=excluded.debrief_revision,reviewed_at=clock_timestamp();
  preview:=public.get_vsn2_review(a.id);
  if preview is null then raise exception 'Окно оценки изменилось'; end if;
  if exists(select 1 from jsonb_each(p_applicability) e
    where e.key in ('cases','duties','quiz') and e.value='true'::jsonb
    and coalesce(preview->'applicability_options'->>e.key,'false')<>'true')
    then raise exception 'Неприменимость не подтверждена фактическими данными'; end if;
  return preview;
end;
$function$;
revoke all on function public.save_vsn2_review(uuid,jsonb,boolean,numeric,text,numeric,text,uuid,timestamptz,timestamptz,jsonb,jsonb) from public, anon, authenticated;
-- Grants are defined at the end of this candidate migration.

-- Explicit teacher authorization is enforced in both RPCs.
-- Grants remain in candidate migration only, not applied to production.
grant execute on function public.get_vsn2_review(uuid) to authenticated;
grant execute on function public.save_vsn2_review(uuid,jsonb,boolean,numeric,text,numeric,text,uuid,timestamptz,timestamptz,jsonb,jsonb) to authenticated;
-- Explicit adoption of a complete VSN2 result, never a bulk recalculation.
-- Existing deadline/document penalties and finalization pathway are retained.
create function public.finalize_vsn2_review(p_assessment_id uuid,p_expected_reviewed_at timestamptz,p_expected_total numeric)
returns numeric language plpgsql security definer
set search_path = pg_catalog, public, private, pg_temp
as $finalize$
declare a public.stage_assessments%rowtype; r private.vsn2_reviews%rowtype;
  v jsonb; gross numeric; net numeric; law numeric; strat numeric; analysis numeric; explanation text;
begin
  if auth.uid() is null then raise exception 'Недостаточно прав' using errcode='42501'; end if;
  select * into a from public.stage_assessments where id=p_assessment_id;
  if not found or not private.is_game_teacher(a.game_id) then
    raise exception 'Недостаточно прав' using errcode='42501';
  end if;
  select * into a from public.stage_assessments where id=p_assessment_id for update;
  if not found or a.status<>'draft' or not private.is_game_teacher(a.game_id) then
    raise exception 'Оценка недоступна для утверждения' using errcode='42501';
  end if;
  select * into r from private.vsn2_reviews where assessment_id=a.id;
  if not found or r.reviewed_at is distinct from p_expected_reviewed_at then
    raise exception 'Проверка изменилась. Откройте её заново.' using errcode='40001';
  end if;
  -- No new result for closed, archived or unresolved records.
  v:=private.vsn2_review_preview(a.id);
  gross:=(v->>'total')::numeric;
  if gross is null or gross is distinct from p_expected_total then
    raise exception 'Расчёт неполон или изменился. Откройте проверку заново.';
  end if;
  law:=round(0.30*(v->'ratios'->>'cases')::numeric+0.30*(v->'ratios'->>'duties')::numeric
     +0.30*(v->'ratios'->>'quiz_correct')::numeric+0.10*(v->'ratios'->>'quiz_coverage')::numeric,2);
  strat:=(v->>'strategy')::numeric;
  analysis:=(v->>'debrief')::numeric;
  explanation:='ВСН 2.0. Право и правила: '||law||'/1. Стратегия и интересы: '||strat||'/1. Анализ этапа: '||analysis||'/1. До предусмотренных правилами снижений: '||gross||'/3.';
  -- Existing BEFORE trigger applies the established penalties exactly once.
  update public.stage_assessments set auto_score=gross,criterion_law=law=1,
    criterion_strategy=strat=1,criterion_debrief=analysis=1,
    evidence_summary=coalesce(evidence_summary,'{}'::jsonb)||jsonb_build_object(
      'vsn2',v-'mode','legal_component',law,'formula_version',2),
    public_rationale=explanation,updated_at=now()
  where id=a.id returning auto_score into net;
  update public.stage_assessments set public_rationale=explanation||' После снижений: '||net||'/3.' where id=a.id;
  perform public.finalize_stage_assessment(a.id,net,null);
  return net;
end;
$finalize$;
revoke all on function public.finalize_vsn2_review(uuid,timestamptz,numeric) from public,anon,authenticated;
-- Keep execution disabled until formula policy and integration checks are approved.
-- No publication, grade updates, or automatic backfill in this migration.
