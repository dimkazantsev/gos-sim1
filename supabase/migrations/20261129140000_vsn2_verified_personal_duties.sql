-- Positive personal evidence for special procedures outside game_votes.
-- Missing votes are NOT inferred to be unfulfilled; historical eligibility may be incomplete.
create function private.vsn2_verified_special_duties(p_game uuid,p_user uuid,p_stage integer,p_start timestamptz,p_end timestamptz)
returns jsonb language sql stable set search_path=pg_catalog,public,private,pg_temp
as $special$
select coalesce(jsonb_agg(jsonb_build_object('key',key,'label',label) order by key),'[]'::jsonb)
from (
 select distinct 'office_ballots:'||e.id::text key,'Личный бюллетень выборов должностного лица'::text label
 from public.office_ballots b join public.office_elections e on e.id=b.election_id and e.game_id=b.game_id
 where p_stage=4 and b.game_id=p_game and b.submitted_by=p_user and b.votes>0
   and e.stage_no=p_stage and e.ballot_mode='personal' and e.status in ('closed','finished')
   and e.opened_at>=p_start and e.closed_at<=p_end and b.updated_at between e.opened_at and e.closed_at
 union all
 select 'presidential_student_system_votes:'||p_user::text,'Личное голосование по системе выборов Президента'
 where p_stage=6 and exists(
   select 1 from public.presidential_student_system_votes v join public.presidential_student_system_result r using(game_id)
   where v.game_id=p_game and v.user_id=p_user and r.finalized_at between p_start and p_end
   and coalesce(v.updated_at,v.created_at) between p_start and r.finalized_at)
 union all
 select 'presidential_poll_decision_votes:'||p_user::text,'Личное голосование о проведении опроса'
 where p_stage=6 and exists(
   select 1 from public.presidential_poll_decision_votes v join public.presidential_poll_decision r using(game_id)
   where v.game_id=p_game and v.user_id=p_user and r.status='closed'
   and r.opened_at>=p_start and r.closed_at<=p_end and v.created_at between r.opened_at and r.closed_at)
 union all
 select distinct 'municipal_mayor_ballots:'||e.id::text,'Личное голосование на муниципальных выборах'
 from public.municipal_mayor_ballots b join public.municipal_mayor_elections e on e.id=b.election_id and e.game_id=b.game_id
 where p_stage=14 and b.game_id=p_game and b.voter_user_id=p_user
 and e.status in ('closed','finished') and e.opened_at>=p_start and e.closed_at<=p_end
 and b.created_at between e.opened_at and e.closed_at
 union all
 select 'game_final_surveys:'||p_user::text,'Итоговая анкета и предложение'
 where p_stage=16 and exists(select 1 from public.game_final_surveys f where f.game_id=p_game and f.user_id=p_user
 and f.word_count>=300 and f.submitted_at between p_start and p_end)
) x
$special$;
revoke all on function private.vsn2_verified_special_duties(uuid,uuid,integer,timestamptz,timestamptz) from public,anon,authenticated;

-- Distinguish a missed debrief after the full deadline from an unresolved review.
create function private.vsn2_missing_timely_debrief(p_game uuid,p_user uuid,p_stage integer,p_completed timestamptz)
returns boolean language sql stable set search_path=pg_catalog,public,pg_temp
as $missing$
 select coalesce(now()>=p_completed+interval '1 hour' and not exists(
   select 1 from public.stage_debriefs d where d.game_id=p_game and d.user_id=p_user and d.stage_no=p_stage
   and coalesce(d.updated_at,d.created_at)>=p_completed and coalesce(d.updated_at,d.created_at)<p_completed+interval '1 hour'),false)
$missing$;
revoke all on function private.vsn2_missing_timely_debrief(uuid,uuid,integer,timestamptz) from public,anon,authenticated;

