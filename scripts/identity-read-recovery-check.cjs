'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
function load(path){
 const result=ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert(!result.diagnostics?.some(d=>d.category===ts.DiagnosticCategory.Error));
 const m={exports:{}};new Function('exports','module',result.outputText)(m.exports,m);return m.exports;
}
const {boundedIdentityRead}=load('components/game/boundedIdentityRead.ts');
const {coalesceInFlight}=load('components/game/coalesceInFlight.ts');
(async()=>{
 let signal,attempts=0;
 const flights=new Map();
 const read=()=>boundedIdentityRead(s=>{signal=s;attempts++;return new Promise(()=>{})},15,'Проверка доступа к игре');
 const a=coalesceInFlight(flights,'game:member:1',read),b=coalesceInFlight(flights,'game:member:1',read);
 assert.equal(a,b);
 await assert.rejects(a,/Ответ не получен/);
 assert(signal.aborted);assert.equal(attempts,1);assert.equal(flights.size,0);
 let okSignal;
 assert.equal(await coalesceInFlight(flights,'game:member:1',()=>boundedIdentityRead(s=>{okSignal=s;return Promise.resolve(42)},100,'Проверка')),42);
 assert.equal(okSignal.aborted,false);assert.equal(flights.size,0);
 const err=new Error('revoked');
 await assert.rejects(boundedIdentityRead(()=>Promise.reject(err),100,'Проверка'),e=>e===err);
 let release;
 const pending=coalesceInFlight(flights,'game:member:1',()=>new Promise(resolve=>{release=resolve}));
 assert.equal(await coalesceInFlight(flights,'game:member:2',()=>Promise.resolve('other epoch')),'other epoch');
 release('first');await pending;
 const hook=fs.readFileSync('components/game/useRepublicGame.ts','utf8');
 assert(hook.includes("rpc('get_my_game_identity',{p_game:gameId}).abortSignal(signal)"));
 assert.equal((hook.match(/within\(readIdentity\(/g)||[]).length,0);
 assert(hook.includes("if(!g.data||!m.data){\n    readEpoch.current++;clearGameData();setError('Нет доступа к игре');return;"));
 console.log('PASS identity read deadline, abort, in-flight coalescing, scope isolation, fresh retry, rejection, authority gate.');
})().catch(e=>{console.error(e);process.exitCode=1});
