// When a compaction must NOT run, and when the work is number-heavy enough to need precision mode. Pure.

export type SafetyState = {
  off: boolean
  turnRunning: boolean
  subagentsRunning: number
  lastTurnAborted: boolean
  lastCheckFailed: boolean
  planMode: boolean
  probeFailures: number
  /** Approximate requests since the last compaction (turns plus tool calls). */
  requestsSince: number
  contextTokens: number
  baseTokens: number
}

export const FLOOR = 60000
export const MIN_GAP = 15

/** Reasons not to compact right now. Empty means go. `explicit` (the person typed the command) skips the size floor and the gap. */
export function blockers(s: SafetyState, o: { explicit?: boolean; floor?: number; gap?: number } = {}): string[] {
  const out: string[] = []
  if (s.off) out.push('Tawfeer is off for this session (/tawfeer on to turn it back on)')
  if (s.turnRunning) out.push('a turn is running')
  if (s.subagentsRunning > 0) out.push(`${s.subagentsRunning} subagent(s) are running`)
  if (s.lastTurnAborted) out.push('the last turn was interrupted')
  if (s.lastCheckFailed) out.push('the last test/build check failed')
  if (s.planMode) out.push('plan mode is on')
  if (s.probeFailures >= 2) out.push('the recall probe failed twice: the handoff cannot be trusted yet')
  if (!o.explicit) {
    if (s.requestsSince < (o.gap ?? MIN_GAP)) out.push(`a compaction ran ${s.requestsSince} requests ago (minimum ${o.gap ?? MIN_GAP})`)
    if (s.contextTokens - s.baseTokens < (o.floor ?? FLOOR)) out.push(`the context is under ${(o.floor ?? FLOOR) / 1000}k above its base: nothing worth saving`)
  }
  return out
}

const PRECISE_SKILL = /^(?:legal:|finance:|contracts?-|cost-stud|tender)/i
const PRECISE_WORDS = /عقد|عقود|مناقص|مقايس|تكلف|دراسة\s+جدو|كميات|boq|bill of quantities|contract|tender|cost stud|invoice|فاتور/i

/** Number-heavy work: the handoff then carries every figure with its source and the next turns re-read the source before use. */
export function precisionMode(a: { skills: readonly string[]; texts?: readonly string[]; manual?: boolean }): { on: boolean; why: string } {
  if (a.manual) return { on: true, why: 'turned on by the person' }
  const skill = a.skills.find((s) => PRECISE_SKILL.test(s))
  if (skill) return { on: true, why: `skill ${skill}` }
  const hit = (a.texts ?? []).slice(-6).find((t) => PRECISE_WORDS.test(t))
  if (hit) return { on: true, why: 'the recent prompts talk about contracts, costs or quantities' }
  return { on: false, why: 'no number-heavy signal' }
}
