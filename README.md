[![Make.fun competition](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/c/nonogram-solver-01-run-20261202/)
[![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/sitopberkah-blip/nonogram-solver-mf-20261202/rank.svg)](https://make.fun/c/nonogram-solver-01-run-20261202/)
[![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/sitopberkah-blip/nonogram-solver-mf-20261202/reward.svg)](https://make.fun/c/nonogram-solver-01-run-20261202/)

# Nonogram solver

Own implementation (Node 22, `main.ts` at the root) that solves a set of 10
nonograms in one run: exact line solving by forward/backward DP over block
placements, propagation to a fixed point, cell probing (each unknown cell
tried both ways with seeded propagation; contradictions rule a value out,
cells both trials agree on are forced), line-placement probing, and
depth-first search branching on whole-line placements of the most
constrained line. Every search limit counts work (line solves / placement
counts), never the wall clock, so two executions write identical bytes.

Practice set: 600,000 / 1,000,000 (i001–i006 solved; i007–i010 unsolved),
~12 s for the whole set on the build machine. House baseline line-guess
1.0.0 scores 200,000 on the same practice set.

See `PRACTICE.md` for per-instance practice scores and timings.
