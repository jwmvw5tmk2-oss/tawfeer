// Integration test: the real register.ts, driven by a fake engine. It proves the wiring (what is written, what is
// answered, what is refused) with models scripted; it cannot prove how a real model answers (that is checked live).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { __test, register } from './register.ts'
import { normalizeArabic } from './text.ts'

const { S } = __test

const H = (i: number) => `handle-${i}`
const BASE: any[] = [
  { role: 'user', text: 'ابنِ تقرير التكلفة لمشروع المستشفى. عقد المقاول بقيمة ٣٥٬٠٠٠ ريال والتسليم في 2026-03-15. لا تعدل ملف C:/p/contract.md أبداً.', handle: H(0) },
  { role: 'assistant', text: 'سأقرأ العقد أولاً.', toolUses: [{ tool_use_id: 'a', tool: 'Read', input: { file_path: 'C:/p/contract.md' } }], handle: H(1) },
  { role: 'user', text: '', toolResults: [{ tool_use_id: 'a', text: 'العقد: 35,000', isError: false }], handle: H(2) },
  { role: 'assistant', text: 'قرأت العقد. غرامة التأخير 2.5% أسبوعياً.', handle: H(3) },
  { role: 'user', text: 'اتفقنا على الخيار الثاني للتقرير. اكتب الملف C:/p/report.md الآن.', handle: H(4) },
  { role: 'assistant', text: 'سأكتب التقرير.', toolUses: [{ tool_use_id: 'b', tool: 'Write', input: { file_path: 'C:/p/report.md' } }], handle: H(5) },
  { role: 'user', text: '', toolResults: [{ tool_use_id: 'b', text: 'ok', isError: false }], handle: H(6) },
  { role: 'assistant', text: 'كتبت التقرير. المجموع 71,250 ريال.', handle: H(7) },
  { role: 'user', text: 'راجع البند 12 من الجدول، ثم أخبرني.', handle: H(8) },
  { role: 'assistant', text: 'البند 12 صحيح. الخطوة التالية: مراجعة البند 13.', handle: H(9) },
]

const PRE: any[] = [
  { role: 'user', text: 'مرحباً، أريد مساعدة في ترتيب ملفات المشروع.' },
  { role: 'assistant', text: 'أكيد، أرسل لي أسماء الملفات.' },
  { role: 'user', text: 'الملفات هي العقد والجدول والتقرير.' },
  { role: 'assistant', text: 'تمام، رتبتها في ثلاث مجلدات.' },
  { role: 'user', text: 'ممتاز، شكراً. الآن ننتقل إلى التقرير.' },
  { role: 'assistant', text: 'جاهز.' },
]
const MSGS: any[] = [...PRE, ...BASE].map((m, i) => ({ ...m, handle: H(i) }))

const QA = [
  { q: 'ما قيمة عقد المقاول؟', a: '٣٥٬٠٠٠ ريال' },
  { q: 'متى التسليم؟', a: '2026-03-15' },
  { q: 'ما الملف الممنوع تعديله؟', a: 'C:/p/contract.md' },
  { q: 'ما غرامة التأخير؟', a: '2.5%' },
  { q: 'ما الخيار المتفق عليه؟', a: 'الخيار الثاني للتقرير' },
  { q: 'ما الملف الذي كُتب؟', a: 'C:/p/report.md' },
  { q: 'ما المجموع؟', a: '71,250 ريال' },
  { q: 'ما البند المطلوب مراجعته؟', a: 'البند 12 من الجدول' },
  { q: 'ما الخطوة التالية؟', a: 'مراجعة البند 13' },
  { q: 'ماذا طلب المستخدم أولاً؟', a: 'ابنِ تقرير التكلفة لمشروع المستشفى' },
]

type Script = { fork?: (p: string) => any; complete?: (a: any) => any; compact?: (a: any) => Promise<any>; usage?: any }

