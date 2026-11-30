-- Protect version 1 even from an explicit VSN2 approval of a historical draft.
CREATE OR REPLACE FUNCTION public.approve_vsn2_review(p_assessment_id uuid, p_expected_reviewed_at timestamp with time zone, p_expected_total numeric, p_policy_confirmed boolean)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private', 'pg_temp'
AS $function$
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
    or (st.score_closed_at is not null and not private.vsn2_review_after_cutoff(a.game_id,a.stage_no,st.status)) then raise exception 'Утверждение доступно после окна анализа в пределах разрешённой проверки'; end if;
  select * into a from public.stage_assessments where id=p_assessment_id for update;
  if not found or a.status<>'draft' or not private.is_game_teacher(a.game_id) then
    raise exception 'Оценка недоступна для утверждения' using errcode='42501';
  end if;
  -- The version is pinned at first opening; even explicit review cannot migrate an old stage.
  if not private.vsn2_stage_is_active(a.game_id,a.stage_no) then
    raise exception 'Этап закреплён за прежней методикой ВСН' using errcode='42501';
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
      'vsn2',v-'mode','legal_component',law,'formula_version',2,'method_confirmed',true,'pending_review',false),
    public_rationale=explanation,updated_at=now()
  where id=a.id returning auto_score into net;
  update public.stage_assessments set public_rationale=explanation||' После снижений: '||net||'/3.' where id=a.id;
  perform private.vsn_finalize_stage_assessment(a.id,net,null,true);
  return net;
end;
$function$;
