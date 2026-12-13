import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blockers, precisionMode, type SafetyState } from './safety.ts'
import { paybackRequests, priceOf, shouldCompact } from './economics.ts'
import { keepStart, keptWithHandles } from './handoff.ts'
import { rowsOf } from './extract.ts'

const OK: SafetyState = { off: false, turnRunning: false, subagentsRunning: 0, lastTurnAborted: false, lastCheckFailed: false, planMode: false, probeFailures: 0, requestsSince: Infinity, contextTokens: 300000, baseTokens: 60000 }

test('nothing blocks a healthy session', () => assert.deepEqual(blockers(OK), []))

test('each safety rule blocks', () => {
  for (const [patch, re] of [
    [{ turnRunning: true }, /turn is running/],
    [{ subagentsRunning: 2 }, /2 subagent/],
    [{ lastTurnAborted: true }, /interrupted/],
    [{ lastCheckFailed: true }, /check failed/],
    [{ planMode: true }, /plan mode/],
    [{ probeFailures: 2 }, /failed twice/],
    [{ requestsSince: 7 }, /7 requests ago/],
    [{ contextTokens: 100000 }, /under 60k/],
    [{ off: true }, /off for this session/],
  ] as [Partial<SafetyState>, RegExp][]) {
    const b = blockers({ ...OK, ...patch })
    assert.ok(b.some((x) => re.test(x)), `${JSON.stringify(patch)} -> ${b}`)
  }
  assert.equal(blockers({ ...OK, probeFailures: 1 }).length, 0, 'one probe failure only retries')
})

test('an explicit command skips the size floor and the gap, never the hard blockers', () => {
  assert.deepEqual(blockers({ ...OK, requestsSince: 2, contextTokens: 100000 }, { explicit: true }), [])
  assert.equal(blockers({ ...OK, turnRunning: true, requestsSince: 2 }, { explicit: true }).length, 1)
})

test('precision mode: number-heavy skills, words, or the person asking', () => {
  assert.equal(precisionMode({ skills: ['cost-studies:cost-studies'] }).on, true)
  assert.equal(precisionMode({ skills: ['cost-studies'] }).on, true)
  assert.equal(precisionMode({ skills: ['legal:review-contract'] }).on, true)
  assert.equal(precisionMode({ skills: ['finance:variance-analysis'] }).on, true)
  assert.equal(precisionMode({ skills: ['contract-review'] }).on, true)
  assert.equal(precisionMode({ skills: ['frontend-design'], texts: ['راجع عقد المقاول وجدول الكميات'] }).on, true)
  assert.equal(precisionMode({ skills: ['frontend-design'], texts: ['غيّر لون الزر'] }).on, false)
  assert.equal(precisionMode({ skills: [], manual: true }).on, true)
})

test('economics: payback in requests, null with no price', () => {
  assert.equal(priceOf('claude-opus-5-5')!.input, 4)
  assert.equal(priceOf('claude-fable-5-2'), null)
  const p = paybackRequests({ ctx: 600000, after: 70000, model: 'claude-opus-5-5' })!
  assert.ok(p.savePerRequestUsd > 0.1 && p.requests >= 1 && p.requests <= 5, JSON.stringify(p))
  assert.equal(paybackRequests({ ctx: 600000, after: 70000, model: 'claude-fable-5-2' }), null)
  assert.equal(paybackRequests({ ctx: 50000, after: 70000, model: 'claude-opus-5-5' }), null)
  assert.equal(shouldCompact({ ctx: 600000, after: 70000, model: 'claude-opus-5-5' }).ok, true)
  assert.equal(shouldCompact({ ctx: 80000, after: 70000, model: 'claude-opus-5-5', horizon: 3 }).ok, false)
  assert.match(shouldCompact({ ctx: 600000, after: 70000, model: 'x' }).reason, /no price/)
})

test('keepStart cuts at a prompt, never between a tool call and its result', () => {
  const msgs = [
    { role: 'user' as const, text: 'prompt one' },
    { role: 'assistant' as const, text: 'a1', toolUses: [{ tool_use_id: 'a', tool: 'Read', input: {} }] },
    { role: 'user' as const, text: '', toolResults: [{ tool_use_id: 'a', text: 'r', isError: false }] },
    { role: 'assistant' as const, text: 'done one' },
    { role: 'user' as const, text: 'prompt two' },
    { role: 'assistant' as const, text: 'a2', toolUses: [{ tool_use_id: 'b', tool: 'Read', input: {} }] },
    { role: 'user' as const, text: '', toolResults: [{ tool_use_id: 'b', text: 'r', isError: false }] },
    { role: 'assistant' as const, text: 'done two' },
  ]
  const rows = rowsOf(msgs)
  assert.equal(keepStart(rows, 1), 4)
  assert.equal(keepStart(rows, 2), 0)
  assert.equal(keepStart(rows, 3), 0)
  assert.equal(keepStart(rows, 2, 5), 4, 'a tail over the size cap keeps fewer turns, never fewer than one')
  assert.equal(keepStart([], 3), 0)
})

test('kept messages must all carry the engine handle', () => {
  assert.equal(keptWithHandles([{ handle: 'a' }, { handle: 'b' }], 0).ok, true)
  assert.equal(keptWithHandles([{ handle: 'a' }, {}], 0).ok, false)
  assert.equal(keptWithHandles([{}, { handle: 'b' }], 1).ok, true)
})
