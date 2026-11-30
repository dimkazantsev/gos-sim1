-- Only explicit teacher approval of the proposed formula; no automatic grade change or backfill.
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
  'can_approve',coalesce(status='completed' and now()>=completed_at+interval '1 hour',false),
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

create function public.approve_vsn2_review(p_assessment_id uuid,p_expected_reviewed_at timestamptz,p_expected_total numeric,p_policy_confirmed boolean)
returns numeric language plpgsql security definer
set search_path = pg_catalog, public, private, pg_temp
as $finalize$
declare a public.stage_assessments%rowtype; r private.vsn2_reviews%rowtype;
  v jsonb; gross numeric; net numeric; law numeric; strat numeric; analysis numeric; explanation text; st public.game_stages%rowtype;
begin
  if auth.uid() is null then raise exception 'Недостаточно прав' using errcode='42501'; end if;
  select * into a from public.stage_assessments where id=p_assessment_id;
  if not found or not private.is_game_teacher(a.game_id) then
    raise exception 'Недостаточно прав' using errcode='42501';
  end if;
  if p_policy_confirmed is distinct from true or p_expected_reviewed_at is null then
    raise exception 'Необходимо явное подтверждение методики и сохранённого расчёта'; end if;
  select * into st from public.game_stages where game_id=a.game_id and stage_no=a.stage_no for share;
  if not found or st.status<>'completed' or st.completed_at is null or now()<st.completed_at+interval '1 hour'
    or st.score_closed_at is not null then raise exception 'Утверждение доступно после окна анализа и до заморозки оценки'; end if;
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
  gross:=(v->>'proposed_total')::numeric;
  if gross is null or gross is distinct from p_expected_total then
    raise exception 'Расчёт неполон или изменился. Откройте проверку заново.';
  end if;
  strat:=(v->>'strategy')::numeric;
  analysis:=(v->>'debrief')::numeric;
  law:=gross-strat-analysis;
  explanation:='ВСН 2.0. Право и правила: '||law||'/1. Стратегия и интересы: '||strat||'/1. Анализ этапа: '||analysis||'/1. До предусмотренных правилами снижений: '||gross||'/3.';
  -- Existing BEFORE trigger applies the established penalties exactly once.
  update public.stage_assessments set auto_score=gross,criterion_law=law=1,
    criterion_strategy=strat=1,criterion_debrief=analysis=1,
    evidence_summary=coalesce(evidence_summary,'{}'::jsonb)||jsonb_build_object(
      'vsn2',v-'mode','legal_component',law,'formula_version',2,'method_confirmed',true),
    public_rationale=explanation,updated_at=now()
  where id=a.id returning auto_score into net;
  update public.stage_assessments set public_rationale=explanation||' После снижений: '||net||'/3.' where id=a.id;
  perform public.finalize_stage_assessment(a.id,net,null);
  return net;
end;
$finalize$;
revoke all on function public.approve_vsn2_review(uuid,timestamptz,numeric,boolean) from public,anon,authenticated;

grant execute on function public.approve_vsn2_review(uuid,timestamptz,numeric,boolean) to authenticated;
