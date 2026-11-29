-- Shadow only: no existing grade, trigger, schedule, RPC or frontend is replaced.
-- Teacher reviews are explicit evidence, not inferred from a current role or chat.
-- Release policy for absent components and grading rubrics is not yet approved.
create table private.vsn2_reviews (
  assessment_id uuid primary key references public.stage_assessments(id) on delete cascade,
  reviewer_id uuid not null,
  duty_items jsonb not null check (jsonb_typeof(duty_items)='array' and jsonb_array_length(duty_items)<=200),
  duties_complete boolean not null default false,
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

-- Use explicit stage window and existing indexed evidence sources.
-- Teacher-confirmed duties are additive to historical eligible votes, not a replacement.
create function private.vsn2_review_preview(p_assessment_id uuid)
returns jsonb language sql stable
set search_path = pg_catalog, public, private, pg_temp
as $$
with a as (
  select a.id,a.game_id,a.user_id,a.stage_no,w.start_at,w.end_at
  from public.stage_assessments a
  join public.game_stages s using(game_id,stage_no)
  join public.game_members m using(game_id,user_id)
  cross join lateral private.vsn_stage_window(a.game_id,a.stage_no) w
  where a.id=p_assessment_id and a.status='draft' and s.score_closed_at is null
  and s.status in ('open','completed') and s.opened_at is not null
  and m.kind='student' and m.roster_archived_at is null
), raw as (
  select a.*,r.duties_complete,r.strategy,r.debrief,r.debrief_id,r.debrief_revision,
    private.vsn2_case_preview(a.game_id,a.user_id,a.stage_no,a.end_at) cases,
    v.due,v.done,q.total,q.correct,q.answered,d.known_due,d.known_done,d.unknown_count,
    exists(select 1 from public.stage_debriefs z where z.id=r.debrief_id
      and z.game_id=a.game_id and z.user_id=a.user_id and z.stage_no=a.stage_no
      and coalesce(z.updated_at,z.created_at)=r.debrief_revision) as current_debrief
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
  'total',private.vsn2_total(case_ratio,duty_ratio,correct_ratio,coverage_ratio,strategy,debrief_score))
from components
$$;
revoke all on function private.vsn2_review_preview(uuid) from public, anon, authenticated;
-- Teacher-only on-demand endpoint: no broad list or public raw evidence.
create function public.get_vsn2_review(p_assessment_id uuid)
returns jsonb language plpgsql stable security definer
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
  return result || jsonb_build_object('review',jsonb_build_object(
    'duty_items',coalesce(r.duty_items,'[]'::jsonb),
    'duties_complete',coalesce(r.duties_complete,false),
    'strategy',r.strategy,'strategy_reason',r.strategy_reason,
    'debrief',r.debrief,'debrief_reason',r.debrief_reason,
    'debrief_id',r.debrief_id,'debrief_revision',r.debrief_revision,'reviewed_at',r.reviewed_at
  ),'debrief_source',(select jsonb_build_object('id',d.id,'revision',coalesce(d.updated_at,d.created_at))
    from public.stage_debriefs d where d.game_id=a.game_id and d.user_id=a.user_id
      and d.stage_no=a.stage_no order by coalesce(d.updated_at,d.created_at) desc,d.id limit 1));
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
  p_debrief_revision timestamptz, p_expected_reviewed_at timestamptz
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, private, pg_temp
as $function$
declare a public.stage_assessments%rowtype; uid uuid := auth.uid();
  s public.game_stages%rowtype; d public.stage_debriefs%rowtype; previous_review timestamptz;
begin
  if uid is null then raise exception 'Требуется авторизация' using errcode='42501'; end if;
  select * into a from public.stage_assessments where id=p_assessment_id;
  if not found or not private.is_game_teacher(a.game_id) then
    raise exception 'Недостаточно прав' using errcode='42501';
  end if;
  -- Serialize against existing finalization, then recheck permissions and status.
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
      then raise exception 'Версия разбора изменилась или недоступна'; end if;
  elsif p_debrief_id is not null or p_debrief_revision is not null then
    raise exception 'Разбор без оценки не должен иметь привязку к версии';
  end if;
  insert into private.vsn2_reviews(assessment_id,reviewer_id,duty_items,duties_complete,
    strategy,strategy_reason,debrief,debrief_reason,debrief_id,debrief_revision,reviewed_at)
  values(a.id,uid,p_duty_items,p_duties_complete,p_strategy,p_strategy_reason,
    p_debrief,p_debrief_reason,p_debrief_id,p_debrief_revision,now())
  on conflict(assessment_id) do update set reviewer_id=excluded.reviewer_id,
    duty_items=excluded.duty_items,duties_complete=excluded.duties_complete,
    strategy=excluded.strategy,strategy_reason=excluded.strategy_reason,
    debrief=excluded.debrief,debrief_reason=excluded.debrief_reason,
    debrief_id=excluded.debrief_id,debrief_revision=excluded.debrief_revision,reviewed_at=excluded.reviewed_at;
  return public.get_vsn2_review(a.id);
end;
$function$;
revoke all on function public.save_vsn2_review(uuid,jsonb,boolean,numeric,text,numeric,text,uuid,timestamptz,timestamptz) from public, anon, authenticated;
-- Grants are defined at the end of this candidate migration.

-- Explicit teacher authorization is enforced in both RPCs.
-- Grants remain in candidate migration only, not applied to production.
grant execute on function public.get_vsn2_review(uuid) to authenticated;
grant execute on function public.save_vsn2_review(uuid,jsonb,boolean,numeric,text,numeric,text,uuid,timestamptz,timestamptz) to authenticated;
-- No publication, grade updates, or automatic backfill in this migration.
