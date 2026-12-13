import { test } from 'node:test'
import assert from 'node:assert/strict'
import { active, anchorsOf, applyPatch, capUser, corpusOf, emptyLedger, missingAnchors, numberTokens, parseForkJson, patchFromAnchors, renderCore, renderFull, scrub, sliceValue, tokenIn, unsupportedTokens, verifyItem, type Row } from './ledger.ts'

const row = (id: string, role: 'user' | 'assistant', text: string, extra: Partial<Row> = {}): Row => ({ id, role, text, isPrompt: role === 'user', n: Number(id.slice(1)), toolUses: [], ...extra })

const ROWS: Row[] = [
  row('m0', 'user', 'العقد الأساسي بقيمة ٣٥٬٠٠٠ ريال، وغرامة التأخير 2.5% عن كل أسبوع. لا تعدل ملف العقد أبداً.'),
  row('m1', 'assistant', 'فهمت. القيمة الإجمالية 35,000 ريال.'),
  row('m2', 'user', 'اتفقنا على الخيار الثاني للتسليم في 2026-03-15.'),
]

test('scrub removes keys, tokens and passwords', () => {
  const s = scrub('key sk-ant-api03-abcdefghijklmnop and ghp_abcdefghijklmnopqrstuvwxyz1234 password: hunter2 Bearer abcdefghijklmnopqrstuvwxyz0123')
  assert.ok(!/sk-ant-api03|ghp_abc|hunter2|abcdefghijklmnopqrstuvwxyz0123/.test(s), s)
  assert.ok(s.includes('[REDACTED'))
  assert.equal(scrub('nothing secret here 12345'), 'nothing secret here 12345')
})

test('applyPatch adds, dedupes, supersedes single-valued types, and never mutates its input', () => {
  const l0 = emptyLedger('s1', '/p')
  const a = applyPatch(l0, [{ op: 'add', item: { type: 'task', text: 'اكتب التقرير', row: 'm0', speaker: 'user', verified: true } }])
  assert.equal(l0.items.length, 0)
  assert.equal(a.added[0]!.id, 'T1')
  const b = applyPatch(a.ledger, [
    { op: 'add', item: { type: 'task', text: 'اكتب التقرير', row: 'm0', speaker: 'user', verified: true } },
    { op: 'add', item: { type: 'task', text: 'راجع التقرير', row: 'm5', speaker: 'user', verified: true } },
    { op: 'add', item: { type: 'rule', text: 'لا تعدل العقد', row: 'm0', speaker: 'user', verified: true } },
  ])
  assert.equal(b.skipped, 1)
  assert.equal(active(b.ledger, 'task').length, 1)
  assert.equal(active(b.ledger, 'task')[0]!.text, 'راجع التقرير')
  assert.equal(b.ledger.items.find((i) => i.id === 'T1')!.supersededBy, 'T2')
  const c = applyPatch(b.ledger, [{ op: 'supersede', id: 'R3', by: 'R9' }])
  assert.equal(active(c.ledger, 'rule').length, 0)
})

test('parseForkJson reads fenced and wrapped JSON and rejects bad entries without throwing', () => {
  const t = 'Here:\n```json\n[{"type":"fact","quote":"قيمة ٣٥٬٠٠٠ ريال","value":"٣٥٬٠٠٠","label":"قيمة العقد"},{"type":"bogus","quote":"x"},{"type":"rule"},7]\n```'
  const r = parseForkJson(t)
  assert.equal(r.pointers.length, 1)
  assert.equal(r.pointers[0]!.value, '٣٥٬٠٠٠')
  assert.equal(r.errors.length, 3)
  assert.deepEqual(parseForkJson('no json at all').pointers, [])
  assert.deepEqual(parseForkJson('[{"type":"fact"').pointers, [])
  assert.equal(parseForkJson('{"items":[{"type":"decision","quote":"الخيار الثاني للتسليم"}]}').pointers.length, 1)
})

test('sliceValue returns the original characters of the value, only from inside the quote', () => {
  const src = ROWS[0]!.text
  assert.equal(sliceValue(src, 'بقيمة 35,000 ريال', '35,000'), '٣٥٬٠٠٠')
  assert.equal(sliceValue(src, 'بقيمة 35,000 ريال', '2.5%'), null)
  assert.equal(sliceValue(src, 'نص غير موجود في المصدر', '35'), null)
})

test('verifyItem: a real quote is copied from the source row, not from the model', () => {
  const v = verifyItem({ type: 'fact', quote: 'العقد الأساسي بقيمة 35,000 ريال', value: '35,000' }, ROWS)
  assert.ok(v.ok)
  if (!v.ok) return
  assert.equal(v.item.verified, true)
  assert.equal(v.item.value, '٣٥٬٠٠٠')
  assert.equal(v.item.text, 'العقد الأساسي بقيمة ٣٥٬٠٠٠ ريال')
  assert.equal(v.item.row, 'm0')
  assert.equal(v.item.speaker, 'user')
})

