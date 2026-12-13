// The recall probe: before a compaction, can the handoff alone answer the questions the next turns will ask?
//   1. a model that sees the whole conversation (and not the ledger) writes questions with answers COPIED from it;
//   2. code keeps only the questions whose answer really stands in the transcript;
//   3. a model that sees the handoff alone answers them, with "NOT_IN_HANDOFF" when it cannot;
//   4. pure code grades: numbers and names must match exactly. A missing answer beats a wrong one.
import { findNormalized, normMap, normalizeArabic, type NormMap } from './text.ts'
import { numberTokens, tokenIn, type Row } from './ledger.ts'

export const NOT_IN_HANDOFF = 'NOT_IN_HANDOFF'
export const PASS_SCORE = 9
export const QUESTIONS = 10

export function probePrompt(n = QUESTIONS): string {
  return [
    `Write ${n} questions that someone who continues this conversation after its earlier part is gone would most likely need answered. Cover: the open task and what counts as done, rules the user set, decisions made, exact figures and where they came from, file paths and their roles, what was tried and failed, and the next step.`,
    'For each question give the answer by COPYING the exact words from the conversation: a quote, never a rewrite, never a computed value.',
    'Reply with JSON only: [{"q": "...", "a": "exact words copied from the conversation"}]',
  ].join('\n')
}

export function answerPrompt(handoff: string, questions: readonly string[]): { system: string; prompt: string } {
  return {
    system: `You answer questions about a conversation using ONLY the handoff text you are given. Copy the exact words, figures and paths from it. If the handoff does not contain the answer, reply exactly ${NOT_IN_HANDOFF} for that question. Never guess, never compute, never use outside knowledge. Reply with JSON only: [{"n": 1, "a": "..."}]`,
    prompt: `HANDOFF:\n${handoff}\n\nQUESTIONS:\n${questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}`,
  }
}

function jsonList(text: string): unknown[] | null {
  const body = (text ?? '').replace(/```(?:json)?/gi, '')
  const a = body.indexOf('[')
  const b = body.lastIndexOf(']')
  if (a < 0 || b <= a) return null
  try { const v = JSON.parse(body.slice(a, b + 1)); return Array.isArray(v) ? v : null } catch { return null }
}

export type QA = { q: string; a: string }

/** Questions a model wrote, kept only when their answer is a real quote from a row (the ground truth must itself be verified). */
export function parseQuestions(text: string, rows: readonly Row[], cache?: Map<string, NormMap>): { qa: QA[]; dropped: number } {
  const list = jsonList(text) ?? []
  const maps = cache ?? new Map<string, NormMap>()
  const qa: QA[] = []
  let dropped = 0
  for (const x of list) {
    const r = x as { q?: unknown; a?: unknown }
    if (typeof r?.q !== 'string' || typeof r?.a !== 'string' || normalizeArabic(r.a).length < 2) { dropped++; continue }
    const answer = r.a
    const found = rows.some((row) => {
      if (row.text.length < answer.length / 2) return false
      let m = maps.get(row.id)
      if (!m) { m = normMap(row.text); maps.set(row.id, m) }
      return findNormalized(m, answer) !== null
    })
    if (found) qa.push({ q: r.q, a: answer }); else dropped++
  }
  return { qa, dropped }
}

export function parseAnswers(text: string, count: number): (string | null)[] {
  const list = jsonList(text) ?? []
  const out: (string | null)[] = Array.from({ length: count }, () => null)
  for (const x of list) {
    const r = x as { n?: unknown; a?: unknown }
    const n = typeof r?.n === 'number' ? r.n : Number(r?.n)
    if (Number.isInteger(n) && n >= 1 && n <= count && typeof r.a === 'string') out[n - 1] = r.a
  }
  return out
}

const KEY_TOKEN = /[\p{L}\p{N}_]*[\p{N}_./\\:-][\p{L}\p{N}_./\\:-]*|[A-Za-z][A-Za-z0-9]{3,}/gu

/** The tokens an answer must contain: figures, paths, identifiers, names in Latin script. */
export function keyTokens(expected: string): string[] {
  const set = new Set<string>()
  for (const n of numberTokens(expected, true)) set.add(normalizeArabic(n.token))
  for (const m of normalizeArabic(expected).matchAll(KEY_TOKEN)) {
    const t = m[0].replace(/^[.:/\\-]+|[.:/\\-]+$/g, '')
    if (t.length >= 3) set.add(t)
  }
  return [...set]
}

export type Grade = { q: string; verdict: 'pass' | 'miss' | 'wrong'; expected: string; got: string | null }

/** Pure grading. pass: every key token is in the answer. miss: no answer (NOT_IN_HANDOFF or empty). wrong: an answer that lacks a key token or invents a figure. */
export function gradeAnswers(qa: readonly QA[], answers: readonly (string | null)[], handoffCorpus = ''): { score: number; total: number; grades: Grade[]; misses: Grade[] } {
  const corpus = normalizeArabic(handoffCorpus)
  const grades: Grade[] = qa.map((x, i) => {
    const got = answers[i] ?? null
    if (got === null || got.trim() === '' || got.trim().toUpperCase().startsWith(NOT_IN_HANDOFF)) return { q: x.q, verdict: 'miss', expected: x.a, got }
    const n = normalizeArabic(got)
    const keys = keyTokens(x.a)
    const have = keys.every((k) => tokenIn(n, k) || n.includes(k))
    // A figure in the answer that is neither in the expected text nor in the handoff is an invention.
    const invented = numberTokens(got, true).some((t) => { const k = normalizeArabic(t.token); return !tokenIn(normalizeArabic(x.a), k) && !tokenIn(corpus, k) })
    if (!keys.length) {
      // No figure or name to match: the answer must share most of the expected words.
      const ew = normalizeArabic(x.a).split(' ').filter((w) => w.length >= 3)
      const hit = ew.filter((w) => n.includes(w)).length
      return { q: x.q, verdict: ew.length && hit / ew.length >= 0.6 && !invented ? 'pass' : 'wrong', expected: x.a, got }
    }
    return { q: x.q, verdict: have && !invented ? 'pass' : 'wrong', expected: x.a, got }
  })
  return { score: grades.filter((g) => g.verdict === 'pass').length, total: grades.length, grades, misses: grades.filter((g) => g.verdict !== 'pass') }
}

/** Does this score allow a compaction? `total` below 8 means the probe could not be trusted: no. */
export function probePasses(score: number, total: number): boolean {
  return total >= 8 && score >= Math.min(PASS_SCORE, total) && score / total >= 0.9
}
