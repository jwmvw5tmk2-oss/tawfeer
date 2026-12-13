import { test } from 'node:test'
import assert from 'node:assert/strict'
import { answerPrompt, gradeAnswers, keyTokens, NOT_IN_HANDOFF, parseAnswers, parseQuestions, probePasses, probePrompt } from './recall.ts'
import { chunkArchive, flatten, searchArchive, tokensOf, verifiedQuote } from './transcript.ts'
import { rowsOf } from './extract.ts'

const ROWS = rowsOf([
  { role: 'user', text: 'عقد المشروع بقيمة ٣٥٬٠٠٠ ريال والتسليم في 2026-03-15. الملف C:/p/contract.md لا يُعدّل.' },
  { role: 'assistant', text: 'تمام، المرجع هو C:/p/contract.md والغرامة 2.5% أسبوعياً.' },
])

test('prompts name the task and ask for copied answers', () => {
  assert.match(probePrompt(10), /Write 10 questions/)
  assert.match(probePrompt(), /COPYING/)
  const a = answerPrompt('HANDOFF TEXT', ['ما قيمة العقد؟', 'ما المسار؟'])
  assert.match(a.system, /NOT_IN_HANDOFF/)
  assert.match(a.prompt, /1\. ما قيمة العقد؟\n2\. ما المسار؟/)
})

test('questions whose answer is not a real quote are dropped (the ground truth must itself be verified)', () => {
  const t = '```json\n[{"q":"قيمة العقد؟","a":"35,000 ريال"},{"q":"التسليم؟","a":"2026-03-15"},{"q":"مختلق؟","a":"99,999 ريال"},{"q":"x"}]\n```'
  const r = parseQuestions(t, ROWS)
  assert.equal(r.qa.length, 2)
  assert.equal(r.dropped, 2)
  assert.deepEqual(parseQuestions('not json', ROWS).qa, [])
})

test('answers are read by number, missing ones stay null', () => {
  assert.deepEqual(parseAnswers('[{"n":1,"a":"x"},{"n":3,"a":"z"},{"n":9,"a":"?"}]', 3), ['x', null, 'z'])
  assert.deepEqual(parseAnswers('garbage', 2), [null, null])
})

test('key tokens: figures, paths and identifiers', () => {
  const k = keyTokens('المسار C:/p/contract.md والغرامة 2.5% وقيمة 35,000')
  assert.ok(k.includes('2.5%') && k.includes('35,000') && k.some((t) => t.includes('contract.md')))
})

test('grading is exact on figures and paths; "not in handoff" is a miss, an invented figure is wrong', () => {
  const qa = [
    { q: 'قيمة العقد؟', a: '٣٥٬٠٠٠ ريال' },
    { q: 'المسار؟', a: 'C:/p/contract.md' },
    { q: 'الغرامة؟', a: '2.5%' },
    { q: 'التسليم؟', a: '2026-03-15' },
    { q: 'القرار؟', a: 'نعتمد الخيار الثاني للتسليم' },
  ]
  const g = gradeAnswers(qa, ['35,000 ريال', 'الملف في C:/p/contract.md', '3.5%', NOT_IN_HANDOFF, 'نعتمد الخيار الثاني'], 'handoff mentions 35,000 and C:/p/contract.md')
  assert.deepEqual(g.grades.map((x) => x.verdict), ['pass', 'pass', 'wrong', 'miss', 'pass'])
  assert.equal(g.score, 3)
  assert.equal(g.misses.length, 2)
  const inv = gradeAnswers([{ q: 'كم؟', a: '35,000 ريال' }], ['35,000 ريال منها 12,345 دفعة مقدمة'], 'x')
  assert.equal(inv.grades[0]!.verdict, 'wrong')
  assert.equal(gradeAnswers([{ q: 'q', a: 'a b c' }], [null]).grades[0]!.verdict, 'miss')
})

test('probe passes at 9 of 10 and fails below, and an untrustworthy probe (few questions) never passes', () => {
  assert.equal(probePasses(10, 10), true)
  assert.equal(probePasses(9, 10), true)
  assert.equal(probePasses(8, 10), false)
  assert.equal(probePasses(5, 5), false)
  assert.equal(probePasses(8, 8), true)
  assert.equal(probePasses(0, 0), false)
})

test('archive: flatten, chunk, search with Arabic normalization, verify a returned quote', () => {
  const text = flatten(ROWS)
  assert.match(text, /=== row m0 user \(prompt\) ===/)
  assert.match(text, /=== row m1 assistant ===/)
  const chunks = chunkArchive(text, 120)
  assert.ok(chunks.length >= 2 && chunks.every((c) => /^m\d+$/.test(c.rowId)))
  const hit = searchArchive(chunks, 'ما هي غرامه التاخير؟ 2.5')
  assert.equal(hit[0]!.chunk.rowId, 'm1')
  assert.deepEqual(searchArchive(chunks, 'zzzz qqqq'), [])
  assert.deepEqual(tokensOf('ما هو المسار C:/p/a.ts'), ['المسار', 'c:/p/a.ts'])
  const chunk = hit[0]!.chunk.text
  assert.ok(verifiedQuote(chunk, 'والغرامة 2.5% اسبوعيا'))
  assert.equal(verifiedQuote(chunk, 'والغرامة 9.5% أسبوعياً'), null)
  assert.equal(verifiedQuote(chunk, 'ab'), null)
})

test('flatten scrubs secrets', () => {
  const rows = rowsOf([{ role: 'user', text: 'token sk-ant-api03-abcdefghijklmnopqrstuv' }])
  assert.ok(!flatten(rows).includes('sk-ant-api03'))
})
