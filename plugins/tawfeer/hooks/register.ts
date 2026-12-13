// tawfeer: compacts a long Claude Code session WITHOUT making the conversation dumber, and without a single
// value typed by a model.
//
// How it works (every decision is in the pure modules beside this file; this file only moves values to and from the engine):
//   - Before a compaction the whole transcript is archived to a file and a LEDGER is built from it: the person's
//     prompts, rules, decisions, figures, files and failures, each COPIED from the transcript (ledger.ts, extract.ts).
//   - A model may only point at things ({ quote, value }); code finds the quote in the source and slices the value
//     out of it. A pointer that does not check out is dropped or kept as "unverified" and never enters the handoff.
//   - A recall probe asks ten questions about the old conversation and checks that the handoff alone answers them
//     (recall.ts). Below 9 of 10 nothing is compacted.
//   - The handoff that replaces the old context is extractive (renderCore): quoted lines, the ledger path, the lookup
//     rule, then the last turns kept whole by the engine's own handles.
//
// Placement: this mod must sit ABOVE AutoMode (whose session.compact hook answers without calling next). List it in
// user settings: "prependPlugins": ["tawfeer@tawfeer"]. A settings.read answer cannot place it (checked live:
// the engine reads that list before any plugin loads), so /tawfeer status says whether the order is right.
//
// It never hooks turn.step and never changes a model.
import type { Register } from 'claude-code'
import { isCheckCommand, layerA, rowsOf, type Msg } from './extract.ts'
import { keepStart, keptWithHandles } from './handoff.ts'
import { active, applyPatch, changedSince, emptyLedger, parseForkJson, renderCore, renderFull, scrub, verifyItem, withFileInfo, type Ledger, type PatchOp, type Pointer, type Row } from './ledger.ts'
import { isHumanOrigin, matchTrigger } from './phrase.ts'
import { answerPrompt, gradeAnswers, parseAnswers, parseQuestions, probePasses, probePrompt, PASS_SCORE } from './recall.ts'
import { blockers, precisionMode, type SafetyState } from './safety.ts'
import { paybackRequests, priceOf } from './economics.ts'
import { chunkArchive, flatten, searchArchive, verifiedQuote, type Chunk } from './transcript.ts'
import { cut } from './text.ts'

const SELF = 'tawfeer@tawfeer'
const KEEP_DAYS = 14

type Run = { at: number; score: number; total: number; verified: number; unverified: number; dropped: number; before: number; after: number; precision: boolean; summary: string }

const S = {
  off: false,
  precision: 'auto' as 'auto' | 'on' | 'off',
  sid: '',
  cwd: '',
  data: '',
  ledger: null as Ledger | null,
  skills: [] as string[],
  turnRunning: false,
  lastAborted: false,
  lastCheckFailed: false,
  planMode: false,
  probeFailures: 0,
  requestsSince: Number.POSITIVE_INFINITY,
  baseTokens: 0,
  layerBAt: 0,
  layerBBusy: false,
  aboveAutoMode: null as boolean | null,
  autoModeHere: false,
  toldPlacement: false,
  selfCompacting: false,
  pendingText: null as string | null,
  lastRun: null as Run | null,
  runs: 0,
  lastWhy: '',
  recent: [] as string[],
}

// ---------------------------------------------------------------------------------------------------------------
// Files. All paths use forward slashes; the engine's $.fs creates folders as needed.

const fwd = (p: string) => p.replace(/\\/g, '/')
const slugOf = (cwd: string) => fwd(cwd).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(-80) || 'root'
const ledgerBase = () => `${S.data}/ledgers/${slugOf(S.cwd)}/${S.sid}`
const archivePathOf = (n: number) => `${S.data}/archive/${S.sid}-${n}.txt`

async function readText($: any, path: string): Promise<string | null> {
  try { return String(await $.fs.read(path)) } catch { return null }
}

async function readBig($: any, path: string): Promise<string> {
  try {
    const { size } = await $.fs.stat(path)
    const step = 3_000_000
    let out = ''
    for (let off = 0; off < size; off += step) out += String(await $.fs.read(path, { offset: off, length: step }))
    return out
  } catch { return '' }
}

