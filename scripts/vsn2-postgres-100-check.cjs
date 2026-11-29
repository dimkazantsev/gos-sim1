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
const ordering=fs.readFileSync('supabase/migrations/20261129190000_vsn2_pin_before_calculation.sql','utf8');
const proofs=fs.readFileSync('supabase/migrations/20261129200000_vsn2_personal_action_proofs.sql','utf8');
const negotiations=fs.readFileSync('supabase/migrations/20261130003000_vsn2_negotiation_evidence.sql','utf8');
const committee=fs.readFileSync('supabase/migrations/20261130004000_vsn2_committee_municipal_duties.sql','utf8');
const budget=fs.readFileSync('supabase/migrations/20261130005000_vsn2_budget_personal_duties.sql','utf8');
const teams=fs.readFileSync('supabase/migrations/20261130006000_vsn2_ministry_legislative_duties.sql','utf8');
const rubric=fs.readFileSync('supabase/migrations/20261129120000_vsn2_review_and_shadow_total.sql','utf8');
const take=(s,re)=>{const m=s.match(re);assert(m,'Production function missing');return m[0];};
function sql(s){return new Promise((resolve,reject)=>{const p=spawn('psql',['-X','-A','-t','-q','-v','ON_ERROR_STOP=1','-f','-'],{env});let out='',err='';p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.on('error',reject);p.on('close',n=>n===0?resolve(out.trim()):reject(Error(err.slice(-3000))));p.stdin.on('error',e=>{if(e.code!=='EPIPE')reject(e)});p.stdin.end(s);});}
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
'create table private.vsn2_authority_epoch(captured_at timestamptz,consequences_captured_at timestamptz);',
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
'create table formal_document_history(document_id uuid,game_id uuid,actor_id uuid,action text,created_at timestamptz not null default now());',
'create table government_program_speaker_questions(id uuid,game_id uuid,session_id uuid,answered_by uuid,answered_at timestamptz,answer_text text);',
'create table institution_meeting_records(game_id uuid,stage_no int,institution_key text,agenda_approved_by uuid,agenda_approved_at timestamptz);',

