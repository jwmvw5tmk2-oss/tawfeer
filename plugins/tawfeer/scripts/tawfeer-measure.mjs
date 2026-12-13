#!/usr/bin/env node
// tawfeer phase 0: where do a session's tokens go?
//
// Reads one Claude Code transcript (JSONL) and prints, from the usage the API itself reported:
//   - per request: context size (input + cache read + cache write) and weighted API cost
//   - the cost split: cache reads vs cache writes vs fresh input vs output
//   - how the cost spreads over context-size bands (what a compaction could save)
//   - compaction boundaries (summary rows, or a context drop of 40% or more)
//   - the fixed overhead: first request's context, the system prompt, the tool schemas, the skill listing
//   - what the transcript's content is made of (characters by kind), as a rough guide to what fills the context
// It reads counts and sizes only. No prompt text and no file content is printed.
//
// Usage: node tawfeer-measure.mjs [sessionId | path/to/file.jsonl | --latest] [--json] [--floor=60000]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
const PROJECTS = path.join(CONFIG_DIR, 'projects')

// USD per million tokens, API list prices (same table AutoMode's am-usage.mjs uses, read 2026-10-17).
// Cache write: 1.25x input for the 5 minute cache, 2x for the 1 hour cache. A model with no row is priced "unknown", never 0.
const PRICES = [
  { match: /opus-5-5|opus-5\.5/, input: 4, output: 20, cacheReadX: 0.05 },
  { match: /sonnet-5-5|sonnet-5\.5/, input: 2, output: 10, cacheReadX: 0.05 },
  { match: /haiku-5-5|haiku-5\.5/, input: 0.1, output: 0.5, cacheReadX: 0.1 },
]
const priceFor = (m) => PRICES.find((p) => p.match.test(m || ''))

export function costOf(model, r) {
  const p = priceFor(model)
  if (!p) return null
  const M = 1e6
  return {
    input: (r.input * p.input) / M,
    output: (r.output * p.output) / M,
    cacheWrite: (r.cacheWrite5m * p.input * 1.25 + r.cacheWrite1h * p.input * 2) / M,
    cacheRead: (r.cacheRead * p.input * p.cacheReadX) / M,
  }
}

function findFile(arg) {
  if (arg && arg.endsWith('.jsonl') && fs.existsSync(arg)) return arg
  let best = null
  for (const proj of fs.readdirSync(PROJECTS)) {
    const dir = path.join(PROJECTS, proj)
    let entries
    try { entries = fs.readdirSync(dir) } catch { continue }
    for (const f of entries) {
      if (!f.endsWith('.jsonl')) continue
      const p = path.join(dir, f)
      if (arg && arg !== '--latest') { if (f === `${arg}.jsonl`) return p; continue }
      const t = fs.statSync(p).mtimeMs
      if (!best || t > best.t) best = { p, t }
    }
  }
  return best && best.p
}

const len = (x) => (typeof x === 'string' ? x.length : x == null ? 0 : JSON.stringify(x).length)

