-- Full historical coverage is necessary to infer a missed universal obligation.
-- A later student registration or access restriction cannot be projected backwards.
create function private.vsn2_student_eligible_throughout(p_game uuid,p_user uuid,p_start timestamptz,p_end timestamptz)
returns boolean language sql stable set search_path=pg_catalog,private,pg_temp
as $eligible$
 select coalesce(p_end>=p_start and p_start>=(select captured_at from private.vsn2_authority_epoch)
   and (select state->>'kind'='student' and state->>'archived_at' is null
     from private.vsn2_authority_events where game_id=p_game and user_id=p_user and source='member'
     and observed_at<=p_start order by observed_at desc,id desc limit 1)
   and not exists(select 1 from private.vsn2_authority_events where game_id=p_game and user_id=p_user and source='member'
     and observed_at>p_start and observed_at<=p_end
     and (state is null or state->>'kind' is distinct from 'student' or state->>'archived_at' is not null))
   and (select state from private.vsn2_authority_events where game_id=p_game and user_id=p_user and source='access'
     and observed_at<=p_start order by observed_at desc,id desc limit 1) is null
   and not exists(select 1 from private.vsn2_authority_events where game_id=p_game and user_id=p_user and source='access'
     and observed_at>p_start and observed_at<=p_end and state is not null),false)
$eligible$;
revoke all on function private.vsn2_student_eligible_throughout(uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;

create function private.vsn2_tracked_duty_statuses(p_game uuid,p_user uuid,p_stage integer,p_start timestamptz,p_end timestamptz)
returns jsonb language sql stable set search_path=pg_catalog,public,private,pg_temp
as $duties$
 with original as materialized (
   select value->>'key' key,value->>'label' label,'fulfilled'::text status
   from jsonb_array_elements(private.vsn2_verified_special_duties(p_game,p_user,p_stage,p_start,p_end))
 ), confirmed as (
   select 'party_chair_ballots:'||b.party_id::text key,'Личный бюллетень выборов председателя партии'::text label,'fulfilled'::text status
   from public.party_chair_ballots b
   where p_stage=1 and b.game_id=p_game and b.voter_id=p_user and b.voted_at between p_start and p_end
     and exists(select 1 from public.game_stages s where s.game_id=p_game and s.stage_no=p_stage and s.status='completed')
   union all
   select 'government_sessions:'||s.id::text,'Утверждение повестки Правительства','fulfilled'
   from public.government_sessions s where p_stage=11 and s.game_id=p_game and s.stage_no=p_stage
     and s.agenda_approved_by=p_user and s.agenda_approved_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,s.agenda_approved_at,s.agenda_approved_at)
   union all
   select 'state_programs:'||d.id::text,'Подписание принятой государственной программы','fulfilled'
   from public.state_programs d join public.game_votes v on v.id=d.government_vote_id and v.game_id=d.game_id
   where p_stage=11 and d.game_id=p_game and d.signed_by=p_user and d.signed_at between p_start and p_end
     and v.stage_no=p_stage and v.status='closed' and v.procedure_key='state_program' and v.result_code='passed' and v.result_quorum_met
     and v.closed_at<=d.signed_at
     and private.vsn2_student_eligible_throughout(p_game,p_user,d.signed_at,d.signed_at)
 ), missed as (
   select 'presidential_student_system_votes:'||p_user::text key,'Личное голосование по системе выборов Президента'::text label,'unfulfilled'::text status
   from public.presidential_student_system_result r join public.presidential_election_schedule s using(game_id)
   where p_stage=6 and r.game_id=p_game and r.finalized_at between p_start and p_end
     and r.finalized_at>greatest(p_start,s.updated_at)
     and private.vsn2_student_eligible_throughout(p_game,p_user,greatest(p_start,s.updated_at),r.finalized_at)
     and not exists(select 1 from public.presidential_student_system_votes b where b.game_id=p_game and b.user_id=p_user)
   union all
   select 'presidential_poll_decision_votes:'||p_user::text,'Личное голосование о проведении опроса','unfulfilled'
   from public.presidential_poll_decision r where p_stage=6 and r.game_id=p_game and r.status='closed'
     and r.opened_at>=p_start and r.closed_at<=p_end and r.closed_at>r.opened_at
     and private.vsn2_student_eligible_throughout(p_game,p_user,r.opened_at,r.closed_at)
     and not exists(select 1 from public.presidential_poll_decision_votes b where b.game_id=p_game and b.user_id=p_user)
   union all
   select 'game_final_surveys:'||p_user::text,'Итоговая анкета и предложение','unfulfilled'
   where p_stage=16 and p_end>p_start
     and exists(select 1 from public.game_stages s where s.game_id=p_game and s.stage_no=16 and s.status='completed' and s.completed_at=p_end)
     and private.vsn2_student_eligible_throughout(p_game,p_user,p_start,p_end)
     and not exists(select 1 from public.game_final_surveys b where b.game_id=p_game and b.user_id=p_user)
 ), dedup as (
   select distinct on(key) key,label,status
   from (select * from original union all select * from confirmed union all select * from missed) q
   order by key,status
 )
 select coalesce(jsonb_agg(jsonb_build_object('key',key,'label',label,'status',status) order by key),'[]'::jsonb) from dedup
