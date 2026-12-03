-- Let the existing teacher-only close action complete open stage 12 even when
-- legislative work is incomplete. Direct updates and automatic closure still
-- use the readiness guard. No artificial sessions, documents or scores.
CREATE TABLE private.stage12_manual_close_intents (
  backend_pid integer NOT NULL,
  game_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  PRIMARY KEY (backend_pid, game_id, actor_id)
);
ALTER TABLE private.stage12_manual_close_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.stage12_manual_close_intents FROM PUBLIC, anon, authenticated, service_role;

DO $migration$
DECLARE
  manage_def text:=pg_get_functiondef('public.manage_game_stage(uuid,integer,text,integer)'::regprocedure);
  guard_def text:=pg_get_functiondef('private.guard_stage_finalization()'::regprocedure);
  old_manage text:=$old$  update public.game_stages set status='completed',completed_at=clock_timestamp() where id=s.id;$old$;
  new_manage text:=$new$  if p_stage_no=12 then
    insert into private.stage12_manual_close_intents(backend_pid,game_id,actor_id)
    values(pg_backend_pid(),p_game_id,auth.uid());
  end if;
  update public.game_stages set status='completed',completed_at=clock_timestamp() where id=s.id;
  if p_stage_no=12 and exists (
    select 1 from private.stage12_manual_close_intents i
    where i.backend_pid=pg_backend_pid() and i.game_id=p_game_id and i.actor_id=auth.uid()
  ) then raise exception 'Stage 12 closure intent was not consumed'; end if;$new$;
  old_guard text:=$old$ IF new.status='completed' AND old.status IS DISTINCT FROM 'completed' THEN
    v:=private.stage_readiness_json(new.game_id,new.stage_no);$old$;
  new_guard text:=$new$ IF new.status='completed' AND old.status IS DISTINCT FROM 'completed' THEN
    IF new.stage_no=12 AND old.stage_no=12 AND old.status='open'
       AND old.game_id=new.game_id AND auth.uid() IS NOT NULL
       AND private.is_game_teacher(new.game_id) THEN
      DELETE FROM private.stage12_manual_close_intents i
       WHERE i.backend_pid=pg_backend_pid() AND i.game_id=new.game_id AND i.actor_id=auth.uid();
      IF FOUND THEN RETURN new; END IF;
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
