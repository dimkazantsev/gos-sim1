-- Prospective role/assignment history. No grade or game state mutation.
-- A baseline is observed now, never backdated to a historical stage.
create table private.vsn2_authority_epoch (
 singleton boolean primary key default true check(singleton),
 captured_at timestamptz not null default transaction_timestamp()
);
alter table private.vsn2_authority_epoch enable row level security;
revoke all on private.vsn2_authority_epoch from public,anon,authenticated;
insert into private.vsn2_authority_epoch default values;

create table private.vsn2_authority_events (
 id bigint generated always as identity primary key,
 game_id uuid not null references public.games(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 source text not null check(source in ('member','office','institution','municipal','access')),
 entity_key text not null,
 observed_at timestamptz not null,
 state jsonb, -- null = source removed; otherwise only authority metadata
 check (state is null or jsonb_typeof(state)='object')
);
alter table private.vsn2_authority_events enable row level security;
revoke all on private.vsn2_authority_events from public,anon,authenticated;
create index vsn2_authority_events_lookup on private.vsn2_authority_events(game_id,user_id,observed_at,id);

create function private.vsn2_authority_projection(p_source text,p_row jsonb)
returns jsonb language sql immutable set search_path=pg_catalog,pg_temp
as $project$
 select case p_source
 when 'member' then jsonb_build_object('kind',p_row->'kind','role',p_row->'role_title','team',p_row->'team','archived_at',p_row->'roster_archived_at','party_joined_at',p_row->'party_joined_at')
 when 'office' then jsonb_build_object('role',p_row->'role_title','status',p_row->'status')
 when 'institution' then jsonb_build_object('unit',p_row->'unit_id','unit_kind',p_row->'unit_kind','role',p_row->'assignment_role','party',p_row->'party_id','mandates',p_row->'mandates_allocated')
 when 'municipal' then jsonb_build_object('project',p_row->'project_id')
 when 'access' then jsonb_build_object('action',p_row->'action','blocked_at',p_row->'blocked_at') end
$project$;
revoke all on function private.vsn2_authority_projection(text,jsonb) from public,anon,authenticated;

create function private.vsn2_authority_entity(p_source text,p_row jsonb)
returns text language sql immutable set search_path=pg_catalog,pg_temp
as $entity$
 select case p_source when 'office' then p_row->>'id' when 'institution' then p_row->>'id' when 'municipal' then p_row->>'project_id' else p_source end
$entity$;
revoke all on function private.vsn2_authority_entity(text,jsonb) from public,anon,authenticated;

create function private.vsn2_record_authority_change()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private,pg_temp
as $capture$
declare src text:=tg_argv[0]; prev jsonb; curr jsonb; before_state jsonb; after_state jsonb;
 old_key text; new_key text; old_game uuid; new_game uuid; old_user uuid; new_user uuid; t timestamptz:=clock_timestamp();
begin
 if tg_op<>'INSERT' then
   prev:=to_jsonb(old);old_game:=(prev->>'game_id')::uuid;old_user:=(prev->>'user_id')::uuid;
   old_key:=private.vsn2_authority_entity(src,prev);before_state:=private.vsn2_authority_projection(src,prev);
 end if;
 if tg_op<>'DELETE' then
   curr:=to_jsonb(new);new_game:=(curr->>'game_id')::uuid;new_user:=(curr->>'user_id')::uuid;
   new_key:=private.vsn2_authority_entity(src,curr);after_state:=private.vsn2_authority_projection(src,curr);
 end if;
 if tg_op='UPDATE' and (old_game,old_user,old_key,before_state) is not distinct from (new_game,new_user,new_key,after_state) then return new; end if;
 if tg_op='DELETE' or (tg_op='UPDATE' and (old_game,old_user,old_key) is distinct from (new_game,new_user,new_key)) then
   -- Parent deletion already cascades existing history. Do not recreate it.
   if exists(select 1 from public.games where id=old_game) and exists(select 1 from auth.users where id=old_user) then
     insert into private.vsn2_authority_events(game_id,user_id,source,entity_key,observed_at,state) values(old_game,old_user,src,old_key,t,null);
   end if;
 end if;
 if tg_op<>'DELETE' and exists(select 1 from public.games where id=new_game) and exists(select 1 from auth.users where id=new_user) then
   insert into private.vsn2_authority_events(game_id,user_id,source,entity_key,observed_at,state) values(new_game,new_user,src,new_key,t,after_state);
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end
$capture$;
revoke all on function private.vsn2_record_authority_change() from public,anon,authenticated;

-- Trigger definitions take locks before baseline read; the baseline and all triggers
-- become visible together. No capture on scores, chat, document edits or ballots.
create trigger vsn2_authority_member after insert or delete or update of game_id,user_id,kind,role_title,team,roster_archived_at,party_joined_at on public.game_members for each row execute function private.vsn2_record_authority_change('member');
create trigger vsn2_authority_office after insert or delete or update of game_id,user_id,role_title,status on public.game_office_assignments for each row execute function private.vsn2_record_authority_change('office');
create trigger vsn2_authority_institution after insert or delete or update of game_id,user_id,unit_id,unit_kind,assignment_role,party_id,mandates_allocated on public.institution_assignments for each row execute function private.vsn2_record_authority_change('institution');
create trigger vsn2_authority_municipal after insert or delete or update of game_id,user_id,project_id on public.municipal_project_members for each row execute function private.vsn2_record_authority_change('municipal');
create trigger vsn2_authority_access after insert or delete or update of game_id,user_id,action,blocked_at on public.game_member_access_blocks for each row execute function private.vsn2_record_authority_change('access');

insert into private.vsn2_authority_events(game_id,user_id,source,entity_key,observed_at,state)
select q.game_id,q.user_id,q.src,private.vsn2_authority_entity(q.src,q.j),e.captured_at,private.vsn2_authority_projection(q.src,q.j)
from (
 select game_id,user_id,'member' src,to_jsonb(m) j from public.game_members m
 union all select game_id,user_id,'office',to_jsonb(o) from public.game_office_assignments o where status='active'
 union all select game_id,user_id,'institution',to_jsonb(i) from public.institution_assignments i
 union all select game_id,user_id,'municipal',to_jsonb(m) from public.municipal_project_members m
 union all select game_id,user_id,'access',to_jsonb(b) from public.game_member_access_blocks b
) q join auth.users u on u.id=q.user_id join public.games g on g.id=q.game_id
cross join private.vsn2_authority_epoch e;

create function private.vsn2_authority_history_preview(p_game uuid,p_user uuid,p_start timestamptz,p_end timestamptz)
returns jsonb language sql stable set search_path=pg_catalog,private,pg_temp
as $history$
 with epoch as (select captured_at from private.vsn2_authority_epoch),
 records as materialized (
   select id,source,entity_key,observed_at,state from private.vsn2_authority_events
   where game_id=p_game and user_id=p_user and observed_at<=p_end
 ), initial as (
   select distinct on (source,entity_key) * from records where observed_at<p_start
   order by source,entity_key,observed_at desc,id desc
 ), selected as (
   select * from initial where state is not null
   union all select * from records where observed_at>=p_start
 ), capped as (
   select * from selected order by observed_at,id limit 201
 ), numbered as (
   select *,row_number() over(order by observed_at,id) n from capped
 )
 select jsonb_build_object('captured_at',epoch.captured_at,
   'coverage',case when p_start is null or p_end is null or p_end<epoch.captured_at then 'none' when p_start<epoch.captured_at then 'partial' else 'tracked' end,
   'truncated',(select count(*)>200 from capped),
   'items',coalesce((select jsonb_agg(jsonb_build_object('source',source,'key',entity_key,'at',observed_at,'state',state) order by observed_at,id) from numbered where n<=200),'[]'::jsonb))
 from epoch
$history$;
revoke all on function private.vsn2_authority_history_preview(uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.get_vsn2_review(p_assessment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private', 'pg_temp'
AS $function$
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
  return result || jsonb_build_object('authority_history',(select private.vsn2_authority_history_preview(a.game_id,a.user_id,w.start_at,w.end_at) from private.vsn_stage_window(a.game_id,a.stage_no) w),'personal_evidence',(select private.vsn2_personal_evidence(a.game_id,a.user_id,a.stage_no,w.start_at,w.end_at) from private.vsn_stage_window(a.game_id,a.stage_no) w),'review',jsonb_build_object(
    'duty_items',coalesce(r.duty_items,'[]'::jsonb),
    'duties_complete',coalesce(r.duties_complete,false),'applicability',coalesce(r.applicability,'{}'::jsonb),
    'rubric',coalesce(r.rubric,'{}'::jsonb),'strategy',r.strategy,'strategy_reason',r.strategy_reason,
    'debrief',r.debrief,'debrief_reason',r.debrief_reason,
    'debrief_id',r.debrief_id,'debrief_revision',r.debrief_revision,'reviewed_at',r.reviewed_at
  ),'debrief_source',(select jsonb_build_object('id',d.id,'revision',coalesce(d.updated_at,d.created_at))
    from public.stage_debriefs d join public.game_stages s using(game_id,stage_no)
    where d.game_id=a.game_id and d.user_id=a.user_id and d.stage_no=a.stage_no
      and coalesce(d.updated_at,d.created_at)>=s.completed_at
      and coalesce(d.updated_at,d.created_at)<s.completed_at+interval '1 hour' order by coalesce(d.updated_at,d.created_at) desc,d.id limit 1));
end;
$function$;
