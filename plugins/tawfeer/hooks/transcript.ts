// The archive: the whole transcript flattened to text before each compaction, and the code search over it.
import { scrub, type Row } from './ledger.ts'
import { cut, findNormalized, normMap, normalizeArabic } from './text.ts'

const RESULT_CAP = 20000

/** One text file: a header per row (`=== row <id> <role> ===`), the text, then the tool calls and results. Secrets are scrubbed. */
export function flatten(rows: readonly Row[]): string {
  return rows.map((r) => {
    const tools = r.toolUses.map((t) => `  [tool ${t.tool}] ${cut(JSON.stringify(t.input), 4000)}${t.text ? `\n  [${t.isError ? 'error' : 'result'}] ${cut(t.text, RESULT_CAP)}` : ''}`).join('\n')
    return `=== row ${r.id} ${r.role}${r.isPrompt ? ' (prompt)' : ''} ===\n${scrub(r.text)}${tools ? `\n${scrub(tools)}` : ''}`
  }).join('\n\n') + '\n'
}

export type Chunk = { rowId: string; text: string; ordinal: number }

/** The archive cut into chunks of about `size` characters at row and line boundaries. */
export function chunkArchive(archive: string, size = 3000): Chunk[] {
  const out: Chunk[] = []
  const parts = archive.split(/^=== row (\S+) (?:user|assistant)(?: \(prompt\))? ===$/m)
  // split with a capture group: [pre, id, body, id, body, ...]
  for (let i = 1; i < parts.length; i += 2) {
    const id = parts[i]!
    const body = (parts[i + 1] ?? '').trim()
    if (!body) continue
    for (let p = 0; p < body.length; p += size) out.push({ rowId: id, text: body.slice(p, p + size), ordinal: out.length })
  }
  return out
}

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'is', 'and', 'or', 'for', 'what', 'was', 'were', 'that', 'this', 'with', 'من', 'في', 'على', 'الى', 'إلى', 'عن', 'ما', 'هو', 'هي', 'هل', 'كم', 'ماذا', 'كان', 'التي', 'الذي', 'هذا', 'هذه'])

export function tokensOf(s: string): string[] {
  return normalizeArabic(s).split(/[^\p{L}\p{N}_./\\:-]+/u).filter((t) => t.length >= 2 && !STOP.has(t))
}

/** Keyword search with Arabic normalization: the `k` best chunks, best first. No model involved. */
export function searchArchive(chunks: readonly Chunk[], query: string, k = 3): { chunk: Chunk; score: number }[] {
  const qs = [...new Set(tokensOf(query))]
  if (!qs.length) return []
  const scored: { chunk: Chunk; score: number }[] = []
  for (const c of chunks) {
    const n = normalizeArabic(c.text)
    let score = 0
    for (const t of qs) {
      let from = 0
      let hits = 0
      for (;;) { const p = n.indexOf(t, from); if (p < 0) break; hits++; from = p + t.length; if (hits >= 5) break }
      if (hits) score += 1 + Math.log(hits) + (/\d/.test(t) ? 1.5 : 0)
    }
    if (score > 0) scored.push({ chunk: c, score })
  }
  return scored.sort((a, b) => b.score - a.score || a.chunk.ordinal - b.chunk.ordinal).slice(0, k)
}

/** A quote a model returned, checked against the chunk text: the slice of the chunk if it stands there, else null. */
export function verifiedQuote(chunkText: string, quote: string): string | null {
  const span = findNormalized(normMap(chunkText), quote)
  if (!span || normalizeArabic(quote).length < 6) return null
  return chunkText.slice(span.start, span.end)
}
