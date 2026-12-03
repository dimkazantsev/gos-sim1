/* Test the real in-memory party-read cache with 100 isolated browser identities.
 * Synthetic Supabase queries only; no external network or production mutation. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const source=fs.readFileSync('components/game/useRepublicGame.ts','utf8');
const from=source.indexOf(' function invalidatePartyRows(){');
const to=source.indexOf(' const assetSignatures=',from);
assert(from>0&&to>from,'Scoped party cache must be present');
const compiled=ts.transpileModule(source.slice(from,to),{
 compilerOptions:{module:ts.ModuleKind.None,target:ts.ScriptTarget.ES2022}
}).outputText;
assert(source.includes("channel.on('broadcast',{event:'game_parties_changed'}")&&
 source.includes("if(!currentConnection()||payload.payload?.table!=='game_parties')return;")&&
 source.includes("invalidatePartyRows();\n   dirtyTables.add('game_parties');"),
 'Authorised game-party Broadcast must invalidate cached rows without full-row push');
assert.match(source,/async function refresh\([^\n]*\)\s*\{\s*invalidatePartyRows\(\)/,'Manual refresh must invalidate the presentation cache before reading');
assert(source.includes("channel.on('broadcast',{event:'ballots_changed'}")&&source.includes("if(openVotes.length)reconcileTables.add('vote_ballots')"),'Votes use private push with sparse missed-event fallback');
const simulate=async i=>{
 let clock=1000000,requests=0;
 const ctx={
  PRESENTATION_CACHE_TTL_MS:600000,
  gameId:'game-1',authUser:{current:'student-'+i},readEpoch:{current:2},
  partyReadState:{current:{scope:'',lastSuccessAt:0,rows:null,full:false,inflight:null,inflightFull:false}},
  activeViewRef:{current:'dashboard'},PARTY_LIST_COLUMNS:'id,game_id',normalizePartyRows:rows=>rows,
  Date:{now:()=>clock},
  limitedCoreRead:async query=>await query,
  supabase:{from(table){assert.equal(table,'game_parties');requests++;
   const builder={select(){return this},eq(){return this},order(){return this},
    then(resolve,reject){return Promise.resolve({data:[{id:'party-'+requests,game_id:ctx.gameId}],error:null}).then(resolve,reject)}};
   return builder;
  }}
 };
 vm.runInNewContext(compiled+'\nthis.loadCachedParties=loadCachedParties;this.invalidatePartyRows=invalidatePartyRows;',ctx);
 const cached=ctx.loadCachedParties;
 await Promise.all(Array.from({length:12},()=>cached()));
 assert.equal(requests,1,'Concurrent components use one party read');
 for(let j=0;j<20;j++)await cached();
 assert.equal(requests,1,'Repeated page visits reuse the authorized party snapshot');
 clock+=599999;await cached();assert.equal(requests,1,'Cached for the full 10-minute TTL');
 clock+=1;await cached();assert.equal(requests,2,'Expired cache fetches a fresh snapshot');
 ctx.invalidatePartyRows();await cached();assert.equal(requests,3,'Realtime invalidation refreshes early');
 ctx.authUser.current='different-user-'+i;await cached();assert.equal(requests,4,'Never reuse another user\'s RLS result');
 ctx.gameId='game-2';await cached();assert.equal(requests,5,'Never reuse another room\'s parties');
 ctx.readEpoch.current++;await cached();assert.equal(requests,6,'Role epoch changes invalidate the cache');
 return requests;
};
Promise.all(Array.from({length:100},(_,i)=>simulate(i))).then(counts=>{
 assert.equal(counts.reduce((a,b)=>a+b,0),600);
 console.log('PASS: 100 synthetic browsers: per-user 10m TTL, 1200 simultaneous => 100 party reads, expiry, realtime, game, user and role isolation');
}).catch(e=>{console.error(e);process.exitCode=1});
