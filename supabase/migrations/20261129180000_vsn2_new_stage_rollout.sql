-- Stage the server contract without changing the scoring policy.
-- Activate prospectively only after application and database verification.
create table private.vsn2_rollout (singleton boolean primary key default true check (singleton), activated_at timestamptz);
revoke all on private.vsn2_rollout from public,anon,authenticated;
alter table private.vsn2_rollout enable row level security;
insert into private.vsn2_rollout(singleton,activated_at) values(true,null);

-- A stage's formula is immutable across reopen/close operations. Do not infer
-- a version from mutable opened_at after the stage has first been observed.
create table private.vsn2_stage_versions (
 game_id uuid not null references public.games(id) on delete cascade,
 stage_no integer not null check(stage_no between 1 and 16),
 formula_version smallint not null check(formula_version in (1,2)),
 pinned_at timestamptz not null default clock_timestamp(),
 primary key(game_id,stage_no)
);
alter table private.vsn2_stage_versions enable row level security;
revoke all on private.vsn2_stage_versions from public,anon,authenticated;

-- Pin existing stages before creating the trigger; the migration transaction
-- prevents a concurrent stage transition from slipping through the baseline.
lock table public.game_stages in share row exclusive mode;
insert into private.vsn2_stage_versions(game_id,stage_no,formula_version)
select s.game_id,s.stage_no,1 from public.game_stages s
where s.opened_at is not null or s.completed_at is not null
 or exists(select 1 from public.stage_assessments a where a.game_id=s.game_id and a.stage_no=s.stage_no)
on conflict do nothing;

create function private.vsn2_pin_stage_version()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private,pg_temp
as $pin$
begin
 if new.stage_no between 1 and 16 and new.opened_at is not null and new.status in ('open','completed') then
   insert into private.vsn2_stage_versions(game_id,stage_no,formula_version)
   select new.game_id,new.stage_no,case when r.activated_at is not null and new.opened_at>=r.activated_at then 2 else 1 end
   from private.vsn2_rollout r
   on conflict(game_id,stage_no) do nothing;
 end if;
 return new;
end
$pin$;
revoke all on function private.vsn2_pin_stage_version() from public,anon,authenticated;
create trigger vsn2_pin_stage_version after insert or update of status,opened_at on public.game_stages
for each row execute function private.vsn2_pin_stage_version();

create function private.vsn2_stage_is_active(p_game uuid,p_stage integer)
returns boolean language sql stable set search_path=pg_catalog,public,private,pg_temp
as $active$
 select exists(select 1 from public.game_stages s join private.vsn2_stage_versions v using(game_id,stage_no)
 where s.game_id=p_game and s.stage_no=p_stage and v.formula_version=2
 and s.status in ('open','completed'))
$active$;
revoke all on function private.vsn2_stage_is_active(uuid,integer) from public,anon,authenticated;

-- This authorizes post-cutoff review, not late gameplay or a late debrief.
create function private.vsn2_review_after_cutoff(p_game uuid,p_stage integer,p_status text)
returns boolean language sql stable set search_path=pg_catalog,private,pg_temp
as $cutoff$
 select p_status='completed' and private.vsn2_stage_is_active(p_game,p_stage)
