
DO $patch$
DECLARE f text; old_block text; new_f text;
BEGIN
 f:=pg_get_functiondef('public.manage_game_stage(uuid,integer,text,integer)'::regprocedure);
 old_block:=$old$  -- A teacher extension after expiration must not undo the elapsed score cutoff.
  if s.deadline is not null and s.deadline<=clock_timestamp() and s.score_closed_at is null then
    for v_member in select user_id from public.game_members
      where game_id=p_game_id and kind='student' and roster_archived_at is null
    loop
      perform private.compute_vsn_assessment(p_game_id,v_member.user_id,p_stage_no,'stage_close');
    end loop;
    update public.game_stages set score_closed_at=s.deadline where id=s.id
      and score_closed_at is null;
    perform private.capture_stage_document_obligations(p_game_id,p_stage_no);
  end if;$old$;
 IF strpos(f,old_block)=0 OR strpos(f,'opened_at=clock_timestamp(),completed_at=null,deadline=v_deadline where id=s.id;')=0 OR strpos(f,'update public.game_stages set deadline=v_deadline where id=s.id;')=0 THEN RAISE EXCEPTION 'manage_game_stage source changed'; END IF;
 f:=replace(f,old_block,'  -- Explicit teacher extensions reopen scoring; automatic grace remains separate.');
 f:=replace(f,'opened_at=clock_timestamp(),completed_at=null,deadline=v_deadline where id=s.id;','opened_at=clock_timestamp(),completed_at=null,deadline=v_deadline,score_closed_at=null where id=s.id;');
 f:=replace(f,'update public.game_stages set deadline=v_deadline where id=s.id;','update public.game_stages set deadline=v_deadline,score_closed_at=null where id=s.id;');
 EXECUTE f;
 f:=pg_get_functiondef('private.run_vsn_game(uuid,text)'::regprocedure);
 old_block:=$old$select user_id from public.game_members where game_id=p_game and kind='student'$old$;
 IF strpos(f,old_block)=0 THEN RAISE EXCEPTION 'run_vsn_game source changed'; END IF;
 f:=replace(f,old_block,old_block||' and roster_archived_at is null');
 old_block:=$old$where a.game_id=p_game and a.stage_no=s.stage_no and a.user_id=m.user_id and a.status='final'$old$;
 IF strpos(f,old_block)=0 THEN RAISE EXCEPTION 'run_vsn_game assessment filter changed'; END IF;
 f:=replace(f,old_block,$new$where a.game_id=p_game and a.stage_no=s.stage_no and a.user_id=m.user_id
          and (a.status='final' or exists(select 1 from public.game_stages gs
            where gs.game_id=p_game and gs.stage_no=s.stage_no and gs.score_closed_at is not null))$new$);
 EXECUTE f;
 f:=pg_get_functiondef('private.compute_vsn_assessment(uuid,uuid,integer,text)'::regprocedure);
 old_block:=$old$and s.stage_no=p_stage and s.score_closed_at is not null) then$old$;
 IF strpos(f,old_block)=0 THEN RAISE EXCEPTION 'compute_vsn_assessment source changed'; END IF;
 f:=replace(f,old_block,$new$and s.stage_no=p_stage and s.score_closed_at is not null
     and not (p_run_type='debrief' and s.status='completed'
       and s.completed_at is not null and clock_timestamp()<s.completed_at+interval '1 hour')) then$new$);
 EXECUTE f;
END $patch$;

DO $repair$
DECLARE s record;m record;
BEGIN
 FOR s IN SELECT gs.game_id,gs.stage_no FROM public.game_stages gs
 WHERE gs.status='open' AND gs.score_closed_at IS NOT NULL AND gs.deadline>clock_timestamp()
 AND EXISTS(SELECT 1 FROM public.audit_log a WHERE a.game_id=gs.game_id
 AND a.action='manage_game_stage' AND a.payload->>'stage_no'=gs.stage_no::text
 AND a.payload->>'operation' IN ('open','extend') AND a.created_at>gs.score_closed_at)
 LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('stage-control:'||s.game_id,0));
  UPDATE public.game_stages gs SET score_closed_at=NULL
   WHERE gs.game_id=s.game_id AND gs.stage_no=s.stage_no AND gs.status='open'
   AND gs.deadline>clock_timestamp() AND gs.score_closed_at IS NOT NULL;
  IF FOUND THEN
   FOR m IN SELECT user_id FROM public.game_members WHERE game_id=s.game_id AND kind='student' AND roster_archived_at IS NULL LOOP
    PERFORM private.compute_vsn_assessment(s.game_id,m.user_id,s.stage_no,'manual');
   END LOOP;
  END IF;
 END LOOP;
END $repair$;
