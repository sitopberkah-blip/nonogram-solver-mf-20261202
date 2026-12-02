# Practice build log — nonogram-solver-01-run-20261202

Kit: `~/workspace/makefun/nonogram-solver-01-run-20261202-kit/nonogram-solver-01-run-20261202-kit/`
Node for local tests: `~/workspace/tools/node22/bin/node`
Scorer: kit `program/scorer/score.ts` on `practice/reference`.

## Final result (main.ts at final commit)

Practice score **600,000 / 1,000,000** — passed=1, answered=10/10.
Two consecutive runs write byte-identical outputs (deterministic).
Whole-set wall time ~12 s on the build machine (budget 60 s).

| instance | size | practice points | work used | notes |
|----------|------|----------------|-----------|-------|
| i001 | 22x17 | 1,000,000 | 132 | line solving + tiny search |
| i002 | 23x20 | 1,000,000 | 1,078 | |
| i003 | 30x24 | 1,000,000 | 268 | |
| i004 | 26x21 | 1,000,000 | 383 | |
| i005 | 44x43 | 1,000,000 | 77,396 | cell probing collapses it to 26 unknowns, then search finishes |
| i006 | 49x40 | 1,000,000 | 9,785 | |
| i007 | 61x66 | 0 | 100,000 (budget) | line solving leaves 4,024 unknowns; cell probing forces ~1; every line has >74,000 placements, so line probing never fires; search budget exhausted |
| i008 | 60x67 | 0 | 100,000 (budget) | same profile as i007 |
| i009 | 65x69 | 0 | 100,000 (budget) | same profile as i007 |
| i010 | 65x68 | 0 | 100,000 (budget) | same profile as i007 |

House baseline line-guess 1.0.0 on the same practice set: **200,000**
(solves i001 and i003 only). This entry beats it by 400,000.

## Budgets (work units = line solves / placement counts, never the clock)

- Per instance: side ≤ 30 → 300,000; side ≤ 50 → 800,000; side > 50 → 100,000.
- Global cap 2,000,000 work units over the set.
- Cell-probing trial budget: 150,000 at the root (small/medium), 40,000 at
  depth 1, 12,000 at depth 2; on large puzzles only 60,000 at the root.
- Repo size 59,433 bytes (limit 1,048,576).

## Bugs found and fixed during the build

1. Shared DP scratch: `fwd[j][0]` / `bwd[j][L]` / `cnt[j][0]` boundary cells
   were never written, so stale values from a previous line length leaked
   across calls. Verified against the kit's `solveLine` on 20,000 random
   lines (0 mismatches after the fix).
2. `enumeratePlacements` used fwd-feasibility for already-chosen blocks,
   which only says *some* placement covers the filled cells, not the chosen
   one — it enumerated placements leaving FILLED cells uncovered (unsound
   branching). Fixed by checking the uncovered gap holds no FILLED cell.
   Verified against brute force on 5,000 random lines (0 mismatches).
3. `cellProbe` first re-propagated the whole grid after every tried cell
   (cost more than the trials) and restarted the scan after every forcing
   (re-trialling the same cells per forcing event). Restructured into
   passes: each pass tries every unknown cell at most once; a contradiction
   applies the surviving trial's whole propagated grid.