test('verifyItem fails closed: no quote, value outside the quote, a rule from the assistant', () => {
  const none = verifyItem({ type: 'decision', quote: 'قررنا أن نبيع المصنع بالكامل' }, ROWS)
  assert.equal(none.ok, false)
  assert.equal(verifyItem({ type: 'fact', quote: 'abc', value: '1' }, ROWS).ok, false)
  const out = verifyItem({ type: 'fact', quote: 'العقد الأساسي بقيمة 35,000 ريال', value: '99,000' }, ROWS)
  assert.ok(out.ok)
  if (out.ok) { assert.equal(out.item.verified, false); assert.equal(out.item.value, undefined) }
  const noval = verifyItem({ type: 'fact', quote: 'العقد الأساسي بقيمة 35,000 ريال' }, ROWS)
  assert.ok(noval.ok && !noval.item.verified)
  const rule = verifyItem({ type: 'rule', quote: 'القيمة الإجمالية 35,000 ريال' }, ROWS)
  assert.ok(rule.ok && rule.item.verified === false && rule.item.speaker === 'assistant')
})

test('verifyItem: a label that carries a number the quote lacks is dropped; a clean label stays', () => {
  const bad = verifyItem({ type: 'decision', quote: 'اتفقنا على الخيار الثاني للتسليم', label: 'التسليم خلال 90 يوم' }, ROWS)
  assert.ok(bad.ok)
  if (bad.ok) { assert.equal(bad.item.label, undefined); assert.match(bad.note ?? '', /90/) }
  const good = verifyItem({ type: 'decision', quote: 'اتفقنا على الخيار الثاني للتسليم في 2026-03-15', label: 'موعد التسليم 2026-03-15' }, ROWS)
  assert.ok(good.ok)
  if (good.ok) assert.equal(good.item.label, 'موعد التسليم 2026-03-15')
  assert.deepEqual(unsupportedTokens('خلال 90 يوم و35,000', 'مبلغ ٣٥٬٠٠٠'), ['90'])
})

test('numberTokens: three digits, percentages, money and dates; precision adds two-digit figures', () => {
  const t = 'في 12 غرفة، 450 م2، 5% و 40 ريال و 7 أشخاص و 2026-03-15 و 1.5'
  const toks = numberTokens(t).map((x) => x.token)
  assert.ok(toks.includes('450') && toks.includes('5%') && toks.includes('40') && toks.includes('2026-03-15'))
  assert.ok(!toks.includes('12') && !toks.includes('7'))
  const p = numberTokens(t, true).map((x) => x.token)
  assert.ok(p.includes('12') && p.includes('1.5'))
  const a = 'السعر ٣٥٬٠٠٠'
  const r = numberTokens(a)[0]!
  assert.equal(a.slice(r.start, r.end), '٣٥٬٠٠٠')
})

test('tokenIn matches whole numbers only', () => {
  assert.equal(tokenIn('the price is 1000 sar', '100'), false)
  assert.equal(tokenIn('the price is 100 sar', '100'), true)
  assert.equal(tokenIn('the price is 100.5 sar', '100'), false)
  assert.equal(tokenIn('rate 100, next', '100'), true)
})

test('anchors: every prompt, every edited path, every number of the person and the final answers', () => {
  const rows: Row[] = [
    ...ROWS,
    row('m3', 'assistant', 'سأعدل الملف رقم 9999', { toolUses: [{ tool: 'Edit', input: { file_path: 'C:/p/a.ts' }, isError: false, text: '' }, { tool: 'Edit', input: { file_path: 'C:/p/b.ts' }, isError: true, text: '' }] }),
    row('m4', 'assistant', 'تم. المجموع 71,250 ريال.'),
  ]
  const an = anchorsOf(rows)
  assert.equal(an.filter((a) => a.kind === 'user').length, 2)
  assert.deepEqual(an.filter((a) => a.kind === 'path').map((a) => (a as any).path), ['C:/p/a.ts'])
  const nums = an.filter((a) => a.kind === 'number').map((a) => (a as any).token)
  assert.ok(nums.includes('71,250') && nums.includes('2026-03-15') && nums.includes('2.5%'))
  assert.ok(nums.includes('35,000'), 'the final answer of the first turn counts')
  assert.ok(!nums.includes('9999'), 'a mid-turn assistant message is not a final answer')
})

