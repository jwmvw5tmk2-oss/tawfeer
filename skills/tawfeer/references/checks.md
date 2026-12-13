# Checks and precision mode

## What "copied, with its source" means

| Item | Right | Wrong |
|---|---|---|
| A figure | `٣٥٬٠٠٠ ريال` as written, with the sentence and `message 4` | `35 ألف ريال`, `~35,000`, `35000 SAR` |
| A date | `2026-03-15` as written | `15 مارس` |
| A name or path | `C:/p/contract.md` character for character | a path you "reconstructed" |
| A rule | the user's sentence | "the user prefers short answers" |
| A decision | the sentence where it was agreed, and who said it | "we decided to go with option 2" in your words |

If the user wrote digits in Arabic-Indic form, keep them in that form. If a figure appears in two forms in two places, list both.

## Source check, step by step

1. Take each line of the handoff that holds a figure, name, date or path.
2. Find the same characters in the conversation or in the source file. Compare digit by digit.
3. If it matches: keep it. If it differs: replace it with the source's text. If it is not found: move it under `غير مؤكد` or delete it.
4. Figures from files: re-read the file now (Claude Code: the Read tool; claude.ai: the uploaded document or project file). Write `re-read: نعم` or `لم يُعد التحقق منه`.

## Precision mode

Use it when the work is contracts, cost studies, quantities and prices, tenders, payments, accounts, or legal clauses, or when the user asks for precision.

- Every figure is its own line in FACTS, with unit, source sentence and source location.
- Totals, sub-totals and differences that **you** calculated do not go in as facts. If the work needs them, write them as `محسوب (غير موثّق)` with the formula and the inputs' sources, so the next context recomputes them from the sources.
- Add this line to HOW TO USE THIS: re-read the source named next to a figure before using it.
- When two documents give different values for the same item, keep both and mark it `غير مؤكد`: the next context must ask or check, not choose.

## Recall test

Five questions, answered from the handoff text only, as a person starting fresh would ask them:

1. What is the open task and when is it done?
2. What must never be done (a standing rule)?
3. What is a key figure, and where does it come from?
4. Which file matters and what was done to it?
5. What is the next step?

A question you cannot answer from the handoff is a missing item: copy it in from the conversation, then ask again. Report `n/5` honestly. This is a check by the same model that wrote the handoff.