async function init($: any) {
  S.off = false
  S.precision = 'auto'
  S.skills = []
  S.turnRunning = false
  S.lastAborted = false
  S.lastCheckFailed = false
  S.planMode = false
  S.probeFailures = 0
  S.requestsSince = Number.POSITIVE_INFINITY
  S.baseTokens = 0
  S.layerBAt = 0
  S.layerBBusy = false
  S.aboveAutoMode = null
  S.autoModeHere = false
  S.toldPlacement = false
  S.selfCompacting = false
  S.pendingText = null
  S.lastRun = null
  S.lastWhy = ''
  S.recent = []
  try { S.data = fwd((await $.process.hookEnv()).CLAUDE_PLUGIN_DATA ?? '') } catch { S.data = '' }
  try { S.sid = await $.session.id() } catch { S.sid = 'unknown' }
  try { S.cwd = await $.session.cwd() } catch { S.cwd = '' }
  S.ledger = null
  if (S.data) {
    const raw = await readText($, `${ledgerBase()}.json`)
    if (raw) { try { const l = JSON.parse(raw); if (l?.v === 1) S.ledger = l } catch {} }
  }
}

async function saveLedger($: any, l: Ledger): Promise<{ json: string; md: string }> {
  const base = ledgerBase()
  const md = `${base}.md`
  const archive = l.archives.length ? l.archives[l.archives.length - 1]!.path : undefined
  await $.fs.write(`${base}.json`, JSON.stringify(l))
  await $.fs.write(md, renderFull(l, { archivePath: archive }))
  await $.fs.write(`${S.data}/ledgers/${slugOf(S.cwd)}/latest.json`, JSON.stringify({ sessionId: l.sessionId, ledger: `${base}.json`, markdown: md, updatedAt: l.updatedAt }))
  return { json: `${base}.json`, md }
}

/** Ledgers and archives older than KEEP_DAYS go. Best effort; never blocks the session. */
async function cleanup($: any) {
  if (!S.data) return
  const cutoff = (await $.clock.now()) - KEEP_DAYS * 86400000
  const sweep = async (dir: string, depth: number) => {
    let entries: any[] = []
    try { entries = await $.fs.list(dir) } catch { return }
    for (const e of entries.slice(0, 500)) {
      const p = `${dir}/${e.name}`
      if (e.kind === 'dir' && depth < 2) { await sweep(p, depth + 1); continue }
      if (e.kind !== 'file' || e.name === 'latest.json') continue
      try { const st = await $.fs.stat(p); if (st.mtimeMs < cutoff) await $.fs.remove(p) } catch {}
    }
  }
  await sweep(`${S.data}/ledgers`, 0)
  await sweep(`${S.data}/archive`, 0)
}

// ---------------------------------------------------------------------------------------------------------------
// Models. A model only ever answers with pointers or with answers that code then checks.

const HASTE = 'Answer straight away without thinking it over, and use no tools.'

async function forkAsk($: any, prompt: string): Promise<string | null> {
  try {
    const r: any = await $.model.fork({ prompt: `${prompt}\n${HASTE}` })
    if (r?.isAnswered && typeof r.text === 'string' && r.text.trim()) return r.text
  } catch {}
  return null
}

async function haikuAsk($: any, a: { system?: string; prompt: string; maxTokens?: number }): Promise<string | null> {
  try {
    const r: any = await $.model.complete({ model: 'haiku', ...(a.system ? { system: a.system } : {}), prompt: a.prompt, maxTokens: a.maxTokens ?? 4000, timeoutMs: 180000, effort: 'low' })
    if (r?.isAnswered && typeof r.text === 'string' && r.text.trim()) return r.text
  } catch {}
  return null
}

const POINTERS_PROMPT = [
  'List what someone who continues this conversation later needs: the open task and what counts as done (type "task"), standing rules the user set (type "rule"), decisions made (type "decision"), exact figures with what they are (type "fact"), and things that were tried and failed (type "failed").',
  'Do NOT write the content yourself. For each entry give "quote": an EXACT quote copied from the conversation (at most 300 characters). For a fact also give "value": the figure exactly as it stands inside that quote. Optionally "label": at most 12 words saying what it is, containing no figure that is not in the quote.',
  'Reply with JSON only: [{"type": "...", "quote": "...", "value": "...", "label": "..."}]',
].join('\n')

