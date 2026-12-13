# مهارة التوفير (tawfeer)

Compacts a long Claude Code session **without making the conversation dumber** and **without a single value typed by a model**.

A normal compaction asks a model to write a summary, and a summary can drop a rule or change a figure. This mod does it differently:

1. **Archive.** The whole transcript is written to a file before anything is replaced (secrets scrubbed).
2. **Ledger.** The person's prompts, rules, decisions, figures, files and failures are copied out of the transcript into a ledger. A model may only *point* at things (`{ quote, value }`); code finds the quote in the source and slices the value out of it. A pointer that does not check out is dropped, or kept as unverified and never enters the handoff.
3. **Recall probe.** Ten questions about the old conversation, answers copied from it, are put to a model that sees only the handoff. Pure code grades them (figures and paths must match exactly; "not in the handoff" beats a wrong answer). Below 9 of 10 nothing is compacted, and it says why.
4. **Extractive handoff.** The message that replaces the old context is quoted lines only (open task, standing rules, the end of the last assistant message, latest decisions, files, the lookup rule and the ledger path), then the last three turns kept whole by the engine's own handles. Nothing is paraphrased.

Number-heavy work (contracts, cost studies, tenders; skills named `legal:*`, `finance:*`, `contract*`, `cost-stud*`, `tender*`) switches on **precision mode**: every figure is carried with its source sentence, and the next turns are told to re-read the source file before using any figure.

## Two parts

1. **The mod `tawfeer`** (this folder): automatic, Claude Code only, installed per computer. Everything described here.
2. **The account skill** (`skills/tawfeer` at the repository root, packed as `dist/tawfeer-skill.zip`): the manual half, for claude.ai and for Claude Code without the mod. Upload the zip once at claude.ai: Customize > Skills > Add > Upload skill (needs code execution enabled). It builds the same kind of handoff by copying, checks it against the sources, and tells you the one step (`/clear` then paste, or a new chat then paste). It cannot compact, hook or archive by itself, and its checks are run by the same model that wrote the handoff. Where the mod is installed it detects it and defers. The docs do not say whether an uploaded skill follows the account to other devices: check on the second one.

## Install the mod

```
claude plugin marketplace add jwmvw5tmk2-oss/tawfeer
claude plugin install tawfeer@tawfeer
```

Then add this line to `~/.claude/settings.json` (on Windows `C:\Users\<you>\.claude\settings.json`) and restart Claude:

```json
"prependPlugins": ["tawfeer@tawfeer"]
```

The line is required, not optional. The mod must sit **above** AutoMode: AutoMode's `session.compact` hook answers without passing the call on, so a mod beneath it is never asked. The engine reads `prependPlugins` before any plugin loads, so a mod cannot place itself (checked live); `/tawfeer status` tells you whether the order is right.

## Use

| | |
|---|---|
| `/tawfeer status` | state, placement, context size and its breakdown, last compaction, what blocks one now |
| `/tawfeer show` | the ledger items with their quote and source row |
| `/tawfeer recall <question>` | keyword search over the archive; only a quote that really stands in the transcript is shown (and added to the ledger) |
| `/tawfeer compact` | compact now |
| `/tawfeer precision on\|off\|auto` | precision mode |
| `/tawfeer off` · `/tawfeer on` | switch the mod off or on for this session (`/compact` then behaves as before) |

Saying **استدعي مهاراتك** (or *use your skills*, and the variants استخدم / شغّل / فعّل مهاراتك) compacts first, then sends your message again as your own, so the skill bodies load into a small context instead of a large one. If the compaction is refused, your message is still sent.

Every compaction ends with a toast: sizes before and after, the recall score, and `موثّق N · غير موثّق N · محذوف N`.

## Never compacts when

A turn or subagent is running · the last turn was interrupted · the last test/build check failed · plan mode · the probe failed twice · a compaction ran within 15 requests · the context is under 60k above its base. (`/tawfeer compact` skips the last two only.)

## Files

Under the plugin's data folder: `ledgers/<project>/<session>.json` and `.md`, `archive/<session>-<n>.txt`. Files older than 14 days are removed.

## Tests

```
node --test plugins/tawfeer
claude plugin validate .
```

`scripts/tawfeer-measure.mjs <sessionId>` prints where a session's tokens go (cost split, context bands, compaction boundaries, fixed overhead).
