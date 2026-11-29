-- Prospective activation only. Existing stage versions and grades remain untouched.
set local lock_timeout = '3s';
lock table public.game_stages in share row exclusive mode;
do $activate$
begin
 if not exists(select 1 from private.vsn2_rollout where singleton) then
   raise exception 'VSN2 rollout row missing';
 end if;
 if exists(select 1 from public.game_stages s
   where (s.opened_at is not null or s.completed_at is not null or exists(
     select 1 from public.stage_assessments a where a.game_id=s.game_id and a.stage_no=s.stage_no))
   and not exists(select 1 from private.vsn2_stage_versions v where v.game_id=s.game_id and v.stage_no=s.stage_no)) then
   raise exception 'VSN2 activation blocked: unpinned historical stage';
 end if;
 update private.vsn2_rollout set activated_at=clock_timestamp()
 where singleton and activated_at is null;
end
$activate$;
