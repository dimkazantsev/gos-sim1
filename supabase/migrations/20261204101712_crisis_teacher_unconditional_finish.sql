-- Allow a teacher to close any active crisis without falsifying its indicators.
CREATE OR REPLACE FUNCTION public.manage_crisis(p_crisis_id uuid, p_action_id uuid, p_expected_revision integer, p_kind text, p_threat integer, p_containment integer, p_reason text, p_confirmed_conditions boolean[] DEFAULT '{}'::boolean[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
 c public.game_crises%rowtype;
 v_threat integer;
 v_containment integer;
 v_reason text:=btrim(coalesce(p_reason,''));
 v_revision integer;
begin
 -- Serialize concurrent teacher actions. The same action UUID can be retried safely.
 select * into c from public.game_crises where id=p_crisis_id for update;
 if c.id is null then raise exception 'Кризис не найден'; end if;
 if (select auth.uid()) is null or not private.is_game_teacher(c.game_id) then
  raise exception 'Недостаточно прав для управления кризисом';
 end if;
 v_threat:=coalesce(c.threat_level,case c.intensity when 'low' then 25 when 'medium' then 50 when 'high' then 75 else 100 end);
 v_containment:=c.containment_level;
 if exists(select 1 from public.crisis_management_history where crisis_id=c.id and action_id=p_action_id) then
  return jsonb_build_object('revision',c.management_revision,'threat',v_threat,
   'containment',v_containment,'status',c.status,'already_applied',true);
 end if;
 if c.status<>'active' then raise exception 'Кризис уже завершён'; end if;
 if p_action_id is null or p_expected_revision is distinct from c.management_revision then
  raise exception 'Кризис изменён в другой вкладке. Обновите данные перед повтором';
 end if;
 if p_threat is null or p_containment is null or p_threat not between 0 and 100 or p_containment not between 0 and 100 then
  raise exception 'Показатели должны находиться в пределах 0–100';
 end if;
 if p_kind not in ('escalate','stabilize','finish') or p_kind is null then
  raise exception 'Неизвестное действие с кризисом';
 end if;
 if p_kind='finish' then
  if v_reason='' then v_reason:='Преподаватель завершил кризисный сценарий.';
  elsif char_length(v_reason)<10 then v_reason:='Решение преподавателя: '||v_reason;
  end if;
 end if;
 if char_length(v_reason)<10 or char_length(v_reason)>1200 then
  raise exception 'Укажите конкретное основание действия (10–1200 символов)';
 end if;
 if p_kind='escalate' then
  if p_threat<v_threat or p_containment>v_containment or
   (p_threat=v_threat and p_containment=v_containment) then
   raise exception 'Обострение должно усилить угрозу или уменьшить локализацию';
  end if;
 elsif p_kind='stabilize' then
  if p_threat>v_threat or p_containment<v_containment or
   (p_threat=v_threat and p_containment=v_containment) then
   raise exception 'Стабилизация должна уменьшить угрозу или увеличить локализацию';
  end if;
 else
  if p_threat is distinct from v_threat or p_containment is distinct from v_containment then
   raise exception 'Сначала сохраните изменение показателей';
  end if;
  -- Teacher closure is administrative, not evidence that the crisis was contained.
  -- Keep saved indicators unchanged; no confirmation of unfulfilled conditions.
 end if;
 v_revision:=c.management_revision+1;
 update public.game_crises set threat_level=p_threat,containment_level=p_containment,
  management_revision=v_revision,
  status=case when p_kind='finish' then 'resolved' else c.status end,
  resolved_at=case when p_kind='finish' then now() else c.resolved_at end,
  resolution_note=case when p_kind='finish' then v_reason else c.resolution_note end
 where id=c.id;
 insert into public.crisis_management_history(
  crisis_id,game_id,action_id,actor_id,kind,old_threat,new_threat,old_containment,new_containment,reason
 ) values(c.id,c.game_id,p_action_id,(select auth.uid()),p_kind,
  v_threat,p_threat,v_containment,p_containment,v_reason);
 if p_kind='finish' then
  -- Preserve the existing public closure message, without duplicate metric effects.
  insert into public.game_events(game_id,round_no,category,severity,title,body,created_by)
  values(c.game_id,c.stage_no,'Кризис','notice','Кризис завершён · '||c.crisis_type,v_reason,(select auth.uid()));
 end if;
 return jsonb_build_object('revision',v_revision,'threat',p_threat,
   'containment',p_containment,'status',case when p_kind='finish' then 'resolved' else 'active' end,'already_applied',false);
end;
$function$;
REVOKE ALL ON FUNCTION public.manage_crisis(uuid,uuid,integer,text,integer,integer,text,boolean[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.manage_crisis(uuid,uuid,integer,text,integer,integer,text,boolean[]) TO authenticated;
