
-- Finalize a failed personal transfer without recording a fabricated student vote.
ALTER TABLE public.event_case_outcomes ADD COLUMN auto_resolution jsonb;
DO $migration$
DECLARE f text; old_f text;
BEGIN
 f:=pg_get_functiondef('private.finalize_game_case(uuid,boolean)'::regprocedure);
 old_f:=f;
 f:=replace(f,'private.finalize_game_case(p_case uuid, p_allow_pending boolean DEFAULT false)','private.finalize_game_case_internal(p_case uuid, p_allow_pending boolean, p_auto jsonb)');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected finalizer signature'; END IF;
 old_f:=f;
 f:=replace(f,'if n=0 and not (v_collective and v_round=2 and p_allow_pending) then','if n=0 and p_auto is null and not (v_collective and v_round=2 and p_allow_pending) then');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected zero-vote guard'; END IF;
 old_f:=f;
 f:=replace(f,'if winners<>1 or best*2<=assigned then','if p_auto is not null then
  if v_collective or c.audience<>''single'' or n<>0 or assigned<>1 or p_auto->>''choice'' !~ ''^option_[1-6]$'' then raise exception ''Invalid automatic outcome'';end if;
  winner:=p_auto->>''choice'';idx:=substring(winner from 8)::int-1;info:=c.effect_plan->''options''->idx;
  if info is null or idx>=jsonb_array_length(c.decision_options) then raise exception ''Invalid automatic choice'';end if;
 elsif winners<>1 or best*2<=assigned then');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected winner selection'; END IF;
 old_f:=f;
 f:=replace(f,'body:=lead||E''\n\nВыбрано: ''||label', 'body:=(case when p_auto is null then lead else ''После двух ошибочных передач ситуация разрешена системой случайным образом, без голоса участника.'' end)||E''\n\nВыбрано: ''||label');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected news body'; END IF;
 old_f:=f;
 f:=replace(f,'E''\n\nГолосов: ''||n||'' из ''||assigned||''. Фактическое изменение доверия: ''','E''\n\n''||(case when p_auto is null then ''Голосов: ''||n||'' из ''||assigned||''. '' else ''Автоматическое решение, без голосования. '' end)||''Фактическое изменение доверия: ''');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected vote news'; END IF;
 old_f:=f;
 f:=replace(f,'c.title||'' · Итог выбора''','c.title||(case when p_auto is null then '' · Итог выбора'' else '' · Автоматическое решение'' end)');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected news title'; END IF;
 old_f:=f;
 f:=replace(f,'trust_delta,requested_trust_delta,resolution_kind,option_tallies,media_post_id,collective_metric_effects)','trust_delta,requested_trust_delta,resolution_kind,option_tallies,media_post_id,collective_metric_effects,auto_resolution)');
 f:=replace(f,'actual,requested,kind,tallies,post_id,v_effects);','actual,requested,kind,tallies,post_id,v_effects,p_auto);');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected outcome insert'; END IF;
 EXECUTE f;
END $migration$;
REVOKE ALL ON FUNCTION private.finalize_game_case_internal(uuid,boolean,jsonb) FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION private.finalize_game_case(p_case uuid,p_allow_pending boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','private','pg_temp' AS $function$
BEGIN
 RETURN private.finalize_game_case_internal(p_case,p_allow_pending,NULL);
END $function$;

-- No artificial authority credit, violations or participant evidence for a system decision.
DO $migration$
DECLARE f text; old_f text;
BEGIN
 f:=pg_get_functiondef('private.record_event_authority()'::regprocedure);old_f:=f;
 f:=replace(f,'select * into c from public.event_cases where id=new.case_id;',
 'if new.auto_resolution is not null then return new;end if;
 select * into c from public.event_cases where id=new.case_id;');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected authority trigger';END IF;
 EXECUTE f;
 -- Automatically chosen positive options do not count toward the existing bonus for 20 participant decisions.
 f:=pg_get_functiondef('private.apply_event_trust(uuid)'::regprocedure);old_f:=f;
 f:=replace(f,'o.requested_trust_delta>0 and not coalesce','o.requested_trust_delta>0 and o.auto_resolution is null and not coalesce');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected participant bonus function';END IF;
 EXECUTE f;
END $migration$;

CREATE FUNCTION private.resolve_failed_event_transfer(p_case uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE c public.event_cases%rowtype;a public.event_assignments%rowtype;r public.event_case_routing%rowtype;
 n int;competent boolean;recipients jsonb;scope text;result jsonb;choice text;
BEGIN
 SELECT * INTO c FROM public.event_cases WHERE id=p_case FOR UPDATE;
 IF c.id IS NULL OR c.audience<>'single' OR c.effect_plan->>'rules_version' IS DISTINCT FROM '2'
  OR EXISTS(SELECT 1 FROM public.event_case_outcomes WHERE case_id=p_case)
  OR EXISTS(SELECT 1 FROM public.event_decisions WHERE case_id=p_case)
  OR EXISTS(SELECT 1 FROM public.event_collaboration_invites WHERE case_id=p_case AND (status='pending' OR transfer_stage_no IS NOT NULL))
  OR (SELECT count(*) FROM public.event_assignments WHERE case_id=p_case)<>1 THEN RETURN false;END IF;
 SELECT * INTO a FROM public.event_assignments WHERE case_id=p_case AND game_id=c.game_id AND status='pending' FOR UPDATE;
 IF a.id IS NULL OR a.stage_no IS NULL OR
  (SELECT coalesce(sum(transfer_errors),0) FROM public.event_collaboration_invites WHERE case_id=p_case AND game_id=c.game_id AND inviter_id=a.recipient_id)<2 THEN RETURN false;END IF;
 SELECT * INTO r FROM public.event_case_routing WHERE case_id=p_case AND game_id=c.game_id;
 IF r.case_id IS NULL THEN RAISE EXCEPTION 'Маршрут полномочий не найден';END IF;
 n:=jsonb_array_length(c.decision_options);
 IF n IS NULL OR n NOT BETWEEN 2 AND 6 OR jsonb_array_length(c.effect_plan->'options') IS DISTINCT FROM n THEN RAISE EXCEPTION 'Некорректные варианты ситуации';END IF;
 competent:=private.event_v2_competent_at_stage(c.id,a.recipient_id,a.stage_no);
 IF r.region_code IS NOT NULL THEN
  scope:='Участники партии, контролирующей регион «'||coalesce(c.comic_scene->>'region_name',r.region_code)||'»';
 ELSE
  SELECT string_agg(DISTINCT u.title,', ' ORDER BY u.title) INTO scope FROM public.institution_units u
   WHERE u.game_id=c.game_id AND (c.effect_plan->'competence'->'portfolio_keys') ? u.unit_key
     AND u.unit_kind=CASE WHEN a.stage_no<9 THEN 'committee' ELSE 'ministry' END;
  scope:=coalesce(scope,CASE WHEN a.stage_no<9 THEN 'Профильный комитет' ELSE 'Профильное министерство' END);
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('user_id',m.user_id,'name',m.full_name,'role',m.role_title) ORDER BY m.full_name,m.user_id),'[]'::jsonb)
 INTO recipients FROM public.game_members m WHERE m.game_id=c.game_id AND m.kind='student' AND m.roster_archived_at IS NULL
  AND m.user_id<>a.recipient_id AND private.event_v2_competent_at_stage(c.id,m.user_id,a.stage_no);
 choice:='option_'||(1+floor(random()*n)::int);
 result:=private.finalize_game_case_internal(c.id,true,jsonb_build_object('choice',choice,'sender_id',a.recipient_id,'sender_competent',competent,'stage',a.stage_no,'scope',scope,'recipients',recipients));
 IF result->>'winner' IS DISTINCT FROM choice THEN RAISE EXCEPTION 'Автоматическое решение не сохранено';END IF;
 RETURN true;
END $function$;
REVOKE ALL ON FUNCTION private.resolve_failed_event_transfer(uuid) FROM PUBLIC,anon,authenticated;

DO $migration$
DECLARE f text; old_f text;
BEGIN
 f:=pg_get_functiondef('public.respond_event_invitation(uuid,boolean)'::regprocedure);old_f:=f;
 f:=replace(f,'then 0 else 1 end where id=p_id;
  return;', 'then 0 else 1 end where id=p_id;
  perform private.resolve_failed_event_transfer(c.id);
  return;');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected declined transfer';END IF;
 old_f:=f;
 f:=replace(f,'transfer_errors=transfer_errors+1 where id=p_id;
     return;', 'transfer_errors=transfer_errors+1 where id=p_id;
     perform private.resolve_failed_event_transfer(c.id);
     return;');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected invalid acceptance';END IF;
 EXECUTE f;
 f:=pg_get_functiondef('public.invite_event_collaborator(uuid,uuid)'::regprocedure);old_f:=f;
 f:=replace(f,'Две ошибочные передачи: обратитесь к преподавателю','Две ошибочные передачи: ситуация разрешается автоматически');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected transfer limit message';END IF;
 EXECUTE f;
 f:=pg_get_functiondef('public.get_event_workspace_projection(uuid,boolean)'::regprocedure);old_f:=f;
 f:=replace(f,'o.resolution_kind,o.collective_metric_effects,','o.resolution_kind,o.collective_metric_effects,o.auto_resolution,');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected outcome projection';END IF;
 EXECUTE f;
END $migration$;

-- Resolve only still-pending cases that have already exhausted both attempts.
DO $migration$
DECLARE cid uuid;
BEGIN
 FOR cid IN SELECT a.case_id FROM public.event_assignments a JOIN public.event_cases c ON c.id=a.case_id AND c.game_id=a.game_id
  WHERE a.status='pending' AND c.audience='single' AND c.effect_plan->>'rules_version'='2'
  AND NOT EXISTS(SELECT 1 FROM public.event_case_outcomes o WHERE o.case_id=a.case_id)
  AND NOT EXISTS(SELECT 1 FROM public.event_collaboration_invites i WHERE i.case_id=a.case_id AND (i.status='pending' OR i.transfer_stage_no IS NOT NULL))
  AND (SELECT coalesce(sum(i.transfer_errors),0) FROM public.event_collaboration_invites i WHERE i.case_id=a.case_id AND i.inviter_id=a.recipient_id)>=2
  ORDER BY a.case_id
 LOOP
  PERFORM private.resolve_failed_event_transfer(cid);
 END LOOP;
END $migration$;