/** Pure: rows (parsed JSONL lines) in, the whole report out. Exported for the test. */
export function analyze(rows, { floor = 60000 } = {}) {
  // One streamed response writes several lines with the same message.id: keep the last usage, in first-seen order.
  const order = []
  const byId = new Map()
  const toolNames = new Map()
  const kinds = { userText: 0, assistantText: 0, toolUseInput: 0, attachment: 0, thinking: 0 }
  const toolResult = {}
  const attachKinds = {}
  const compactRows = []
  let systemChars = null, toolsChars = null, toolCount = null, skillListingChars = 0
  rows.forEach((d, i) => {
    if (d.type === 'api-request-shape' && d.shape && systemChars === null) {
      systemChars = len(d.shape.system); toolsChars = len(d.shape.tools); toolCount = Array.isArray(d.shape.tools) ? d.shape.tools.length : null
    }
    if (d.isCompactSummary || (d.type === 'system' && /compact/.test(d.subtype || ''))) compactRows.push(i)
    if (d.type === 'attachment' && d.attachment) {
      const k = d.attachment.type || 'unknown'
      const n = len(d.attachment)
      attachKinds[k] = attachKinds[k] || { count: 0, chars: 0 }
      attachKinds[k].count++; attachKinds[k].chars += n
      kinds.attachment += n
      if (k === 'skill_listing') skillListingChars = Math.max(skillListingChars, len(d.attachment.content))
    }
    if (d.isSidechain) return
    if (d.type === 'assistant' && d.message) {
      const m = d.message
      for (const b of Array.isArray(m.content) ? m.content : []) {
        if (b.type === 'tool_use') { toolNames.set(b.id, b.name); kinds.toolUseInput += len(b.input) }
        else if (b.type === 'text') kinds.assistantText += len(b.text)
        else if (b.type === 'thinking') kinds.thinking += len(b.thinking)
      }
      if (m.usage && m.model && m.model !== '<synthetic>') {
        const key = m.id || `row${i}`
        if (!byId.has(key)) order.push(key)
        byId.set(key, { model: m.model, u: m.usage, ts: d.timestamp, i })
      }
    } else if (d.type === 'user' && d.message) {
      const c = d.message.content
      if (typeof c === 'string') kinds.userText += c.length
      else for (const b of Array.isArray(c) ? c : []) {
        if (b.type === 'text') kinds.userText += len(b.text)
        else if (b.type === 'tool_result') {
          const name = toolNames.get(b.tool_use_id) || 'unknown'
          toolResult[name] = toolResult[name] || { count: 0, chars: 0 }
          toolResult[name].count++; toolResult[name].chars += len(b.content)
        }
      }
    }
  })

  const reqs = order.map((k, n) => {
    const { model, u, ts, i } = byId.get(k)
    const cc = u.cache_creation || {}
    const hasSplit = cc.ephemeral_5m_input_tokens != null || cc.ephemeral_1h_input_tokens != null
    const r = {
      input: u.input_tokens || 0,
      output: u.output_tokens || 0,
      cacheRead: u.cache_read_input_tokens || 0,
      cacheWrite5m: hasSplit ? cc.ephemeral_5m_input_tokens || 0 : u.cache_creation_input_tokens || 0,
      cacheWrite1h: hasSplit ? cc.ephemeral_1h_input_tokens || 0 : 0,
    }
    const ctx = r.input + r.cacheRead + r.cacheWrite5m + r.cacheWrite1h
    return { n, i, ts, model, ctx, ...r, cost: costOf(model, r) }
  })

  const sum = (f) => reqs.reduce((a, r) => a + f(r), 0)
  const totalCost = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }
  let unpriced = 0
  for (const r of reqs) {
    if (!r.cost) { unpriced++; continue }
    for (const k of Object.keys(totalCost)) totalCost[k] += r.cost[k]
  }
  const costTotal = totalCost.input + totalCost.output + totalCost.cacheWrite + totalCost.cacheRead

  // Cost by context band: what part of the bill is paid at which context size.
  const bands = [[0, 100e3], [100e3, 200e3], [200e3, 400e3], [400e3, 1e12]].map(([lo, hi]) => ({ lo, hi, requests: 0, cost: 0, cacheReadTokens: 0 }))
  for (const r of reqs) {
    const b = bands.find((x) => r.ctx >= x.lo && r.ctx < x.hi)
    b.requests++; b.cacheReadTokens += r.cacheRead
    if (r.cost) b.cost += r.cost.input + r.cost.output + r.cost.cacheWrite + r.cost.cacheRead
  }

  // Compaction boundaries: a summary row, or a context drop of 40% or more between consecutive requests.
  const drops = []
  for (let k = 1; k < reqs.length; k++) if (reqs[k - 1].ctx > 50000 && reqs[k].ctx < reqs[k - 1].ctx * 0.6) drops.push({ at: k, from: reqs[k - 1].ctx, to: reqs[k].ctx })

  // What a compaction at the floor would have saved, as a rough bound: every request above (base + floor) is
  // charged at (base + floor) instead, plus nothing for the summary. Cache-read price only: an upper bound on the
  // read savings, not a promise (the compaction itself writes the new prefix once).
  const base = reqs.length ? reqs[0].ctx : 0
  const cap = base + floor
  let cappedReadTokens = 0, actualReadTokens = 0
  for (const r of reqs) { actualReadTokens += r.cacheRead; cappedReadTokens += Math.min(r.cacheRead, Math.max(0, cap - r.cacheWrite5m - r.cacheWrite1h - r.input)) }
  const readPrice = priceFor(reqs[0]?.model)
  const potentialReadSaving = readPrice ? ((actualReadTokens - cappedReadTokens) * readPrice.input * readPrice.cacheReadX) / 1e6 : null

  const sorted = reqs.map((r) => r.ctx).sort((a, b) => a - b)
  const q = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null)
  const totalChars = Object.values(kinds).reduce((a, b) => a + b, 0) + Object.values(toolResult).reduce((a, b) => a + b.chars, 0)

  return {
    requests: reqs.length,
    models: [...new Set(reqs.map((r) => r.model))],
    tokens: { input: sum((r) => r.input), output: sum((r) => r.output), cacheRead: sum((r) => r.cacheRead), cacheWrite: sum((r) => r.cacheWrite5m + r.cacheWrite1h) },
    cost: { ...totalCost, total: costTotal, unpricedRequests: unpriced },
    share: costTotal ? { cacheRead: totalCost.cacheRead / costTotal, cacheWrite: totalCost.cacheWrite / costTotal, input: totalCost.input / costTotal, output: totalCost.output / costTotal } : null,
    context: { first: base, min: sorted[0] ?? null, median: q(0.5), p90: q(0.9), max: sorted[sorted.length - 1] ?? null, last: reqs.length ? reqs[reqs.length - 1].ctx : null },
    bands,
    compaction: { summaryRows: compactRows.length, contextDrops: drops },
    overhead: { firstRequestContext: base, systemChars, toolSchemaChars: toolsChars, toolCount, skillListingChars },
    savingsBound: { floor, capTokens: cap, actualReadTokens, cappedReadTokens, potentialReadSavingUsd: potentialReadSaving },
    content: {
      totalChars,
      kinds,
      attachmentKinds: Object.entries(attachKinds).sort((a, b) => b[1].chars - a[1].chars).map(([k, v]) => ({ kind: k, ...v })),
      toolResults: Object.entries(toolResult).sort((a, b) => b[1].chars - a[1].chars).map(([k, v]) => ({ tool: k, ...v })),
    },
    series: reqs.map((r) => ({ n: r.n, ctx: r.ctx, read: r.cacheRead, write: r.cacheWrite5m + r.cacheWrite1h, out: r.output })),
  }
}