'alter table formal_documents add column workflow_key text;',
'alter table formal_document_history add column from_status text,add column to_status text;',
'alter table institution_meeting_records add column minutes_approved_by uuid,add column minutes_approved_at timestamptz,add column minutes_document_id uuid;',
'create table parliamentary_election_rules(id uuid,game_id uuid,proposed_by uuid,created_at timestamptz,queued_at timestamptz);',
'create table regional_election_rules(id uuid,game_id uuid,proposed_by uuid,created_at timestamptz,queued_at timestamptz);',
'create table presidential_candidates(id uuid,game_id uuid,user_id uuid);',
'create table presidential_campaign_materials(id uuid,game_id uuid,candidate_id uuid,author_id uuid,created_at timestamptz);',
'create table government_nominations(id uuid,game_id uuid,stage_no int,office_kind text,office_key text,nominated_by uuid,created_at timestamptz,formal_document_id uuid,status text,appointment_document_id uuid,appointed_at timestamptz);',
'create table government_structures(game_id uuid,proposed_by uuid,reviewed_by uuid,status text,submitted_at timestamptz,reviewed_at timestamptz,formal_document_id uuid);',
'create table budget_transfer_requests(id uuid,game_id uuid,created_by uuid,event_case_id uuid,document_id uuid,created_at timestamptz);',
'create table game_crises(id uuid,game_id uuid,stage_no int);',
'create table crisis_responses(id uuid,game_id uuid,crisis_id uuid,user_id uuid,status text,reviewed_by uuid,created_at timestamptz,reviewed_at timestamptz);',
take(src,/create function private\.vsn2_verified_special_duties[\s\S]*?\$special\$;/i),
take(src,/create function private\.vsn2_missing_timely_debrief[\s\S]*?\$missing\$;/i),
take(tracked,/create function private\.vsn2_student_eligible_throughout[\s\S]*?\$eligible\$;/i),
'create table private.vsn2_personal_action_proofs(game_id uuid,stage_no int,user_id uuid,duty_key text,label text,alias text,occurred_at timestamptz not null default now(),primary key(game_id,stage_no,user_id,duty_key));',
take(proofs,/create function private\.vsn2_role_unrestricted_throughout[\s\S]*?\$restriction\$;/i),
take(teams,/create or replace function private\.vsn2_tracked_duty_statuses[\s\S]*?\$function\$;/i),
take(rubric,/create function private\.vsn2_rubric_total[\s\S]*?\$rubric\$;/i),
take(rubric,/create function private\.vsn2_proposed_normalized_total[\s\S]*?\$normalize\$;/i),
"insert into private.vsn2_authority_epoch values ('"+start+"','"+start+"');",
"insert into game_stages values ('"+game+"',16,'completed','"+end+"','"+start+"'),('"+game+"',1,'completed','"+end+"','"+start+"');",
"create table private.vsn2_rollout(singleton boolean primary key,activated_at timestamptz);insert into private.vsn2_rollout values(true,null);",
"create table private.vsn2_stage_versions(game_id uuid,stage_no int,formula_version smallint,pinned_at timestamptz default clock_timestamp(),primary key(game_id,stage_no));",
"insert into private.vsn2_stage_versions(game_id,stage_no,formula_version) select game_id,stage_no,1 from game_stages;",
take(rollout,/create function private\.vsn2_pin_stage_version[\s\S]*?\$pin\$;/i),
take(rollout,/create trigger vsn2_pin_stage_version[\s\S]*?execute function private\.vsn2_pin_stage_version\(\);/i),
ordering,
take(rollout,/create function private\.vsn2_stage_is_active[\s\S]*?\$active\$;/i),
take(rollout,/create function private\.vsn2_review_after_cutoff[\s\S]*?\$cutoff\$;/i),
"insert into game_stages values ('"+game+"',2,'completed','"+end+"','"+middle+"');",
"update private.vsn2_rollout set activated_at='"+middle+"';",
"create function private.fixture_calculation() returns trigger language plpgsql as $qa_order$begin if new.status='open' and new.stage_no=3 and not private.vsn2_stage_is_active(new.game_id,new.stage_no) then raise exception 'Formula must be pinned before calculation';end if;return new;end;$qa_order$;",
"create trigger trg_vsn_stage_status after update of status on game_stages for each row execute function private.fixture_calculation();",
"insert into game_stages values ('"+game+"',3,'locked',null,null);",
"update game_stages set status='open',opened_at='"+middle+"' where stage_no=3;",
"insert into game_stages values ('"+game+"',4,'completed','"+end+"','"+middle+"');",
"update game_stages set status='open',opened_at='"+end+"' where stage_no=2;",
"update game_stages set status='completed' where stage_no=2;",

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

