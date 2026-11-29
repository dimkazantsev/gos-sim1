-- ВСН 2.0: read-only evidence audit; never use missing evidence as a penalty.
-- Run manually as an authorized database operator. No raw answers or personal IDs returned.
-- A timely debrief is a submission, not an assessment of its content.
-- Special stage 6 votes and stage 16 survey are additional positive evidence,
-- not a full historical eligibility snapshot or duty denominator.
WITH a AS (
 SELECT a.game_id,a.user_id,a.stage_no,s.opened_at,s.completed_at,
 least(coalesce(s.completed_at,now()),coalesce(s.score_closed_at,case when s.status='open' then s.deadline end,'infinity'::timestamptz),now()) AS cutoff
 FROM public.stage_assessments a JOIN public.game_stages s USING(game_id,stage_no)
 JOIN public.game_members m USING(game_id,user_id)
 WHERE a.status='draft' AND s.score_closed_at IS NULL AND s.opened_at IS NOT NULL
 AND s.status IN ('open','completed') AND m.kind='student' AND m.roster_archived_at IS NULL
), evidence AS (
 SELECT a.stage_no,
 CASE WHEN a.stage_no=6 THEN EXISTS(SELECT 1 FROM public.presidential_student_system_votes v JOIN public.presidential_student_system_result r USING(game_id) WHERE v.game_id=a.game_id AND v.user_id=a.user_id AND v.created_at BETWEEN a.opened_at AND least(a.cutoff,r.finalized_at)) END AS system_vote,
 CASE WHEN a.stage_no=6 THEN EXISTS(SELECT 1 FROM public.presidential_poll_decision_votes v JOIN public.presidential_poll_decision d USING(game_id) WHERE v.game_id=a.game_id AND v.user_id=a.user_id AND d.status='closed' AND v.created_at BETWEEN greatest(a.opened_at,d.opened_at) AND least(a.cutoff,d.closed_at)) END AS poll_vote,
 CASE WHEN a.stage_no=16 THEN EXISTS(SELECT 1 FROM public.game_final_surveys f WHERE f.game_id=a.game_id AND f.user_id=a.user_id AND f.submitted_at BETWEEN a.opened_at AND a.cutoff AND f.word_count>=300) END AS survey,
 CASE WHEN a.completed_at IS NOT NULL THEN EXISTS(SELECT 1 FROM public.stage_debriefs d WHERE d.game_id=a.game_id AND d.user_id=a.user_id AND d.stage_no=a.stage_no AND d.created_at>=a.completed_at AND d.created_at<a.completed_at+interval '1 hour' AND d.created_at<=now()) END AS timely_debrief,
 CASE WHEN a.completed_at IS NOT NULL THEN EXISTS(SELECT 1 FROM public.stage_debriefs d WHERE d.game_id=a.game_id AND d.user_id=a.user_id AND d.stage_no=a.stage_no AND d.created_at>=a.completed_at AND d.created_at<a.completed_at+interval '1 hour' AND coalesce(d.updated_at,d.created_at)>=a.completed_at AND coalesce(d.updated_at,d.created_at)<a.completed_at+interval '1 hour' AND coalesce(d.updated_at,d.created_at)<=now()) END AS reviewable_debrief
 FROM a
)
SELECT stage_no,count(*) AS draft_rows,count(*) FILTER(WHERE system_vote) AS system_vote_evidence,count(*) FILTER(WHERE poll_vote) AS poll_vote_evidence,count(*) FILTER(WHERE survey) AS survey_evidence,count(*) FILTER(WHERE timely_debrief) AS timely_debrief_evidence,count(*) FILTER(WHERE reviewable_debrief) AS reviewable_debrief_evidence FROM evidence GROUP BY stage_no ORDER BY stage_no;
