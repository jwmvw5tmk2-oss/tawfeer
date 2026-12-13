// The session ledger: what must survive a compaction, kept as items that are COPIED from the transcript.
//
// Rules this module enforces (all pure, all tested):
//   - A value is never typed by a model. The model may point ({ quote, value }); code finds the quote in a source row,
//     checks the value lies inside it, and slices the value out of the source text.
//   - Fail closed: a quote that is not in any row is dropped; a value that is not inside its quote moves the item to
//     "unverified", which never enters the handoff core.
//   - Items change by patch (add / supersede). Nothing is re-summarized.
import { countNormalized, cut, extendOverMarks, findNormalized, normMap, normalizeArabic, sentencesOf, stripHarness, type NormMap } from './text.ts'

export type Role = 'user' | 'assistant'
export type Row = {
  id: string
  role: Role
  text: string
  /** A prompt the person wrote (not a tool result, not a harness row, not an earlier handoff). */
  isPrompt: boolean
  n: number
  toolUses: { tool: string; input: Record<string, unknown>; isError: boolean; text: string }[]
}

export type ItemType = 'task' | 'rule' | 'decision' | 'fact' | 'file' | 'failed' | 'next' | 'user'
export type Item = {
  id: string
  type: ItemType
  /** Copied from the source row (scrubbed of secrets). For a fact, the sentence that holds the value. */
  text: string
  /** A fact's value, sliced from the source. */
  value?: string
  /** A model's one-line label (never holds a number the quote does not). */
  label?: string
  row?: string
  speaker?: Role
  path?: string
  ops?: string[]
  mtime?: number
  uncommitted?: boolean
  verified: boolean
  why?: string
  supersededBy?: string
  seq: number
}

export type Ledger = {
  v: 1
  sessionId: string
  cwd: string
  updatedAt: number
  compactions: number
  seq: number
  items: Item[]
  skills: string[]
  archives: { n: number; path: string; rows: number; at: number }[]
  /** Raw pointers a model gave at earlier turn ends, verified again against the rows at each compaction. */
  pointers?: Pointer[]
}

export const PREFIX: Record<ItemType, string> = { task: 'T', rule: 'R', decision: 'D', fact: 'F', file: 'P', failed: 'X', next: 'N', user: 'U' }
const SINGLE: ItemType[] = ['task', 'next']

export function emptyLedger(sessionId: string, cwd: string): Ledger {
  return { v: 1, sessionId, cwd, updatedAt: 0, compactions: 0, seq: 0, items: [], skills: [], archives: [] }
}

// ---------------------------------------------------------------------------------------------------------------
// Secrets never reach the ledger or the archive.

