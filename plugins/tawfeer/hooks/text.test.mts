import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countNormalized, cut, findNormalized, normMap, normalizeArabic, sentencesOf, stripHarness } from './text.ts'

test('normalization folds Arabic forms, digits and diacritics', () => {
  assert.equal(normalizeArabic('إِسْتَدْعِي  مهاراتِكَ'), 'استدعي مهاراتك')
  assert.equal(normalizeArabic('٣٥٠٠٠ ريال'), '35000 ريال')
  assert.equal(normalizeArabic('۱۲٫٥'), '12.5')
  assert.equal(normalizeArabic('  Hello   WORLD '), 'hello world')
  assert.equal(normalizeArabic('مدرسة'), 'مدرسه')
})

test('a normalized match is sliced from the ORIGINAL text', () => {
  const src = 'السعر النهائي: ٣٥٬٠٠٠ ريال شامل الضريبة.'
  const span = findNormalized(src, 'سعر النهائي: 35,000 ريال')
  assert.ok(span)
  assert.equal(src.slice(span!.start, span!.end), 'سعر النهائي: ٣٥٬٠٠٠ ريال')
  assert.equal(findNormalized(src, 'ريال 35,000'), null)
  assert.equal(findNormalized(src, ''), null)
})

test('diacritics inside the source do not break a match', () => {
  const src = 'يَجِبُ أن نَعتمد الخيار الثاني'
  const span = findNormalized(src, 'يجب أن نعتمد الخيار')
  assert.ok(span)
  assert.equal(src.slice(span!.start, span!.end), 'يَجِبُ أن نَعتمد الخيار')
})

test('countNormalized counts places, sentencesOf keeps offsets, stripHarness keeps only the person', () => {
  assert.equal(countNormalized('abc abc ABC', 'abc'), 3)
  const t = 'الأولى. الثانية؟ third one!\nfourth'
  const s = sentencesOf(t)
  assert.deepEqual(s.map((x) => x.text), ['الأولى.', 'الثانية؟', 'third one!', 'fourth'])
  for (const x of s) assert.equal(t.slice(x.start, x.start + x.text.length), x.text)
  assert.equal(stripHarness('<system-reminder>rule: x</system-reminder>\nكتبت هذا'), 'كتبت هذا')
  assert.equal(cut('abcdef', 4), 'abc…')
  assert.deepEqual(normMap('a  b').idx, [0, 1, 3])
})
