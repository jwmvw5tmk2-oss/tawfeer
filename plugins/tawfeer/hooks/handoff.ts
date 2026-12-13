// What the compaction hook answers: the extractive handoff, then the last turns kept whole by the engine's own handles.
import type { Row } from './ledger.ts'

export type Keepable = { handle?: string }

/**
 * Index where the kept tail starts: a user prompt (never a tool result), so no tool call is cut from its result.
 * Keeps up to `turns` prompts' worth of rows while the tail stays under `maxChars`, and at least one.
 */
export function keepStart(rows: readonly Row[], turns = 3, maxChars = 60000): number {
  const starts: number[] = []
  rows.forEach((r, i) => { if (r.isPrompt) starts.push(i) })
  if (!starts.length) return rows.length
  const size = (from: number) => rows.slice(from).reduce((a, r) => a + r.text.length + r.toolUses.reduce((b, t) => b + t.text.length + 200, 0), 0)
  let pick = starts[starts.length - 1]!
  for (let k = 2; k <= turns && starts.length - k >= 0; k++) {
    const cand = starts[starts.length - k]!
    if (size(cand) > maxChars) break
    pick = cand
  }
  return pick
}

/** A kept message must carry the engine's handle: a message without one would be rebuilt from text and could lose its tool blocks. */
export function keptWithHandles<T extends Keepable>(messages: readonly T[], from: number): { kept: T[]; ok: boolean } {
  const kept = messages.slice(from)
  return { kept: kept as T[], ok: kept.every((m) => typeof m.handle === 'string' && m.handle.length > 0) }
}

export const HANDOFF_MARK = 'TAWFEER HANDOFF'
