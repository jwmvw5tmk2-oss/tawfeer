// Layer A: what the ledger learns from the transcript with no model at all. Every item's text is a slice of a row.
import { anchorsOf, capUser, missingAnchors, patchFromAnchors, scrub, type Anchor, type Item, type Ledger, type PatchOp, type Row, pathOf } from './ledger.ts'
import { cut, sentencesOf, stripHarness } from './text.ts'

export type Msg = {
  role: 'user' | 'assistant'
  text: string
  toolUses?: readonly { tool_use_id?: string; tool: string; input: Record<string, unknown>; text?: string; isError?: boolean }[]
  toolResults?: readonly { tool_use_id?: string; text: string; isError: boolean }[]
  uuid?: string
  handle?: string
}

const HANDOFF_MARK = 'TAWFEER HANDOFF'

/** Rows of the transcript as the ledger sees them. Row ids are `<prefix><index>` in the list given (the prefix names the compaction, so ids never repeat). */
export function rowsOf(messages: readonly Msg[], prefix = 'm'): Row[] {
  const resultsById = new Map<string, { text: string; isError: boolean }>()
  for (const m of messages) for (const r of m.toolResults ?? []) if (r.tool_use_id) resultsById.set(r.tool_use_id, r)
  return messages.map((m, i) => {
    const own = m.role === 'user' ? stripHarness(m.text ?? '') : (m.text ?? '')
    const isPrompt =
      m.role === 'user' &&
      !(m.toolResults && m.toolResults.length) &&
      own.length > 0 &&
      !own.startsWith(HANDOFF_MARK) &&
      !/^<(?:command-name|command-message|local-command)/.test((m.text ?? '').trimStart())
    return {
      id: `${prefix}${i}`,
      role: m.role,
      text: m.text ?? '',
      isPrompt,
      n: i,
      toolUses: (m.toolUses ?? []).map((t) => {
        const res = t.tool_use_id ? resultsById.get(t.tool_use_id) : undefined
        return { tool: t.tool, input: t.input ?? {}, isError: Boolean(t.isError ?? res?.isError), text: String(t.text ?? res?.text ?? '') }
      }),
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Patterns, Arabic and English. Matched on the person's own sentences only.

const RULE = /(?:^|\s)(?:دائم[ًا]?|دايم[ًا]?|أبد[ًا]|ابد[ًا]|لا\s+(?:تقم|تفعل|تكتب|تعدل|تمس|تنشر|ترسل|تحذف|تستخدم|تلمس)|ما\s+تـ?(?:عدل|حذف|رفع|نشر|لمس)|ممنوع|يجب|لازم|إياك|ايّاك|اياك|من\s+الآن|من\s+الان|تذكر|قاعدة|القاعدة|always|never|must|do not|don't|dont|from now on|remember that|rule:)/i
const DECISION = /(?:اتفقنا|قررنا|قرّرت|قررت|خلاص\s|اعتمد|نعتمد|نمشي|ماشي\s+على|الخيار\s+(?:الأول|الاول|الثاني|الثاني|الثالث|\w+)|نختار|اخترت|اخترنا|approved|decided|let'?s go with|go with|we'?ll use|use option|final decision)/i
const CHECK = /\b(?:npm\s+(?:run\s+)?(?:test|build|lint)|pnpm\s+(?:test|build)|yarn\s+(?:test|build)|node\s+--test|pytest|python\s+-m\s+(?:pytest|unittest)|cargo\s+(?:test|build)|go\s+(?:test|build)|tsc\b|claude\s+plugin\s+(?:validate|test)|make\s+(?:test|build)|dotnet\s+(?:test|build)|gradle\w*\s+(?:test|build)|mvn\s+(?:test|package))/i

export const isCheckCommand = (cmd: string) => CHECK.test(cmd)

type Add = Extract<PatchOp, { op: 'add' }>

const userRows = (rows: readonly Row[]) => rows.filter((r) => r.isPrompt)

/** Every prompt, verbatim, as a `user` item (long ones are cut with a pointer by patchFromAnchors). */
export function promptItems(rows: readonly Row[]): Add[] {
  return userRows(rows).map((r) => ({ op: 'add' as const, item: { type: 'user' as const, text: scrub(capUser(stripHarness(r.text), r.id)), row: r.id, speaker: 'user' as const, verified: true } }))
}

/** Sentences of the person's prompts that read as a standing rule. */
export function ruleItems(rows: readonly Row[]): Add[] {
  const out: Add[] = []
  for (const r of userRows(rows)) {
    for (const s of sentencesOf(stripHarness(r.text))) {
      if (s.text.length < 12 || s.text.length > 400) continue
      if (!RULE.test(` ${s.text}`)) continue
      out.push({ op: 'add', item: { type: 'rule', text: scrub(s.text), row: r.id, speaker: 'user', verified: true } })
    }
  }
  return out
}

export function decisionItems(rows: readonly Row[]): Add[] {
  const out: Add[] = []
  for (const r of userRows(rows)) {
    for (const s of sentencesOf(stripHarness(r.text))) {
      if (s.text.length < 8 || s.text.length > 400) continue
      if (!DECISION.test(s.text)) continue
      out.push({ op: 'add', item: { type: 'decision', text: scrub(s.text), row: r.id, speaker: 'user', verified: true } })
    }
  }
  return out
}

/** The newest substantive prompt is the open task, until a model's verified pointer says otherwise. */
export function taskItem(rows: readonly Row[]): Add | null {
  const prompts = userRows(rows).filter((r) => stripHarness(r.text).replace(/\s/g, '').length >= 25)
  const r = prompts[prompts.length - 1]
  if (!r) return null
  return { op: 'add', item: { type: 'task', text: scrub(stripHarness(r.text)), row: r.id, speaker: 'user', verified: true } }
}

/** The end of the last assistant message, verbatim: where the work stood. */
export function nextItem(rows: readonly Row[], tail = 1500): Add | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!
    if (r.role !== 'assistant' || !r.text.trim()) continue
    const t = r.text.trim()
    return { op: 'add', item: { type: 'next', text: scrub(t.length > tail ? t.slice(-tail) : t), row: r.id, speaker: 'assistant', verified: true } }
  }
  return null
}

const FILE_OPS: Record<string, string> = { Edit: 'edited', MultiEdit: 'edited', NotebookEdit: 'edited', Write: 'created', Read: 'read' }

/** Files the tools touched: path, what was done. Failed calls do not count. */
export function fileItems(rows: readonly Row[]): Add[] {
  const byPath = new Map<string, { ops: Set<string>; row: string }>()
  for (const r of rows) {
    for (const t of r.toolUses) {
      const op = FILE_OPS[t.tool]
      if (!op || t.isError) continue
      const p = pathOf(t.input)
      if (!p) continue
      const e = byPath.get(p) ?? { ops: new Set<string>(), row: r.id }
      e.ops.add(op)
      e.row = r.id
      byPath.set(p, e)
    }
  }
  return [...byPath].map(([path, e]) => ({ op: 'add' as const, item: { type: 'file' as const, text: path, path, ops: [...e.ops], row: e.row, verified: true } }))
}

/** Commands that failed, with the first line of what they said. */
export function failedItems(rows: readonly Row[], cap = 30): Add[] {
  const out: Add[] = []
  for (const r of rows) {
    for (const t of r.toolUses) {
      if (!t.isError || t.tool !== 'Bash') continue
      const cmd = String(t.input.command ?? '').trim()
      const first = t.text.split('\n').find((l) => l.trim()) ?? ''
      if (!cmd) continue
      out.push({ op: 'add', item: { type: 'failed', text: scrub(`${cut(cmd, 200)} → ${cut(first.trim(), 200)}`), row: r.id, speaker: 'assistant', verified: true } })
    }
  }
  return out.slice(-cap)
}

/** Did the last check command in these rows fail? null when none ran. */
export function lastCheckFailed(rows: readonly Row[]): boolean | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    for (const t of [...rows[i]!.toolUses].reverse()) {
      if (t.tool === 'Bash' && CHECK.test(String(t.input.command ?? ''))) return t.isError
    }
  }
  return null
}

/** Everything Layer A knows, as one patch (duplicates are dropped by applyPatch). */
export function layerA(rows: readonly Row[], ledger: Ledger, opts: { precision?: boolean } = {}): { ops: PatchOp[]; missing: Anchor[] } {
  const ops: PatchOp[] = [...promptItems(rows), ...ruleItems(rows), ...decisionItems(rows), ...fileItems(rows), ...failedItems(rows)]
  const task = taskItem(rows)
  if (task) ops.push(task)
  const next = nextItem(rows)
  if (next) ops.push(next)
  // Anchors last: the safety net adds whatever the rest left out (numbers, paths, prompts).
  const probe = { ...ledger, items: [...ledger.items] }
  let seq = probe.seq
  for (const o of ops) if (o.op === 'add') probe.items.push({ ...o.item, id: `tmp${++seq}`, seq })
  const missing = missingAnchors(anchorsOf(rows, opts), probe)
  ops.push(...patchFromAnchors(missing))
  // Precision work (contracts, costs): every figure becomes its own fact with its source sentence, so each can be re-read.
  if (opts.precision) ops.push(...patchFromAnchors(anchorsOf(rows, opts).filter((a) => a.kind === 'number')))
  return { ops, missing }
}

export type { Item }
