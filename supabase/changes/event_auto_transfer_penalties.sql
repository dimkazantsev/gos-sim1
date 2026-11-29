-- Apply only to new automatic outcomes, in the same transaction as finalization.
DO $migration$
DECLARE f text; old_f text;
BEGIN
 f:=pg_get_functiondef('private.finalize_game_case_internal(uuid,boolean,jsonb)'::regprocedure);
 old_f:=f;
 f:=replace(f,'v_effects jsonb;', 'v_effects jsonb;
 v_choice_trust numeric; v_law public.state_metrics%rowtype; v_party public.game_parties%rowtype;
 v_law_after numeric; v_party_after numeric; v_law_delta numeric:=0; v_party_delta numeric:=0;');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected declarations';END IF;
 old_f:=f;
 f:=replace(f,' kind:=case when winner=', ' v_choice_trust:=requested;
 if p_auto is not null then requested:=requested-0.5;end if;
 kind:=case when winner=');
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected trust calculation';END IF;
 old_f:=f;
 f:=replace(f,' if v_collective then v_effects:=private.event_v2_apply_collective_metrics(c.id,winner);end if;', $patch$
 if v_collective then v_effects:=private.event_v2_apply_collective_metrics(c.id,winner);end if;
 if p_auto is not null then
  select * into v_law from public.state_metrics where game_id=c.game_id and metric_key='lawfulness' for update;
  if v_law.id is null then raise exception 'Показатель правовой устойчивости не настроен';end if;
  v_law_after:=greatest(coalesce(v_law.min_value,0),least(coalesce(v_law.max_value,100),v_law.value-1));
  v_law_delta:=v_law_after-v_law.value;
  if v_law_delta<>0 then
   update public.state_metrics set previous_value=v_law.value,value=v_law_after,updated_at=now() where id=v_law.id;
   insert into public.state_metric_history(game_id,metric_id,metric_key,value,previous_value,delta,source_type,source_id,actor_id,note)
   values(c.game_id,v_law.id,'lawfulness',v_law_after,v_law.value,v_law_delta,'event_auto_transfer',c.id::text,null,'Две ошибочные передачи: '||c.title);
  end if;
  select gp.* into v_party from public.game_members gm join public.game_parties gp on gp.game_id=gm.game_id and gp.name=gm.team
   where gm.game_id=c.game_id and gm.user_id=(p_auto->>'sender_id')::uuid and gm.kind='student' for update of gp;
  if v_party.id is not null then
   v_party_after:=greatest(0,least(100,v_party.support-0.5));
   v_party_delta:=v_party_after-v_party.support;
   if v_party_delta<>0 then
    update public.game_parties set support=v_party_after where id=v_party.id;
    insert into public.party_support_history(game_id,party_id,value,previous_value,delta,source_type,source_id)
    values(c.game_id,v_party.id,v_party_after,v_party.support,v_party_delta,'event_auto_transfer',c.id::text);
   end if;
  end if;
  p_auto:=p_auto||jsonb_build_object('penalties',jsonb_build_object(
   'choice_trust',v_choice_trust,'trust_penalty',-0.5,'trust_net_requested',requested,'trust_net_actual',actual,
   'lawfulness_requested',-1,'lawfulness_actual',v_law_delta,
   'party_id',v_party.id,'party_name',v_party.name,
   'party_support_requested',case when v_party.id is not null then -0.5 else null end,
   'party_support_actual',case when v_party.id is not null then v_party_delta else null end));
 end if;
$patch$);
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected effect application';END IF;
 old_f:=f;
 f:=replace(f,' select owner_id into author from public.games where id=c.game_id;', $patch$
 if p_auto is not null then
  body:=body||E'\n\nПоследствия двух ошибочных передач: доверие — расчётный эффект варианта '||v_choice_trust||' п.п., штраф −0,5 п.п.; правовая устойчивость '||v_law_delta||' п.п.'||
   case when v_party.id is not null then ' Поддержка партии «'||v_party.name||'»: '||v_party_delta||' п.п.' else ' У участника нет партии; партийный штраф не применяется.' end;
 end if;
 select owner_id into author from public.games where id=c.game_id;
$patch$);
 IF f=old_f THEN RAISE EXCEPTION 'Unexpected news generation';END IF;
 EXECUTE f;
END $migration$;