create or replace function private.vsn2_review_preview(p_assessment_id uuid)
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
    v.due,v.done,sp.items special_items,sp.cnt special_count,q.total,q.correct,q.answered,d.known_due,d.known_done,d.unknown_count,
    (exists(select 1 from public.stage_debriefs z where z.id=r.debrief_id
      and z.game_id=a.game_id and z.user_id=a.user_id and z.stage_no=a.stage_no
      and coalesce(z.updated_at,z.created_at)=r.debrief_revision
      and r.debrief_revision>=a.completed_at and r.debrief_revision<a.completed_at+interval '1 hour') or (r.debrief=0 and r.debrief_id is null and r.debrief_revision is null and a.status='completed' and private.vsn2_missing_timely_debrief(a.game_id,a.user_id,a.stage_no,a.completed_at))) as current_debrief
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
  cross join lateral (select private.vsn2_verified_special_duties(a.game_id,a.user_id,a.stage_no,a.start_at,a.end_at) items) sp0
  cross join lateral (select sp0.items,jsonb_array_length(sp0.items) cnt) sp
  cross join lateral (
    select count(*) filter(where x->>'status' in ('fulfilled','unfulfilled')) known_due,
      count(*) filter(where x->>'status'='fulfilled') known_done,
      count(*) filter(where x->>'status'='unknown') unknown_count
    from jsonb_array_elements(coalesce(r.duty_items,'[]'::jsonb)) x
    where not exists(select 1 from jsonb_array_elements(sp.items) k where k->>'key'=lower(trim(x->>'key')))
  ) d
), components as (
  select *,
    (cases->>'credits')::numeric/nullif((cases->>'total')::numeric,0) case_ratio,
    case when duties_complete and unknown_count=0 then
      (done+known_done+special_count)::numeric/nullif(due+known_due+special_count,0) end duty_ratio,
    correct::numeric/nullif(total,0) correct_ratio,
    answered::numeric/nullif(total,0) coverage_ratio,
    case when current_debrief then debrief end debrief_score
  from raw
)
select jsonb_build_object('version',2,'mode','shadow','cases',cases,
  'duties',jsonb_build_object('votes_due',due,'votes_done',done,'other_due',known_due,
    'other_done',known_done,'verified_special',special_items,'unknown',unknown_count,'review_complete',coalesce(duties_complete,false)),
  'quiz',jsonb_build_object('total',total,'correct',correct,'answered',answered),
  'ratios',jsonb_build_object('cases',case_ratio,'duties',duty_ratio,
    'quiz_correct',correct_ratio,'quiz_coverage',coverage_ratio),
  'strategy',strategy,'debrief',debrief_score,
  'missing_timely_debrief',status='completed' and private.vsn2_missing_timely_debrief(game_id,user_id,stage_no,completed_at),
  'can_approve',coalesce(status='completed' and now()>=completed_at+interval '1 hour',false),
  'applicability_options',jsonb_build_object(
    'cases',case_ratio is null,
    'duties',coalesce(duties_complete and unknown_count=0 and due+known_due+special_count=0,false),
    'quiz',total=0),
  'proposed_total',private.vsn2_proposed_normalized_total(case_ratio,duty_ratio,correct_ratio,coverage_ratio,
    strategy,debrief_score,
    coalesce(applicability->>'cases'='true' and case_ratio is null,false),
    coalesce(applicability->>'duties'='true' and duties_complete and unknown_count=0 and due+known_due+special_count=0,false),
    coalesce(applicability->>'quiz'='true' and total=0,false)),
  'total',private.vsn2_total(case_ratio,duty_ratio,correct_ratio,coverage_ratio,strategy,debrief_score))
from components
$$;
revoke all on function private.vsn2_review_preview(uuid) from public, anon, authenticated;

create or replace function public.save_vsn2_review(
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
    if p_debrief=0 and p_debrief_id is null and p_debrief_revision is null and s.status='completed' and private.vsn2_missing_timely_debrief(a.game_id,a.user_id,a.stage_no,s.completed_at) then
      null; -- Teacher explicitly records absence after the complete hour.
    else
    select * into d from public.stage_debriefs where id=p_debrief_id
      and game_id=a.game_id and user_id=a.user_id and stage_no=a.stage_no;
    if not found or p_debrief_revision is distinct from coalesce(d.updated_at,d.created_at)
      or s.completed_at is null or p_debrief_revision<s.completed_at or p_debrief_revision>=s.completed_at+interval '1 hour'
      then raise exception 'Версия разбора изменилась или недоступна'; end if;
    end if;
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
  if exists(select 1 from jsonb_array_elements(p_duty_items) x cross join jsonb_array_elements(preview->'duties'->'verified_special') k
    where lower(trim(x->>'key'))=k->>'key') then raise exception 'Это личное действие уже учтено автоматически'; end if;
  if exists(select 1 from jsonb_each(p_applicability) e
    where e.key in ('cases','duties','quiz') and e.value='true'::jsonb
    and coalesce(preview->'applicability_options'->>e.key,'false')<>'true')
    then raise exception 'Неприменимость не подтверждена фактическими данными'; end if;
  return preview;
end;
$function$;
revoke all on function public.save_vsn2_review(uuid,jsonb,boolean,numeric,text,numeric,text,uuid,timestamptz,timestamptz,jsonb,jsonb) from public, anon, authenticated;