/** Layer B: at a turn end, once the context has grown, a fork over the cached transcript points at what matters. Detached, so the turn end never waits. */
async function layerB($: any) {
  if (S.layerBBusy || S.off || S.turnRunning) return
  S.layerBBusy = true
  try {
    const usage: any = await $.session.usage()
    const tokens: number = usage?.context?.tokens ?? 0
    if (!S.baseTokens && tokens) S.baseTokens = tokens
    if (tokens - S.layerBAt < 30000 || usage?.promptCache?.isWarm === false) return
    const text = await forkAsk($, POINTERS_PROMPT)
    if (!text) return
    const { pointers } = parseForkJson(text)
    const rows = rowsOf((await $.session.messages()) as Msg[], 'b')
    const cache = new Map()
    const kept = pointers.filter((p) => { const v = verifyItem(p, rows, cache); return v.ok })
    const base = S.ledger ?? emptyLedger(S.sid, S.cwd)
    S.ledger = { ...base, pointers: [...(base.pointers ?? []), ...kept].slice(-300) }
    S.layerBAt = tokens
    if (S.data) await $.fs.write(`${ledgerBase()}.json`, JSON.stringify(S.ledger))
  } catch {} finally { S.layerBBusy = false }
}

// ---------------------------------------------------------------------------------------------------------------
// The compaction itself, run inside the session.compact hook.

type Built = { ok: true; messages: any[]; run: Run; ledger: Ledger } | { ok: false; why: string }

async function filesInfo($: any, l: Ledger): Promise<{ mtimes: Map<string, number>; info: Map<string, { mtime?: number; uncommitted?: boolean }> }> {
  const mtimes = new Map<string, number>()
  const info = new Map<string, { mtime?: number; uncommitted?: boolean }>()
  let dirty = new Set<string>()
  try {
    const r: any = await $.process.run(['git', 'status', '--porcelain'], { cwd: S.cwd, timeoutMs: 8000 })
    if (r?.exitCode === 0) dirty = new Set(String(r.stdout).split('\n').map((x: string) => x.slice(3).trim().replace(/\\/g, '/')).filter(Boolean))
  } catch {}
  for (const i of l.items) {
    if (i.type !== 'file' || !i.path || !i.ops?.some((o) => o !== 'read')) continue
    try {
      const st = await $.fs.stat(i.path)
      mtimes.set(i.path, st.mtimeMs)
      const rel = fwd(i.path)
      info.set(i.path, { mtime: st.mtimeMs, uncommitted: [...dirty].some((d) => rel.endsWith(d)) })
    } catch {}
  }
  return { mtimes, info }
}

