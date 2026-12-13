// Text helpers shared by every pure module: Arabic-aware normalization that keeps a map back to the original
// text, so a value found in a normalized quote can be sliced out of the ORIGINAL source, never retyped.

const DROP = /[ً-ٰٟـ​-‏‪-‮⁦-⁩﻿]/
const MAP: Record<string, string> = {
  'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ى': 'ي', 'ة': 'ه', 'ؤ': 'و', 'ئ': 'ي',
  '٫': '.', '٬': ',', '،': ',', '؛': ';', '؟': '?',
}

function digitOf(c: string): string | null {
  const code = c.charCodeAt(0)
  if (code >= 0x660 && code <= 0x669) return String(code - 0x660)
  if (code >= 0x6f0 && code <= 0x6f9) return String(code - 0x6f0)
  return null
}

export type NormMap = { norm: string; idx: number[]; src: string }

/** Normalizes `s` (diacritics and tatweel dropped, alef/yeh/teh-marbuta forms folded, Arabic digits to Latin, whitespace collapsed, lowercased) and keeps, for each normalized character, the index it came from in `s`. */
export function normMap(s: string): NormMap {
  let norm = ''
  const idx: number[] = []
  let lastSpace = true
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (DROP.test(c)) continue
    if (/\s/.test(c)) {
      if (!lastSpace) { norm += ' '; idx.push(i); lastSpace = true }
      continue
    }
    lastSpace = false
    let m = digitOf(c) ?? MAP[c] ?? c
    if (m.length === 1) { const l = m.toLowerCase(); if (l.length === 1) m = l }
    norm += m
    idx.push(i)
  }
  return { norm, idx, src: s }
}

export function normalizeArabic(s: string): string {
  return normMap(s).norm.trim()
}

/** A diacritic that follows the last matched letter belongs to it: the end moves past it. */
export function extendOverMarks(src: string, end: number): number {
  while (end < src.length && DROP.test(src[end]!)) end++
  return end
}

/** Where `needle` stands in `source` once both are normalized: the span in the ORIGINAL `source`, or null. */
export function findNormalized(source: string | NormMap, needle: string, from = 0): { start: number; end: number } | null {
  const m = typeof source === 'string' ? normMap(source) : source
  const n = normalizeArabic(needle)
  if (!n) return null
  const pos = m.norm.indexOf(n, from)
  if (pos < 0) return null
  const start = m.idx[pos]!
  return { start, end: extendOverMarks(m.src, m.idx[pos + n.length - 1]! + 1) }
}

/** The spans of the normalized-needle matches beyond the first: how many places a quote stands. */
export function countNormalized(source: string | NormMap, needle: string): number {
  const m = typeof source === 'string' ? normMap(source) : source
  const n = normalizeArabic(needle)
  if (!n) return 0
  let c = 0
  let from = 0
  for (;;) {
    const p = m.norm.indexOf(n, from)
    if (p < 0) return c
    c++
    from = p + Math.max(1, n.length)
    if (c > 50) return c
  }
}

/** A sentence of `text` with its offsets in `text` (split after . ! ? ؟ and at line breaks). */
export function sentencesOf(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = []
  let from = 0
  const push = (to: number) => {
    const raw = text.slice(from, to)
    const t = raw.trim()
    if (t) out.push({ text: t, start: from + (raw.length - raw.trimStart().length) })
    from = to
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === '\n') { push(i); continue }
    if (c === '!' || c === '?' || c === '؟') { while (i + 1 < text.length && /[!?؟]/.test(text[i + 1]!)) i++; push(i + 1); continue }
    // A full stop ends a sentence only before a space or the end: "2.5" and "a.ts" stay whole.
    if (c === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1]!))) push(i + 1)
  }
  push(text.length)
  return out
}

/** Text of a user row with the harness's own blocks removed: only what the person wrote (and pasted). */
export function stripHarness(text: string): string {
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/<local-command-[a-z-]+>[\s\S]*?<\/local-command-[a-z-]+>/g, '').trim()
}

export function cut(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s
}
