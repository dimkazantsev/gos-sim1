CREATE OR REPLACE FUNCTION public.get_profile_offices_and_memberships(p_game uuid, p_user uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 WITH offices AS MATERIALIZED (
  SELECT id,role_title,status,created_at
  FROM public.game_office_assignments
  WHERE game_id=p_game AND user_id=p_user AND status<>'ended'
 ), committee_seats AS MATERIALIZED (
  SELECT unit_id,min(id::text)::uuid id,sum(mandates)::integer mandates
  FROM public.committee_mandate_allocations
  WHERE game_id=p_game AND user_id=p_user AND mandates>0
  GROUP BY unit_id
 ), appointments AS (
  SELECT a.id,a.unit_id,a.unit_kind,a.assignment_role,coalesce(cs.mandates,0) mandates
  FROM public.institution_assignments a
  LEFT JOIN committee_seats cs ON cs.unit_id=a.unit_id AND a.unit_kind='committee'
  WHERE a.game_id=p_game AND a.user_id=p_user AND a.unit_kind IN ('ministry','committee')
  UNION ALL
  SELECT cs.id,cs.unit_id,'committee','member',cs.mandates
  FROM committee_seats cs
  WHERE NOT EXISTS(SELECT 1 FROM public.institution_assignments a WHERE a.game_id=p_game AND a.user_id=p_user AND a.unit_id=cs.unit_id AND a.unit_kind='committee')
 ), memberships AS (
  SELECT a.id,u.title,u.unit_kind,a.assignment_role,a.mandates,
   (SELECT o.id FROM offices o
    WHERE o.status='active' AND (
     (u.unit_kind='ministry' AND a.assignment_role='head' AND u.head_user_id=p_user AND
      o.role_title IN (u.title,regexp_replace(u.title,'^Министерство ','Министр '),'Министр — '||u.title,'Заместитель Председателя Правительства РФ — '||u.title))
     OR (u.unit_kind='committee' AND a.assignment_role='head' AND u.head_user_id=p_user AND
      o.role_title IN ('Председатель · '||u.title,'Председатель комитета Государственной Думы '||regexp_replace(u.title,'^Комитет ','')))
     OR (u.unit_kind='ministry' AND a.assignment_role='member' AND o.role_title IN ('Сотрудник — '||u.title,'Член '||regexp_replace(u.title,'^Министерство','Министерства')))
     OR (u.unit_kind='committee' AND a.assignment_role='member' AND o.role_title='Член комитета Государственной Думы '||regexp_replace(u.title,'^Комитет ',''))
     OR (u.unit_kind='ministry' AND a.assignment_role='deputy' AND o.role_title=regexp_replace(u.title,'^Министерство ','Заместитель министра '))
    ) ORDER BY o.created_at,o.id LIMIT 1) linked_office_id
  FROM appointments a JOIN public.institution_units u
   ON u.game_id=p_game AND u.id=a.unit_id AND u.unit_kind=a.unit_kind
 )
 SELECT jsonb_build_object(
 'offices',coalesce((SELECT jsonb_agg(to_jsonb(o)-'created_at' ORDER BY o.created_at,o.id) FROM offices o),'[]'::jsonb),
 'memberships',coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.unit_kind,m.title,m.assignment_role,m.id) FROM memberships m),'[]'::jsonb));
$function$;