function main() {
  const argv = process.argv.slice(2)
  const asJson = argv.includes('--json')
  const floorArg = argv.find((a) => a.startsWith('--floor='))
  const arg = argv.find((a) => !a.startsWith('--')) || (argv.includes('--latest') ? '--latest' : process.env.CLAUDE_CODE_SESSION_ID)
  const file = findFile(arg)
  if (!file) { console.error(`No transcript found for ${arg || '(latest)'} under ${PROJECTS}`); process.exit(1) }
  const rows = []
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) { if (!line) continue; try { rows.push(JSON.parse(line)) } catch {} }
  const rep = analyze(rows, { floor: floorArg ? Number(floorArg.slice(8)) : 60000 })
  rep.transcript = file
  if (asJson) { const { series, ...rest } = rep; console.log(JSON.stringify({ ...rest, series: undefined }, null, 2)); return }

  const n = (x) => (x == null ? '-' : Math.round(x).toLocaleString('en-US'))
  const usd = (x) => (x == null ? 'n/a' : `$${x.toFixed(2)}`)
  const pc = (x) => (x == null ? '-' : `${(x * 100).toFixed(1)}%`)
  console.log(`tawfeer measure: ${path.basename(file)}`)
  console.log(`${rep.requests} requests · models: ${rep.models.join(', ') || '-'}${rep.cost.unpricedRequests ? ` · ${rep.cost.unpricedRequests} request(s) on a model with no price row (not in the cost)` : ''}\n`)
  console.log(`Tokens: input ${n(rep.tokens.input)} · output ${n(rep.tokens.output)} · cache read ${n(rep.tokens.cacheRead)} · cache write ${n(rep.tokens.cacheWrite)}`)
  console.log(`Est. API cost ${usd(rep.cost.total)}: cache read ${usd(rep.cost.cacheRead)} (${pc(rep.share?.cacheRead)}) · cache write ${usd(rep.cost.cacheWrite)} (${pc(rep.share?.cacheWrite)}) · input ${usd(rep.cost.input)} (${pc(rep.share?.input)}) · output ${usd(rep.cost.output)} (${pc(rep.share?.output)})\n`)
  const c = rep.context
  console.log(`Context per request: first ${n(c.first)} · median ${n(c.median)} · p90 ${n(c.p90)} · max ${n(c.max)} · last ${n(c.last)}`)
  console.log('\nCost by context band:')
  for (const b of rep.bands) console.log(`  ${n(b.lo / 1000)}k-${b.hi > 1e11 ? 'up' : n(b.hi / 1000) + 'k'}: ${b.requests} requests · ${usd(b.cost)} · cache read ${n(b.cacheReadTokens)}`)
  console.log(`\nCompaction: ${rep.compaction.summaryRows} summary rows · ${rep.compaction.contextDrops.length} context drops (>=40%)`)
  const o = rep.overhead
  console.log(`\nFixed overhead: first request ${n(o.firstRequestContext)} tokens · system prompt ${n(o.systemChars)} chars · tool schemas ${n(o.toolSchemaChars)} chars (${n(o.toolCount)} tools) · skill listing ${n(o.skillListingChars)} chars`)
  const s = rep.savingsBound
  console.log(`\nUpper bound if no request carried more than first context + ${n(s.floor)}: cache read ${n(s.actualReadTokens)} -> ${n(s.cappedReadTokens)} tokens, read cost saved at most ${usd(s.potentialReadSavingUsd)} (before paying for each summary).`)
  console.log(`\nTranscript content (${n(rep.content.totalChars)} chars):`)
  for (const [k, v] of Object.entries(rep.content.kinds)) console.log(`  ${k}: ${n(v)}`)
  console.log('  Tool results by tool:')
  for (const t of rep.content.toolResults.slice(0, 10)) console.log(`    ${t.tool}: ${t.count} × · ${n(t.chars)} chars`)
  console.log('  Attachments by kind:')
  for (const t of rep.content.attachmentKinds.slice(0, 10)) console.log(`    ${t.kind}: ${t.count} × · ${n(t.chars)} chars`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) main()
