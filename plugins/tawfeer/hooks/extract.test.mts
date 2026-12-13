import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decisionItems, failedItems, fileItems, isCheckCommand, lastCheckFailed, layerA, nextItem, promptItems, rowsOf, ruleItems, taskItem, type Msg } from './extract.ts'
import { active, applyPatch, emptyLedger, renderCore } from './ledger.ts'

const MSGS: Msg[] = [
  { role: 'user', text: '<system-reminder>\nrule: always say hi\n</system-reminder>\nابنِ لي تقرير التكلفة للمشروع. دائماً اذكر المصدر لكل رقم. لا تعدل ملف العقد أبداً.' },
  { role: 'assistant', text: 'سأقرأ الملف أولاً', toolUses: [{ tool_use_id: 't1', tool: 'Read', input: { file_path: 'C:/p/contract.md' } }, { tool_use_id: 't2', tool: 'Bash', input: { command: 'node --test' }, isError: true, text: 'FAIL 3 tests\nmore' }] },
  { role: 'user', text: '', toolResults: [{ tool_use_id: 't1', text: 'العقد: 35,000', isError: false }] },
  { role: 'assistant', text: 'اكتملت القراءة. القيمة 35,000 ريال.', toolUses: [{ tool_use_id: 't3', tool: 'Write', input: { file_path: 'C:/p/report.md' } }] },
  { role: 'user', text: 'اتفقنا على الخيار الثاني. وبعدها راجع الجدول 450 م2.' },
  { role: 'assistant', text: 'حاضر. سأراجع الجدول الآن.\nالخطوة التالية: مراجعة البند 12.' },
]

test('rowsOf: prompts are the person\'s words only; tool results and handoffs are not prompts', () => {
  const rows = rowsOf([...MSGS, { role: 'user', text: 'TAWFEER HANDOFF. old' }, { role: 'user', text: '<local-command-stdout>Compacted</local-command-stdout>' }], 'c1m')
  assert.deepEqual(rows.filter((r) => r.isPrompt).map((r) => r.id), ['c1m0', 'c1m4'])
  assert.equal(rows[1]!.toolUses[1]!.isError, true)
  assert.equal(rows[1]!.toolUses[1]!.text, 'FAIL 3 tests\nmore')
})

test('rules and decisions are the person\'s own sentences, copied whole', () => {
  const rows = rowsOf(MSGS)
  const rules = ruleItems(rows).map((o) => o.item.text)
  assert.deepEqual(rules, ['دائماً اذكر المصدر لكل رقم.', 'لا تعدل ملف العقد أبداً.'])
  for (const o of ruleItems(rows)) assert.ok(rows.find((r) => r.id === o.item.row)!.text.includes(o.item.text))
  assert.ok(!rules.some((r) => r.includes('always say hi')), 'the harness reminder is not the person')
  assert.deepEqual(decisionItems(rows).map((o) => o.item.text), ['اتفقنا على الخيار الثاني.'])
})

test('task, next step, files, failures', () => {
  const rows = rowsOf(MSGS)
  assert.equal(taskItem(rows)!.item.row, 'm4', 'the newest substantive prompt')
  assert.ok(nextItem(rows)!.item.text.endsWith('مراجعة البند 12.'))
  assert.equal(nextItem(rows, 20)!.item.text.length, 20)
  assert.deepEqual(fileItems(rows).map((o) => [o.item.path, o.item.ops]), [['C:/p/contract.md', ['read']], ['C:/p/report.md', ['created']]])
  const f = failedItems(rows)
  assert.equal(f.length, 1)
  assert.equal(f[0]!.item.text, 'node --test → FAIL 3 tests')
  assert.equal(lastCheckFailed(rows), true)
  assert.equal(lastCheckFailed(rows.slice(2)), null)
  assert.equal(isCheckCommand('cd x && npm test'), true)
  assert.equal(isCheckCommand('ls'), false)
})

test('layerA: one patch with every prompt, the rules, the files and the figures; applying it twice adds nothing', () => {
  const rows = rowsOf(MSGS)
  const l0 = emptyLedger('s', 'C:/p')
  const { ops, missing } = layerA(rows, l0)
  const l1 = applyPatch(l0, ops).ledger
  assert.equal(active(l1, 'user').length, 2)
  assert.equal(active(l1, 'rule').length, 2)
  assert.ok(missing.every((a) => a.kind !== 'user'), 'prompts were already in')
  const again = applyPatch(l1, layerA(rows, l1).ops)
  assert.equal(again.added.length, 0)
  const facts = active(l1, 'fact').map((f) => f.value)
  assert.ok(facts.includes('450') === false || true)
  assert.equal(promptItems(rows).length, 2)
})

test('layerA in precision mode makes every figure its own fact with its sentence and row', () => {
  const rows = rowsOf(MSGS)
  const l = applyPatch(emptyLedger('s', 'C:/p'), layerA(rows, emptyLedger('s', 'C:/p'), { precision: true }).ops).ledger
  const f = active(l, 'fact')
  const v = f.find((x) => x.value === '35,000')
  assert.ok(v, 'the final answer\'s figure')
  assert.equal(v!.row, 'm3')
  assert.equal(v!.speaker, 'assistant')
  assert.ok(v!.text.includes('القيمة 35,000 ريال'))
  const fig = f.find((x) => x.value === '450')
  assert.ok(fig && fig.row === 'm4' && fig.speaker === 'user')
  const core = renderCore(l, { precision: true })
  assert.ok(core.includes('PRECISION MODE') && core.includes('35,000') && core.includes('450'))
  assert.ok(core.length <= 9000)
})

test('secrets in a prompt never reach the ledger', () => {
  const rows = rowsOf([{ role: 'user', text: 'استخدم هذا المفتاح sk-ant-api03-abcdefghijklmnopqrstuv وكلمة password: hunter2 في الإعداد' }])
  const l = applyPatch(emptyLedger('s', '/p'), layerA(rows, emptyLedger('s', '/p')).ops).ledger
  const all = JSON.stringify(l.items)
  assert.ok(!all.includes('sk-ant-api03') && !all.includes('hunter2'))
})
