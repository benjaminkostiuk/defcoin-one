# Report template

Use these sections in this order. Drop a section's body (keep the heading and one line saying why) if the data can't support it. Don't fill it with filler.

````markdown
# Trade review: {from} to {to} ({label})

*Generated {today ET}. Source: DefCoin One ({N} closed trades) + {M daily journal files | no daily journal files}. All times ET.*

## TL;DR

- **Result:** {net P&L}, {total R} over {N} trades, win rate {x}% ({W}W / {L}L / {BE}BE), vs {prior net P&L / "no trades"} last period.
- **Biggest repeated mistake:** {name}, in {n} trades, cost {$ / R}.
- **Best repeated habit:** {name}, {n} trades, +1 for each repeat.
- **One change for next period:** {a single, concrete rule}.

## 1. Overview

| | This period | Prior period |
|---|---|---|
| Closed trades | | |
| Net P&L | | |
| Total R (n/a: {k} trades) | | |
| Win rate (excl. break-even) | | |
| Max drawdown / longest loss streak | | |
| Avg trades per active day | | |

- Daily results: a small table of date, trades, net P&L, R (from `daily`), with the best and worst day marked.
- Splits worth noting: only strategy, direction, asset, weekday, hold time or ET hour splits that differ meaningfully, each with n. One short table is plenty.
- Open positions at the end of the period: {list, or "none"}.
- Daily journal context: {2-4 lines on mood, plan and market view from the user's files that frame the period}.

## 2. Mistakes

Ranked by cost, then frequency. **Repeated** = in 3 or more trades or also in the prior period.

### 2.1 {Mistake name, in the trader's words} {🔁 repeated: n trades, seen in k periods}

- **What happened:** {1-2 sentences}
- **Trades:** {asset dir date [link]}, ... Total cost: {$ / R}.
- **Evidence:** "{quote from mistakes / notes / daily journal}" ({source})
- **Why it matters / likely trigger:** {pattern: time of day, after a loss, a particular strategy}

{...one block per mistake; singletons go in a short "One-offs" list.}

## 3. What went well

Each repeat counts +1.

### 3.1 {Habit} {+n}

- **Trades:** ...
- **Evidence:** "{quote}"
- **Effect:** {compare with trades without it, only if n allows}

## 4. Highlights and lowlights

**Highlights**
1. {trade [link]}: what it was, what made it good (process, not only P&L), the quote.

**Lowlights**
1. {trade [link]}: what happened, what it cost, the lesson.

## 5. Plan vs execution

{Only what the data supports. Planned R:R vs realized R, SL/TP coverage and source, size or re-entry behavior after losses, winners cut short and losers held. Include the evidence and the n.}

## 6. Suggestions for next period

Maximum three, ordered by expected impact. Each must be a behavior the trader can check, not a wish.

1. **{Rule}**: e.g. "After a loss, wait 15 minutes and re-read the plan before the next entry."
   - *Why:* {the repeated mistake and its cost}
   - *How to check next review:* {measurable: count of trades, a field in the journal}
2. ...

### Follow-up on last review's focus
{If a previous review exists: each commitment, kept or not, with evidence. Otherwise: "No previous review supplied."}

## 7. Journal quality

{From data_quality: trades missing strategy, mistakes, went_well, notes, SL; R entered by hand; screenshots. One or two concrete asks, such as "fill 'mistakes' even on wins", that would make the next review sharper.}

## Appendix: all trades

| Date (ET) | Asset | Dir | Strategy | Hold | Net P&L | R | Outcome | Mistakes / went well (short) | Link |
|---|---|---|---|---|---|---|---|---|---|

*Method: figures from the DefCoin One API; headline totals are the server's. Mistake and habit groupings are my reading of the free text, so check them. Screenshots were counted but not viewed.*
````
