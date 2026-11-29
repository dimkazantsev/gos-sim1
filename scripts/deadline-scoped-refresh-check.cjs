'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
const hook=fs.readFileSync('components/game/useRepublicGame.ts','utf8');
const control=fs.readFileSync('components/game/DeadlineControl.tsx','utf8');
const save=hook.slice(hook.indexOf('async function configureStageDeadline('),hook.indexOf('async function setStageDeadline('));
assert(save.includes("rpc('configure_stage_deadline_rule'"));
assert(save.includes("if(r.error){setError(r.error.message);return false}"));
assert(save.includes("epoch!==readEpoch.current||uid!==authUser.current"));
assert(!save.includes('await refresh()'));
assert(save.includes('setStages(previous=>previous.map('));
assert(save.includes('gos-stage-policy-updated'));
assert(control.includes('const canApplyRule=!refreshIssue&&'));
assert(control.includes('disabled={busy||!!refreshIssue||'));
assert(control.includes("setRefreshIssue('Не удалось обновить список последствий."));
assert(control.includes('state.queued=false;'));
for(const [name,source] of [['useRepublicGame.ts',hook],['DeadlineControl.tsx',control]]){
 const result=ts.transpileModule(source,{fileName:name,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert(!result.diagnostics?.some(d=>d.category===ts.DiagnosticCategory.Error),name+' syntax');
}
console.log('PASS scoped deadline update, authorization guard, localized stale-state error, no broad reload.');