async function buildHandoff($: any, e: any): Promise<Built> {
  if (!S.data || !S.sid) return { ok: false, why: 'no data folder for the ledger' }
  const messages = e.messages as Msg[]
  const n = (S.ledger?.compactions ?? 0) + 1
  const rows: Row[] = rowsOf(messages, `c${n}m`)
  if (rows.length < 4) return { ok: false, why: 'the conversation is too short to compact' }

  // 1. archive first: nothing is lost whatever happens next
  const archivePath = archivePathOf(n)
  await $.fs.write(archivePath, flatten(rows))

  // 2. ledger: Layer A (no model), then Layer B pointers verified against these rows
  const prompts = rows.filter((r) => r.isPrompt).map((r) => r.text)
  const prec = S.precision === 'on' ? { on: true, why: 'turned on by the person' } : S.precision === 'off' ? { on: false, why: 'turned off by the person' } : precisionMode({ skills: S.skills, texts: prompts })
  let ledger: Ledger = S.ledger ?? emptyLedger(S.sid, S.cwd)
  ledger = { ...ledger, skills: [...new Set([...ledger.skills, ...S.skills])] }
  const a = layerA(rows, ledger, { precision: prec.on })
  // What the person typed after /compact is a standing instruction: it goes in verbatim, as their rule.
  const typed = typeof e.instructions === 'string' && !e.instructions.startsWith('tawfeer:') ? e.instructions.trim() : ''
  if (typed) a.ops.push({ op: 'add', item: { type: 'rule', text: scrub(typed), row: 'compact-instruction', speaker: 'user', verified: true } })
  let applied = applyPatch(ledger, a.ops)
  ledger = applied.ledger
  const cache = new Map()
  const ops: PatchOp[] = []
  let dropped = 0
  for (const p of ledger.pointers ?? []) {
    if (p.type === ('next' as any)) continue
    const v = verifyItem(p as Pointer, rows, cache)
    if (!v.ok) { dropped++; continue }
    ops.push({ op: 'add', item: v.item })
  }
  applied = applyPatch(ledger, ops)
  ledger = { ...applied.ledger, pointers: [] }

  // 3. files: what the file system says now, and which files moved since the last ledger
  const { mtimes, info } = await filesInfo($, ledger)
  const changed = changedSince(ledger, mtimes)
  ledger = withFileInfo(ledger, info)

  // 4. recall probe: ten questions the handoff alone must answer
  const render = (l: Ledger) => ({ core: renderCore(l, { precision: prec.on, ledgerPath: `${ledgerBase()}.md`, archivePath, changedFiles: changed, at: new Date().toISOString().slice(0, 16) }), full: renderFull(l) })
  const qText = (await forkAsk($, probePrompt())) ?? (await haikuAsk($, { prompt: `${flatten(rows).slice(-400000)}\n\n${probePrompt()}`, maxTokens: 6000 }))
  if (!qText) return { ok: false, why: 'the recall probe could not run (no model answered)' }
  let { qa } = parseQuestions(qText, rows, cache)
  if (qa.length < 8) return { ok: false, why: `the recall probe produced only ${qa.length} checkable questions` }
  qa = qa.slice(0, 10)
  const answerOnce = async (l: Ledger) => {
    const { core, full } = render(l)
    const p = answerPrompt(`${core}\n\n---- LEDGER FILE ----\n${full.slice(0, 80000)}`, qa.map((x) => x.q))
    const t = await haikuAsk($, { system: p.system, prompt: p.prompt, maxTokens: 3000 })
    if (!t) return null
    const { core: c2, full: f2 } = render(l)
    return gradeAnswers(qa, parseAnswers(t, qa.length), `${c2}\n${f2}`)
  }
  let g = await answerOnce(ledger)
  if (!g) return { ok: false, why: 'the recall probe could not run (the answering model did not reply)' }
  if (!probePasses(g.score, g.total)) {
    // misses are copied into the ledger verbatim (each expected answer is a verified quote) and the probe runs once more
    const add: PatchOp[] = []
    for (const m of g.misses) {
      const short = m.expected.length <= 160
      const v = verifyItem({ type: short ? 'fact' : 'decision', quote: m.expected, ...(short ? { value: m.expected } : {}) }, rows, cache)
      if (v.ok) add.push({ op: 'add', item: v.item })
    }
    ledger = applyPatch(ledger, add).ledger
    g = (await answerOnce(ledger)) ?? g
  }
  if (!probePasses(g.score, g.total)) {
    S.probeFailures += 1
    return { ok: false, why: `the recall probe scored ${g.score}/${g.total} (needs ${PASS_SCORE}/10): the handoff would lose detail, so the conversation was left as it is` }
  }
  S.probeFailures = 0

  // 5. write the ledger and build the answer: one built message, then the last turns kept whole by handle
  ledger = { ...ledger, compactions: n, updatedAt: await $.clock.now(), archives: [...ledger.archives, { n, path: archivePath, rows: rows.length, at: await $.clock.now() }] }
  const paths = await saveLedger($, ledger)
  const { core } = render({ ...ledger, compactions: n - 1 })
  const from = keepStart(rows)
  const kept = keptWithHandles(messages, from)
  const keptRows = kept.ok ? rows.slice(from) : []
  const keptChars = keptRows.reduce((x, r) => x + r.text.length + r.toolUses.reduce((y, t) => y + t.text.length, 0), 0)
  const built = { role: 'user' as const, text: core, toolUses: [] as never[] }
  const verified = ledger.items.filter((i) => i.verified).length
  const unverified = ledger.items.length - verified
  const before = messages.reduce((x, m) => x + (m.text?.length ?? 0), 0)
  const run: Run = {
    at: await $.clock.now(), score: g.score, total: g.total, verified, unverified, dropped,
    before: Math.round(before / 3.2), after: Math.round((core.length + keptChars) / 3.2), precision: prec.on,
    summary: `${paths.md}`,
  }
  return { ok: true, messages: [built, ...(kept.ok ? kept.kept : [])], run, ledger }
}

