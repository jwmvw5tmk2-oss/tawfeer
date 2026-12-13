// The trigger phrase: the person asks the session to load its skills ("استدعي مهاراتك"), which pulls tens of
// thousands of tokens of skill bodies into the context. Compacting first keeps that cost off the old context.
// Pure: text in, verdict out.
import { normalizeArabic } from './text.ts'

// Arabic verbs: call / use / employ / run / activate / load / summon. Checked on the normalized text
// (alef forms folded, diacritics dropped), so "إستدعي", "استدعِ" and "استدعي" all match.
const AR = /(?:^|[\s,.;:!?"'(])(?:استدعي|استدع|استخدم|استعمل|شغل|فعل|حمل|نادي)\s+(?:كل\s+)?(?:مهاراتك|مهاراتك\s+كلها|المهارات|كل\s+المهارات|skills|مهاره\s+(?:ال)?توفير|(?:ال)?توفير|tawfeer)(?=$|[\s,.;:!?"')])/
const EN = /\b(?:use|call|invoke|load|activate|run|summon)\s+(?:all\s+)?(?:of\s+)?(?:your|the)\s+(?:all\s+)?skills\b/

export type Trigger = { hit: boolean; phrase?: string }

/**
 * Does this prompt ask for the skills to be loaded? Only a short prompt, or a phrase near its start, counts:
 * a long pasted document that happens to contain the words is not a command.
 */
export function matchTrigger(text: string): Trigger {
  const raw = (text ?? '').trim()
  if (!raw || raw.startsWith('/')) return { hit: false }
  const n = normalizeArabic(raw)
  const head = n.length > 600 ? n.slice(0, 300) : n
  const m = AR.exec(head) ?? EN.exec(head)
  if (!m) return { hit: false }
  return { hit: true, phrase: m[0].replace(/^[\s,.;:!?"'(]+/, '') }
}

/** Origins that are a person typing (the terminal, the app through the SDK, a phone). Everything else never triggers. */
export function isHumanOrigin(origin: { kind?: string } | undefined | null): boolean {
  const k = origin?.kind
  return k === 'composer' || k === 'sdk' || k === 'bridge'
}
