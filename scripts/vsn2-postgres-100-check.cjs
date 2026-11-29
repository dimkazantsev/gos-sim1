'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),{spawn}=require('node:child_process'),{performance}=require('node:perf_hooks');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.GOS_VSN2_QA,'LOCAL-100');
assert.equal(process.env.PGHOST,'127.0.0.1');
assert.equal(process.env.PGDATABASE,'vsn2_fixture');
const env={...process.env,PGCONNECT_TIMEOUT:'12',PGOPTIONS:'-c statement_timeout=30000'};
const src=fs.readFileSync('supabase/migrations/20261129140000_vsn2_verified_personal_duties.sql','utf8');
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
take(src,/create function private\.vsn2_verified_special_duties[\s\S]*?\$special\$;/i),
take(src,/create function private\.vsn2_missing_timely_debrief[\s\S]*?\$missing\$;/i),
take(rubric,/create function private\.vsn2_rubric_total[\s\S]*?\$rubric\$;/i),
take(rubric,/create function private\.vsn2_proposed_normalized_total[\s\S]*?\$normalize\$;/i),
"insert into office_elections values ('"+election+"','"+game+"',4,'personal','finished','"+start+"','"+end+"');",
"insert into presidential_student_system_result values ('"+game+"','"+end+"');",
"insert into presidential_poll_decision values ('"+game+"','closed','"+start+"','"+end+"');",
"insert into municipal_mayor_elections values ('"+mayor+"','"+game+"','closed','"+start+"','"+end+"');",
...Array.from({length:100},(_,i)=>{const u=uid(i+1);return [
"insert into office_ballots values ('"+election+"','"+game+"','"+u+"',1,'"+middle+"');",
"insert into presidential_student_system_votes values ('"+game+"','"+u+"','"+middle+"',null);",
"insert into presidential_poll_decision_votes values ('"+game+"','"+u+"','"+middle+"');",
"insert into municipal_mayor_ballots values ('"+mayor+"','"+game+"','"+u+"','"+middle+"');",
"insert into game_final_surveys values ('"+game+"','"+u+"',300,'"+middle+"');",
i%2===0?"insert into stage_debriefs values ('"+game+"','"+u+"',16,'2026-01-02T00:30:00Z',null);":""
].join('\n')}),
// Repeat a valid source and add late/foreign records; they may not increase count.
"insert into office_ballots values ('"+election+"','"+game+"','"+uid(1)+"',1,'"+middle+"');",
"insert into game_final_surveys values ('"+other+"','"+uid(1)+"',300,'"+middle+"');",
"insert into game_final_surveys values ('"+game+"','"+uid(101)+"',299,'"+middle+"'),('"+game+"','"+uid(102)+"',300,'2026-01-03T00:00:00Z');"
].join('\n');
const exercise=i=> "select jsonb_build_object('counts',(select jsonb_agg(jsonb_array_length(private.vsn2_verified_special_duties('"+game+"','"+uid(i)+"',n,'"+start+"','"+end+"')) order by n) from generate_series(1,16)n),'missing',private.vsn2_missing_timely_debrief('"+game+"','"+uid(i)+"',16,'"+end+"'),'rubric',private.vsn2_rubric_total('[2,1,0,2,1]'),'total',private.vsn2_proposed_normalized_total(1,1,1,1,1,1,false,false,false));";
(async()=>{await sql(fixture);const began=performance.now();const result=await Promise.all(Array.from({length:100},async(_,i)=>{const t=performance.now();const x=JSON.parse(await sql(exercise(i+1)));assert.deepEqual(x.counts,[0,0,0,1,0,2,0,0,0,0,0,0,0,1,0,1]);assert.equal(x.missing,i%2!==0);assert.equal(x.rubric,0.6);assert.equal(x.total,3);return performance.now()-t;}));for(const i of [101,102])assert.equal(await sql("select jsonb_array_length(private.vsn2_verified_special_duties('"+game+"','"+uid(i)+"',16,'"+start+"','"+end+"'));"),'0');result.sort((a,b)=>a-b);console.log(JSON.stringify({connections:100,stageChecks:1600,totalMs:Math.round(performance.now()-began),p95Ms:Math.round(result[94]),scope:'real SQL helpers, isolated synthetic data, not full gameplay'}));})().catch(e=>{console.error(e);process.exitCode=1});
