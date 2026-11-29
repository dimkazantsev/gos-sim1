SET LOCAL lock_timeout = '1s';

-- Assessments filter chat activity by game, author and time. The activity
-- index serves that range in either time order once game and author are fixed.
DO $guard$
BEGIN
  IF to_regclass('public.chat_messages_assessment_idx') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_index
       WHERE indrelid = 'public.chat_messages'::regclass
         AND indexrelid = to_regclass('public.chat_messages_game_author_activity_idx')
         AND indisvalid AND indisready
         AND pg_get_indexdef(indexrelid) =
           'CREATE INDEX chat_messages_game_author_activity_idx ON public.chat_messages USING btree (game_id, author_id, created_at DESC)'
     ) THEN
    RAISE EXCEPTION 'The chat activity index must be available before removing the assessment index';
  END IF;
END;
$guard$;

-- Heartbeats update last_seen_at. Dropping its unused index allows HOT updates
-- when the heap page has space. The primary key and user lookup index remain.
DROP INDEX IF EXISTS public.game_presence_seen_idx;
DROP INDEX IF EXISTS public.chat_messages_assessment_idx;
