// ГОС.ID. Verify macro policy saves remain responsive and do not add write retries.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const form=fs.readFileSync('components/game/FiscalMacroPanel.tsx','utf8');
const parent=fs.readFileSync('components/game/BudgetView.tsx','utf8');
for(const [name,src] of [['FiscalMacroPanel.tsx',form],['BudgetView.tsx',parent]]){
 const r=ts.transpileModule(src,{fileName:name,reportDiagnostics:true,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
 assert.equal(r.diagnostics.length,0,name+' should transpile');
}
assert(form.includes("supabase.rpc('set_fiscal_policy'"),'Preserve server-authorized policy RPC');
assert(form.includes('.abortSignal(abort.signal)')&&form.includes('18000'),'Bound connection wait');
assert(form.includes("saving.current")&&form.includes('finally{'),'Prevent duplicate submissions and always release button');
assert(form.includes('onSaved(changed)')&&!form.includes('await onSaved()'),'Never block save confirmation on budget recalculation');
assert(form.includes('const requestValues={...changed}')&&form.includes('p_values:requestValues'),
 'Only the teacher-entered fields are sent; reference is computed by the server');
assert(form.includes('changed.activity_reference=')&&form.includes('activity_override:null'),
 'The confirmed manual base must be shown immediately with its new reference');
assert(form.includes('Решение сохранено.')&&form.includes('role="status"'),'Show confirmed writes');
assert(form.includes('Для сохранения необходимо указать основание решения')&&form.includes('disabled={busy}'), 'Explain required rationale rather than silently disabling the button');
assert(!form.includes('disabled={busy||reason.trim().length<8}'),'Do not hide validation behind a disabled button');
assert(form.includes('Результат сохранения неизвестен'),'Ambiguous server timeout must not be called failure');
assert(!form.includes('retry('),'Do not re-submit non-idempotent RPC');
assert(parent.includes("sequence.current++;")&&parent.includes('setContext(previous=>'),
 'Discard stale reads and locally show server-confirmed macro policy');
assert(parent.includes('void g.refreshBudgetPulse?.()')&&!parent.includes('await g.refreshBudgetPulse?.()'),
 'Forecast is synchronized without locking the form');
assert(form.includes("g.teacher||key==='key_rate'"),'Preserve Bank of Russia-only rate permissions');
assert(form.includes("!draft[key]?.trim()||Number(draft[key])!==(key==='inflation'?Math.round(context.policy.inflation):Number(context.policy[key]??fnbDefaults"),
 'Cleared numeric inputs must not be silently skipped, including the FNB inputs; compare inflation to the displayed integer');
assert(form.includes("!Number.isInteger(Number(draft[key]))"),'Reject fractional manual inflation');
assert(form.includes("maximumFractionDigits:0")&&form.includes("inflationFormat.format(p.inflation)"),'Render whole inflation');
const changed=(draft,previous)=>draft!==undefined&&(!draft.trim()||Number(draft)!==Number(previous));
assert(!changed('60','60'));
assert(!changed('60.0','60'));
assert(changed('70','60'));
assert(changed('','60'));
assert(!changed('21',Math.round(21.00000953)),'Saving another field must preserve accrued inflation');
assert(changed('22',Math.round(21.00000953)));
assert(changed('',Math.round(21.00000953)));
console.log('PASS fiscal save: confirmed update, bounded timeout, no duplicate write, independent refresh');

assert(form.includes("useState('all')")&&form.includes("supabase.rpc('set_fiscal_enterprise_total'")&&form.includes("supabase.rpc('set_fiscal_parameters'"),'National mode default; preserve regional edit');
assert(form.includes('p_expected_total:enterpriseCount')&&form.includes('p_target:nationalTarget'),'Send expected total and target only');
assert(form.includes('disabled={enterpriseBusy||!enterpriseValid}')&&form.includes('enterpriseSaving.current'),'Guard national and regional submissions');
const enterpriseSql=fs.readFileSync('supabase/migrations/20261130165000_fiscal_enterprise_total.sql','utf8');
assert(enterpriseSql.includes('private.is_game_teacher(p_game_id)')&&enterpriseSql.includes('ORDER BY region_code FOR UPDATE'),'Teacher-only atomic correction');
assert(enterpriseSql.includes('private.reconcile_budget_driver_once(p_game_id)')&&enterpriseSql.includes('fiscal_change_ledger'),'Keep ledger and one budget reconciliation');
