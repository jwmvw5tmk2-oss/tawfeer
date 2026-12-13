# مهارة التوفير (tawfeer)

Compacts a long Claude Code session **without making the conversation dumber** and **without a single value typed by a model**: a verified ledger, a recall probe and an extractive handoff. Two parts:

- `plugins/tawfeer`: the Claude Code mod (details in its README).
- `skills/tawfeer`, packed as `dist/tawfeer-skill.zip`: the account skill for claude.ai (rebuild: `node skills/pack.mjs`).

Install the mod:

```
claude plugin marketplace add jwmvw5tmk2-oss/tawfeer
claude plugin install tawfeer@tawfeer
```

Then add `"prependPlugins": ["tawfeer@tawfeer"]` to `~/.claude/settings.json` and restart Claude. `/tawfeer status` tells you if the order is right.

Tests: `node --test plugins/*/hooks/*.test.mts plugins/*/scripts/*.test.mts skills/*.test.mts`

See [SECURITY.md](SECURITY.md) for what the mod reads and writes. MIT license.