async function onCompact($: any, e: any, next: any) {
  if (e.agentId !== undefined || S.off) return next(e)
  if (e.trigger === 'precompute') return { skip: 'التوفير: a summary is not computed ahead of time' }
  let built: Built
  try { built = await buildHandoff($, e) } catch (err) { built = { ok: false, why: `internal error: ${String((err as Error)?.message ?? err).slice(0, 160)}` } }
  if (!built.ok) {
    S.lastWhy = built.why
    try { $.ui.toast(`التوفير: ما ضغطت المحادثة. ${built.why}`) } catch {}
    return { skip: `التوفير: ${built.why}` }
  }
  S.ledger = built.ledger
  S.lastRun = built.run
  S.runs += 1
  S.requestsSince = 0
  S.layerBAt = 0
  S.lastWhy = ''
  const r = built.run
  try { $.ui.toast(`التوفير: ضغطت المحادثة ~${Math.round(r.before / 1000)}k ← ~${Math.round(r.after / 1000)}k توكن (تقدير) · الاسترجاع ${r.score}/${r.total} · موثّق ${r.verified} · غير موثّق ${r.unverified} · محذوف ${r.dropped}${r.precision ? ' · وضع الدقة' : ''}`) } catch {}
  return { messages: built.messages }
}

// ---------------------------------------------------------------------------------------------------------------
// Starting a compaction ourselves: the phrase, and /tawfeer compact. The engine refuses $.session.compact from a
// prompt.submit hook (checked live), so the prompt is dropped, compacted on a timer, then sent again as the person's own.

async function currentBlockers($: any, explicit: boolean): Promise<string[]> {
  let tokens = 0
  let agents = 0
  try { const u: any = await $.session.usage(); tokens = u?.context?.tokens ?? 0 } catch {}
  try { agents = ((await $.agent.list()) as any[]).filter((a) => a.status === 'running').length } catch {}
  const st: SafetyState = { off: S.off, turnRunning: S.turnRunning, subagentsRunning: agents, lastTurnAborted: S.lastAborted, lastCheckFailed: S.lastCheckFailed, planMode: S.planMode, probeFailures: S.probeFailures, requestsSince: S.requestsSince, contextTokens: tokens, baseTokens: S.baseTokens }
  return blockers(st, { explicit })
}

async function selfCompact($: any, why: string, explicit: boolean): Promise<string> {
  const b = await currentBlockers($, explicit)
  if (b.length) return `لا ضغط الآن: ${b.join('؛ ')}`
  S.selfCompacting = true
  const before = S.runs
  try {
    const r: any = await $.session.compact({ instructions: `tawfeer: ${why}` })
    if (r?.skip) return `لا ضغط: ${String(r.skip)}`
    // Our own call must reach our own hook. If it did not, the compaction ran WITHOUT the ledger: say so loudly.
    if (S.runs === before) return 'تنبيه: تم ضغط المحادثة بدون دفتر التوفير (الـ hook لم يسمع الطلب)، فالملخص ليس موثّقاً. ارجع لـ /tawfeer status.'
    return `تم الضغط. الدفتر: ${S.lastRun?.summary ?? ''}`
  } catch (err) {
    return `فشل الضغط: ${String((err as Error)?.message ?? err).slice(0, 200)}`
  } finally { S.selfCompacting = false }
}

/** Does this trace entry name AutoMode? Accepts 'automode' and the full id 'automode@automode'. */
export function isAutoModeEntry(plugin: unknown): boolean {
  return typeof plugin === 'string' && /^automode(@|$)/i.test(plugin)
}

