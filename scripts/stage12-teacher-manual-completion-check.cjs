/* SQL regression on an isolated database. No production sessions or data. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const baseline=process.env.GOS_STAGE12_BASELINE?fs.readFileSync(process.env.GOS_STAGE12_BASELINE,'utf8'):'';
const migration=fs.readdirSync('supabase/migrations').find(x=>x.endsWith('_stage12_teacher_manual_completion.sql'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [game,foreign,teacher,student,observer,external]=[1,2,3,4,5,6].map(id);
const fail=(promise,code)=>assert.rejects(promise,error=>error.code===code);
(async()=>{const db=new PGlite();try{
 await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create schema auth; create schema private;
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create table public.games(id uuid primary key, current_round integer default 1, turn_open boolean default false, turn_ends_at timestamptz, status text);
 create table public.game_stages(id uuid primary key, game_id uuid not null,stage_no int not null,status text not null,deadline timestamptz,opened_at timestamptz,completed_at timestamptz,score_closed_at timestamptz);
 create table public.stage_deadline_rules(game_id uuid,stage_no int,deadline_at timestamptz,updated_by uuid,updated_at timestamptz);
 create table public.audit_log(game_id uuid,actor_id uuid,action text,entity_type text,payload jsonb);
 create table public.duma_sessions(game_id uuid,status text);
 create table public.formal_documents(game_id uuid,status_code text);
 create table private.members(game_id uuid,user_id uuid,kind text);
 create table private.finalized(stage_id uuid);
 insert into private.members values ('${game}','${teacher}','teacher'),('${game}','${student}','student'),('${game}','${observer}','observer'),('${foreign}','${external}','teacher');
 create function private.is_game_teacher(g uuid) returns boolean language sql stable security definer set search_path='' as $$select exists(select 1 from private.members where game_id=g and user_id=auth.uid() and kind='teacher')$$;
 create function private.stage_readiness_json(game_id uuid, stage_no integer) returns jsonb language sql stable as $$select '{"ready":false,"blockers":["Не завершено ни одного заседания"]}'::jsonb$$;
 insert into public.games(id) values('${game}'),('${foreign}');
 insert into public.game_stages(id,game_id,stage_no,status,score_closed_at) values('${id(12)}','${game}',12,'open','2026-11-25T12:00Z'),('${id(13)}','${game}',13,'open',null),('${id(22)}','${foreign}',12,'open',null);
 alter table public.game_stages enable row level security;
 create policy stages on public.game_stages for all to authenticated using(private.is_game_teacher(game_id)) with check(private.is_game_teacher(game_id));
 grant usage on schema auth,private to authenticated; grant select,update on public.game_stages to authenticated;
 create function private.finalized() returns trigger language plpgsql security definer set search_path='' as $$begin if new.status='completed' and old.status<>'completed' then insert into private.finalized values(new.id);end if; return new;end;$$;
 create trigger after_finalization after update on public.game_stages for each row execute function private.finalized();
 `);
 await db.exec(baseline||fs.readFileSync('supabase/migrations/20261018050000_all_stage_final_documents_guard.sql','utf8').match(/CREATE OR REPLACE FUNCTION private\.guard_stage_finalization\([\s\S]+?\$guard\$;/i)[0]+'\n'+fs.readFileSync('supabase/migrations/20261018103000_automatic_document_extension_fixed_scoring.sql','utf8').match(/CREATE OR REPLACE FUNCTION public\.manage_game_stage\([\s\S]+?\$function\$;/i)[0]);
 await db.exec(`revoke all on function public.manage_game_stage(uuid,integer,text,integer) from public,anon;grant execute on function public.manage_game_stage(uuid,integer,text,integer) to authenticated,service_role;
 create trigger stage_final_document_readiness_guard before update of status on public.game_stages for each row execute function private.guard_stage_finalization();`);
 if(!process.env.GOS_STAGE12_RED){assert(migration,'Missing stage 12 migration');await db.exec(fs.readFileSync('supabase/migrations/'+migration,'utf8'))}
 const close=(g,n,action='close')=>db.query('select public.manage_game_stage($1,$2,$3,$4)',[g,n,action,30]);
 const as=async uid=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid]);await db.exec('set role authenticated')};
 for(const uid of [student,observer,external]){await as(uid);await fail(close(game,12),'42501')}
 await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub','',false)");
 await fail(db.query("update public.game_stages set status='completed' where id=$1",[id(12)]),'23514');
 await as(teacher);await fail(db.query("update public.game_stages set status='completed' where id=$1",[id(12)]),'23514');
 await fail(close(game,13),'23514');
 await close(game,12);
 await fail(close(game,12),'22023');
 await db.exec('reset role');
 const stage=(await db.query("select status,score_closed_at = '2026-11-25T12:00Z'::timestamptz same_score_cutoff,completed_at is not null done from public.game_stages where id=$1",[id(12)])).rows[0];
 assert.equal(stage.status,'completed');assert.equal(stage.done,true);assert.equal(stage.same_score_cutoff,true);
 assert.equal((await db.query('select count(*)::int n from private.finalized')).rows[0].n,1);
 assert.equal((await db.query("select count(*)::int n from public.audit_log where actor_id=$1 and action='manage_game_stage' and payload->>'operation'='close'",[teacher])).rows[0].n,1);
 for(const table of ['public.duma_sessions','public.formal_documents','private.stage12_manual_close_intents'])assert.equal((await db.query('select count(*)::int n from '+table)).rows[0].n,0);
 await as(teacher);await fail(db.query('select * from private.stage12_manual_close_intents'),'42501');
 await close(game,12,'open');
 await fail(db.query("update public.game_stages set status='completed' where id=$1",[id(12)]),'23514');
 await close(game,12);
 console.log('PASS: teacher can explicitly close stage 12; other roles, other stages and scheduled/direct updates retain readiness checks; scoring timestamp, audit and downstream trigger preserved.');
}finally{await db.close()}})().catch(e=>{console.error(e);process.exitCode=1});
