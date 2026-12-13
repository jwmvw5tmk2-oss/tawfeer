---
name: tawfeer
description: مهارة التوفير: عند «سلّم» أو «استدعي مهاراتك» أو طلب ضغط/نقل المحادثة، تبني تسليماً موثّقاً حرفياً (المهمة، القواعد، القرارات، الأرقام بمصدرها) لتكمل في سياق جديد. Handoff/compact skill.
---

# مهارة التوفير (Tawfeer): a verified handoff before a long conversation is cut

A long conversation costs more with every message, and a summary written from memory can drop a rule or change a figure. This skill prepares the handoff by **copying**, not summarizing, so a fresh context can carry on with nothing lost and nothing invented.

You cannot compact the conversation yourself, run hooks, or keep an archive. You do the reliable half: build and check the handoff, then tell the user the one step to take.

Reply to the user in the language they write in (Arabic by default for this user: short, plain, no filler).

## Step 0: is the Tawfeer mod installed? Then defer to it

The mod `tawfeer` (Claude Code only) does all of this automatically, with files, checks and a recall test that this skill cannot run. It is installed if ANY of these holds:

- the list of slash commands or skills you can see includes `tawfeer` or `/tawfeer`;
- the conversation already contains a message that starts with `TAWFEER HANDOFF` (written by the mod);
- you have a shell and a folder named `tawfeer` exists under `~/.claude/plugins/data/` or `~/.claude/plugins/cache/`.

If it is installed: say in one line that the mod handles this, tell the user to type `/tawfeer compact` (or `/tawfeer status` to see why it would refuse), and **stop**. Do not build a manual handoff, and do not start a second compaction.

If you cannot tell, do not guess: continue with the manual half below.

## Step 0b: is this already a fresh context?

If the first user message of this conversation is a handoff produced by this skill (it starts with `TAWFEER MANUAL HANDOFF (يدوي)`), the work was already handed over. Do **not** build another one. Carry on with the user's request, and apply the lookup rule in the handoff: a detail that is not written there is looked up in the source, and if it is found nowhere, you ask the user.

## Step 1: collect, by copying

Read back through the whole conversation (and the files, tool results and uploads it refers to) and collect the items below. Every item is a **quote** copied word for word, with where it came from. Never rewrite, shorten with your own words, round, convert, add up or "fix" anything.

1. **Open task**: the user's own words for what is being done now, and what counts as done.
2. **Standing rules**: instructions the user gave that still apply ("always…", "never…", "don't touch…", style and language rules). Their sentences, verbatim.
3. **Decisions**: what was agreed or chosen, who said it (user or assistant), and which message.
4. **Facts**: every number, name, date, path, identifier, price, quantity, percentage and clause the work depends on. Value exactly as written (same digits, same separators, same unit), plus the sentence that holds it and its source (message, file and line, table, tool result).
5. **Files**: each path touched or read, what was done to it (read, edited, created), and whether the change is saved or still uncommitted when you can tell.
6. **Tried and failed**: commands or approaches that failed, with the first line of the error.
7. **Next step**: the end of your own last message, verbatim, and the user's last request.
8. **User messages**: every message the user wrote, verbatim (cut only very long pasted material, and say where the cut is).

Rules while collecting:

- A value you cannot find as written in the conversation or a source does **not** go in. Write it under `غير مؤكد` with a one-line reason, or leave it out.
- If two places disagree, list both with their sources and mark the item `غير مؤكد`. Do not pick one.
- If you are in Claude Code or have a file tool, **re-read the source file** for every figure that came from a file, and compare. If you cannot re-read it, mark the figure `لم يُعد التحقق منه`.
- Never put secrets (passwords, API keys, tokens) in the handoff. Write `[REDACTED]`.

## Step 2: number-heavy work (contracts, cost studies, tenders, accounts, legal)

If the work is about contracts, costs, quantities, prices, payments, tenders, accounts or legal clauses, switch to **precision mode**: every figure is its own line with its unit, its source sentence and its source location, and the handoff tells the next context to **re-read the source before using any figure**. A figure in the handoff is a pointer to the source, never the authority. See `references/checks.md`.

## Step 3: write the handoff

Use the layout in `references/handoff-template.md`, in **one code block** so it can be copied exactly. Keep it as short as the work allows, but never drop an item to save space: if something is long, keep its quote and its source and cut the surrounding text.

## Step 4: check it yourself (this replaces the mod's recall probe)

Do these checks, and fix the handoff before showing it:

1. **Source check.** For every quote, number, name and path in the handoff, find it in the conversation or source and confirm it is identical. Remove or mark anything you cannot find.
2. **Recall test.** Write five questions a person continuing this work would ask first (the task, a rule, a figure and its source, a path, the next step). Answer each **using only the handoff text**. If you cannot answer one from it, the item is missing: copy it in. Report the result honestly as `اختبار الاسترجاع: n/5`.
3. **No invention.** Scan for any number or name in your own wording that is not inside a quote. Delete it.

You are checking your own work, with no independent grader: say so in one line, and do not claim more certainty than that.

## Step 5: tell the user the one step

After the code block, say what to do, in Arabic, in two or three lines. Pick by where you are:

- **Claude Code**: the safest way is `/clear`, then paste the handoff as the first message (nothing is re-written). The other way is `/compact` with the handoff pasted after it, but then Claude's own summary is still written by a model and the handoff only guides it.
- **claude.ai or the app**: open a **new chat** and paste the handoff as the first message; in a Project, add it to the project files if the work will continue for days.
- Offer once to save the handoff as a file (for example `tawfeer-handoff.md` in the working folder) if you can write files. Save it only if the user says yes.

Then stop. Do not continue the task in the old context unless the user asks you to.

## What this skill does not do

It does not compact by itself, it does not keep an archive of the whole conversation, it has no recall test run by a separate model, and it cannot stop the user from sending more messages in the old context. Those are what the `tawfeer` mod adds in Claude Code.