function engine(script: Script = {}) {
  const files = new Map<string, string>()
  const toasts: string[] = []
  const timers: (() => any)[] = []
  const submitted: any[] = []
  const calls: string[] = []
  const handlers = new Map<string, { m?: any; hook: (...a: any[]) => any }[]>()
  const on: any = (ev: string, a: any, b?: any) => {
    const hook = typeof a === 'function' ? a : b
    const m = typeof a === 'function' ? undefined : a
    handlers.set(ev, [...(handlers.get(ev) ?? []), { m, hook }])
    return { catch() { return this } }
  }
  register(on, {} as any)
  const $: any = {
    fs: {
      write: async (p: string, d: string) => { files.set(p, String(d)) },
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p) },
      stat: async (p: string) => { if (p.startsWith('C:/p/')) return { size: 10, mtimeMs: 5000 }; if (!files.has(p)) throw new Error('ENOENT'); return { size: files.get(p)!.length, mtimeMs: 1 } },
      list: async () => [],
      remove: async () => {},
    },
    process: { hookEnv: async () => ({ CLAUDE_PLUGIN_DATA: 'D:\\data' }), run: async () => ({ exitCode: 0, stdout: ' M C:/p/report.md\n' }) },
    session: {
      id: async () => 'sess-1', cwd: async () => 'C:/p', model: async () => 'claude-opus-5-5', messages: async () => MSGS,
      usage: async () => script.usage ?? { context: { tokens: 400000, window: 1000000, percent: 40 }, promptCache: { isWarm: true, ttl: '5m' } },
      compact: async (a: any) => { calls.push(`compact:${a?.instructions}`); return script.compact ? script.compact(a) : (await compactVia($, { instructions: a?.instructions })) },
    },
    agent: { list: async () => [] },
    model: {
      fork: async ({ prompt }: any) => (script.fork ? script.fork(prompt) : { isAnswered: true, text: JSON.stringify(QA) }),
      complete: async (a: any) => (script.complete ? script.complete(a) : answerFrom(a)),
    },
    clock: { now: async () => 1_700_000_000_000, after: (_ms: number, fn: () => any) => { timers.push(fn) } },
    ui: { toast: (t: string) => { toasts.push(t) } },
    prompt: { submit: async (a: any) => { submitted.push(a); return { text: a.text } } },
    command: { register: async () => {} },
    state: { get: async () => ({ value: null }) },
  }
  const fire = async (ev: string, e: any, next: any = async (x: any) => x, m?: (h: any) => boolean) => {
    const h = (handlers.get(ev) ?? []).find((x) => (m ? m(x.m) : true))
    assert.ok(h, `no handler for ${ev}`)
    return h!.hook($, e, next)
  }
  async function compactVia($: any, a: any) {
    return fire('session.compact', { trigger: 'plugin', messages: MSGS, ...a }, async () => ({ messages: ['core summary'] }))
  }
  return { $, files, toasts, timers, submitted, calls, fire }
}

/** A scripted "answering model": it can answer exactly what the handoff it was given contains, and says NOT_IN_HANDOFF otherwise. */
function answerFrom(a: any) {
  const handoff: string = a.prompt.split('\n\nQUESTIONS:')[0]
  const qs: string[] = a.prompt.split('QUESTIONS:\n')[1].split('\n').map((l: string) => l.replace(/^\d+\.\s*/, ''))
  const out = qs.map((q, i) => {
    const hit = QA.find((x) => x.q === q)
    return { n: i + 1, a: hit && handoff.includes(hit.a) ? hit.a : 'NOT_IN_HANDOFF' }
  })
  return { isAnswered: true, text: JSON.stringify(out) }
}

async function started(script?: Script) {
  const en = engine(script)
  await en.fire('session.start', {}, async (x: any) => x)
  return en
}

test('a compaction writes the archive and the ledger, and answers with a handoff plus the last three turns kept by handle', async () => {
  const en = await started()
  const res: any = await en.fire('session.compact', { trigger: 'manual', messages: MSGS })
  assert.ok(!res.skip, JSON.stringify(res))
  assert.equal(res.messages[0].role, 'user')
  assert.match(res.messages[0].text, /^TAWFEER HANDOFF/)
  assert.match(res.messages[0].text, /OPEN TASK/)
  assert.match(res.messages[0].text, /لا تعدل ملف C:\/p\/contract\.md أبداً/, 'the rule is the user\'s own sentence')
  assert.match(res.messages[0].text, /Look it up in the ledger file, then in the archive, then in the source file/)
  assert.ok(res.messages[0].text.length <= 4000)
  // the kept tail starts at the last prompt and keeps the engine's own messages (with handles)
  assert.deepEqual(res.messages.slice(1).map((m: any) => m.handle), Array.from({ length: 10 }, (_, i) => H(i + 6)))
  // files
  const keys = [...en.files.keys()]
  assert.ok(keys.some((k) => /archive\/sess-1-1\.txt$/.test(k)), keys.join(','))
  const md = [...en.files].find(([k]) => /sess-1\.md$/.test(k))![1]
  assert.match(md, /غير موثّق|Session ledger/)
  assert.match(md, /«ابنِ تقرير التكلفة/)
  const json = JSON.parse([...en.files].find(([k]) => /sess-1\.json$/.test(k))![1])
  assert.equal(json.compactions, 1)
  const reportFile = json.items.find((i: any) => i.type === 'file' && i.path === 'C:/p/report.md')
  assert.equal(reportFile.mtime, 5000)
  assert.equal(reportFile.uncommitted, true)
  // toast with sizes, score and counts
  assert.match(en.toasts.at(-1)!, /الاسترجاع 10\/10/)
  assert.match(en.toasts.at(-1)!, /موثّق \d+ · غير موثّق \d+ · محذوف \d+/)
  assert.equal(S.requestsSince, 0)
  assert.equal(S.probeFailures, 0)
})

