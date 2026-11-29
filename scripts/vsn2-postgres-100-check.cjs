'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),{spawn}=require('node:child_process'),{performance}=require('node:perf_hooks');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.GOS_VSN2_QA,'LOCAL-100');
assert.equal(process.env.PGHOST,'127.0.0.1');
assert.equal(process.env.PGDATABASE,'vsn2_fixture');
const env={...process.env,PGCONNECT_TIMEOUT:'12',PGOPTIONS:'-c statement_timeout=30000'};
const src=fs.readFileSync('supabase/migrations/20261129140000_vsn2_verified_personal_duties.sql','utf8');
const tracked=fs.readFileSync('supabase/migrations/20261129170000_vsn2_tracked_duties.sql','utf8');
const rollout=fs.readFileSync('supabase/migrations/20261129180000_vsn2_new_stage_rollout.sql','utf8');
const rubric=fs.readFileSync('supabase/migrations/20261129120000_vsn2_review_and_shadow_total.sql','utf8');
const take=(s,re)=>{const m=s.match(re);assert(m,'Production function missing');return m[0];};
function sql(s){return new Promise((resolve,reject)=>{const p=spawn('psql',['-X','-A','-t','-q','-v','ON_ERROR_STOP=1','-f','-'],{env});let out='',err='';p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.on('error',reject);p.on('close',n=>n===0?resolve(out.trim()):reject(Error(err.slice(-3000))));p.stdin.end(s);});}
const game='00000000-0000-4000-8000-000000000001',election='00000000-0000-4000-8000-000000000002',mayor='00000000-0000-4000-8000-000000000003',other='00000000-0000-4000-8000-000000000004';
const uid=i=>'10000000-0000-4000-8000-'+String(i).padStart(12,'0');
const start='2026-01-01T00:00:00Z',end='2026-01-02T00:00:00Z',middle='2026-01-01T12:00:00Z';
const fixture=[
'create schema private; create role anon;create role authenticated;',
'create table office_elections(id uuid primary key,game_id uuid,stage_no int,ballot_mode text,status text,opened_at timestamptz,closed_at timestamptz);',
'create table office_ballots(election_id uuid,game_id uuid,submitted_by uuid,votes int,updated_at timestamptz);',
'create table presidential_student_system_result(game_id uuid primary key,finalized_at timestamptz);',
'create table presidential_student_system_votes(game_id uuid,user_id uuid,created_at timestamptz,updated_at timestamptz);',
'create table presidential_poll_decision(game_id uuid primary key,status text,opened_at timestamptz,closed_at timestamptz);',
'create table presidential_poll_decision_votes(game_id uuid,user_id uuid,created_at timestamptz);',
'create table municipal_mayor_elections(id uuid primary key,game_id uuid,status text,opened_at timestamptz,closed_at timestamptz);',
'create table municipal_mayor_ballots(election_id uuid,game_id uuid,voter_user_id uuid,created_at timestamptz);',
'create table game_final_surveys(game_id uuid,user_id uuid,word_count int,submitted_at timestamptz);',
'create table stage_debriefs(game_id uuid,user_id uuid,stage_no int,created_at timestamptz,updated_at timestamptz);',
'create table private.vsn2_authority_epoch(captured_at timestamptz);',
'create table private.vsn2_authority_events(id bigint generated always as identity,game_id uuid,user_id uuid,source text,observed_at timestamptz,state jsonb);',
'create index on private.vsn2_authority_events(game_id,user_id,observed_at,id);',
'create table game_stages(game_id uuid,stage_no int,status text,completed_at timestamptz,opened_at timestamptz);',
'create table party_chair_ballots(game_id uuid,party_id uuid,voter_id uuid,voted_at timestamptz);',
'create table government_sessions(id uuid,game_id uuid,stage_no int,agenda_approved_by uuid,agenda_approved_at timestamptz);',
'create table state_programs(id uuid,game_id uuid,government_vote_id uuid,signed_by uuid,signed_at timestamptz);',
'create table game_votes(id uuid,game_id uuid,stage_no int,status text,procedure_key text,result_code text,result_quorum_met boolean,closed_at timestamptz);',
'create table presidential_election_schedule(game_id uuid,updated_at timestamptz);',
'create table presidential_addresses(id uuid,game_id uuid,stage_no int,status text,published_at timestamptz);',
'create table formal_documents(id uuid,game_id uuid,stage_no int,author_id uuid,metadata jsonb);',
'create table formal_document_history(document_id uuid,game_id uuid,actor_id uuid,action text,created_at timestamptz);',
'create table government_program_speaker_questions(id uuid,game_id uuid,session_id uuid,answered_by uuid,answered_at timestamptz,answer_text text);',
'create table institution_meeting_records(game_id uuid,stage_no int,institution_key text,agenda_approved_by uuid,agenda_approved_at timestamptz);',
take(src,/create function private\.vsn2_verified_special_duties[\s\S]*?\$special\$;/i),
take(src,/create function private\.vsn2_missing_timely_debrief[\s\S]*?\$missing\$;/i),
take(tracked,/create function private\.vsn2_student_eligible_throughout[\s\S]*?\$eligible\$;/i),
take(rollout,/create or replace function private\.vsn2_tracked_duty_statuses[\s\S]*?\$function\$;/i),
take(rubric,/create function private\.vsn2_rubric_total[\s\S]*?\$rubric\$;/i),
take(rubric,/create function private\.vsn2_proposed_normalized_total[\s\S]*?\$normalize\$;/i),
"insert into private.vsn2_authority_epoch values ('"+start+"');",
"insert into game_stages values ('"+game+"',16,'completed','"+end+"','"+start+"'),('"+game+"',1,'completed','"+end+"','"+start+"');",
"create table private.vsn2_rollout(singleton boolean primary key,activated_at timestamptz);insert into private.vsn2_rollout values(true,'"+middle+"');",
take(rollout,/create function private\.vsn2_stage_is_active[\s\S]*?\$active\$;/i),
take(rollout,/create function private\.vsn2_review_after_cutoff[\s\S]*?\$cutoff\$;/i),
"insert into game_stages values ('"+game+"',2,'completed','"+end+"','"+middle+"'),('"+game+"',3,'open',null,'"+middle+"');",

"insert into presidential_election_schedule values ('"+game+"','"+start+"');",
"insert into office_elections values ('"+election+"','"+game+"',4,'personal','finished','"+start+"','"+end+"');",
"insert into presidential_student_system_result values ('"+game+"','"+end+"');",
"insert into presidential_poll_decision values ('"+game+"','closed','"+start+"','"+end+"');",
"insert into municipal_mayor_elections values ('"+mayor+"','"+game+"','closed','"+start+"','"+end+"');",
...Array.from({length:100},(_,i)=>{const u=uid(i+1);return [
"insert into private.vsn2_authority_events(game_id,user_id,source,observed_at,state) values ('"+game+"','"+u+"','member','"+start+"','{\"kind\":\"student\",\"archived_at\":null}');",
"insert into party_chair_ballots values ('"+game+"','"+election+"','"+u+"','"+middle+"');",
"insert into office_ballots values ('"+election+"','"+game+"','"+u+"',1,'"+middle+"');",
"insert into presidential_student_system_votes values ('"+game+"','"+u+"','"+middle+"',null);",
"insert into presidential_poll_decision_votes values ('"+game+"','"+u+"','"+middle+"');",
"insert into municipal_mayor_ballots values ('"+mayor+"','"+game+"','"+u+"','"+middle+"');",
"insert into game_final_surveys values ('"+game+"','"+u+"',300,'"+middle+"');",
i%2===0?"insert into stage_debriefs values ('"+game+"','"+u+"',16,'2026-01-02T00:30:00Z',null);":""
].join('\n')}),
...Array.from({length:3},(_,i)=>"insert into private.vsn2_authority_events(game_id,user_id,source,observed_at,state) values ('"+game+"','"+uid(103+i)+"','member','"+(i===1?middle:start)+"','{\"kind\":\"student\",\"archived_at\":null}');"),
"insert into private.vsn2_authority_events(game_id,user_id,source,observed_at,state) values ('"+game+"','"+uid(105)+"','access','"+middle+"','{\"action\":\"blocked\"}');",
// Repeat a valid source and add late/foreign records; they may not increase count.
"insert into office_ballots values ('"+election+"','"+game+"','"+uid(1)+"',1,'"+middle+"');",
"insert into game_final_surveys values ('"+other+"','"+uid(1)+"',300,'"+middle+"');",
"insert into game_final_surveys values ('"+game+"','"+uid(101)+"',299,'"+middle+"'),('"+game+"','"+uid(102)+"',300,'2026-01-03T00:00:00Z');",
"insert into presidential_addresses values ('"+election+"','"+game+"',10,'published','"+middle+"');",
"insert into formal_documents values ('"+mayor+"','"+game+"',10,'"+uid(1)+"','"+JSON.stringify({presidential_address_id:election,approved_by:uid(1),document_kind:'presidential_address'})+"');",
"insert into formal_document_history values ('"+mayor+"','"+game+"','"+uid(1)+"','Зарегистрировано послание Президента','"+middle+"');",
"insert into government_sessions values ('"+election+"','"+game+"',11,null,null);",
"insert into government_program_speaker_questions values ('"+mayor+"','"+game+"','"+election+"','"+uid(1)+"','"+middle+"','Ответ'),('"+other+"','"+game+"','"+election+"','"+uid(2)+"','2026-01-03T00:00:00Z','Поздний ответ');",
"insert into institution_meeting_records values ('"+game+"',12,'gd','"+uid(1)+"','"+middle+"'),('"+other+"',12,'gd','"+uid(2)+"','"+middle+"');"
].join('\n');
const exercise=i=> "select jsonb_build_object('counts',(select jsonb_agg(jsonb_array_length(private.vsn2_tracked_duty_statuses('"+game+"','"+uid(i)+"',n,'"+start+"','"+end+"')) order by n) from generate_series(1,16)n),'missing',private.vsn2_missing_timely_debrief('"+game+"','"+uid(i)+"',16,'"+end+"'),'rubric',private.vsn2_rubric_total('[2,1,0,2,1]'),'total',private.vsn2_proposed_normalized_total(1,1,1,1,1,1,false,false,false));";
(async()=>{await sql(fixture);assert.equal(await sql("select private.vsn2_review_after_cutoff('"+game+"',1,'completed'),private.vsn2_review_after_cutoff('"+game+"',2,'completed'),private.vsn2_review_after_cutoff('"+game+"',3,'open'),private.vsn2_stage_is_active('"+other+"',2);"),'f|t|f|f');const began=performance.now();const result=await Promise.all(Array.from({length:100},async(_,i)=>{const t=performance.now();const x=JSON.parse(await sql(exercise(i+1)));assert.deepEqual(x.counts,i===0?[1,0,0,1,0,2,0,0,0,1,1,1,0,1,0,1]:[1,0,0,1,0,2,0,0,0,0,0,0,0,1,0,1]);assert.equal(x.missing,i%2!==0);assert.equal(x.rubric,0.6);assert.equal(x.total,3);return performance.now()-t;}));for(const i of [101,102])assert.equal(await sql("select jsonb_array_length(private.vsn2_verified_special_duties('"+game+"','"+uid(i)+"',16,'"+start+"','"+end+"'));"),'0');for(const i of [103,104,105]){const x=JSON.parse(await sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(i)+"',16,'"+start+"','"+end+"');"));assert.deepEqual(x.map(d=>d.status),i===103?['unfulfilled']:[]);}const missed=JSON.parse(await sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(103)+"',6,'"+start+"','"+end+"');"));assert.deepEqual(missed.map(d=>d.status),['unfulfilled','unfulfilled']);result.sort((a,b)=>a-b);console.log(JSON.stringify({connections:100,stageChecks:1600,totalMs:Math.round(performance.now()-began),p95Ms:Math.round(result[94]),scope:'real SQL helpers, isolated synthetic data, not full gameplay'}));})().catch(e=>{console.error(e);process.exitCode=1});
