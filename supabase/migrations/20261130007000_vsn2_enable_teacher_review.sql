-- Enable the reviewed teacher-only save RPC for the authenticated API role.
-- SECURITY DEFINER checks auth.uid() and private.is_game_teacher before any write.
-- Keep public/anon and all private evidence writers inaccessible.
grant execute on function public.save_vsn2_review(uuid,jsonb,boolean,numeric,text,numeric,text,uuid,timestamptz,timestamptz,jsonb,jsonb) to authenticated;
do $check$
begin
 if not has_function_privilege('authenticated','public.save_vsn2_review(uuid,jsonb,boolean,numeric,text,numeric,text,uuid,timestamptz,timestamptz,jsonb,jsonb)','execute')
 or has_function_privilege('anon','public.save_vsn2_review(uuid,jsonb,boolean,numeric,text,numeric,text,uuid,timestamptz,timestamptz,jsonb,jsonb)','execute')
 then raise exception 'VSN2 review RPC ACL mismatch'; end if;
end
$check$;