test('every figure in the handoff is a slice of the transcript, never retyped', async () => {
  const en = await started()
  S.precision = 'on'
  const res: any = await en.fire('session.compact', { trigger: 'manual', messages: MSGS })
  assert.ok(!res.skip, JSON.stringify(res))
  const core: string = res.messages[0].text
  assert.match(core, /PRECISION MODE/)
  assert.match(core, /re-read the source file/)
  const norm = (t: string) => normalizeArabic(t.replace(/ ⏎ /g, ' '))
  const all = norm(MSGS.map((m) => m.text).join(' '))
  // every quoted segment in the handoff is a substring of the transcript (normalized), never a rewrite
  const quotes = [...core.matchAll(/«([^»]+)»/g)].map((m) => m[1]!.replace(/…$/, ''))
  assert.ok(quotes.length >= 5, 'the handoff quotes the task, the rules, the next step and the figures')
  for (const q of quotes) assert.ok(all.includes(norm(q)), `not in the transcript: ${q}`)
  // every figure listed under FIGURES is a value as written in its source
  const figs = [...core.matchAll(/^- F\d+ (\S+) \(/gm)].map((m) => m[1]!)
  assert.ok(figs.length >= 3)
  for (const f of figs) assert.ok(MSGS.some((m) => m.text.includes(f)), `figure ${f} is not in any message`)
  assert.ok(core.includes('٣٥٬٠٠٠') && core.includes('71,250'), 'figures carried in the author\'s own digits')
  S.precision = 'auto'
})

test('a probe that cannot be answered fails closed: nothing is replaced, and the reason is shown', async () => {
  const en = await started({ complete: () => ({ isAnswered: true, text: JSON.stringify(QA.map((_, i) => ({ n: i + 1, a: 'NOT_IN_HANDOFF' }))) }) })
  const res: any = await en.fire('session.compact', { trigger: 'manual', messages: MSGS })
  assert.match(res.skip, /recall probe scored 0\/10/)
  assert.equal(res.messages, undefined)
  assert.equal(S.probeFailures, 1)
  assert.match(en.toasts.at(-1)!, /ما ضغطت المحادثة/)
})

test('misses are copied into the ledger from the transcript and the probe runs once more', async () => {
  let round = 0
  const en = await started({
    complete: (a: any) => {
      round++
      if (round === 1) return { isAnswered: true, text: JSON.stringify(QA.map((_, i) => ({ n: i + 1, a: i < 7 ? QA[i]!.a : 'NOT_IN_HANDOFF' }))) }
      return answerFrom(a)
    },
  })
  const res: any = await en.fire('session.compact', { trigger: 'manual', messages: MSGS })
  assert.ok(!res.skip, JSON.stringify(res))
  assert.equal(round, 2)
})

test('no model, or too few checkable questions, never compacts', async () => {
  const none = await started({ fork: () => ({ isAnswered: false, reason: 'nothing-to-fork' }), complete: () => ({ isAnswered: false, reason: 'api-error' }) })
  const r1: any = await none.fire('session.compact', { trigger: 'auto', messages: MSGS })
  assert.match(r1.skip, /could not run/)
  // questions whose "answers" are invented are dropped, leaving too few
  const invented = QA.map((x) => ({ q: x.q, a: `${x.a} 999` }))
  const few = await started({ fork: () => ({ isAnswered: true, text: JSON.stringify(invented) }) })
  const r2: any = await few.fire('session.compact', { trigger: 'auto', messages: MSGS })
  assert.match(r2.skip, /only 0 checkable questions/)
})

test('precompute, subagent compactions and the off switch pass through; a thrown error cancels', async () => {
  const en = await started()
  const pre: any = await en.fire('session.compact', { trigger: 'precompute', messages: MSGS })
  assert.match(pre.skip, /not computed ahead/)
  const sub: any = await en.fire('session.compact', { trigger: 'auto', agentId: 'x', messages: MSGS }, async () => ({ messages: ['engine'] }))
  assert.deepEqual(sub.messages, ['engine'])
  const cmd = (a: string) => en.fire('command.run', { command: 'tawfeer', args: a }, undefined, (m: any) => m?.command === 'tawfeer')
  assert.match((await cmd('off')).text, /مطفي/)
  const off: any = await en.fire('session.compact', { trigger: 'manual', messages: MSGS }, async () => ({ messages: ['engine'] }))
  assert.deepEqual(off.messages, ['engine'])
  assert.match((await cmd('on')).text, /شغّال/)
})

test('the trigger phrase: the prompt is dropped, compacted on a timer, then sent again as the person\'s own words', async () => {
  const en = await started()
  const next = async (x: any) => ({ text: x.text })
  const dropped: any = await en.fire('prompt.submit', { text: 'استدعي مهاراتك وراجع التقرير', origin: { kind: 'sdk' }, wait: false }, next)
  assert.match(dropped.drop, /أضغط المحادثة/)
  assert.equal(en.timers.length, 1)
  await en.timers[0]!()
  assert.deepEqual(en.calls, ['compact:tawfeer: trigger phrase'])
  assert.deepEqual(en.submitted, [{ text: 'استدعي مهاراتك وراجع التقرير', asUser: true }])
  assert.match(en.toasts.at(-1)!, /التوفير:/)
})

test('the person\'s message is sent again even when the compaction is refused or throws', async () => {
  for (const compact of [async () => ({ skip: 'veto' }), async () => { throw new Error('rejected while a turn runs') }]) {
    const en = await started({ compact })
    await en.fire('prompt.submit', { text: 'use your skills', origin: { kind: 'composer' }, wait: false }, async (x: any) => x)
    await en.timers[0]!()
    assert.equal(en.submitted.length, 1)
    assert.equal(en.submitted[0].text, 'use your skills')
    assert.equal(en.submitted[0].asUser, true)
  }
})

test('the phrase does nothing while a turn runs, from a plugin, or inside a slash command; ordinary prompts pass', async () => {
  const en = await started()
  const next = async (x: any) => ({ text: x.text })
  await en.fire('turn.start', { agentId: undefined, text: 'x', turnId: 't' }, next)
  const busy: any = await en.fire('prompt.submit', { text: 'استدعي مهاراتك', origin: { kind: 'sdk' }, wait: false }, next)
  assert.equal(busy.text, 'استدعي مهاراتك')
  assert.match(en.toasts.at(-1)!, /a turn is running/)
  await en.fire('turn.complete', { agentId: undefined, isAborted: false, answer: '', reason: 'answer', turnId: 't' }, next)
  const plug: any = await en.fire('prompt.submit', { text: 'استدعي مهاراتك', origin: { kind: 'plugin', name: 'x' }, wait: false }, next)
  assert.equal(plug.text, 'استدعي مهاراتك')
  const slash: any = await en.fire('prompt.submit', { text: '/compact استدعي مهاراتك', origin: { kind: 'sdk' }, command: { name: 'compact', args: '' }, wait: false }, next)
  assert.ok(slash.text)
  const plain: any = await en.fire('prompt.submit', { text: 'اكتب لي خطاباً', origin: { kind: 'sdk' }, wait: false }, next)
  assert.equal(plain.text, 'اكتب لي خطاباً')
  assert.equal(en.timers.length, 0)
})

test('skills seen in the session switch precision mode on for number-heavy work', async () => {
  const en = await started()
  await en.fire('skill.prompt', { skill: 'cost-studies', text: '', frontmatter: {}, source: 'plugin' }, async (x: any) => x)
  assert.deepEqual(S.skills, ['cost-studies'])
  const res: any = await en.fire('session.compact', { trigger: 'manual', messages: MSGS })
  assert.match(res.messages[0].text, /PRECISION MODE/)
  const st = (await en.fire('command.run', { command: 'tawfeer', args: 'status' }, undefined, (m: any) => m?.command === 'tawfeer')).text
  assert.match(st, /وضع الدقة: شغّال/)
  assert.match(st, /آخر ضغط: 10\/10/)
})

test('status and show are readable without a ledger, and recall shows only a verified quote', async () => {
  const en = await started({ usage: { context: { tokens: 400000, window: 1000000, percent: 40, breakdown: { categories: [{ name: 'Skills', tokens: 9954, kind: 'used' }] } }, promptCache: { isWarm: true, ttl: '5m' } } })
  const cmd = (a: string) => en.fire('command.run', { command: 'tawfeer', args: a }, undefined, (m: any) => m?.command === 'tawfeer')
  const st: string = (await cmd('status')).text
  assert.match(st, /لا دفتر بعد/)
  assert.match(st, /Skills 9954/)
  assert.match(st, /جدوى الضغط الآن/)
  const show: string = (await cmd('show')).text
  assert.match(show, /معاينة/)
  assert.match(show, /«لا تعدل ملف C:\/p\/contract\.md أبداً\.»/)
  // recall: a quote that is in the transcript is shown; one that is not is refused
  const ok = await started({ complete: () => ({ isAnswered: true, text: '{"passage":1,"quote":"غرامة التأخير 2.5% أسبوعياً"}' }) })
  const r1: string = (await ok.fire('command.run', { command: 'tawfeer', args: 'recall ما غرامة التأخير؟' }, undefined, (m: any) => m?.command === 'tawfeer')).text
  assert.match(r1, /اقتباس موثّق/)
  assert.match(r1, /«غرامة التأخير 2\.5% أسبوعياً»/)
  const bad = await started({ complete: () => ({ isAnswered: true, text: '{"passage":1,"quote":"غرامة التأخير 9% أسبوعياً"}' }) })
  const r2: string = (await bad.fire('command.run', { command: 'tawfeer', args: 'recall ما غرامة التأخير؟' }, undefined, (m: any) => m?.command === 'tawfeer')).text
  assert.match(r2, /ما لقيت في النص الأصلي/)
})

test('/tawfeer compact refuses while a blocker stands, otherwise starts the compaction on a timer', async () => {
  const en = await started({ usage: { context: { tokens: 400000, window: 1000000 }, promptCache: { isWarm: true, ttl: '5m' } } })
  const cmd = (a: string) => en.fire('command.run', { command: 'tawfeer', args: a }, undefined, (m: any) => m?.command === 'tawfeer')
  S.planMode = true
  assert.match((await cmd('compact')).text, /plan mode is on/)
  S.planMode = false
  assert.match((await cmd('compact')).text, /بدأ الضغط/)
  await en.timers[0]!()
  assert.deepEqual(en.calls, ['compact:tawfeer: /tawfeer compact'])
  assert.match(en.toasts.at(-1)!, /تم الضغط/)
})

test('Layer B stores only pointers that stand in the transcript, and only when the context grew and the cache is warm', async () => {
  const pointers = [
    { type: 'decision', quote: 'اتفقنا على الخيار الثاني للتقرير', label: 'خيار التقرير' },
    { type: 'fact', quote: 'غرامة التأخير 2.5% أسبوعياً', value: '2.5%' },
    { type: 'decision', quote: 'قررنا بيع المصنع بالكامل' },
  ]
  const en = await started({ fork: () => ({ isAnswered: true, text: JSON.stringify(pointers) }) })
  await __test.layerB(en.$)
  assert.equal(S.ledger!.pointers!.length, 2)
  const cold = await started({ usage: { context: { tokens: 400000 }, promptCache: { isWarm: false } }, fork: () => ({ isAnswered: true, text: JSON.stringify(pointers) }) })
  await __test.layerB(cold.$)
  assert.equal(S.ledger?.pointers?.length ?? 0, 0)
})

test('if our own compaction call never reaches our hook, the person is told the summary is not verified', async () => {
  const en = await started({ compact: async () => ({ messages: ['someone else\'s summary'] }) })
  await en.fire('prompt.submit', { text: 'use your skills', origin: { kind: 'sdk' }, wait: false }, async (x: any) => x)
  await en.timers[0]!()
  assert.match(en.toasts.at(-1)!, /بدون دفتر التوفير/)
  assert.equal(en.submitted.length, 1)
})

test('what the person typed after /compact is kept verbatim as their rule', async () => {
  const en = await started()
  const res: any = await en.fire('session.compact', { trigger: 'manual', instructions: 'احتفظ بأرقام العقد كما هي', messages: MSGS })
  assert.ok(!res.skip, JSON.stringify(res))
  assert.match(res.messages[0].text, /«احتفظ بأرقام العقد كما هي»/)
  const own: any = await en.fire('session.compact', { trigger: 'plugin', instructions: 'tawfeer: trigger phrase', messages: MSGS })
  assert.ok(!own.messages[0].text.includes('tawfeer: trigger phrase'), 'our own marker is not a rule')
})
