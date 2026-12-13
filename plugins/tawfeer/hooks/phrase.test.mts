import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isHumanOrigin, matchTrigger } from './phrase.ts'

test('the Arabic trigger phrase and its variants', () => {
  for (const t of ['استدعي مهاراتك', 'استدعي مهاراتك وابدأ العمل', 'إستدعي مهاراتك', 'استخدم مهاراتك', 'شغل مهاراتك', 'فعل مهاراتك', 'استخدم كل مهاراتك', 'يا كلود استدعي مهاراتك الآن', 'استدعِ مهاراتكَ', 'استدعي المهارات', 'استدعى مهارة التوفير في المحادثة دي نفسها', 'شغل مهارة التوفير', 'استخدم التوفير', 'استدعي tawfeer']) {
    assert.equal(matchTrigger(t).hit, true, t)
  }
})

test('English variants', () => {
  for (const t of ['use your skills', 'Call your skills now', 'please load all your skills', 'Use all of your skills and then review']) assert.equal(matchTrigger(t).hit, true, t)
})

test('ordinary prompts and slash commands do not trigger', () => {
  for (const t of ['اكتب لي خطاب', 'كيف أستخدم الأداة', 'what skills do you have', '/tawfeer compact', '/skills', '', 'مهاراتك ممتازة']) assert.equal(matchTrigger(t).hit, false, t)
})

test('a long pasted document that mentions the phrase deep inside is not a command', () => {
  const doc = 'نص طويل '.repeat(200) + ' استدعي مهاراتك '
  assert.equal(matchTrigger(doc).hit, false)
  assert.equal(matchTrigger('استدعي مهاراتك ' + 'نص '.repeat(400)).hit, true)
})

test('only a person typing triggers', () => {
  assert.equal(isHumanOrigin({ kind: 'composer' }), true)
  assert.equal(isHumanOrigin({ kind: 'sdk' }), true)
  assert.equal(isHumanOrigin({ kind: 'bridge' }), true)
  for (const k of ['plugin', 'task-notification', 'scheduled-trigger', 'peer', 'unclassified', 'coordinator']) assert.equal(isHumanOrigin({ kind: k }), false, k)
  assert.equal(isHumanOrigin(undefined), false)
})