async function phraseFlow($: any) {
  const text = S.pendingText
  S.pendingText = null
  let note = ''
  try { note = await selfCompact($, 'trigger phrase', false) } catch (err) { note = String((err as Error)?.message ?? err) }
  try { $.ui.toast(`التوفير: ${note}`) } catch {}
  // The person's message is never lost: it goes in now, as theirs, whatever happened above.
  if (text) {
    try { await $.prompt.submit({ text, asUser: true }) } catch { try { $.ui.toast(`التوفير: ما قدرت أعيد إرسال رسالتك، انسخها وأرسلها: ${cut(text, 300)}`) } catch {} }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

const HELP = [
  '/tawfeer status   : الحالة، التموضع، حجم السياق، آخر ضغط',
  '/tawfeer show     : بنود الدفتر (الاقتباس + المصدر)',
  '/tawfeer recall <سؤال> : بحث في الأرشيف، ولا يُعرض إلا اقتباس موثّق',
  '/tawfeer compact  : ضغط الآن (بدفتر موثّق واختبار استرجاع)',
  '/tawfeer precision on|off|auto : وضع الدقة (الأرقام بمصدرها، وإعادة قراءة المصدر قبل أي رقم)',
  '/tawfeer off | on : إيقاف أو تشغيل التوفير لهذه الجلسة',
].join('\n')

async function statusText($: any): Promise<string> {
  const L: string[] = []
  L.push(`التوفير: ${S.off ? 'مطفي لهذه الجلسة' : 'شغّال'}`)
  const place = S.aboveAutoMode === null ? 'لم يُفحص بعد (يُفحص عند أول رسالة)' : S.aboveAutoMode ? (S.autoModeHere ? 'فوق AutoMode: صحيح' : 'AutoMode غير موجود: لا مشكلة') : 'تحت AutoMode: خطأ، ضغطه لن يُسأل أولاً'
  L.push(`التموضع: ${place}`)
  if (S.aboveAutoMode === false) L.push(`  الإصلاح: أضف "prependPlugins": ["${SELF}"] في ~/.claude/settings.json ثم أعد تشغيل Claude`)
  try {
    const u: any = await $.session.usage({ breakdown: 'full' })
    const c = u?.context
    L.push(`السياق: ${c?.tokens ?? '?'} توكن من ${c?.window ?? '?'}${c?.percent !== undefined ? ` (${c.percent}%)` : ''} · أساس الجلسة ${S.baseTokens || '?'}`)
    const cats = (c?.breakdown?.categories ?? []).filter((x: any) => x.kind === 'used' || x.kind === 'deferred')
    if (cats.length) L.push(`  توزيع السياق: ${cats.map((x: any) => `${x.name} ${x.tokens}`).join(' · ')}`)
    if (u?.promptCache) L.push(`الكاش: ${u.promptCache.isWarm ? 'دافئ' : 'بارد'} (${u.promptCache.ttl})`)
    if (u?.cost?.total !== undefined) L.push(`التكلفة التقديرية للجلسة: ${typeof u.cost.total === 'number' ? `$${u.cost.total.toFixed(2)}` : String(u.cost.total)} (تقدير وليس فاتورة)`)
    const model = await $.session.model()
    const pb = c?.tokens ? paybackRequests({ ctx: c.tokens, after: (S.baseTokens || 40000) + 12000, model }) : null
    L.push(`جدوى الضغط الآن: ${pb ? `يوفّر ~$${pb.savePerRequestUsd.toFixed(2)} لكل طلب ويسدد نفسه خلال ~${pb.requests} طلب` : c?.tokens ? (priceOf(model) ? 'لا ضغط مجدٍ الآن: السياق قريب من أساس الجلسة فلا يوجد ما يُوفَّر' : `غير معروفة (لا سعر للنموذج ${model})`) : 'غير معروفة (حجم السياق غير مقروء)'}`)
  } catch (err) { L.push(`السياق: تعذّر القراءة (${String((err as Error)?.message ?? err).slice(0, 80)})`) }
  const l = S.ledger
  L.push(`الدفتر: ${l ? `${active(l).length} بند موثّق · ${l.items.filter((i) => !i.verified).length} غير موثّق · ${l.compactions} ضغط · ${l.pointers?.length ?? 0} مؤشر معلّق` : 'لا دفتر بعد (يُبنى عند أول ضغط)'}`)
  if (S.lastRun) L.push(`آخر ضغط: ${S.lastRun.score}/${S.lastRun.total} استرجاع · ~${Math.round(S.lastRun.before / 1000)}k ← ~${Math.round(S.lastRun.after / 1000)}k · ${S.lastRun.summary}`)
  if (S.lastWhy) L.push(`آخر رفض: ${S.lastWhy}`)
  const pm = S.precision === 'auto' ? precisionMode({ skills: S.skills, texts: S.recent }) : { on: S.precision === 'on', why: 'يدوي' }
  L.push(`وضع الدقة: ${pm.on ? 'شغّال' : 'مطفي'} (${pm.why})`)
  const b = await currentBlockers($, false)
  L.push(`موانع الضغط الآن: ${b.length ? b.join('؛ ') : 'لا شيء'}`)
  L.push(`المهارات المحمّلة: ${S.skills.length ? S.skills.slice(-8).join(', ') : 'لا شيء'}`)
  L.push('', HELP)
  return L.join('\n')
}

async function showText($: any): Promise<string> {
  let l = S.ledger
  let preview = false
  if (!l || !l.items.length) {
    preview = true
    const rows = rowsOf((await $.session.messages()) as Msg[], 'p')
    const base = emptyLedger(S.sid, S.cwd)
    l = applyPatch(base, layerA(rows, base).ops).ledger
  }
  const lines = l.items.filter((i) => i.verified && !i.supersededBy && i.type !== 'user').slice(-60).map((i) => `${i.id} [${i.type}${i.speaker ? ` · ${i.speaker}` : ''}${i.row ? ` · ${i.row}` : ''}] ${i.value ? `${i.value} ← ` : ''}«${cut(i.text.replace(/\s+/g, ' '), 140)}»`)
  return [preview ? 'معاينة (لم يُكتب دفتر بعد، يُبنى عند أول ضغط):' : `الدفتر: ${ledgerBase()}.md`, ...lines, `${l.items.filter((i) => i.type === 'user').length} رسالة مستخدم محفوظة حرفياً · ${l.items.filter((i) => !i.verified).length} غير موثّق`].join('\n')
}

async function recallText($: any, q: string): Promise<string> {
  if (!q.trim()) return 'استخدم: /tawfeer recall <سؤال>'
  let chunks: Chunk[] = []
  for (const a of S.ledger?.archives ?? []) chunks.push(...chunkArchive(await readBig($, a.path)))
  const live = rowsOf((await $.session.messages()) as Msg[], 'live')
  chunks.push(...chunkArchive(flatten(live)))
  const hits = searchArchive(chunks, q, 3)
  if (!hits.length) return 'ما لقيت شيئاً في النص الأصلي.'
  const body = hits.map((h, i) => `--- المقطع ${i + 1} (${h.chunk.rowId}) ---\n${h.chunk.text}`).join('\n\n')
  const t = await haikuAsk($, { system: 'You answer with a QUOTE only. From the passages, copy the exact words that answer the question. Reply JSON only: {"passage": 1, "quote": "exact words"} or {"quote": null} when no passage answers it. Never write the answer in your own words.', prompt: `QUESTION: ${q}\n\n${body}`, maxTokens: 800 })
  if (!t) return 'تعذّر سؤال النموذج الآن. المقاطع الأقرب موجودة في الأرشيف.'
  let parsed: any = null
  try { parsed = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)) } catch {}
  const quote = typeof parsed?.quote === 'string' ? parsed.quote : ''
  for (const h of hits) {
    const v = quote ? verifiedQuote(h.chunk.text, quote) : null
    if (!v) continue
    const base = S.ledger ?? emptyLedger(S.sid, S.cwd)
    S.ledger = applyPatch(base, [{ op: 'add', item: { type: 'fact', text: v, value: cut(v, 200), row: h.chunk.rowId, verified: true } }]).ledger
    return `اقتباس موثّق من ${h.chunk.rowId}:\n«${v}»\n(أُضيف إلى الدفتر)`
  }
  return 'ما لقيت في النص الأصلي اقتباساً يجيب عن السؤال.'
}

