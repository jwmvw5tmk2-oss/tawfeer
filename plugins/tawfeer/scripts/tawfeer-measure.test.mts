import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-ignore: a plain .mjs script
import { analyze, costOf } from './tawfeer-measure.mjs'

const usage = (input: number, read: number, write: number, out: number) => ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, cache_creation: { ephemeral_5m_input_tokens: write, ephemeral_1h_input_tokens: 0 }, output_tokens: out })
const asst = (id: string, u: any, content: any[] = [{ type: 'text', text: 'x' }], extra: any = {}) => ({ type: 'assistant', isSidechain: false, message: { id, model: 'claude-opus-5-5', content, usage: u }, ...extra })

test('a streamed response written on several lines counts once, with its last usage', () => {
  const rows = [
    asst('m1', usage(2, 0, 1000, 5)),
    asst('m1', usage(2, 0, 1000, 80)),
    asst('m2', usage(2, 1000, 500, 40)),
  ]
  const r = analyze(rows)
  assert.equal(r.requests, 2)
  assert.equal(r.tokens.output, 120)
  assert.equal(r.tokens.cacheRead, 1000)
  assert.equal(r.context.first, 1002)
  assert.equal(r.context.last, 1502)
})

test('cost is split into cache read, cache write, input and output at list price', () => {
  const c = costOf('claude-opus-5-5', { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite5m: 1_000_000, cacheWrite1h: 0 })
  assert.equal(c.input, 4)
  assert.equal(c.output, 20)
  assert.ok(Math.abs(c.cacheRead - 0.2) < 1e-9)
  assert.equal(c.cacheWrite, 5)
  assert.equal(costOf('claude-fable-5-2', { input: 1, output: 1, cacheRead: 1, cacheWrite5m: 1, cacheWrite1h: 0 }), null)
  const rows = [asst('a', usage(0, 0, 100, 1)), { ...asst('b', usage(0, 100, 0, 1)), message: { ...asst('b', usage(0, 100, 0, 1)).message, model: 'claude-fable-5-2' } }]
  const r = analyze(rows)
  assert.equal(r.cost.unpricedRequests, 1, 'a model with no price is counted apart, never as zero')
})

test('cost bands, compaction boundaries and the savings bound', () => {
  const rows: any[] = []
  const ctxs = [90_000, 150_000, 300_000, 500_000, 120_000, 130_000]
  ctxs.forEach((c, i) => rows.push(asst(`m${i}`, usage(2, c - 1000, 998, 10))))
  rows.splice(5, 0, { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'summary' } })
  const r = analyze(rows, { floor: 60_000 })
  assert.equal(r.compaction.summaryRows, 1)
  assert.equal(r.compaction.contextDrops.length, 1)
  assert.deepEqual(r.compaction.contextDrops[0], { at: 4, from: 500_000, to: 120_000 })
  assert.equal(r.bands[0].requests, 1)
  assert.equal(r.bands[3].requests, 1)
  assert.ok(r.savingsBound.cappedReadTokens < r.savingsBound.actualReadTokens)
  assert.ok(r.savingsBound.potentialReadSavingUsd > 0)
})

test('content: characters by kind, tool results by tool, attachments by kind, the fixed overhead', () => {
  const rows: any[] = [
    { type: 'api-request-shape', shape: { system: [{ text: 'a'.repeat(100) }], tools: [{ name: 't1' }, { name: 't2' }] } },
    { type: 'attachment', attachment: { type: 'skill_listing', content: 's'.repeat(500) } },
    { type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'text', text: 'hello there' }] } },
    asst('m1', usage(2, 0, 100, 5), [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'a' } }]),
    { type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'r'.repeat(1000) }] } },
  ]
  const r = analyze(rows)
  assert.equal(r.overhead.toolCount, 2)
  assert.equal(r.overhead.skillListingChars, 500)
  assert.equal(r.content.kinds.userText, 11)
  assert.deepEqual(r.content.toolResults, [{ tool: 'Read', count: 1, chars: 1000 }])
  assert.equal(r.content.attachmentKinds[0].kind, 'skill_listing')
})