"insert into parliamentary_election_rules values ('"+election+"','"+game+"','"+uid(1)+"','"+middle+"','"+middle+"'),('"+mayor+"','"+game+"','"+uid(1)+"','"+middle+"','"+middle+"'),('"+other+"','"+game+"','"+uid(2)+"','"+middle+"',null);",
"insert into regional_election_rules values ('"+election+"','"+game+"','"+uid(1)+"','"+middle+"','"+middle+"'),('"+mayor+"','"+other+"','"+uid(1)+"','"+middle+"','"+middle+"');",
"insert into presidential_candidates values ('"+election+"','"+game+"','"+uid(1)+"');",
"insert into presidential_campaign_materials values ('"+election+"','"+game+"','"+election+"','"+uid(1)+"','"+middle+"'),('"+mayor+"','"+game+"','"+election+"','"+uid(1)+"','"+middle+"'),('"+other+"','"+game+"','"+election+"','"+uid(2)+"','"+middle+"');",
"insert into government_nominations(id,game_id,stage_no,office_kind,office_key,nominated_by,created_at,formal_document_id) values ('"+election+"','"+game+"',8,'prime_minister','prime_minister','"+uid(1)+"','"+middle+"',null),('"+mayor+"','"+game+"',9,'duma_minister','ministry_economic','"+uid(1)+"','"+middle+"',null),('"+other+"','"+game+"',9,'duma_minister','ministry_economic','"+uid(1)+"','"+middle+"',null),('"+other+"','"+game+"',8,'central_bank_chair','central_bank_chair','"+uid(1)+"','"+middle+"',null);",
"insert into private.vsn2_personal_action_proofs values ('"+game+"',6,'"+uid(1)+"','presidential_candidates:"+election+"','Личная подача','presidential_candidates:"+election+"','"+middle+"'),('"+game+"',10,'"+uid(1)+"','state_programs:"+election+":minister_review','Решение министра',null,'"+middle+"'),('"+game+"',14,'"+uid(1)+"','municipal_projects:"+election+":submission','Личное представление','municipal_projects:"+election+"','"+middle+"'),('"+other+"',10,'"+uid(2)+"','state_programs:"+election+":minister_review','Чужая игра',null,'"+middle+"');",
"insert into private.vsn2_authority_events(game_id,user_id,source,observed_at,state) values ('"+game+"','"+uid(106)+"','member','"+start+"','{\"kind\":\"student\",\"archived_at\":null}'),('"+game+"','"+uid(106)+"','consequence','"+middle+"','{\"status\":\"suspended\",\"until_at\":null}');",
"insert into government_structures values ('"+game+"','"+uid(1)+"','"+uid(1)+"','approved','"+middle+"','"+middle+"',null);",
"insert into institution_meeting_records(game_id,stage_no,institution_key,minutes_approved_by,minutes_approved_at,minutes_document_id) values ('"+game+"',5,'gd','"+uid(1)+"','"+middle+"','"+mayor+"');",
"insert into formal_documents(id,game_id,stage_no,author_id,workflow_key) values ('"+election+"','"+game+"',12,'"+uid(2)+"','bill'),('"+other+"','"+game+"',13,'"+uid(2)+"','budget');",
"insert into formal_document_history(document_id,game_id,actor_id,action,created_at,from_status,to_status) values ('"+election+"','"+game+"','"+uid(1)+"','Направлен в профильный комитет','"+middle+"','registered','committee');",
"insert into budget_transfer_requests values ('"+election+"','"+game+"','"+uid(1)+"',null,'"+other+"','"+middle+"'),('"+mayor+"','"+game+"','"+uid(2)+"','"+election+"','"+other+"','"+middle+"');",
"insert into game_crises values ('"+election+"','"+game+"',15);",
"insert into crisis_responses values ('"+election+"','"+game+"','"+election+"','"+uid(1)+"','reviewed','"+uid(100)+"','"+middle+"','"+middle+"'),('"+mayor+"','"+game+"','"+election+"','"+uid(2)+"','submitted',null,'"+middle+"',null);",
"insert into institution_meeting_records values ('"+game+"',12,'gd','"+uid(1)+"','"+middle+"'),('"+other+"',12,'gd','"+uid(2)+"','"+middle+"');"
].join('\n');
// Exercise the production negotiation RPCs against an isolated fixture.
async function checkNegotiations(){
 const partyA='00000000-0000-4000-8000-000000000010',partyB='00000000-0000-4000-8000-000000000011';
 const asUser=(i,statement)=>"select set_config('request.jwt.claim.sub','"+uid(i)+"',false);"+statement;
 await sql([
 "create schema auth;create function auth.uid() returns uuid language sql stable as $qa$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$qa$;",
 "alter table game_stages add column deadline timestamptz;",
 "alter table game_votes add column voting_mode text;",
 "create table game_members(game_id uuid,user_id uuid,kind text,roster_archived_at timestamptz);",
 "create table game_parties(id uuid primary key,game_id uuid,leader_user_id uuid);",
 "create table party_agreements(id uuid primary key default gen_random_uuid(),game_id uuid,proposer_party_id uuid,counterparty_party_id uuid,title text,terms text,target_vote_id uuid,proposer_choice text,counterparty_choice text,created_by uuid,created_at timestamptz default now(),status text default 'proposed',accepted_by uuid,accepted_at timestamptz,resolved_at timestamptz);",
 "create table game_events(game_id uuid,round_no int,category text,severity text,title text,body text,created_by uuid);",
 "create function private.is_game_member(g uuid) returns boolean language sql stable as $qa$select exists(select 1 from game_members where game_id=g and user_id=auth.uid())$qa$;",
 "create function private.is_game_teacher(g uuid) returns boolean language sql stable as $qa$select exists(select 1 from game_members where game_id=g and user_id=auth.uid() and kind='teacher')$qa$;",
 "create function private.party_led_by(g uuid,u uuid) returns uuid language sql stable as $qa$select id from game_parties where game_id=g and leader_user_id=u$qa$;",
 "create function private.role_is_available(g uuid,u uuid) returns boolean language sql stable as $qa$select u<>'"+uid(4)+"'::uuid$qa$;",
 take(proofs,/create function private\.vsn2_record_personal_action[\s\S]*?\$record\$;/i),
 "alter table private.vsn2_personal_action_proofs add constraint vsn2_personal_action_proofs_stage_no_check check(stage_no in (1,6,10,14));",
 negotiations,
 "create table institution_units(id uuid primary key,game_id uuid,unit_kind text,head_user_id uuid,mandate_capacity int);",
 "create table institution_assignments(id uuid primary key default gen_random_uuid(),game_id uuid,unit_id uuid,unit_kind text,user_id uuid,party_id uuid,mandates_allocated int,created_by uuid,created_at timestamptz default now(),assignment_role text,unique(unit_id,user_id));",
 "create function private.is_game_observer(g uuid) returns boolean language sql stable as $qa$select false$qa$;",
 "create function private.member_party_id(g uuid,u uuid) returns uuid language sql stable as $qa$select id from game_parties where game_id=g and leader_user_id=u$qa$;",
 "create function private.gd_member_capacity(g uuid,u uuid) returns integer language sql stable as $qa$select 10$qa$;",
 "create function public.get_committee_matrix(g uuid) returns jsonb language sql stable as $qa$select coalesce(jsonb_agg(jsonb_build_object('unit_id',u.id,'party_id',p.id,'quota',10)),'[]'::jsonb) from institution_units u join game_parties p using(game_id) where u.game_id=g$qa$;",
 "alter table game_members add column role_title text;",
 "alter table municipal_mayor_elections add column winner_user_id uuid;",
 "create table municipal_districts(id uuid primary key,game_id uuid,title text,head_user_id uuid);",
 "create table municipal_district_members(game_id uuid,district_id uuid,user_id uuid,assignment_role text,created_by uuid);",
 committee,
  "alter table formal_documents add column doc_type text,add column status_code text,add column current_owner_key text,add column body_text text;",
  "alter table game_votes add column formal_document_id uuid;",
  "alter table formal_document_history add column from_owner text,add column to_owner text,add column note text;",
  "create table budget_law_amendment_packs(document_id uuid,status text);",
  "create table budget_law_amendments(id uuid primary key default gen_random_uuid(),game_id uuid,document_id uuid,author_id uuid,subject_key text,title text,rationale text,competence_note text,from_section text,to_section text,amount numeric,source_revision int,source_calculation jsonb,source_body_text text);",
  "create table budget_preliminary_reviews(document_id uuid primary key,game_id uuid,documents_compliant boolean,sent_to_all_committees boolean,accounts_chamber_reviewed boolean,committee_conclusion text,decision text,note text,updated_by uuid,updated_at timestamptz);",
  "create function private.lock_budget_actor(g uuid) returns void language plpgsql as $qa$begin if not private.is_game_member(g) then raise exception 'No access';end if;end;$qa$;",
  "create function private.budget_law_subject_available(g uuid,s text) returns boolean language sql stable as $qa$select private.is_game_member(g) and s='gd_deputy' and (auth.uid()='"+uid(1)+"'::uuid or private.is_game_teacher(g))$qa$;",
  "create function private.ensure_budget_law_first_reading(d uuid) returns void language plpgsql as $qa$begin return;end;$qa$;",
  "create function private.preview_budget_law_reallocation(a jsonb,b jsonb,c text,d text,e numeric) returns jsonb language sql as $qa$select '{}'::jsonb$qa$;",
  "create function private.can_review_budget_preliminary(d uuid,u uuid) returns boolean language sql stable as $qa$select u='"+uid(1)+"'::uuid or u='"+uid(3)+"'::uuid$qa$;",
  budget,
 "create table party_member_mandates(game_id uuid,user_id uuid,base_mandates int);",
 "create function private.game_role(g uuid,u uuid) returns text language sql stable as $qa$select 'minister'::text$qa$;",
 "create function private.has_effective_role_like(g uuid,u uuid,p text[]) returns boolean language sql stable as $qa$select false$qa$;",
 teams,
 "insert into game_members values ('"+game+"','"+uid(1)+"','student',null),('"+game+"','"+uid(2)+"','student',null),('"+game+"','"+uid(3)+"','teacher',null),('"+game+"','"+uid(4)+"','student',null);",
 "insert into game_parties values ('"+partyA+"','"+game+"','"+uid(1)+"'),('"+partyB+"','"+game+"','"+uid(2)+"');"
 ].join('\n'));
 await sql("insert into private.vsn2_authority_events(game_id,user_id,source,observed_at,state) values ('"+game+"','"+uid(3)+"','member',now(),jsonb_build_object('kind','teacher','archived_at',null));");
 const propose="select public.propose_party_agreement('"+game+"','"+partyB+"','Договор','Согласованные условия');";
 const first=(await sql(asUser(1,propose))).split('\n').pop();
 const second=(await sql(asUser(1,propose))).split('\n').pop();
 await assert.rejects(sql(asUser(3,propose)));
 await assert.rejects(sql(asUser(4,propose)));
 await assert.rejects(sql(asUser(1,"select public.respond_party_agreement('"+first+"',true);")));
 await sql(asUser(2,"select public.respond_party_agreement('"+first+"',true);"));
 await sql(asUser(2,"select public.respond_party_agreement('"+second+"',false);"));
 await assert.rejects(sql(asUser(2,"select public.respond_party_agreement('"+first+"',true);")));
 for(const i of [1,2]){
  const data=JSON.parse(await sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(i)+"',3,now()-interval '1 hour',now());"));
  assert.equal(data.length,1);assert.equal(data[0].key,'party_agreements:negotiation');assert.equal(data[0].status,'fulfilled');
  assert.deepEqual(data[0].aliases,['party_agreements:'+first,'party_agreements:'+second].sort());
 }
 // A pinned old stage must not acquire new proof even if the action is valid.
 await sql("update private.vsn2_stage_versions set formula_version=1 where game_id='"+game+"' and stage_no=3;");
 await sql(asUser(1,propose));
 assert.equal(await sql("select count(*) from private.vsn2_personal_action_proofs where game_id='"+game+"' and stage_no=3;"),'4');
 await sql("update private.vsn2_stage_versions set formula_version=2 where game_id='"+game+"' and stage_no=3;");
 // Verify that the helper cannot be used to forge direct evidence by a blocked student.
 await sql(asUser(4,"select private.vsn2_record_personal_action('"+game+"',3,'forbidden','Запрещено');"));
 assert.equal(await sql("select count(*) from private.vsn2_personal_action_proofs where game_id='"+game+"' and stage_no=3;"),'4');
 console.log('Negotiation RPC: role, rejection/acceptance, duplicate aliases, version 1 and restricted member verified');
 // Close the synthetic negotiation stage and open the new, version-2 formation stage.
 await sql("update game_stages set status='completed' where stage_no=3;update private.vsn2_stage_versions set formula_version=2 where stage_no=4;update game_stages set status='open',opened_at=now()-interval '1 minute' where stage_no=4;");
 const unit='00000000-0000-4000-8000-000000000020',district='00000000-0000-4000-8000-000000000021';
 await sql("insert into institution_units values ('"+unit+"','"+game+"','committee','"+uid(1)+"',90);");
 const allocate=(who,amount)=>"select public.allocate_committee_mandates('"+unit+"','"+uid(who)+"',"+amount+");";
 await assert.rejects(sql(asUser(2,allocate(1,5))));
 await sql(asUser(1,allocate(2,5)));
 await sql(asUser(1,allocate(2,6)));
 await sql(asUser(3,allocate(1,2)));
 const duties=(stage,i)=>sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(i)+"',"+stage+",now()-interval '1 hour',now());").then(JSON.parse);
 assert.equal((await duties(4,1)).filter(x=>x.key==='committee_formation:allocation').length,1);
 assert.equal((await duties(4,2)).filter(x=>x.key==='committee_formation:allocation').length,0);
 assert.equal((await duties(4,3)).filter(x=>x.key==='committee_formation:allocation').length,0);
 await sql("update game_stages set status='completed' where stage_no=4;insert into game_stages(game_id,stage_no,status,opened_at) values ('"+game+"',14,'open',now()-interval '1 minute');update municipal_mayor_elections set status='finished',winner_user_id='"+uid(1)+"' where id='"+mayor+"';insert into municipal_districts values ('"+district+"','"+game+"','Район',null);");
 const appoint="select public.appoint_municipal_district_head('"+district+"','"+uid(2)+"');";
 await assert.rejects(sql(asUser(2,appoint)));
 await sql(asUser(1,appoint));await sql(asUser(1,appoint));await sql(asUser(3,appoint));
 assert.equal((await duties(14,1)).filter(x=>x.key==='municipal_districts:head_appointment').length,1);
 assert.equal((await duties(14,2)).filter(x=>x.key==='municipal_districts:head_appointment').length,0);
 assert.equal((await duties(14,3)).filter(x=>x.key==='municipal_districts:head_appointment').length,0);
 await sql("insert into formal_document_history(document_id,game_id,actor_id,action,created_at,from_status,to_status) values ('"+election+"','"+game+"','"+uid(1)+"','Заключение комитета зафиксировано и документ передан далее',now(),'committee','council'),('"+election+"','"+game+"','"+uid(1)+"','Заключение комитета: вернуть на доработку',now(),'committee','revision'),('"+election+"','"+game+"','"+uid(2)+"','Заключение комитета: рекомендовано отклонить',now(),'registered','rejected');");
 const conclusion=(await duties(12,1)).find(x=>x.key==='bill_committee_conclusion:'+election);
 assert(conclusion);assert.equal(conclusion.aliases.length,2);
 assert.equal((await duties(12,2)).filter(x=>x.key==='bill_committee_conclusion:'+election).length,0);
 console.log('Committee formation, mayor appointment and bill conclusion: actor attribution, duplicate prevention and unauthorized paths verified');
 await sql("update game_stages set status='completed' where stage_no=14;insert into game_stages(game_id,stage_no,status,opened_at) values ('"+game+"',13,'open',now()-interval '1 minute');update formal_documents set doc_type='federal_budget',status_code='amendments',current_owner_key='gd_council',metadata='{}'::jsonb where id='"+other+"';");
 const amendment="select public.submit_budget_law_amendment('"+other+"',1,'gd_deputy','Поправка','Обоснование перераспределения расходов бюджета','a','b',1);";
 await assert.rejects(sql(asUser(2,amendment)));
 const a=(await sql(asUser(1,amendment))).split('\n').pop(),b=(await sql(asUser(1,amendment))).split('\n').pop();
 await sql(asUser(3,amendment));
 const review=(decision,conclusion)=>"select public.save_budget_preliminary_review('"+other+"',true,true,true,'"+conclusion+"','"+decision+"');";
 await assert.rejects(sql(asUser(2,review('accept','Подготовлено заключение'))));
 await sql(asUser(1,review('draft','Подготовлено заключение')));
 assert.equal((await duties(13,1)).filter(x=>x.key.startsWith('budget_preliminary_reviews:')).length,0);
 await assert.rejects(sql(asUser(1,review('accept','Кратко'))));
 await sql(asUser(1,review('accept','Подготовлено заключение')));
 await sql(asUser(3,review('return','Заключение преподавателя')));
 const actual=(await duties(13,1));
 const amendments=actual.find(x=>x.key==='budget_law_amendments:submission');
 assert(amendments);assert.deepEqual(amendments.aliases,['budget_law_amendments:'+a,'budget_law_amendments:'+b,'formal_document_history:'+other+':внесена бюджетная поправка ко ii чтению'].sort());
 assert.equal(actual.filter(x=>x.key==='budget_preliminary_reviews:'+other).length,1);
 for(const i of [2,3])assert.equal((await duties(13,i)).filter(x=>x.key.startsWith('budget_law_amendments:')||x.key.startsWith('budget_preliminary_reviews:')).length,0);
 console.log('Budget amendment and preliminary review: authorized actor, draft exclusion, deduplication, teacher overwrite and unauthorized actor verified');
 await sql("update game_stages set status='completed' where stage_no=13;insert into game_stages(game_id,stage_no,status,opened_at) values ('"+game+"',9,'open',now()-interval '1 minute');update institution_units set unit_kind='ministry' where id='"+unit+"';");
 const teamAssignment="select public.assign_institution_member('"+unit+"','"+uid(2)+"');";
 await assert.rejects(sql(asUser(2,teamAssignment)));
 await sql(asUser(1,teamAssignment));await sql(asUser(1,teamAssignment));await sql(asUser(3,teamAssignment));
 assert.equal((await duties(9,1)).filter(x=>x.key==='ministry_team:formation').length,1);
 for(const i of [2,3])assert.equal((await duties(9,i)).filter(x=>x.key==='ministry_team:formation').length,0);
 await sql("insert into formal_document_history(document_id,game_id,actor_id,action,from_status,to_status) values ('"+election+"','"+game+"','"+uid(1)+"','Внесена поправка ко II чтению','amendments','amendments'),('"+election+"','"+game+"','"+uid(1)+"','Внесена поправка ко II чтению','reading2','reading2'),('"+election+"','"+game+"','"+uid(1)+"','Субъект инициативы направил отзыв','committee','committee'),('"+election+"','"+game+"','"+uid(2)+"','Внесена поправка ко II чтению','registered','registered');");
 const legislative=await duties(12,1);
 assert.equal(legislative.filter(x=>x.key==='bill_amendments:'+election).length,1);
 assert.equal(legislative.filter(x=>x.key==='bill_reviews:'+election).length,1);
 assert.equal((await duties(12,2)).filter(x=>x.key==='bill_amendments:'+election).length,0);
 console.log('Ministry formation and legislative actions: actor attribution and deduplication verified');
}
const exercise=i=> "select jsonb_build_object('counts',(select jsonb_agg(jsonb_array_length(private.vsn2_tracked_duty_statuses('"+game+"','"+uid(i)+"',n,'"+start+"','"+end+"')) order by n) from generate_series(1,16)n),'missing',private.vsn2_missing_timely_debrief('"+game+"','"+uid(i)+"',16,'"+end+"'),'rubric',private.vsn2_rubric_total('[2,1,0,2,1]'),'total',private.vsn2_proposed_normalized_total(1,1,1,1,1,1,false,false,false));";
(async()=>{await sql(fixture);assert.equal(await sql("select private.vsn2_review_after_cutoff('"+game+"',1,'completed'),private.vsn2_review_after_cutoff('"+game+"',2,'completed'),private.vsn2_review_after_cutoff('"+game+"',3,'open'),private.vsn2_review_after_cutoff('"+game+"',4,'completed'),private.vsn2_stage_is_active('"+other+"',2);"),'f|f|f|t|f');assert.equal(await sql("select string_agg(stage_no::text||':'||formula_version::text,',' order by stage_no) from private.vsn2_stage_versions;"),'1:1,2:1,3:2,4:2,16:1');const began=performance.now();const result=await Promise.all(Array.from({length:100},async(_,i)=>{const t=performance.now();const x=JSON.parse(await sql(exercise(i+1)));assert.deepEqual(x.counts,i===0?[1,1,1,1,1,3,1,4,1,2,1,2,1,2,1,1]:[1,0,0,1,0,2,0,0,0,0,0,0,0,1,0,1]);assert.equal(x.missing,i%2!==0);assert.equal(x.rubric,0.6);assert.equal(x.total,3);return performance.now()-t;}));for(const i of [101,102])assert.equal(await sql("select jsonb_array_length(private.vsn2_verified_special_duties('"+game+"','"+uid(i)+"',16,'"+start+"','"+end+"'));"),'0');for(const i of [103,104,105]){const x=JSON.parse(await sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(i)+"',16,'"+start+"','"+end+"');"));assert.deepEqual(x.map(d=>d.status),i===103?['unfulfilled']:[]);}const missed=JSON.parse(await sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(103)+"',6,'"+start+"','"+end+"');"));assert.deepEqual(missed.map(d=>d.status),['unfulfilled','unfulfilled']);const proposal=JSON.parse(await sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(1)+"',2,'"+start+"','"+end+"');"));assert.equal(proposal.length,1);assert.equal(proposal[0].aliases.length,2);const campaign=JSON.parse(await sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(1)+"',7,'"+start+"','"+end+"');"));assert.equal(campaign.length,1);assert.equal(campaign[0].aliases.length,2);const nominees=JSON.parse(await sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(1)+"',9,'"+start+"','"+end+"');"));assert.equal(nominees.length,1);assert.equal(nominees[0].aliases.length,2);const suspended=JSON.parse(await sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(106)+"',16,'"+start+"','"+end+"');"));assert.equal(suspended.length,0);const p=JSON.parse(await sql("select private.vsn2_tracked_duty_statuses('"+game+"','"+uid(1)+"',10,'"+start+"','"+end+"');"));assert.ok(p.some(d=>d.key==='state_programs:'+election+':minister_review'));assert.equal(await sql("select private.vsn2_role_unrestricted_throughout('"+game+"','"+uid(106)+"','"+start+"','"+end+"');"),'f');result.sort((a,b)=>a-b);await checkNegotiations();console.log(JSON.stringify({connections:100,stageChecks:1600,totalMs:Math.round(performance.now()-began),p95Ms:Math.round(result[94]),scope:'real SQL helpers, isolated synthetic data, not full gameplay'}));})().catch(e=>{console.error(e);process.exitCode=1});
