-- ГОС.ID: explicitly close the budget exercise without simulating adoption.
-- No application to historical stages or to a game until a teacher closes stage 13.
CREATE TABLE private.stage13_manual_close_intents (
  backend_pid integer NOT NULL,
  game_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  PRIMARY KEY (backend_pid, game_id, actor_id)
);
CREATE TABLE private.stage13_budget_defaults (
  game_id uuid PRIMARY KEY REFERENCES public.games(id) ON DELETE CASCADE,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE private.stage13_manual_close_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.stage13_budget_defaults ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.stage13_manual_close_intents, private.stage13_budget_defaults
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.resolve_stage13_budget_close(p_game_id uuid) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $function$
DECLARE
  v_source CONSTANT text:='stage13-budget-default';
  v_note CONSTANT text:='Игровой бюджетный дефолт: федеральный бюджет не принят к закрытию этапа 13.';
BEGIN
  -- Formal publication locks its document before the game. Fail fast if a
  -- budget vote/signature or a Council decision is in progress; a retry sees
  -- its final outcome and never waits while holding the game lock.
  BEGIN
    PERFORM 1 FROM public.formal_documents d
    WHERE d.game_id=p_game_id AND (
      (d.stage_no=13 AND d.workflow_key='budget' AND d.doc_type='federal_budget')
      OR (d.status_code IN ('sf','sf_veto','sf_fkz_blocked')
          AND d.workflow_key IN ('bill','budget')
          AND d.doc_type IN ('fz_bill','fkz_bill','federal_budget'))
    ) ORDER BY d.id FOR NO KEY UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'Сейчас оформляется решение по бюджету или закону. Повторите закрытие этапа после завершения операции.' USING ERRCODE='55P03';
  END;
  -- Serialize against budget financial application.
  PERFORM private.lock_budget_actor(p_game_id);
  IF EXISTS (
    SELECT 1 FROM public.formal_documents d
    JOIN public.budget_simulator_plans p ON p.document_id=d.id AND p.game_id=d.game_id
    WHERE d.game_id=p_game_id AND d.stage_no=13 AND d.workflow_key='budget'
      AND d.doc_type='federal_budget' AND d.status_code='published' AND p.status='published'
  ) THEN RETURN; END IF;

  INSERT INTO private.stage13_budget_defaults(game_id) VALUES(p_game_id)
  ON CONFLICT (game_id) DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO public.political_posts(game_id,author_id,process_type,actor_key,actor_label,
    title,body,tags,source_key,context,effects_applied)
  VALUES(p_game_id,auth.uid(),'news','media','Республиканский обозреватель',
    'Игровой дефолт: федеральный бюджет не принят',
    'В учебной симуляции этап 13 завершён без принятого федерального бюджета. '
    ||'Наступил бюджетный дефолт: государственные показатели резко ухудшились, а социальное напряжение выросло.',
    ARRAY['бюджет','дефолт','этап 13'],v_source,
    jsonb_build_object('stage_no',13,'stage_source','explicit','editorial_verified',true,'game_simulation',true),true);

  -- Income is derived from these drivers through the existing fiscal triggers;
  -- do not write a fictitious amount or assign a negative percentage.
  WITH before AS MATERIALIZED (
    SELECT m.id,m.value AS old_value,
      least(100,greatest(0,m.value+CASE WHEN m.metric_key='social_tension' THEN 40 ELSE -40 END)) AS target
    FROM public.state_metrics m
    WHERE m.game_id=p_game_id AND m.unit='%' AND m.metric_key IN (
      'economy','public_trust','lawfulness','elite_support','international_standing',
      'legitimacy','media_climate','security','social_stability','social_tension'
    )
    ORDER BY m.id FOR UPDATE
  ), changed AS (
    UPDATE public.state_metrics m
      SET previous_value=b.old_value,value=b.target,updated_at=clock_timestamp()
      FROM before b WHERE m.id=b.id AND b.target IS DISTINCT FROM b.old_value
      RETURNING m.id,m.metric_key,m.value,b.old_value
  )
  INSERT INTO public.state_metric_history(game_id,metric_id,metric_key,value,previous_value,
    delta,source_type,source_id,actor_id,note)
  SELECT p_game_id,c.id,c.metric_key,c.value,c.old_value,c.value-c.old_value,'system',
    v_source,auth.uid(),v_note FROM changed c;
END;
$function$;
REVOKE ALL ON FUNCTION private.resolve_stage13_budget_close(uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $migration$
DECLARE
  manage_def text:=pg_get_functiondef('public.manage_game_stage(uuid,integer,text,integer)'::regprocedure);
  guard_def text:=pg_get_functiondef('private.guard_stage_finalization()'::regprocedure);
  old_manage text:=$old$  update public.game_stages set status='completed',completed_at=clock_timestamp() where id=s.id;$old$;
  new_manage text:=$new$  if p_stage_no=13 then
    insert into private.stage13_manual_close_intents(backend_pid,game_id,actor_id)
    values(pg_backend_pid(),p_game_id,auth.uid());
  end if;
  update public.game_stages set status='completed',completed_at=clock_timestamp() where id=s.id;
  if p_stage_no=13 and exists (
    select 1 from private.stage13_manual_close_intents i
    where i.backend_pid=pg_backend_pid() and i.game_id=p_game_id and i.actor_id=auth.uid()
  ) then raise exception 'Stage 13 closure intent was not consumed'; end if;$new$;
  old_guard text:=$old$    v:=private.stage_readiness_json(new.game_id,new.stage_no);$old$;
  new_guard text:=$new$    IF new.stage_no=13 AND old.stage_no=13 AND old.status='open'
       AND old.game_id=new.game_id AND auth.uid() IS NOT NULL
       AND private.is_game_teacher(new.game_id) THEN
      DELETE FROM private.stage13_manual_close_intents i
       WHERE i.backend_pid=pg_backend_pid() AND i.game_id=new.game_id AND i.actor_id=auth.uid();
      IF FOUND THEN
        PERFORM private.resolve_stage13_budget_close(new.game_id);
        RETURN new;
      END IF;
    END IF;
    v:=private.stage_readiness_json(new.game_id,new.stage_no);$new$;
BEGIN
  IF position('if not private.is_game_teacher(p_game_id)' in manage_def)=0
     OR position('if p_action=''close'' then' in manage_def)=0
     OR position('if s.status<>''open'' then' in manage_def)=0
     OR (length(manage_def)-length(replace(manage_def,old_manage,'')))<>length(old_manage)
     OR (length(guard_def)-length(replace(guard_def,old_guard,'')))<>length(old_guard)
     OR NOT EXISTS (
       SELECT 1 FROM pg_trigger
        WHERE tgrelid='public.game_stages'::regclass
          AND tgfoid='private.guard_stage_finalization()'::regprocedure
          AND tgname='stage_final_document_readiness_guard' AND tgenabled IN ('O','A')
     )
  THEN RAISE EXCEPTION 'Stage closing contract changed; no migration applied'; END IF;
  EXECUTE replace(manage_def,old_manage,new_manage);
  EXECUTE replace(guard_def,old_guard,new_guard);
END;
$migration$;