$duties$;
revoke all on function private.vsn2_tracked_duty_statuses(uuid,uuid,integer,timestamptz,timestamptz) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION private.vsn2_record_authority_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private', 'pg_temp'
AS $function$
declare src text:=tg_argv[0]; prev jsonb; curr jsonb; before_state jsonb; after_state jsonb;
 old_key text; new_key text; old_game uuid; new_game uuid; old_user uuid; new_user uuid; t timestamptz:=clock_timestamp();
begin
 if tg_op<>'INSERT' then
   prev:=to_jsonb(old);old_game:=(prev->>'game_id')::uuid;old_user:=(prev->>'user_id')::uuid;
   old_key:=private.vsn2_authority_entity(src,prev);before_state:=private.vsn2_authority_projection(src,prev);
 end if;
 if tg_op<>'DELETE' then
   curr:=to_jsonb(new);
   -- Earlier role triggers may normalize the member row recursively.
   -- Store the final visible row, not an outer trigger's stale NEW value.
   if src='member' then
     select to_jsonb(m) into curr from public.game_members m where m.game_id=new.game_id and m.user_id=new.user_id;
     if curr is null then return new; end if;
   end if;
   new_game:=(curr->>'game_id')::uuid;new_user:=(curr->>'user_id')::uuid;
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
   if (select state from private.vsn2_authority_events where game_id=new_game and user_id=new_user and source=src and entity_key=new_key order by observed_at desc,id desc limit 1) is distinct from after_state then
     insert into private.vsn2_authority_events(game_id,user_id,source,entity_key,observed_at,state) values(new_game,new_user,src,new_key,t,after_state);
   end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end
$function$;
CREATE OR REPLACE FUNCTION private.vsn2_review_preview(p_assessment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'private', 'pg_temp'
AS $function$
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
    v.due,v.done,sp.items special_items,sp.cnt special_count,sp.done special_done,q.total,q.correct,q.answered,d.known_due,d.known_done,d.unknown_count,
    (exists(select 1 from public.stage_debriefs z where z.id=r.debrief_id
      and z.game_id=a.game_id and z.user_id=a.user_id and z.stage_no=a.stage_no
      and coalesce(z.updated_at,z.created_at)=r.debrief_revision
      and r.debrief_revision>=a.completed_at and r.debrief_revision<a.completed_at+interval '1 hour') or (r.debrief=0 and r.debrief_id is null and r.debrief_revision is null and a.status='completed' and private.vsn2_missing_timely_debrief(a.game_id,a.user_id,a.stage_no,a.completed_at))) as current_debrief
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
  cross join lateral (select private.vsn2_tracked_duty_statuses(a.game_id,a.user_id,a.stage_no,a.start_at,a.end_at) items) sp0
  cross join lateral (select sp0.items,jsonb_array_length(sp0.items) cnt,(select count(*) from jsonb_array_elements(sp0.items) x where x->>'status'='fulfilled') done) sp
  cross join lateral (
    select count(*) filter(where x->>'status' in ('fulfilled','unfulfilled')) known_due,
      count(*) filter(where x->>'status'='fulfilled') known_done,
      count(*) filter(where x->>'status'='unknown') unknown_count
    from jsonb_array_elements(coalesce(r.duty_items,'[]'::jsonb)) x
    where not exists(select 1 from jsonb_array_elements(sp.items) k where k->>'key'=lower(trim(x->>'key')))
  ) d
), components as (
  select *,
    (cases->>'credits')::numeric/nullif((cases->>'total')::numeric,0) case_ratio,
    case when duties_complete and unknown_count=0 then
      (done+known_done+special_done)::numeric/nullif(due+known_due+special_count,0) end duty_ratio,
    correct::numeric/nullif(total,0) correct_ratio,
    answered::numeric/nullif(total,0) coverage_ratio,
    case when current_debrief then debrief end debrief_score
  from raw
)
select jsonb_build_object('version',2,'mode','shadow','cases',cases,
  'duties',jsonb_build_object('votes_due',due,'votes_done',done,'other_due',known_due,
    'other_done',known_done,'verified_special',special_items,'unknown',unknown_count,'review_complete',coalesce(duties_complete,false)),
  'quiz',jsonb_build_object('total',total,'correct',correct,'answered',answered),
  'ratios',jsonb_build_object('cases',case_ratio,'duties',duty_ratio,
    'quiz_correct',correct_ratio,'quiz_coverage',coverage_ratio),
  'strategy',strategy,'debrief',debrief_score,
  'missing_timely_debrief',status='completed' and private.vsn2_missing_timely_debrief(game_id,user_id,stage_no,completed_at),
  'can_approve',coalesce(status='completed' and now()>=completed_at+interval '1 hour',false),
  'applicability_options',jsonb_build_object(
    'cases',case_ratio is null,
    'duties',coalesce(duties_complete and unknown_count=0 and due+known_due+special_count=0,false),
    'quiz',total=0),
  'proposed_total',private.vsn2_proposed_normalized_total(case_ratio,duty_ratio,correct_ratio,coverage_ratio,
    strategy,debrief_score,
    coalesce(applicability->>'cases'='true' and case_ratio is null,false),
    coalesce(applicability->>'duties'='true' and duties_complete and unknown_count=0 and due+known_due+special_count=0,false),
    coalesce(applicability->>'quiz'='true' and total=0,false)),
  'total',private.vsn2_total(case_ratio,duty_ratio,correct_ratio,coverage_ratio,strategy,debrief_score))
from components
$function$;