// ---------------------------------------------------------------------------------------------------------------

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    await init($)
    try { await $.command.register({ name: 'tawfeer', description: 'tawfeer: ضغط موثّق للمحادثة (status, show, recall, compact, precision, off)' }) } catch {}
    void cleanup($)
    return next(e)
  })

  on('command.run', { command: 'tawfeer' }, async ($, e) => {
    const [sub = 'status', ...rest] = e.args.trim().split(/\s+/)
    const arg = rest.join(' ')
    switch (sub.toLowerCase()) {
      case 'status': case '': return { text: await statusText($) }
      case 'show': return { text: await showText($) }
      case 'recall': return { text: await recallText($, arg) }
      case 'off': S.off = true; return { text: 'التوفير مطفي لهذه الجلسة. /compact يعود لسلوكه السابق.' }
      case 'on': S.off = false; return { text: 'التوفير شغّال.' }
      case 'precision': {
        const v = arg.trim().toLowerCase()
        if (v === 'on' || v === 'off' || v === 'auto') { S.precision = v; return { text: `وضع الدقة: ${v}` } }
        return { text: 'استخدم: /tawfeer precision on|off|auto' }
      }
      case 'compact': {
        const b = await currentBlockers($, true)
        if (b.length) return { text: `لا ضغط الآن: ${b.join('؛ ')}` }
        void $.clock.after(100, async () => {
          const note = await selfCompact($, '/tawfeer compact', true)
          try { $.ui.toast(`التوفير: ${note}`) } catch {}
        })
        return { text: 'بدأ الضغط: يبني الدفتر ويختبر الاسترجاع، وتظهر النتيجة بإشعار.' }
      }
      default: return { text: HELP }
    }
  }).catch(() => ({ text: 'التوفير: ما قدرت أنفّذ الأمر.' }))

  on('prompt.submit', async ($, e, next) => {
    if (!S.off && !e.command && !e.isMeta && !S.pendingText && isHumanOrigin(e.origin) && e.text) {
      S.recent = [...S.recent.slice(-5), e.text]
      if (matchTrigger(e.text).hit) {
        const b = await currentBlockers($, false)
        if (b.length === 0) {
          S.pendingText = e.text
          void $.clock.after(50, () => phraseFlow($))
          return { drop: 'التوفير: أضغط المحادثة أولاً ثم أنفّذ طلبك (يحمّل المهارات بعد الضغط)' }
        }
        try { $.ui.toast(`التوفير: ما ضغطت قبل المهارات: ${b[0]}`) } catch {}
      }
    }
    const res = await next(e)
    const trace: any[] = (next as any).trace ?? []
    // Looked at until AutoMode is seen: a first look that finds nothing is not final (the first prompt can be a
    // command, or the state view can still be empty), and the trace names the plugin 'automode@automode'.
    if (trace.length && (S.aboveAutoMode === null || !S.autoModeHere)) {
      const below = trace.some((t) => isAutoModeEntry(t.plugin))
      let present = below
      if (!present) { try { const v: any = await ($ as any).state.get({ plugin: 'automode', key: 'view' }); present = Boolean(v?.value) } catch {} }
      S.autoModeHere = present
      S.aboveAutoMode = present ? below : true
      if (present && !below && !S.toldPlacement) {
        S.toldPlacement = true
        try { $.ui.toast(`التوفير: محمّل تحت AutoMode، فلن يسمع طلبات الضغط أولاً. أضف "prependPlugins": ["${SELF}"] في settings.json وأعد التشغيل.`) } catch {}
      }
    }
    return res
  }).catch(($, e, next) => next(e))

  on('skill.prompt', async ($, e, next) => {
    if (e.skill && !S.skills.includes(e.skill)) S.skills = [...S.skills.slice(-40), e.skill]
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    S.requestsSince += 1
    if (e.tool === 'EnterPlanMode') S.planMode = true
    if (e.tool === 'ExitPlanMode') S.planMode = false
    const r: any = await next(e)
    if (e.tool === 'Bash' && typeof (e as any).command === 'string' && isCheckCommand((e as any).command)) S.lastCheckFailed = Boolean(r?.isError)
    return r
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) S.turnRunning = true
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      S.turnRunning = false
      S.lastAborted = e.isAborted === true
      S.requestsSince += 1
      void layerB($)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // The engine's own compactions (/compact, the threshold) and ours both end here, above AutoMode's Haiku summary.
  // Failing closed: an internal error cancels the compaction rather than letting a lossy summary replace the context.
  on('session.compact', ($, e, next) => onCompact($, e, next)).catch(() => ({ skip: 'التوفير: internal error, compaction cancelled (run /tawfeer off to go back to the normal summary)' }))
}

// Exposed for the integration test (a fake engine drives these); the engine never reads it.
export const __test = { S, buildHandoff, onCompact, phraseFlow, selfCompact, statusText, showText, recallText, layerB }