$cutoff$;
revoke all on function private.vsn2_review_after_cutoff(uuid,integer,text) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION private.compute_vsn_assessment(p_game uuid, p_user uuid, p_stage integer, p_run_type text DEFAULT 'hourly'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_start timestamptz; v_end timestamptz;
  v_unique tstzmultirange;
  v_overlap record;
  v_existing public.stage_assessments%rowtype; v_id uuid;
  chat_count int:=0; post_count int:=0; ballot_count int:=0;
  formal_doc_count int:=0; formal_action_count int:=0; formal_ballot_count int:=0;
  player_action_count int:=0; party_action_count int:=0; party_response_count int:=0;
  party_document_count int:=0; game_document_count int:=0;
  decision_count int:=0; activity_count int:=0; debrief_count int:=0;
  legal_hits int:=0; strategy_hits int:=0; analysis_chat_hits int:=0;
  debrief_categories int:=0; debrief_text text:='';
  participation int:=0; law_signal numeric:=0; strategy_signal numeric:=0;
  c1 boolean:=false; c2 boolean:=false; c3 boolean:=false;
  adjusted_score numeric;
  score numeric:=0; rationale text; summary jsonb;
  blitz_start integer; blitz_active boolean:=false; blitz_details jsonb:='{}'::jsonb; legal_component numeric:=0;
 event_law int:=0;event_invalid int:=0;event_strategy int:=0;collective_count int:=0;
begin
  if p_stage<1 or p_stage>16 then raise exception 'Only stages 1-16 are assessed'; end if;

  select * into v_existing from public.stage_assessments
  where game_id=p_game and stage_no=p_stage and user_id=p_user for update;
  if v_existing.id is not null and (v_existing.status='final' or v_existing.evidence_summary->>'formula_version'='2') then return v_existing.id; end if;

  -- No legacy text-keyword scan for newly activated stages.
  if private.vsn2_stage_is_active(p_game,p_stage) then
    if v_existing.id is not null then
      update public.stage_assessments set auto_score=0,criterion_law=false,criterion_strategy=false,criterion_debrief=false,
        public_rationale='ВСН 2.0. Ожидает содержательной проверки преподавателем.',
        evidence_summary=jsonb_build_object('formula_version',2,'pending_review',true),updated_at=now()
      where id=v_existing.id;
      return v_existing.id;
    end if;
    insert into public.stage_assessments(game_id,stage_no,user_id,auto_score,status,public_rationale,evidence_summary,last_run_type,last_auto_at)
    values(p_game,p_stage,p_user,0,'draft','ВСН 2.0. Ожидает содержательной проверки преподавателем.',
      '{"formula_version":2,"pending_review":true}'::jsonb,p_run_type,now())
    on conflict(game_id,stage_no,user_id) do nothing returning id into v_id;
    if v_id is null then select id into v_id from public.stage_assessments where game_id=p_game and stage_no=p_stage and user_id=p_user; end if;
    return v_id;
  end if;

  -- Once the teacher's scoring window has elapsed, hourly/manual recalculations
  -- may not award points for subsequent document completion or other activity.
  if exists(select 1 from public.game_stages s where s.game_id=p_game
     and s.stage_no=p_stage and s.score_closed_at is not null
     and not (p_run_type='debrief' and s.status='completed'
       and s.completed_at is not null and clock_timestamp()<s.completed_at+interval '1 hour')) then
    if v_existing.id is not null then return v_existing.id; end if;
    insert into public.stage_assessments(game_id,stage_no,user_id,auto_score,status,
      evidence_summary,last_run_type,last_auto_at)
    values(p_game,p_stage,p_user,0,'draft','{"scoring_closed":true}'::jsonb,p_run_type,now())
    returning id into v_id;
    return v_id;
  end if;

  select w.start_at,w.end_at into v_start,v_end from private.vsn_stage_window(p_game,p_stage) w;
  if v_start is null then v_start:=now()-interval '30 days'; end if;
  -- Unscoped interactions (general chat, party invitations and general
  -- activity) are usable only when exactly this stage was active.
  -- Stage-owned ballots, documents, acts, cases and debriefs always retain
  -- their own stage number even when stage windows overlap.
  v_end:=greatest(v_start,least(coalesce(v_end,clock_timestamp()),clock_timestamp()));
  v_unique:=tstzmultirange(tstzrange(v_start,v_end,'[)'));
  for v_overlap in
    select x.opened_at as from_at,
           least(coalesce(x.completed_at,clock_timestamp()),
             coalesce(x.score_closed_at,case when x.status='open' then x.deadline end,'infinity'::timestamptz),
             clock_timestamp()) as to_at
    from public.game_stages x
    where x.game_id=p_game and x.stage_no<>p_stage
      and x.status in ('open','completed') and x.opened_at is not null
      and x.opened_at<v_end
  loop
    if v_overlap.to_at>v_overlap.from_at then
      v_unique:=v_unique-tstzmultirange(tstzrange(v_overlap.from_at,v_overlap.to_at,'[)'));
    end if;
  end loop;

  select count(*)::int,
    count(*) filter(where lower(coalesce(text,'')) ~ '(конституц|закон|фз|фкз|стать[яьи]|правов|норм[аы]|полномоч|компетенц|регламент|кворум|процедур|устав)')::int,
    count(*) filter(where lower(coalesce(text,'')) ~ '(предлага|договор|согласу|стратег|интерес|выгод|риск|ресурс|цель|коалиц|поддерж|голосуем|переговор)')::int,
    count(*) filter(where lower(coalesce(text,'')) ~ '(почему|потому|причин|обуслов|из-за)'
      and lower(coalesce(text,'')) ~ '(последств|результат|итог|повлиял|привел|интерес|выгод|потер|правил|институт|полномоч|процедур)')::int
  into chat_count,legal_hits,strategy_hits,analysis_chat_hits
  from public.chat_messages
  where game_id=p_game and author_id=p_user and created_at <@ v_unique
    and (kind<>'text' or length(trim(coalesce(text,'')))>0);

  select count(*)::int,
    legal_hits+count(*) filter(where lower(coalesce(title,'')||' '||coalesce(body,'')) ~ '(конституц|закон|фз|фкз|стать[яьи]|правов|норм[аы]|полномоч|компетенц|регламент|кворум|процедур|устав)')::int,
    strategy_hits+count(*) filter(where lower(coalesce(title,'')||' '||coalesce(body,'')) ~ '(предлага|договор|согласу|стратег|интерес|выгод|риск|ресурс|цель|коалиц|поддерж|переговор)')::int
  into post_count,legal_hits,strategy_hits
  from public.political_posts
  where game_id=p_game and author_id=p_user
    and (created_at <@ v_unique OR
      (context->>'stage_source'='explicit' and context->>'stage_no'=p_stage::text
       and created_at>=v_start and created_at<=v_end))
    and source_key is null and (context->>'automatic') is distinct from 'true';

  select count(*)::int,count(*) filter(where v.formal_document_id is not null)::int
  into ballot_count,formal_ballot_count
  from public.game_ballots b join public.game_votes v on v.id=b.vote_id
  where v.game_id=p_game and v.stage_no=p_stage and b.voter_id=p_user and b.created_at>=v_start and b.created_at<=v_end;

  select count(*)::int,
    legal_hits+count(*) filter(where lower(coalesce(d.title,'')||' '||coalesce(d.body_text,'')) ~ '(конституц|закон|фз|фкз|стать[яьи]|правов|норм[аы]|полномоч|компетенц|регламент|кворум|процедур|устав)')::int
  into formal_doc_count,legal_hits
  from public.formal_documents d
  where d.game_id=p_game and d.stage_no=p_stage and d.author_id=p_user and d.created_at>=v_start and d.created_at<=v_end
    and coalesce(d.metadata->>'registry_independent','false')<>'true';

  select count(*)::int into formal_action_count
  from public.formal_document_history h join public.formal_documents d on d.id=h.document_id
  where h.game_id=p_game and h.actor_id=p_user and d.stage_no=p_stage and h.created_at>=v_start and h.created_at<=v_end;

  select count(*)::int,
    strategy_hits+count(*) filter(where lower(coalesce(title,'')||' '||coalesce(body,'')) ~ '(предлага|договор|согласу|стратег|интерес|выгод|риск|ресурс|цель|коалиц|поддерж|переговор)')::int,
    legal_hits+count(*) filter(where lower(coalesce(title,'')||' '||coalesce(body,'')) ~ '(конституц|закон|фз|фкз|стать[яьи]|правов|норм[аы]|полномоч|компетенц|регламент|кворум|процедур|устав)')::int
  into player_action_count,strategy_hits,legal_hits
  from public.player_actions where game_id=p_game and round_no=p_stage and author_id=p_user
    and submitted_at>=v_start and submitted_at<=v_end;

  select count(*)::int,
    legal_hits+count(*) filter(where lower(coalesce(title,'')||' '||coalesce(body,'')) ~ '(конституц|закон|правов|норм|устав|положен|регламент|полномоч|процедур)')::int,
    strategy_hits+count(*) filter(where lower(coalesce(title,'')||' '||coalesce(body,'')) ~ '(стратег|интерес|цель|ресурс|риск|программ|план|предлага|коалиц|переговор)')::int
  into game_document_count,legal_hits,strategy_hits
  from public.game_documents
  where game_id=p_game and created_by=p_user and created_at <@ v_unique;

  select count(*)::int into party_document_count
  from public.party_documents
  where game_id=p_game and uploaded_by=p_user and created_at <@ v_unique;

  select count(*)::int into party_action_count
  from public.party_invitations
  where game_id=p_game and invited_by=p_user and created_at <@ v_unique;

  select count(*)::int into party_response_count
  from public.party_invitations
  where game_id=p_game and invited_user_id=p_user and responded_at is not null
    and responded_at <@ v_unique;

  select count(*)::int into decision_count
  from public.political_decisions d join public.political_posts p on p.id=d.post_id
  where d.game_id=p_game and p.author_id=p_user
    and (d.created_at <@ v_unique OR
      (p.context->>'stage_source'='explicit' and p.context->>'stage_no'=p_stage::text
       and d.created_at>=v_start and d.created_at<=v_end))
    and p.source_key is null and (p.context->>'automatic') is distinct from 'true';

  select count(*)::int into activity_count
  from public.game_activity ga
  where ga.game_id=p_game and ga.actor_id=p_user
    and (ga.created_at <@ v_unique
      or (ga.payload->>'stage_source'='explicit'
        and ga.payload->>'stage_no'=p_stage::text and ga.created_at>=v_start and ga.created_at<=v_end)
      or (ga.event_type='vote' and ga.created_at>=v_start and ga.created_at<=v_end
        and exists(select 1 from public.game_votes v
          where v.game_id=p_game and v.stage_no=p_stage
            and v.id::text=ga.payload->>'vote_id')))
    and ga.event_type not in ('navigation','presence');

  select count(*)::int,coalesce(max(body),'') into debrief_count,debrief_text
  from public.stage_debriefs where game_id=p_game and stage_no=p_stage and user_id=p_user;
  -- The debrief belongs to the completed stage and can legitimately be
  -- submitted within the one-hour post-completion window.

  if length(trim(debrief_text))>=80 then
    debrief_categories :=
      (case when lower(debrief_text) ~ '(почему|потому|причин|обуслов|из-за)' then 1 else 0 end)+
      (case when lower(debrief_text) ~ '(последств|результат|итог|повлиял|привел|выиграл|проиграл|потер)' then 1 else 0 end)+
      (case when lower(debrief_text) ~ '(интерес|выгод|цель|стратег|ресурс|риск)' then 1 else 0 end)+
      (case when lower(debrief_text) ~ '(правил|институт|полномоч|норм|закон|процедур|кворум)' then 1 else 0 end);
  end if;

  participation:=chat_count+post_count+ballot_count+formal_doc_count+formal_action_count+
    player_action_count+party_action_count+party_response_count+party_document_count+
    game_document_count+decision_count+activity_count+debrief_count;

  law_signal:=formal_doc_count*2+formal_action_count+formal_ballot_count*1.5+
    game_document_count*0.7+party_document_count*0.8+least(legal_hits,8)*0.5;
  strategy_signal:=post_count*0.75+ballot_count*0.5+player_action_count+decision_count*1.5+
    formal_doc_count+game_document_count*0.8+party_document_count*0.7+
    party_action_count*0.75+party_response_count*0.35+least(strategy_hits,8)*0.4;

  select count(*) filter(where authority_ok and lawful),count(*) filter(where not authority_ok or not lawful),count(*) filter(where strategy_point)
  into event_law,event_invalid,event_strategy from public.event_authority_evidence where game_id=p_game and actor_id=p_user and stage_no=p_stage and created_at>=v_start and created_at<=v_end;
  event_law:=event_law+(select count(*)::int from public.event_collaboration_invites i where i.game_id=p_game and i.inviter_id=p_user and i.transfer_stage_no=p_stage and i.status='accepted' and i.responded_at>=v_start and i.responded_at<=v_end);
  collective_count:=private.event_v2_collective_participation(p_game,p_user,p_stage,v_start,v_end);
  participation:=participation+event_law+event_invalid+collective_count;
  strategy_signal:=strategy_signal+least(collective_count,4)*0.5;
  c1:=(law_signal>=2 or event_law>0) and event_invalid=0;
  c2:=strategy_signal>=2 or event_strategy>0;
  c3:=(length(trim(debrief_text))>=80 and debrief_categories>=3) or analysis_chat_hits>=2;

  if participation=0 then score:=0;
  else score:=greatest(1,(case when c1 then 1 else 0 end)+(case when c2 then 1 else 0 end)+(case when c3 then 1 else 0 end)); end if;

  -- Only opt-in stages use the verified legal-knowledge rubric.
  -- Older stages and final teacher scores remain untouched.
  select case when g.settings->>'blitz_vsn_from_stage' ~ '^(1[0-6]|[1-9])$'
         then (g.settings->>'blitz_vsn_from_stage')::integer else null end
    into blitz_start from public.games g where g.id=p_game;
  blitz_active:=blitz_start is not null and p_stage>=blitz_start;
  if blitz_active then
    blitz_details:=private.blitz_vsn_components(p_game,p_user,p_stage);
    legal_component:=greatest(0,least(1,coalesce((blitz_details->>'score')::numeric,0)));
    c1:=legal_component=1;
    score:=round(least(3,legal_component+(case when c2 then 1 else 0 end)+(case when c3 then 1 else 0 end)),2);
  end if;

  rationale:=
    'Критерий 1 · право и правила: '||(case when c1 then 'зачтён' else 'пока не подтверждён' end)||
    '. НПА '||formal_doc_count||', процедурных действий '||formal_action_count||
    ', голосований по НПА '||formal_ballot_count||', партийных документов '||party_document_count||
    ', иных документов '||game_document_count||', правовых упоминаний '||legal_hits||'. '||
    'Критерий 2 · стратегия и интересы: '||(case when c2 then 'зачтён' else 'пока не подтверждён' end)||
    '. Публикаций '||post_count||', голосований '||ballot_count||
    ', действий/решений '||(player_action_count+decision_count)||', партийных инициатив '||party_action_count||
    ', ответов на партийные приглашения '||party_response_count||', коллективных кейсов '||collective_count||'. '||
    'Критерий 3 · итоговый разбор: '||(case when c3 then 'зачтён' else 'пока не подтверждён' end)||
    '. Разбор '||(case when debrief_count>0 then 'представлен' else 'не представлен' end)||
    ', аналитических связок в обсуждении '||analysis_chat_hits||'. '||
    'Автооценка: '||score||'/3'||case score when 3 then ' — высокий уровень.' when 2 then ' — средний уровень.' when 1 then ' — низкий уровень.' else ' — участия на этапе не зафиксировано.' end;

  if blitz_active then
    rationale:=rationale||E'
Блиц и правовые знания: '||legal_component||'/1. Максимум: кейсы 0,30; действия 0,30; правильность блица 0,30; полнота 0,10. Итоговый автоматический расчёт: '||score||'/3.';
  end if;
  summary:=jsonb_build_object(
    'window',jsonb_build_object('from',v_start,'to',v_end),
    'counts',jsonb_build_object(
      'chat',chat_count,'posts',post_count,'ballots',ballot_count,
      'formal_documents',formal_doc_count,'formal_actions',formal_action_count,
      'player_actions',player_action_count,'party_invitations_sent',party_action_count,
      'party_invitation_responses',party_response_count,'party_documents',party_document_count,
      'game_documents',game_document_count,'accepted_decisions',decision_count,
      'meaningful_activity',activity_count,'debriefs',debrief_count,'collective_cases',collective_count
    ),
    'signals',jsonb_build_object(
      'law',law_signal,'strategy',strategy_signal,'legal_keyword_hits',legal_hits,
      'strategy_keyword_hits',strategy_hits,'analysis_chat_hits',analysis_chat_hits,
      'debrief_categories',debrief_categories
    )
  );

  if blitz_active then
    summary:=summary||jsonb_build_object('blitz_vsn',blitz_details,'legal_component',legal_component,'blitz_vsn_from_stage',blitz_start);
  end if;
  if v_existing.id is null then
    insert into public.stage_assessments(
      game_id,stage_no,user_id,auto_score,status,criterion_law,criterion_strategy,criterion_debrief,
      public_rationale,evidence_summary,last_run_type,last_auto_at,revision_count
    ) values(p_game,p_stage,p_user,score,'draft',c1,c2,c3,rationale,summary,p_run_type,now(),1)
    returning id into v_id;
  else
    update public.stage_assessments
    set auto_score=score,criterion_law=c1,criterion_strategy=c2,criterion_debrief=c3,
      public_rationale=rationale,evidence_summary=summary,last_run_type=p_run_type,
      last_auto_at=now(),revision_count=revision_count+1,updated_at=now()
    where id=v_existing.id returning id into v_id;
  end if;

  -- Journal the stored score and evidence after the deadline trigger.
  select auto_score,evidence_summary into adjusted_score,summary from public.stage_assessments where id=v_id;

  insert into public.stage_assessment_runs(
    assessment_id,game_id,stage_no,user_id,run_type,auto_score,
    criterion_law,criterion_strategy,criterion_debrief,rationale,evidence_summary
  ) values(v_id,p_game,p_stage,p_user,p_run_type,adjusted_score,c1,c2,c3,rationale,summary);

  update public.stage_assessments set evidence_summary=evidence_summary||jsonb_build_object('event_authority',jsonb_build_object('valid',event_law,'invalid',event_invalid,'strategy',event_strategy)), public_rationale=public_rationale||E'
События: правомерных решений в пределах полномочий '||event_law||', нарушений '||event_invalid||'. Правовой критерий: '||case when blitz_active then legal_component::text||' балла из 1' else case when c1 then '1 балл' else '0 баллов' end end||'.' where id=v_id;
  return v_id;
end;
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
  where a.id=p_assessment_id and a.status='draft' and (s.score_closed_at is null or private.vsn2_review_after_cutoff(a.game_id,a.stage_no,s.status))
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
    where not exists(select 1 from jsonb_array_elements(sp.items) k where k->>'key'=lower(trim(x->>'key')) or coalesce(k->'aliases','[]'::jsonb) ? lower(trim(x->>'key')))
      and not (a.stage_no=10 and exists(select 1 from public.formal_documents f
        where f.game_id=a.game_id and f.stage_no=10 and f.author_id=a.user_id
          and lower(trim(x->>'key')) in ('formal_documents:'||f.id::text,'formal_document_history:'||f.id::text||':зарегистрировано послание президента')
          and exists(select 1 from jsonb_array_elements(sp.items) k where k->>'key'='presidential_addresses:'||(f.metadata->>'presidential_address_id'))))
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

CREATE OR REPLACE FUNCTION public.save_vsn2_review(p_assessment_id uuid, p_duty_items jsonb, p_duties_complete boolean, p_strategy numeric, p_strategy_reason text, p_debrief numeric, p_debrief_reason text, p_debrief_id uuid, p_debrief_revision timestamp with time zone, p_expected_reviewed_at timestamp with time zone, p_applicability jsonb, p_rubric jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private', 'pg_temp'
AS $function$
declare a public.stage_assessments%rowtype; uid uuid := auth.uid();
  s public.game_stages%rowtype; d public.stage_debriefs%rowtype; previous_review timestamptz; preview jsonb;
begin
  if uid is null then raise exception 'Требуется авторизация' using errcode='42501'; end if;
  select * into a from public.stage_assessments where id=p_assessment_id;
  if not found or not private.is_game_teacher(a.game_id) then
    raise exception 'Недостаточно прав' using errcode='42501';
  end if;
  -- Match stage-then-assessment locking order of submit_stage_debrief.
  select * into s from public.game_stages where game_id=a.game_id and stage_no=a.stage_no for share;
  if not found then raise exception 'Этап недоступен'; end if;
  select * into a from public.stage_assessments where id=p_assessment_id for update;
  if not found or not private.is_game_teacher(a.game_id) or a.status <> 'draft' then
    raise exception 'Оценка недоступна для изменения' using errcode='42501';
  end if;
  select reviewed_at into previous_review from private.vsn2_reviews where assessment_id=a.id;
  if previous_review is distinct from p_expected_reviewed_at then
    raise exception 'Проверка была изменена. Откройте её заново.' using errcode='40001';
  end if;
  select * into s from public.game_stages where game_id=a.game_id and stage_no=a.stage_no;
  if not found or (s.score_closed_at is not null and not private.vsn2_review_after_cutoff(a.game_id,a.stage_no,s.status)) or s.opened_at is null
    or s.status not in ('open','completed') or (s.status='open' and s.deadline is not null and s.deadline<=now()) or not exists (
    select 1 from public.game_members m where m.game_id=a.game_id and m.user_id=a.user_id
    and m.kind='student' and m.roster_archived_at is null
  ) then raise exception 'Окно оценки закрыто или участник недоступен'; end if;
  if p_duty_items is null or jsonb_typeof(p_duty_items)<>'array' or p_duties_complete is null then
    raise exception 'Некорректный перечень обязанностей'; end if;
  if jsonb_array_length(p_duty_items)>200 or pg_column_size(p_duty_items)>65536 then
    raise exception 'Слишком большой перечень обязанностей'; end if;
  if exists (select 1 from jsonb_array_elements(p_duty_items) x
    where jsonb_typeof(x)<>'object' or coalesce(jsonb_typeof(x->'key'),'')<>'string'
    or coalesce(length(trim(x->>'key')),0) not between 1 and 200
    or lower(trim(x->>'key')) like 'vote:%'
    or coalesce(jsonb_typeof(x->'reason'),'')<>'string'
    or coalesce(length(trim(x->>'reason')),0) not between 1 and 500
    or coalesce(x->>'status','') not in ('fulfilled','unfulfilled','not_applicable','unknown'))
    or (select count(*) from jsonb_array_elements(p_duty_items))
       <> (select count(distinct lower(trim(x->>'key'))) from jsonb_array_elements(p_duty_items) x)
    then raise exception 'Обязанности должны иметь уникальное доказательство и статус'; end if;
  if p_applicability is null or jsonb_typeof(p_applicability)<>'object' or pg_column_size(p_applicability)>8192 then
    raise exception 'Некорректная применимость';
  end if;
  if exists(select 1 from jsonb_each(p_applicability) e where e.key not in ('cases','duties','quiz','reason')
    or (e.key in ('cases','duties','quiz') and jsonb_typeof(e.value)<>'boolean')
    or (e.key='reason' and jsonb_typeof(e.value)<>'string'))
    or (coalesce(p_applicability->>'cases'='true',false) or coalesce(p_applicability->>'duties'='true',false)
      or coalesce(p_applicability->>'quiz'='true',false)) and coalesce(length(trim(p_applicability->>'reason')),0) not between 1 and 1000
    then raise exception 'Для неприменимости необходимо обоснование'; end if;
  if p_rubric is null or jsonb_typeof(p_rubric)<>'object' or pg_column_size(p_rubric)>2048 then raise exception 'Некорректная шкала'; end if;
  if exists(select 1 from jsonb_each(p_rubric) e where e.key not in ('strategy','debrief')) then raise exception 'Некорректная шкала'; end if;
  if p_strategy is distinct from private.vsn2_rubric_total(p_rubric->'strategy') or p_debrief is distinct from private.vsn2_rubric_total(p_rubric->'debrief') then raise exception 'Баллы не соответствуют шкале'; end if;
  if p_strategy is not null and (p_strategy not between 0 and 1 or p_strategy<>round(p_strategy,2)
    or coalesce(length(trim(p_strategy_reason)),0) not between 1 and 2000) then
    raise exception 'Стратегия: балл 0–1 и содержательное обоснование'; end if;
  if p_debrief is not null then
    if p_debrief not between 0 and 1 or p_debrief<>round(p_debrief,2)
      or coalesce(length(trim(p_debrief_reason)),0) not between 1 and 2000 then
      raise exception 'Разбор: балл 0–1 и содержательное обоснование'; end if;
    if p_debrief=0 and p_debrief_id is null and p_debrief_revision is null and s.status='completed' and private.vsn2_missing_timely_debrief(a.game_id,a.user_id,a.stage_no,s.completed_at) then
      null; -- Teacher explicitly records absence after the complete hour.
    else
    select * into d from public.stage_debriefs where id=p_debrief_id
      and game_id=a.game_id and user_id=a.user_id and stage_no=a.stage_no;
    if not found or p_debrief_revision is distinct from coalesce(d.updated_at,d.created_at)
      or s.completed_at is null or p_debrief_revision<s.completed_at or p_debrief_revision>=s.completed_at+interval '1 hour'
      then raise exception 'Версия разбора изменилась или недоступна'; end if;
    end if;
  elsif p_debrief_id is not null or p_debrief_revision is not null then
    raise exception 'Разбор без оценки не должен иметь привязку к версии';
  end if;
  insert into private.vsn2_reviews(assessment_id,reviewer_id,duty_items,duties_complete,applicability,rubric,
    strategy,strategy_reason,debrief,debrief_reason,debrief_id,debrief_revision,reviewed_at)
  values(a.id,uid,p_duty_items,p_duties_complete,p_applicability,p_rubric,p_strategy,p_strategy_reason,
    p_debrief,p_debrief_reason,p_debrief_id,p_debrief_revision,clock_timestamp())
  on conflict(assessment_id) do update set reviewer_id=excluded.reviewer_id,
    duty_items=excluded.duty_items,duties_complete=excluded.duties_complete,applicability=excluded.applicability,rubric=excluded.rubric,
    strategy=excluded.strategy,strategy_reason=excluded.strategy_reason,
    debrief=excluded.debrief,debrief_reason=excluded.debrief_reason,
    debrief_id=excluded.debrief_id,debrief_revision=excluded.debrief_revision,reviewed_at=clock_timestamp();
  preview:=public.get_vsn2_review(a.id);
  if preview is null then raise exception 'Окно оценки изменилось'; end if;
  if exists(select 1 from jsonb_array_elements(p_duty_items) x cross join jsonb_array_elements(preview->'duties'->'verified_special') k
    where lower(trim(x->>'key'))=k->>'key' or coalesce(k->'aliases','[]'::jsonb) ? lower(trim(x->>'key'))) then raise exception 'Это личное действие уже учтено автоматически'; end if;
  if exists(select 1 from jsonb_each(p_applicability) e
    where e.key in ('cases','duties','quiz') and e.value='true'::jsonb
    and coalesce(preview->'applicability_options'->>e.key,'false')<>'true')
    then raise exception 'Неприменимость не подтверждена фактическими данными'; end if;
  return preview;
end;
$function$;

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

CREATE OR REPLACE FUNCTION private.vsn_finalize_stage_assessment(p_assessment_id uuid, p_score numeric, p_teacher_note text, p_allow_vsn2 boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE a public.stage_assessments%ROWTYPE;v_uid uuid:=auth.uid();v_eval uuid;
BEGIN
 IF p_score IS NULL OR p_score<0 OR p_score>3 OR p_score<>round(p_score,2) THEN
  RAISE EXCEPTION 'Балл должен быть от 0 до 3, не более двух знаков после запятой' USING ERRCODE='22023';
 END IF;
 SELECT * INTO a FROM public.stage_assessments WHERE id=p_assessment_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Оценка не найдена';END IF;
 IF v_uid IS NULL OR NOT private.is_game_teacher(a.game_id) THEN
  RAISE EXCEPTION 'Утверждать оценки может только преподаватель этой игры' USING ERRCODE='42501';
 END IF;
 IF (a.evidence_summary->>'formula_version'='2' OR (a.status='draft' AND private.vsn2_stage_is_active(a.game_id,a.stage_no))) AND p_allow_vsn2 IS DISTINCT FROM true THEN RAISE EXCEPTION 'Эта оценка утверждается через проверку ВСН 2.0'; END IF;
 UPDATE public.stage_assessments
 SET final_score=p_score,status='final',teacher_note=nullif(trim(coalesce(p_teacher_note,'')), ''),
     finalized_by=v_uid,finalized_at=now(),updated_at=now()
 WHERE id=a.id;
 SELECT id INTO v_eval FROM public.game_evaluations
 WHERE game_id=a.game_id AND stage_no=a.stage_no AND user_id=a.user_id
 ORDER BY updated_at DESC LIMIT 1;
 IF v_eval IS NULL THEN
  INSERT INTO public.game_evaluations(game_id,stage_no,user_id,evaluator_id,score,note)
  VALUES(a.game_id,a.stage_no,a.user_id,v_uid,p_score,
   coalesce(nullif(trim(coalesce(p_teacher_note,'')),''),a.public_rationale));
 ELSE
  UPDATE public.game_evaluations
  SET evaluator_id=v_uid,score=p_score,
      note=coalesce(nullif(trim(coalesce(p_teacher_note,'')),''),a.public_rationale),updated_at=now()
  WHERE id=v_eval;
 END IF;
END;$function$;

CREATE OR REPLACE FUNCTION private.vsn2_tracked_duty_statuses(p_game uuid, p_user uuid, p_stage integer, p_start timestamp with time zone, p_end timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'private', 'pg_temp'
AS $function$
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
   union all
   select 'presidential_addresses:'||d.id::text,'Публикация послания Президента и утверждённых целей','fulfilled'
   from public.presidential_addresses d
   where p_stage=10 and d.game_id=p_game and d.stage_no=p_stage and d.status='published'
     and d.published_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,d.published_at,d.published_at)
     and exists(select 1 from public.formal_documents f
       where f.game_id=p_game and f.stage_no=p_stage and f.author_id=p_user
       and f.metadata->>'presidential_address_id'=d.id::text
       and f.metadata->>'approved_by'=p_user::text and f.metadata->>'document_kind'='presidential_address'
       and exists(select 1 from public.formal_document_history h where h.document_id=f.id and h.game_id=p_game
         and h.actor_id=p_user and h.action='Зарегистрировано послание Президента' and h.created_at between p_start and p_end))
   union all
   select 'government_program_speaker_questions:'||q.id::text,'Личный ответ на вопрос к государственной программе','fulfilled'
   from public.government_program_speaker_questions q join public.government_sessions s on s.id=q.session_id and s.game_id=q.game_id
   where p_stage=11 and q.game_id=p_game and s.stage_no=p_stage and q.answered_by=p_user
     and q.answered_at between p_start and p_end and nullif(btrim(q.answer_text),'') is not null
     and private.vsn2_student_eligible_throughout(p_game,p_user,q.answered_at,q.answered_at)
   union all
   select 'institution_meeting_records:'||m.institution_key||':agenda','Утверждение повестки Государственной Думы','fulfilled'
   from public.institution_meeting_records m where p_stage=12 and m.game_id=p_game and m.stage_no=p_stage and m.institution_key='gd'
     and m.agenda_approved_by=p_user and m.agenda_approved_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,m.agenda_approved_at,m.agenda_approved_at)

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

 ), extra_actions as (
   -- A category is one duty, not one point per repeated submission. Each source
   -- alias is retained so it cannot be added a second time during manual review.
   select 'ksrf:electoral_proposal' key,'Личное представление предложения об избирательной системе'::text label,
     'parliamentary_election_rules:'||d.id::text alias
   from public.parliamentary_election_rules d
   where p_stage=2 and d.game_id=p_game and d.proposed_by=p_user
     and d.created_at between p_start and p_end and d.queued_at between d.created_at and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,d.created_at,d.created_at)
   union all
   select 'ksrf:regional_proposal','Личное представление предложения о распределении регионов',
     'regional_election_rules:'||d.id::text
   from public.regional_election_rules d
   where p_stage=3 and d.game_id=p_game and d.proposed_by=p_user
     and d.created_at between p_start and p_end and d.queued_at between d.created_at and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,d.created_at,d.created_at)
   union all
   select 'presidential_campaign:submission','Личная подача агитационного материала кандидатом',
     'presidential_campaign_materials:'||m.id::text
   from public.presidential_campaign_materials m
   join public.presidential_candidates c on c.id=m.candidate_id and c.game_id=m.game_id
   where p_stage=7 and m.game_id=p_game and m.author_id=p_user and c.user_id=p_user
     and m.created_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,m.created_at,m.created_at)
   union all
   select 'government_nomination:'||n.office_key,'Внесение кандидатуры на должность · '||n.office_key,
     case when n.formal_document_id is not null then 'formal_documents:'||n.formal_document_id::text
          else 'government_nominations:'||n.id::text end
   from public.government_nominations n
   where p_stage in (8,9) and n.stage_no=p_stage and n.game_id=p_game and n.nominated_by=p_user
     and ((p_stage=8 and n.office_kind='prime_minister') or
          (p_stage=9 and n.office_kind in ('deputy_pm','duma_minister','security_minister')))
     and n.created_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,n.created_at,n.created_at)
   union all
   select 'government_structure:submission','Представление структуры Правительства',
     'government_structures:'||s.game_id::text||':submission'
   from public.government_structures s
   where p_stage=8 and s.game_id=p_game and s.proposed_by=p_user and s.status in ('submitted','approved','revision')
     and s.submitted_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,s.submitted_at,s.submitted_at)
   union all
   select 'government_structure:decision','Решение по представленной структуре Правительства',
     case when s.formal_document_id is not null then 'formal_documents:'||s.formal_document_id::text
          else 'government_structures:'||s.game_id::text||':decision' end
   from public.government_structures s
   where p_stage=8 and s.game_id=p_game and s.reviewed_by=p_user and s.status in ('approved','revision')
     and s.reviewed_at between p_start and p_end and s.submitted_at<=s.reviewed_at
     and private.vsn2_student_eligible_throughout(p_game,p_user,s.reviewed_at,s.reviewed_at)
   union all
   select 'institution_meeting_records:'||m.institution_key||':minutes_approval','Утверждение протокола заседания',
     'institution_meeting_records:'||m.institution_key||':minutes_approval'
   from public.institution_meeting_records m
   where m.game_id=p_game and m.stage_no=p_stage
     and ((p_stage in (2,3) and m.institution_key='ksrf') or (p_stage in (4,5,12) and m.institution_key='gd'))
     and m.minutes_approved_by=p_user and m.minutes_document_id is not null
     and m.minutes_approved_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,m.minutes_approved_at,m.minutes_approved_at)
   union all
   select 'formal_document_history:'||h.document_id::text||':направлен в профильный комитет',
     'Направление зарегистрированного законопроекта в профильный комитет',
     'formal_document_history:'||h.document_id::text||':направлен в профильный комитет'
   from public.formal_document_history h join public.formal_documents d on d.id=h.document_id and d.game_id=h.game_id
   where p_stage=12 and d.stage_no=p_stage and d.workflow_key='bill' and h.game_id=p_game and h.actor_id=p_user
     and h.action='Направлен в профильный комитет' and h.from_status='registered' and h.to_status='committee'
     and h.created_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,h.created_at,h.created_at)
   union all
   select 'budget_transfer:submission','Личное представление бюджетной заявки',
     'budget_transfer_requests:'||r.id::text
   from public.budget_transfer_requests r join public.formal_documents d on d.id=r.document_id and d.game_id=r.game_id
   where p_stage=13 and d.stage_no=p_stage and r.game_id=p_game and r.created_by=p_user and r.event_case_id is null
     and r.created_at between p_start and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,r.created_at,r.created_at)
   union all
   select 'crisis_responses:'||r.id::text,'Личный ответ на кризис, рассмотренный преподавателем',
     'crisis_responses:'||r.id::text
   from public.crisis_responses r join public.game_crises c on c.id=r.crisis_id and c.game_id=r.game_id
   where p_stage=15 and c.stage_no=p_stage and r.game_id=p_game and r.user_id=p_user
     and r.status='reviewed' and r.reviewed_by is not null and r.created_at between p_start and p_end
     and r.reviewed_at between r.created_at and p_end
     and private.vsn2_student_eligible_throughout(p_game,p_user,r.created_at,r.created_at)
 ), extra as (
   select key,min(label) label,'fulfilled'::text status,
     jsonb_agg(distinct lower(alias) order by lower(alias)) aliases
   from extra_actions group by key
 ), dedup as (
   select distinct on(key) key,label,status,aliases
   from (
     select key,label,status,'[]'::jsonb aliases from original
     union all select key,label,status,'[]'::jsonb from confirmed
     union all select key,label,status,'[]'::jsonb from missed
     union all select key,label,status,aliases from extra
   ) q order by key,status
 )
 select coalesce(jsonb_agg(jsonb_build_object('key',key,'label',label,'status',status,'aliases',aliases) order by key),'[]'::jsonb) from dedup
$function$;

CREATE OR REPLACE FUNCTION public.get_public_stage_scores(p_game_id uuid)
 RETURNS TABLE(user_id uuid, stage_no integer, auto_score numeric, final_score numeric, status text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
BEGIN
 IF NOT private.is_game_member(p_game_id) THEN RAISE EXCEPTION 'Game access required' USING ERRCODE='42501';END IF;
 RETURN QUERY SELECT a.user_id,a.stage_no,case when a.status='draft' and a.evidence_summary->>'formula_version'='2' then null else a.auto_score end,a.final_score,a.status
 FROM public.stage_assessments a WHERE a.game_id=p_game_id ORDER BY a.user_id,a.stage_no;
END;$function$;