const SECRETS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED private key]'],
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, '[REDACTED key]'],
  [/\bsk-[A-Za-z0-9]{20,}/g, '[REDACTED key]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED key]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED key]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED key]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED token]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g, 'Bearer [REDACTED]'],
  [/\b((?:password|passwd|pwd|secret|token|api[_-]?key|apikey|كلمة\s*المرور|الباسورد)\s*[:=]\s*)(?!\[REDACTED)\S+/gi, '$1[REDACTED]'],
]

export function scrub(text: string): string {
  let out = text
  for (const [re, rep] of SECRETS) out = out.replace(re, rep)
  return out
}

// ---------------------------------------------------------------------------------------------------------------
// Patches

export type PatchOp =
  | { op: 'add'; item: Omit<Item, 'id' | 'seq'> }
  | { op: 'supersede'; id: string; by: string }

// Identity of an item: what it says, not where it stood (a kept row is re-read under a new row id after each compaction).
const keyOf = (i: Pick<Item, 'type' | 'text' | 'path' | 'value'>) =>
  `${i.type}|${i.type === 'file' ? i.path ?? '' : normalizeArabic(i.text)}|${i.type === 'fact' ? normalizeArabic(i.value ?? '') : ''}`

/** Applies a patch without touching the input. A task or next-step item supersedes the one before it. */
export function applyPatch(ledger: Ledger, ops: readonly PatchOp[]): { ledger: Ledger; added: Item[]; skipped: number } {
  const items = ledger.items.map((i) => ({ ...i }))
  const seen = new Set(items.map(keyOf))
  const added: Item[] = []
  let seq = ledger.seq
  let skipped = 0
  for (const op of ops) {
    if (op.op === 'supersede') {
      const t = items.find((i) => i.id === op.id)
      if (t && !t.supersededBy) t.supersededBy = op.by
      else skipped++
      continue
    }
    const k = keyOf(op.item)
    if (seen.has(k)) { skipped++; continue }
    seen.add(k)
    seq += 1
    const item: Item = { ...op.item, id: `${PREFIX[op.item.type]}${seq}`, seq }
    if (SINGLE.includes(item.type)) for (const o of items) if (o.type === item.type && !o.supersededBy) o.supersededBy = item.id
    items.push(item)
    added.push(item)
  }
  return { ledger: { ...ledger, items, seq }, added, skipped }
}

export const active = (l: Ledger, type?: ItemType) => l.items.filter((i) => i.verified && !i.supersededBy && (!type || i.type === type))

// ---------------------------------------------------------------------------------------------------------------
// Pointers from a model, and their verification.

export type Pointer = { type: ItemType; quote: string; value?: string; label?: string }
const POINTER_TYPES: ItemType[] = ['task', 'rule', 'decision', 'fact', 'failed', 'next']

/** Reads a model's JSON answer: an array of pointers, possibly fenced or wrapped in prose. Never throws. */
export function parseForkJson(text: string): { pointers: Pointer[]; errors: string[] } {
  const errors: string[] = []
  const body = (text ?? '').replace(/```(?:json)?/gi, '')
  let data: unknown = null
  for (const [open, close] of [['[', ']'], ['{', '}']] as const) {
    const a = body.indexOf(open)
    const b = body.lastIndexOf(close)
    if (a < 0 || b <= a) continue
    try { data = JSON.parse(body.slice(a, b + 1)); break } catch { errors.push('not valid JSON') }
  }
  const list = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as any).items) ? (data as any).items : null
  if (!list) return { pointers: [], errors: errors.length ? errors : ['no JSON list found'] }
  const pointers: Pointer[] = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') { errors.push('entry is not an object'); continue }
    const r = raw as Record<string, unknown>
    const type = String(r.type ?? '') as ItemType
    if (!POINTER_TYPES.includes(type)) { errors.push(`unknown type ${String(r.type)}`); continue }
    if (typeof r.quote !== 'string' || !r.quote.trim()) { errors.push('entry has no quote'); continue }
    pointers.push({ type, quote: r.quote, ...(typeof r.value === 'string' && r.value.trim() ? { value: r.value } : {}), ...(typeof r.label === 'string' && r.label.trim() ? { label: r.label.trim() } : {}) })
  }
  return { pointers, errors }
}

/** First index of `a` (ascending) whose value is >= x. */
function lower(a: readonly number[], x: number): number {
  let lo = 0
  let hi = a.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid]! < x) lo = mid + 1; else hi = mid }
  return lo
}

/** The part of `source` that the normalized `value` occupies inside the normalized `quote`, sliced from the ORIGINAL text; null when the value is not inside the quote. */
export function sliceValue(source: string, quote: string, value: string, map?: NormMap): string | null {
  const m = map ?? normMap(source)
  const span = findNormalized(m, quote)
  const nv = normalizeArabic(value)
  if (!span || !nv) return null
  const lo = lower(m.idx, span.start)
  const hi = lower(m.idx, span.end)
  const p = m.norm.slice(lo, hi).indexOf(nv)
  if (p < 0) return null
  return source.slice(m.idx[lo + p]!, extendOverMarks(source, m.idx[lo + p + nv.length - 1]! + 1))
}

/** Numeric tokens in `text` that the normalized `corpus` does not contain: what a label may not carry. */
export function unsupportedTokens(text: string, corpus: string): string[] {
  // Strict: every run of digits counts here, however short. A label is a claim, and a number in it must stand in the quote.
  const c = normalizeArabic(corpus)
  const out: string[] = []
  for (const m of normalizeArabic(text).matchAll(/\d+(?:[.,:/-]\d+)*%?/g)) {
    if (!tokenIn(c, m[0]) && !tokenIn(c, m[0].replace(/%$/, ''))) out.push(m[0])
  }
  return out
}

export type Verified =
  | { ok: true; item: Omit<Item, 'id' | 'seq'>; note?: string }
  | { ok: false; reason: 'quote-not-found' | 'quote-too-short' }

/** Checks one pointer against the rows. The returned item holds only text sliced from a row. */
export function verifyItem(p: Pointer, rows: readonly Row[], cache?: Map<string, NormMap>): Verified {
  const nq = normalizeArabic(p.quote)
  if (nq.length < 6) return { ok: false, reason: 'quote-too-short' }
  const maps = cache ?? new Map<string, NormMap>()
  const mapOf = (r: Row) => { let m = maps.get(r.id); if (!m) { m = normMap(r.text); maps.set(r.id, m) } return m }
  // A user's own words outrank an assistant's when the same quote stands in both.
  const ordered = [...rows].sort((a, b) => (a.role === b.role ? 0 : a.role === 'user' ? -1 : 1))
  for (const r of ordered) {
    if (r.text.length < p.quote.length / 2) continue
    const m = mapOf(r)
    const span = findNormalized(m, p.quote)
    if (!span) continue
    const text = r.text.slice(span.start, span.end)
    const base: Omit<Item, 'id' | 'seq'> = { type: p.type, text: scrub(text), row: r.id, speaker: r.role, verified: true }
    let note: string | undefined
    if (p.type === 'fact') {
      if (!p.value) return { ok: true, item: { ...base, verified: false, why: 'a fact needs a value inside its quote' } }
      const v = sliceValue(r.text, p.quote, p.value, m)
      if (v === null) return { ok: true, item: { ...base, verified: false, why: 'the value is not inside the quote' } }
      base.value = scrub(v)
    }
    if (p.type === 'rule' && r.role !== 'user') { base.verified = false; base.why = 'a standing rule must be the person\'s own words' }
    if (p.label) {
      const bad = unsupportedTokens(p.label, text)
      if (bad.length) note = `label dropped: ${bad.join(', ')} not in the quote`
      else base.label = cut(p.label, 160)
    }
    return { ok: true, item: base, ...(note ? { note } : {}) }
  }
  return { ok: false, reason: 'quote-not-found' }
}

// ---------------------------------------------------------------------------------------------------------------
// Anchors: what must be in the ledger before a compaction, whatever the model did or did not point at.

export type NumberToken = { token: string; start: number; end: number }

const CURRENCY = /^\s*(?:ريال|ريالا|جنيه|دولار|درهم|دينار|sar|usd|egp|sdg|eur|aed|\$|€|£)/i
const CURRENCY_BEFORE = /(?:[$€£]|\b(?:sar|usd|egp|sdg|eur|aed))\s*$/i

/** Numbers worth carrying: three digits or more, a percentage, a currency amount, a date. `precision` also keeps two-digit and decimal figures. */
export function numberTokens(text: string, precision = false): NumberToken[] {
  const m = normMap(text)
  const out: NumberToken[] = []
  const re = /\d+(?:[.,:/-]\d+)*(?:\s?%)?/g
  let x: RegExpExecArray | null
  while ((x = re.exec(m.norm))) {
    const tok = x[0]
    const digits = tok.replace(/\D/g, '').length
    const after = m.norm.slice(x.index + tok.length, x.index + tok.length + 14)
    const before = m.norm.slice(Math.max(0, x.index - 6), x.index)
    const isMoney = CURRENCY.test(after) || CURRENCY_BEFORE.test(before)
    const isPct = tok.endsWith('%')
    const isDate = /^\d{1,4}[/-]\d{1,2}[/-]\d{1,4}$/.test(tok)
    const decimal = /\d[.,]\d/.test(tok)
    const ok = digits >= 3 || isPct || isMoney || isDate || (precision && (digits >= 2 || decimal))
    if (!ok) continue
    const start = m.idx[x.index]!
    const end = m.idx[x.index + tok.length - 1]! + 1
    out.push({ token: text.slice(start, end), start, end })
  }
  return out
}

export type Anchor =
  | { kind: 'user'; row: string; text: string }
  | { kind: 'path'; path: string; row: string; op: string }
  | { kind: 'number'; row: string; speaker: Role; token: string; sentence: string }

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
export const pathOf = (input: Record<string, unknown>) => String(input.file_path ?? input.notebook_path ?? input.path ?? '')

/** Every user prompt, every edited path, and every number of the user's messages and the assistant's final answers. */
export function anchorsOf(rows: readonly Row[], opts: { precision?: boolean } = {}): Anchor[] {
  const out: Anchor[] = []
  const lastAssistantOfTurn = new Set<string>()
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!
    if (r.role === 'assistant' && r.text.trim() && !(rows[i + 1] && rows[i + 1]!.role === 'assistant')) lastAssistantOfTurn.add(r.id)
  }
  for (const r of rows) {
    if (r.role === 'user' && r.isPrompt) {
      const own = stripHarness(r.text)
      if (own) out.push({ kind: 'user', row: r.id, text: own })
    }
    for (const t of r.toolUses) {
      if (!EDIT_TOOLS.has(t.tool) || t.isError) continue
      const p = pathOf(t.input)
      if (p) out.push({ kind: 'path', path: p, row: r.id, op: t.tool === 'Write' ? 'created' : 'edited' })
    }
    const countable = (r.role === 'user' && r.isPrompt) || (r.role === 'assistant' && lastAssistantOfTurn.has(r.id))
    if (!countable) continue
    const text = r.role === 'user' ? stripHarness(r.text) : r.text
    for (const s of sentencesOf(text)) {
      for (const n of numberTokens(s.text, opts.precision)) {
        out.push({ kind: 'number', row: r.id, speaker: r.role, token: n.token, sentence: windowAround(s.text, n.start, n.end) })
      }
    }
  }
  return out
}

function windowAround(s: string, start: number, end: number, max = 300): string {
  if (s.length <= max) return s
  const from = Math.max(0, start - Math.floor((max - (end - start)) / 2))
  return s.slice(from, from + max)
}

/** The corpus an anchor is looked up in: everything the ledger holds as text, normalized. */
export function corpusOf(l: Ledger): string {
  return normalizeArabic(l.items.filter((i) => i.verified).map((i) => `${i.text}\n${i.value ?? ''}\n${i.path ?? ''}`).join('\n'))
}

/** Is `tok` in `corpus` as a whole number, not as a part of a longer one? */
export function tokenIn(corpus: string, tok: string): boolean {
  if (!tok) return true
  let from = 0
  for (;;) {
    const p = corpus.indexOf(tok, from)
    if (p < 0) return false
    const before = corpus[p - 1] ?? ''
    const after = corpus[p + tok.length] ?? ''
    const after2 = corpus[p + tok.length + 1] ?? ''
    const joined = /\d/.test(before) || /\d/.test(after) || (/[.,]/.test(after) && /\d/.test(after2))
    if (!joined) return true
    from = p + 1
  }
}

/** Anchors the ledger does not hold yet. */
export function missingAnchors(anchors: readonly Anchor[], l: Ledger): Anchor[] {
  const corpus = corpusOf(l)
  const head = (t: string) => normalizeArabic(t).slice(0, 200)
  const users = new Set(l.items.filter((i) => i.type === 'user' && i.verified).map((i) => head(i.text)))
  const paths = new Set(l.items.filter((i) => i.type === 'file' && i.verified).map((i) => i.path))
  return anchors.filter((a) => {
    if (a.kind === 'user') return !users.has(head(a.text))
    if (a.kind === 'path') return !paths.has(a.path)
    return !tokenIn(corpus, normalizeArabic(a.token))
  })
}

/** What the file system said about each touched file when the ledger was written. */
export function withFileInfo(l: Ledger, info: ReadonlyMap<string, { mtime?: number; uncommitted?: boolean }>): Ledger {
  return { ...l, items: l.items.map((i) => (i.type === 'file' && i.path && info.has(i.path) ? { ...i, ...info.get(i.path)! } : i)) }
}

/** Files whose modification time is not the one the ledger recorded: the next turn must re-read them. */
export function changedSince(l: Ledger, now: ReadonlyMap<string, number>): string[] {
  return l.items.filter((i) => i.type === 'file' && i.path && i.mtime !== undefined && now.has(i.path) && now.get(i.path) !== i.mtime).map((i) => i.path!)
}

/** A long prompt keeps its head and its tail verbatim and points at the archive for the middle. */
export function capUser(text: string, row: string, cap = 6000): string {
  return text.length > cap ? `${text.slice(0, cap / 2)}\n[… ${text.length - cap} characters: see the archive, row ${row} …]\n${text.slice(-cap / 2)}` : text
}

/** The patch that appends the missing anchors verbatim. */
export function patchFromAnchors(missing: readonly Anchor[], opts: { userCap?: number } = {}): PatchOp[] {
  const cap = opts.userCap ?? 6000
  const ops: PatchOp[] = []
  for (const a of missing) {
    if (a.kind === 'user') {
      ops.push({ op: 'add', item: { type: 'user', text: scrub(capUser(a.text, a.row, cap)), row: a.row, speaker: 'user', verified: true } })
    } else if (a.kind === 'path') {
      ops.push({ op: 'add', item: { type: 'file', text: a.path, path: a.path, ops: [a.op], row: a.row, verified: true } })
    } else {
      ops.push({ op: 'add', item: { type: 'fact', text: scrub(a.sentence), value: scrub(a.token), row: a.row, speaker: a.speaker, verified: true } })
    }
  }
  return ops
}

// ---------------------------------------------------------------------------------------------------------------
// Rendering

export type CoreOpts = { cap?: number; precision?: boolean; ledgerPath?: string; archivePath?: string; at?: string; changedFiles?: readonly string[] }

const q = (s: string) => `«${s.replace(/\s*\n\s*/g, ' ⏎ ')}»`

const LOOKUP_RULE = 'A detail that is not written here is NOT lost. Look it up in the ledger file, then in the archive, then in the source file itself. If it is found nowhere, ask the user: never guess, and never rebuild a figure from memory. Name the source of any figure that comes from before this handoff. Call anything marked UNVERIFIED unverified.'
const PRECISION_RULE = 'PRECISION MODE: this work carries figures (contracts, costs, quantities). Before you use ANY figure, re-read the source file named next to it and check it there; the copy in this handoff is a pointer, not the authority.'

function lastOf(l: Ledger, type: ItemType) { const a = active(l, type); return a[a.length - 1] }

/** The message that replaces the old context: copied lines only, within `cap` characters. */
export function renderCore(l: Ledger, o: CoreOpts = {}): string {
  const cap = o.cap ?? (o.precision ? 9000 : 4000)
  const tries = [
    { task: 700, rule: 220, rules: 12, dec: 160, decs: 10, nextC: 600, files: 15, facts: o.precision ? 40 : 0, fact: 200 },
    { task: 400, rule: 140, rules: 8, dec: 100, decs: 8, nextC: 350, files: 10, facts: o.precision ? 25 : 0, fact: 140 },
    { task: 250, rule: 90, rules: 5, dec: 70, decs: 5, nextC: 200, files: 6, facts: o.precision ? 12 : 0, fact: 90 },
    { task: 150, rule: 60, rules: 3, dec: 50, decs: 3, nextC: 120, files: 3, facts: o.precision ? 6 : 0, fact: 60 },
  ]
  let last = ''
  for (const t of tries) {
    last = render(l, o, t)
    if (last.length <= cap) return last
  }
  // Still over: the hard cut keeps the head (the open task, the lookup rule) and says it cut.
  return `${last.slice(0, cap - 120)}\n[… cut to fit ${cap} characters; the full ledger is at ${o.ledgerPath ?? 'the ledger file'} …]`
}

function render(l: Ledger, o: CoreOpts, t: { task: number; rule: number; rules: number; dec: number; decs: number; nextC: number; files: number; facts: number; fact: number }): string {
  const L: string[] = []
  L.push('TAWFEER HANDOFF. Every quoted line below is copied word for word from the earlier conversation: nothing is paraphrased, computed or re-typed.')
  L.push(`Ledger: ${o.ledgerPath ?? '(not written)'} · Archive: ${o.archivePath ?? '(not written)'} · compaction #${l.compactions + 1}${o.at ? ` · ${o.at}` : ''}`)
  L.push(LOOKUP_RULE)
  if (o.precision) L.push(PRECISION_RULE)
  const task = lastOf(l, 'task')
  const prompts = active(l, 'user')
  const open = task ?? prompts[prompts.length - 1]
  if (open) L.push('', `OPEN TASK (${open.id}${open.row ? `, ${open.row}` : ''}, ${open.speaker ?? 'user'}): ${q(cut(open.text, t.task))}`)
  const rules = active(l, 'rule').slice(-t.rules)
  if (rules.length) { L.push('', 'STANDING RULES (the user\'s own words):'); for (const r of rules) L.push(`- ${r.id}: ${q(cut(r.text, t.rule))}`) }
  const next = lastOf(l, 'next')
  if (next) L.push('', `LAST THING THE ASSISTANT SAID, the end of it (${next.id}${next.row ? `, ${next.row}` : ''}): ${q(cut(next.text, t.nextC))}`)
  const decs = active(l, 'decision').slice(-t.decs)
  if (decs.length) { L.push('', `LATEST DECISIONS (${decs.length} newest; all of them are in the ledger):`); for (const d of decs) L.push(`- ${d.id} (${d.speaker ?? '?'}): ${q(cut(d.text, t.dec))}`) }
  const files = active(l, 'file').filter((f) => f.ops?.some((x) => x !== 'read')).slice(-t.files)
  if (files.length) {
    L.push('', 'FILES TOUCHED:')
    for (const f of files) L.push(`- ${f.path} — ${f.ops?.filter((x) => x !== 'read').join(', ')}${f.uncommitted ? ', uncommitted' : ''}${o.changedFiles?.includes(f.path ?? '') ? ', CHANGED since: re-read it' : ''}`)
  }
  if (t.facts) {
    const facts = active(l, 'fact').slice(-t.facts)
    if (facts.length) {
      L.push('', 'FIGURES (value → source sentence; re-read the source before use):')
      for (const f of facts) L.push(`- ${f.id} ${f.value} (${f.row}, ${f.speaker ?? '?'}): ${q(cut(f.text, t.fact))}`)
    }
  }
  if (l.skills.length) L.push('', `SKILLS LOADED EARLIER: ${l.skills.slice(-12).join(', ')}`)
  const uv = l.items.filter((i) => !i.verified).length
  if (uv) L.push('', `UNVERIFIED notes: ${uv} (listed in the ledger under "غير موثّق"; do not rely on them).`)
  return L.join('\n')
}

/** The whole ledger as a readable file: every item with its id, speaker, source row and quote. */
export function renderFull(l: Ledger, o: { archivePath?: string } = {}): string {
  const H = (s: string) => `\n## ${s}\n`
  const line = (i: Item) => `- ${i.id} [${i.speaker ?? '-'}${i.row ? ` · ${i.row}` : ''}${i.supersededBy ? ` · superseded by ${i.supersededBy}` : ''}] ${i.value ? `**${i.value}** ← ` : ''}${q(i.text)}${i.label ? ` — ${i.label}` : ''}`
  const part = (title: string, type: ItemType, cap = 400) => {
    const xs = l.items.filter((i) => i.type === type && i.verified && !i.supersededBy)
    return xs.length ? `${H(title)}${xs.slice(-cap).map(line).join('\n')}` : ''
  }
  const out: string[] = [`# Session ledger ${l.sessionId}`, `cwd: ${l.cwd} · compactions: ${l.compactions} · items: ${l.items.length}${o.archivePath ? ` · archive: ${o.archivePath}` : ''}`]
  out.push(part('Open task', 'task'), part('Standing rules', 'rule'), part('Decisions', 'decision'), part('Facts (value ← source sentence)', 'fact'), part('Tried and failed', 'failed'), part('Last assistant message (next step)', 'next'))
  const files = l.items.filter((i) => i.type === 'file' && i.verified)
  if (files.length) out.push(`${H('Files')}${files.map((f) => `- ${f.id} ${f.path} — ${(f.ops ?? []).join(', ')}${f.uncommitted ? ' · uncommitted' : ''}${f.mtime ? ` · mtime ${new Date(f.mtime).toISOString()}` : ''}`).join('\n')}`)
  out.push(part('User messages (verbatim)', 'user', 2000))
  if (l.skills.length) out.push(`${H('Skills loaded')}${l.skills.join(', ')}`)
  const uv = l.items.filter((i) => !i.verified)
  if (uv.length) out.push(`${H('غير موثّق (unverified: never in the handoff core)')}${uv.map((i) => `- ${i.id} [${i.type}${i.row ? ` · ${i.row}` : ''}] ${q(i.text)} — ${i.why ?? 'unverified'}`).join('\n')}`)
  const closed = l.items.filter((i) => i.verified && i.supersededBy)
  if (closed.length) out.push(`${H('Superseded')}${closed.slice(-200).map(line).join('\n')}`)
  if (l.archives.length) out.push(`${H('Archives')}${l.archives.map((a) => `- #${a.n} ${a.path} (${a.rows} rows)`).join('\n')}`)
  return out.filter(Boolean).join('\n') + '\n'
}

export { countNormalized }
