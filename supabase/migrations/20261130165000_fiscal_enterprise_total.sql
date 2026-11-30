-- ГОС.ID: atomic country-wide enterprise correction, preserving regional proportions.
CREATE OR REPLACE FUNCTION private.allocate_enterprise_total_v1(p_counts jsonb,p_target integer)
RETURNS TABLE(region_code text,next_count bigint)
LANGUAGE sql IMMUTABLE SET search_path TO pg_catalog,pg_temp AS $$
 WITH counts AS (
  SELECT key AS code,value::bigint AS n FROM jsonb_each_text(p_counts)
 ), totals AS (
  SELECT sum(n)::bigint AS total,count(*) AS regions FROM counts
 ), weights AS (
  SELECT code,CASE WHEN total=0 THEN 1 ELSE n END AS weight,
         CASE WHEN total=0 THEN regions ELSE total END AS denominator
  FROM counts CROSS JOIN totals
 ), shares AS (
  SELECT code,(weight*p_target)/denominator AS base,
         (weight*p_target)%denominator AS remainder FROM weights
 ), ranked AS (
  SELECT *,row_number() OVER(ORDER BY remainder DESC,code COLLATE "C") AS rank,
         p_target-sum(base) OVER() AS extras FROM shares
 )
 SELECT code,base+CASE WHEN rank<=extras THEN 1 ELSE 0 END FROM ranked
$$;
REVOKE ALL ON FUNCTION private.allocate_enterprise_total_v1(jsonb,integer) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.set_fiscal_enterprise_total(p_game_id uuid,p_expected_total integer,p_target integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,private,pg_temp AS $$
DECLARE v_counts jsonb;v_total bigint;v_regions integer;v_source text:=gen_random_uuid()::text;
BEGIN
 IF NOT private.is_game_teacher(p_game_id) THEN RAISE EXCEPTION 'Параметры экономики задаёт только преподаватель.'; END IF;
 IF p_expected_total IS NULL OR p_target IS NULL OR p_target<0 THEN RAISE EXCEPTION 'Укажите целое неотрицательное количество предприятий.'; END IF;
 PERFORM private.ensure_fiscal_game(p_game_id);
 PERFORM 1 FROM public.game_fiscal_regions WHERE game_id=p_game_id ORDER BY region_code FOR UPDATE;
 SELECT jsonb_object_agg(region_code,enterprises),sum(enterprises),count(*) INTO v_counts,v_total,v_regions
 FROM public.game_fiscal_regions WHERE game_id=p_game_id;
 IF v_regions=0 OR v_total IS DISTINCT FROM p_expected_total::bigint THEN
  RAISE EXCEPTION 'Количество предприятий изменилось. Обновите данные перед корректировкой.';
 END IF;
 IF p_target=v_total THEN RETURN; END IF;
 IF p_target::bigint>v_regions::bigint*10000000 OR EXISTS(
  SELECT 1 FROM private.allocate_enterprise_total_v1(v_counts,p_target) a WHERE a.next_count>10000000 OR a.next_count<0
 ) THEN RAISE EXCEPTION 'Превышено допустимое количество предприятий в регионе.'; END IF;
 WITH allocation AS (
  SELECT * FROM private.allocate_enterprise_total_v1(v_counts,p_target)
 ), before_rows AS MATERIALIZED (
  SELECT r.region_code,to_jsonb(r) AS before_values,a.next_count
  FROM public.game_fiscal_regions r JOIN allocation a USING(region_code)
  WHERE r.game_id=p_game_id AND r.enterprises<>a.next_count
 ), changed AS (
  UPDATE public.game_fiscal_regions r SET enterprises=b.next_count::integer,updated_at=now()
  FROM before_rows b WHERE r.game_id=p_game_id AND r.region_code=b.region_code
  RETURNING r.region_code,b.before_values,to_jsonb(r) AS after_values
 )
 INSERT INTO public.fiscal_change_ledger(game_id,region_code,source_type,source_id,note,before_values,after_values,actor_id)
 SELECT p_game_id,region_code,'teacher',v_source,'Преподаватель изменил количество предприятий по стране',before_values,after_values,auth.uid() FROM changed;
 IF (SELECT sum(enterprises) FROM public.game_fiscal_regions WHERE game_id=p_game_id) IS DISTINCT FROM p_target::bigint THEN
  RAISE EXCEPTION 'Не удалось согласовать общую численность предприятий.';
 END IF;
 PERFORM private.reconcile_budget_driver_once(p_game_id);
END $$;
REVOKE ALL ON FUNCTION public.set_fiscal_enterprise_total(uuid,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_fiscal_enterprise_total(uuid,integer,integer) TO authenticated;

DO $$
DECLARE v jsonb; n bigint;
BEGIN
 SELECT jsonb_object_agg(region_code,next_count) INTO v FROM private.allocate_enterprise_total_v1('{"A":50000,"B":25000,"C":10000,"D":1000,"E":156567}',200000);
 IF (SELECT sum(value::bigint) FROM jsonb_each_text(v))<>200000 OR abs((v->>'A')::numeric-50000::numeric*200000/242567)>=1 THEN RAISE EXCEPTION 'Enterprise reduction test failed'; END IF;
 SELECT jsonb_object_agg(region_code,next_count) INTO v FROM private.allocate_enterprise_total_v1('{"B":1,"A":1,"C":1}',2);
 IF v<>'{"A":1,"B":1,"C":0}'::jsonb THEN RAISE EXCEPTION 'Rounding tie test failed'; END IF;
 SELECT jsonb_object_agg(region_code,next_count) INTO v FROM private.allocate_enterprise_total_v1('{"A":0,"B":0,"C":0}',5);
 IF v<>'{"A":2,"B":2,"C":1}'::jsonb THEN RAISE EXCEPTION 'Zero-base test failed'; END IF;
 SELECT sum(next_count) INTO n FROM private.allocate_enterprise_total_v1('{"A":9,"B":10}',0);
 IF n<>0 THEN RAISE EXCEPTION 'Zero-target test failed'; END IF;
 SELECT sum(next_count) INTO n FROM private.allocate_enterprise_total_v1('{"A":3,"B":7}',100);
 IF n<>100 THEN RAISE EXCEPTION 'Growth test failed'; END IF;
 IF has_function_privilege('anon','public.set_fiscal_enterprise_total(uuid,integer,integer)','EXECUTE') OR NOT has_function_privilege('authenticated','public.set_fiscal_enterprise_total(uuid,integer,integer)','EXECUTE') OR has_function_privilege('authenticated','private.allocate_enterprise_total_v1(jsonb,integer)','EXECUTE') THEN RAISE EXCEPTION 'Enterprise grants test failed'; END IF;
END $$;
