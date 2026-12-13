// When does a compaction pay for itself? Pure arithmetic over the context size and the model's list price.
// Prices: USD per million tokens, API list prices (the same table AutoMode's usage report uses, read 2026-10-17).
// A model with no row has no price: the answer is null, never a guess.

const PRICES: { match: RegExp; input: number; readX: number }[] = [
  { match: /opus-5-5|opus-5\.5/, input: 4, readX: 0.05 },
  { match: /sonnet-5-5|sonnet-5\.5/, input: 2, readX: 0.05 },
  { match: /haiku-5-5|haiku-5\.5/, input: 0.1, readX: 0.1 },
]

export const priceOf = (model: string | undefined | null) => PRICES.find((p) => p.match.test(model ?? '')) ?? null

export type Payback = { writeUsd: number; savePerRequestUsd: number; requests: number }

/**
 * `ctx`: tokens the next request would carry unchanged. `after`: tokens it would carry after the compaction.
 * The compaction costs one write of the new prefix (5-minute cache, 1.25x input) plus `extraUsd` (the probe's model calls).
 * It saves `(ctx - after)` cache-read tokens on every later request.
 */
export function paybackRequests(a: { ctx: number; after: number; model: string | undefined | null; extraUsd?: number }): Payback | null {
  const p = priceOf(a.model)
  if (!p || a.after >= a.ctx) return null
  const writeUsd = (a.after * p.input * 1.25) / 1e6 + (a.extraUsd ?? 0.05)
  const savePerRequestUsd = ((a.ctx - a.after) * p.input * p.readX) / 1e6
  return { writeUsd, savePerRequestUsd, requests: Math.ceil(writeUsd / savePerRequestUsd) }
}

export type Verdict = { ok: boolean; reason: string; payback: Payback | null }

/** A compaction is worth running when it pays back within `horizon` requests. */
export function shouldCompact(a: { ctx: number; after: number; model: string | undefined | null; horizon?: number }): Verdict {
  const pb = paybackRequests(a)
  if (!pb) return { ok: false, reason: 'no price for this model, or nothing to save', payback: null }
  const h = a.horizon ?? 25
  return pb.requests <= h
    ? { ok: true, reason: `pays back in about ${pb.requests} requests`, payback: pb }
    : { ok: false, reason: `would need about ${pb.requests} requests to pay back (limit ${h})`, payback: pb }
}
