
-- Shadow evaluation only. Existing assessment functions, grades and scheduled jobs are untouched.
CREATE OR REPLACE FUNCTION private.vsn2_case_preview(p_game uuid,p_user uuid,p_stage integer,p_cutoff timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,private AS $$
WITH assigned AS (
 SELECT case_id FROM public.event_assignments
 WHERE game_id=p_game AND recipient_id=p_user AND stage_no=p_stage AND created_at<=p_cutoff
), decisions AS (
 SELECT case_id, max(CASE WHEN best_option AND authority_ok AND lawful
   THEN greatest(0,least(1,score_share)) ELSE 0 END) AS credit
 FROM public.event_authority_evidence
 WHERE game_id=p_game AND actor_id=p_user AND stage_no=p_stage AND created_at<=p_cutoff
 GROUP BY case_id
), transfers AS (
 SELECT case_id,0.5::numeric AS credit FROM public.event_collaboration_invites
 WHERE game_id=p_game AND inviter_id=p_user AND transfer_stage_no=p_stage
 AND status='accepted' AND responded_at<=p_cutoff
), evidence AS (
 SELECT case_id,0::numeric AS credit FROM assigned
 UNION ALL SELECT case_id,credit FROM decisions
 UNION ALL SELECT case_id,credit FROM transfers
), dedup AS (
 SELECT case_id,max(credit) AS credit FROM evidence GROUP BY case_id
), totals AS (
 SELECT count(*) AS total,coalesce(sum(credit),0) AS credits FROM dedup
)
SELECT jsonb_build_object('assigned', (SELECT count(*) FROM assigned),
 'decision_cases',(SELECT count(*) FROM decisions),
 'transfer_cases',(SELECT count(*) FROM transfers),
 'total',total,'credits',credits,
 'score',CASE WHEN total>0 THEN round(0.30*credits/total,2) ELSE 0 END)
FROM totals
$$;
REVOKE ALL ON FUNCTION private.vsn2_case_preview(uuid,uuid,integer,timestamptz) FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION private.vsn2_vote_preview(p_game uuid,p_user uuid,p_stage integer,p_cutoff timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,private AS $$
WITH eligible AS (
 SELECT v.id FROM public.game_votes v
 WHERE v.game_id=p_game AND v.stage_no=p_stage AND v.status='closed'
 AND v.opened_at<=p_cutoff AND v.closed_at<=p_cutoff
 AND jsonb_typeof(v.electorate_snapshot->'weights'->(p_user::text))='number'
 AND CASE WHEN jsonb_typeof(v.electorate_snapshot->'weights'->(p_user::text))='number'
     THEN (v.electorate_snapshot->'weights'->>(p_user::text))::numeric>0 ELSE false END
), coverage AS (
 SELECT count(*) AS due, count(*) FILTER(WHERE EXISTS(
   SELECT 1 FROM public.game_ballots b WHERE b.vote_id=e.id AND b.voter_id=p_user AND b.created_at<=p_cutoff
 )) AS completed FROM eligible e
)
SELECT jsonb_build_object('due',due,'completed',completed,
 'ratio',CASE WHEN due>0 THEN round(completed::numeric/due,4) ELSE NULL END)
FROM coverage
$$;
REVOKE ALL ON FUNCTION private.vsn2_vote_preview(uuid,uuid,integer,timestamptz) FROM PUBLIC,anon,authenticated;