test('missingAnchors finds what the ledger lacks and patchFromAnchors appends it verbatim', () => {
  const rows = [...ROWS, row('m4', 'assistant', 'المجموع النهائي 71,250 ريال.')]
  const an = anchorsOf(rows)
  const l0 = emptyLedger('s', '/p')
  const miss = missingAnchors(an, l0)
  assert.equal(miss.length, an.length)
  const l1 = applyPatch(l0, patchFromAnchors(miss)).ledger
  assert.equal(missingAnchors(an, l1).length, 0)
  assert.ok(corpusOf(l1).includes('71,250'))
  const fact = l1.items.find((i) => i.type === 'fact' && i.value === '71,250')!
  assert.equal(fact.row, 'm4')
  assert.equal(fact.speaker, 'assistant')
  assert.ok(fact.text.includes('المجموع النهائي 71,250'))
  const long = 'x'.repeat(9000)
  const capped = capUser(long, 'm9', 6000)
  assert.ok(capped.length < 6200 && capped.includes('m9'))
})

function ledgerWithItems(n: number) {
  let l = emptyLedger('sess-1', 'C:/proj')
  const ops: any[] = []
  ops.push({ op: 'add', item: { type: 'task', text: 'أعد كتابة تقرير التكلفة بالكامل مع جدول الكميات ' + 'تفصيل '.repeat(300), row: 'm0', speaker: 'user', verified: true } })
  for (let i = 0; i < n; i++) ops.push({ op: 'add', item: { type: 'decision', text: `قرار رقم ${i} ` + 'نص '.repeat(80), row: `m${i}`, speaker: 'user', verified: true } })
  for (let i = 0; i < 30; i++) ops.push({ op: 'add', item: { type: 'rule', text: `لا تعدل الملف رقم ${i} ` + 'نص '.repeat(60), row: `m${i}`, speaker: 'user', verified: true } })
  ops.push({ op: 'add', item: { type: 'next', text: 'الخطوة التالية: ' + 'ن '.repeat(2000), row: 'm9', speaker: 'assistant', verified: true } })
  l = applyPatch(l, ops).ledger
  return l
}

test('renderCore stays within its cap, keeps the lookup rule, and says where the ledger is', () => {
  const l = ledgerWithItems(40)
  const core = renderCore(l, { ledgerPath: 'D:/data/ledger.md', archivePath: 'D:/data/archive.txt' })
  assert.ok(core.length <= 4000, `${core.length}`)
  assert.match(core, /TAWFEER HANDOFF/)
  assert.match(core, /Look it up in the ledger file, then in the archive, then in the source file/)
  assert.match(core, /D:\/data\/ledger\.md/)
  assert.match(core, /OPEN TASK/)
  assert.match(core, /LATEST DECISIONS/)
  assert.ok(core.includes('قرار رقم 39'), 'the newest decision is listed')
  assert.ok(!core.includes('قرار رقم 5 '), 'old decisions are only in the ledger')
})

test('renderCore in precision mode adds the re-read rule and the figures with their sources', () => {
  let l = emptyLedger('s', '/p')
  l = applyPatch(l, [
    { op: 'add', item: { type: 'task', text: 'راجع عقد المشروع', row: 'm0', speaker: 'user', verified: true } },
    { op: 'add', item: { type: 'fact', text: 'بقيمة ٣٥٬٠٠٠ ريال', value: '٣٥٬٠٠٠', row: 'm0', speaker: 'user', verified: true } },
    { op: 'add', item: { type: 'fact', text: 'قيمة غير موثقة', value: '5', row: 'm1', speaker: 'user', verified: false, why: 'x' } },
  ]).ledger
  const plain = renderCore(l)
  assert.ok(!plain.includes('PRECISION MODE'))
  const core = renderCore(l, { precision: true })
  assert.match(core, /PRECISION MODE/)
  assert.match(core, /re-read the source file/)
  assert.ok(core.includes('٣٥٬٠٠٠') && core.includes('(m0, user)'))
  assert.ok(!core.includes('قيمة غير موثقة'), 'an unverified item never enters the core')
  assert.match(core, /UNVERIFIED notes: 1/)
})

test('renderFull lists every item with speaker and source, and the unverified ones apart', () => {
  let l = ledgerWithItems(3)
  l = applyPatch(l, [{ op: 'add', item: { type: 'fact', text: 'جملة', value: '1', row: 'm2', speaker: 'user', verified: false, why: 'the value is not inside the quote' } }]).ledger
  const md = renderFull(l, { archivePath: 'a.txt' })
  assert.match(md, /# Session ledger sess-1/)
  assert.match(md, /غير موثّق/)
  assert.match(md, /the value is not inside the quote/)
  assert.match(md, /D2 \[user · m0\]/)
})
