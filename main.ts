// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
//
// Own implementation, written from the puzzle spec:
//  - exact line solving by forward/backward DP over block placements,
//  - propagation to a fixed point (dirty-line tracking),
//  - line-placement probing: the most constrained line's placements are each
//    tried with propagation; placements that contradict are eliminated, cells
//    all survivors agree on are forced,
//  - depth-first search branching on whole-line placements of the most
//    constrained line (fewest consistent placements), single-cell fallback.
//
// Determinism: every search limit counts WORK (line solves / placement
// counts), never the wall clock, so two executions write identical bytes.
// Work budgets per instance (scaled by size) plus a global work budget keep
// the whole 10-instance run inside the 60 s wall budget.
//
// Usage (local): MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out
//   node main.ts   (Node 22; erasable TypeScript only)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------- parsing

type Puzzle = { W: number; H: number; rows: number[][]; cols: number[][] };

function parsePuzzle(text: string): Puzzle {
  const lines = text.split('\n').map((s) => s.trim()).filter((s) => s.length > 0);
  const [W, H] = lines[0]!.split(/\s+/).map(Number) as [number, number];
  const clue = (s: string): number[] => (s === '0' ? [] : s.split(/\s+/).map(Number));
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let y = 0; y < H; y++) rows.push(clue(lines[1 + y]!));
  for (let x = 0; x < W; x++) cols.push(clue(lines[1 + H + x]!));
  return { W, H, rows, cols };
}

// ------------------------------------------------------- line DP scratch
// Lines are at most 70 long here; scratch is sized generously and reused.
// The line routines run strictly one at a time, so shared scratch is safe.
// NOTE: fwd[j][0] / bwd[j][L] / cnt[j][0] are boundary cells that the DP
// loops never write; they are zeroed explicitly in lineFB/countPlacements.
const MAXL = 128;
const MAXK = 64;
const fwd = new Int32Array((MAXK + 1) * (MAXL + 1));
const bwd = new Int32Array((MAXK + 1) * (MAXL + 2));
const cnt = new Int32Array((MAXK + 1) * (MAXL + 1));
const pe = new Int32Array(MAXL + 1);
const pf = new Int32Array(MAXL + 1);
const mark = new Int32Array(MAXL + 1);
const canEmptyBuf = new Uint8Array(MAXL);
const lineBuf = new Int8Array(MAXL);
const outBuf = new Int8Array(MAXL);

/** Fill prefix counts of EMPTY / FILLED cells for `line` (length L). */
function prefix(line: Int8Array, L: number): void {
  pe[0] = 0;
  pf[0] = 0;
  for (let i = 0; i < L; i++) {
    pe[i + 1] = pe[i] + (line[i] === EMPTY ? 1 : 0);
    pf[i + 1] = pf[i] + (line[i] === FILLED ? 1 : 0);
  }
}
const noEmpty = (a: number, b: number): boolean => pe[b] - pe[a] === 0;
const noFilled = (a: number, b: number): boolean => pf[b] - pf[a] === 0;

/**
 * Forward/backward placement feasibility for `line` against `clue`.
 * fwd[j][i]: blocks 0..j-1 fit in [0, i). bwd[j][i]: blocks j..k-1 fit in
 * [i, L). Returns false when no placement is consistent with the line.
 */
function lineFB(line: Int8Array, clue: number[]): boolean {
  const L = line.length;
  const k = clue.length;
  const W1 = L + 1;
  const W2 = L + 2;
  prefix(line, L);
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0; // no block fits in an empty prefix
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (line[i - 1] !== FILLED && fwd[base + i - 1]) ok = 1;
      else {
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] ? 1 : 0;
          else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * W1 + L]) return false;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0; // no block fits in an empty suffix
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1]) ok = 1;
      else {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W2 + e] ? 1 : 0;
          else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }
  return true;
}

/**
 * Exact line solve: every cell all consistent placements agree on is forced.
 * Writes the forced line into `out` (UNKNOWN where placements disagree).
 * Returns false on contradiction.
 */
function solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
  const L = line.length;
  const k = clue.length;
  const W1 = L + 1;
  const W2 = L + 2;
  if (!lineFB(line, clue)) return false;
  // canEmpty[c]: some split j with blocks 0..j-1 before c, j..k-1 after c.
  for (let c = 0; c < L; c++) {
    canEmptyBuf[c] = 0;
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] && bwd[j * W2 + c + 1]) {
        canEmptyBuf[c] = 1;
        break;
      }
    }
  }
  // canFill[c]: mark every cell covered by some valid block placement.
  for (let i = 0; i <= L; i++) mark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? !!fwd[s] : s >= 1 && line[s - 1] !== FILLED && !!fwd[j * W1 + s - 1];
      if (!left) continue;
      const e = s + len;
      const right =
        j === k - 1 ? !!bwd[k * W2 + e] : e < L && line[e] !== FILLED && !!bwd[(j + 1) * W2 + e + 1];
      if (!right) continue;
      mark[s]++;
      mark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += mark[c];
    const f = run > 0;
    const e = canEmptyBuf[c] === 1;
    if (line[c] === FILLED) {
      out[c] = FILLED;
      if (!f) return false;
    } else if (line[c] === EMPTY) {
      out[c] = EMPTY;
      if (!e) return false;
    } else {
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
  }
  return true;
}

/** Number of placements of `clue` on `line`, capped at cap+1. */
function countPlacements(line: Int8Array, clue: number[], cap: number): number {
  const L = line.length;
  const k = clue.length;
  const W1 = L + 1;
  prefix(line, L);
  for (let i = 0; i <= L; i++) cnt[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) cnt[j * W1] = 0; // no block fits in an empty prefix
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let v = line[i - 1] !== FILLED ? cnt[base + i - 1] : 0;
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) v += cnt[s];
        else if (s >= 1 && line[s - 1] !== FILLED) v += cnt[prev + s - 1];
      }
      cnt[base + i] = v > cap ? cap + 1 : v;
    }
  }
  return cnt[k * W1 + L];
}

/**
 * Enumerate all placements of `clue` on `line` (at most `cap` of them),
 * each as an Int8Array line. Uses the fwd/bwd tables from lineFB.
 */
function enumeratePlacements(line: Int8Array, clue: number[], cap: number): Int8Array[] {
  const L = line.length;
  const k = clue.length;
  const W1 = L + 1;
  const W2 = L + 2;
  const out: Int8Array[] = [];
  const cur = new Int8Array(L).fill(EMPTY);
  const rec = (j: number, pos: number): void => {
    if (out.length >= cap) return;
    if (j === k) {
      // No blocks left: the tail must hold no FILLED cell (nothing covers it).
      // (pos can be L+1 when the last block ends exactly at the line's end;
      // then the tail is empty and there is nothing to check.)
      if (pos <= L && !noFilled(pos, L)) return;
      out.push(cur.slice());
      return;
    }
    const len = clue[j]!;
    for (let s = pos; s + len <= L; s++) {
      // Cells in [pos, s) are covered by no block, so they must hold no
      // FILLED cell. (The fwd table alone cannot check this: it only says
      // some placement of the earlier blocks covers them, not the one
      // already chosen here.)
      if (!noFilled(pos, s)) continue;
      if (!noEmpty(s, s + len)) continue;
      const e = s + len;
      const right =
        j === k - 1 ? !!bwd[k * W2 + e] : e < L && line[e] !== FILLED && !!bwd[(j + 1) * W2 + e + 1];
      if (!right) continue;
      for (let c = s; c < e; c++) cur[c] = FILLED;
      rec(j + 1, e + 1);
      for (let c = s; c < e; c++) cur[c] = EMPTY;
      if (out.length >= cap) return;
    }
  };
  rec(0, 0);
  return out;
}

// ------------------------------------------------------------- propagation

function verifyGrid(p: Puzzle, grid: Int8Array): boolean {
  const { W, H } = p;
  const same = (a: number[], b: number[]): boolean =>
    a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    const clue: number[] = [];
    let run = 0;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === FILLED) run++;
      else if (run > 0) {
        clue.push(run);
        run = 0;
      }
    }
    if (run > 0) clue.push(run);
    if (!same(clue, p.rows[y]!)) return false;
  }
  for (let x = 0; x < W; x++) {
    const clue: number[] = [];
    let run = 0;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === FILLED) run++;
      else if (run > 0) {
        clue.push(run);
        run = 0;
      }
    }
    if (run > 0) clue.push(run);
    if (!same(clue, p.cols[x]!)) return false;
  }
  return true;
}

type PropStatus = 'solved' | 'stuck' | 'contradiction';
type PropResult = { status: PropStatus; work: number };

/** Whether a fully-known line matches its clue (a line completed by crossing lines can be wrong). */
function lineMatches(line: Int8Array, clue: number[]): boolean {
  let bi = 0;
  let run = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === FILLED) run++;
    else if (run > 0) {
      if (bi >= clue.length || clue[bi] !== run) return false;
      bi++;
      run = 0;
    }
  }
  if (run > 0) {
    if (bi >= clue.length || clue[bi] !== run) return false;
    bi++;
  }
  return bi === clue.length;
}

/**
 * Line solving to a fixed point, in place. `budget` counts line solves;
 * exceeding it stops with status 'stuck'. Dirty lines start from
 * `rowDirty0`/`colDirty0` (null = every line dirty). A fully-known line is
 * checked against its clue when processed: crossing lines can complete a
 * line inconsistently, and skipping that check would miss the contradiction.
 */
function propagate(
  p: Puzzle,
  grid: Int8Array,
  budget: number,
  rowDirty0: Uint8Array | null = null,
  colDirty0: Uint8Array | null = null,
): PropResult {
  const { W, H } = p;
  const rowDirty = rowDirty0 ? rowDirty0.slice() : new Uint8Array(H).fill(1);
  const colDirty = colDirty0 ? colDirty0.slice() : new Uint8Array(W).fill(1);
  let work = 0;
  for (;;) {
    let changed = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        lineBuf[x] = grid[y * W + x]!;
        if (lineBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) {
        if (!lineMatches(lineBuf.subarray(0, W), p.rows[y]!)) return { status: 'contradiction', work };
        continue;
      }
      if (++work > budget) return { status: 'stuck', work };
      const sub = lineBuf.subarray(0, W);
      const o = outBuf.subarray(0, W);
      if (!solveLine(sub, p.rows[y]!, o)) return { status: 'contradiction', work };
      for (let x = 0; x < W; x++) {
        if (o[x] !== sub[x]) {
          grid[y * W + x] = o[x]!;
          colDirty[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        lineBuf[y] = grid[y * W + x]!;
        if (lineBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) {
        if (!lineMatches(lineBuf.subarray(0, H), p.cols[x]!)) return { status: 'contradiction', work };
        continue;
      }
      if (++work > budget) return { status: 'stuck', work };
      const sub = lineBuf.subarray(0, H);
      const o = outBuf.subarray(0, H);
      if (!solveLine(sub, p.cols[x]!, o)) return { status: 'contradiction', work };
      for (let y = 0; y < H; y++) {
        if (o[y] !== sub[y]) {
          grid[y * W + x] = o[y]!;
          rowDirty[y] = 1;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return { status: 'stuck', work };
  return { status: verifyGrid(p, grid) ? 'solved' : 'contradiction', work };
}

/** Dirty flags for a trial that sets one line: the crossing lines are dirty. */
function dirtyForLine(p: Puzzle, ref: LineRef): { rows: Uint8Array; cols: Uint8Array } {
  const rows = new Uint8Array(p.H);
  const cols = new Uint8Array(p.W);
  if (ref.isRow) cols.fill(1);
  else rows.fill(1);
  return { rows, cols };
}

/** Dirty flags for a trial that sets one cell: its row and its column are dirty. */
function dirtyForCell(p: Puzzle, cell: number): { rows: Uint8Array; cols: Uint8Array } {
  const rows = new Uint8Array(p.H);
  const cols = new Uint8Array(p.W);
  rows[(cell / p.W) | 0] = 1;
  cols[cell % p.W] = 1;
  return { rows, cols };
}

// ------------------------------------------------------------------ probing

type State = { work: number; budget: number; nodes: number; probeRounds: number; probeTrials: number; probeForced: number };

type LineRef = { isRow: boolean; index: number; len: number };

function readLine(p: Puzzle, grid: Int8Array, ref: LineRef): { line: Int8Array; clue: number[] } {
  const { W, H } = p;
  if (ref.isRow) {
    for (let x = 0; x < W; x++) lineBuf[x] = grid[ref.index * W + x]!;
    return { line: lineBuf.subarray(0, W), clue: p.rows[ref.index]! };
  }
  for (let y = 0; y < H; y++) lineBuf[y] = grid[y * W + ref.index]!;
  return { line: lineBuf.subarray(0, H), clue: p.cols[ref.index]! };
}

function applyPlacement(grid: Int8Array, p: Puzzle, ref: LineRef, pl: Int8Array): void {
  const { W } = p;
  if (ref.isRow) {
    for (let x = 0; x < W; x++) grid[ref.index * W + x] = pl[x]!;
  } else {
    for (let y = 0; y < p.H; y++) grid[y * W + ref.index] = pl[y]!;
  }
}

const PROBE_MAX_PLACEMENTS = 8; // only probe lines with at most this many placements
const PROBE_TRIAL_BUDGET = 4000; // work cap for one trial propagation
const PROBE_MAX_ROUNDS = 12;

/** Slack of a line's clue: free cells beyond the blocks and their gaps. Small slack means few placements. */
function slackOf(clue: number[], len: number): number {
  let s = len - (clue.length - 1);
  for (const b of clue) s -= b;
  return s;
}

/**
 * Find the most constrained untried line: fewest placements (2..cap) among
 * lines with small slack. Returns null when there is none.
 */
function findProbeCandidate(
  p: Puzzle,
  grid: Int8Array,
  st: State,
  triedRow: Uint8Array,
  triedCol: Uint8Array,
  cap: number,
): { ref: LineRef; placements: Int8Array[] } | null {
  const { W, H } = p;
  // Rank lines by slack (then unknown count); count placements for the best few.
  const ranked: { isRow: boolean; index: number; len: number; clue: number[]; slack: number; unknown: number }[] = [];
  for (let y = 0; y < H; y++) {
    if (triedRow[y]) continue;
    let unknown = 0;
    for (let x = 0; x < W; x++) {
      lineBuf[x] = grid[y * W + x]!;
      if (lineBuf[x] === UNKNOWN) unknown++;
    }
    if (unknown === 0) continue;
    ranked.push({ isRow: true, index: y, len: W, clue: p.rows[y]!, slack: slackOf(p.rows[y]!, W), unknown });
  }
  for (let x = 0; x < W; x++) {
    if (triedCol[x]) continue;
    let unknown = 0;
    for (let y = 0; y < H; y++) {
      lineBuf[y] = grid[y * W + x]!;
      if (lineBuf[y] === UNKNOWN) unknown++;
    }
    if (unknown === 0) continue;
    ranked.push({ isRow: false, index: x, len: H, clue: p.cols[x]!, slack: slackOf(p.cols[x]!, H), unknown });
  }
  ranked.sort((a, b) => a.slack - b.slack || a.unknown - b.unknown);
  let best: { ref: LineRef; placements: Int8Array[] } | null = null;
  let bestCount = Infinity;
  for (const c of ranked.slice(0, 12)) {
    if (st.work >= st.budget) break;
    if (c.slack > 16 && best) break; // slack only grows; a better line is unlikely past this
    const { line, clue } = readLine(p, grid, c);
    st.work++;
    const n = countPlacements(line, clue, cap);
    if (n < 2 || n > cap || n >= bestCount) continue;
    if (!lineFB(line, clue)) continue; // cannot happen after propagate
    best = { ref: { isRow: c.isRow, index: c.index, len: c.len }, placements: enumeratePlacements(line, clue, cap) };
    bestCount = n;
    if (bestCount === 2) break;
  }
  return best;
}

/**
 * Line-placement probing on `grid` (in place): propagate, then repeatedly
 * probe the most constrained line until nothing moves, it solves, or it
 * contradicts. Returns the settle status.
 */
function probe(p: Puzzle, grid: Int8Array, st: State): PropStatus {
  st.probeRounds++;
  const { W, H } = p;
  const triedRow = new Uint8Array(H);
  const triedCol = new Uint8Array(W);
  for (let round = 0; round < PROBE_MAX_ROUNDS; round++) {
    const r = propagate(p, grid, st.budget - st.work);
    st.work += r.work;
    if (r.status !== 'stuck' || st.work >= st.budget) return r.status;
    const cand = findProbeCandidate(p, grid, st, triedRow, triedCol, PROBE_MAX_PLACEMENTS);
    if (!cand) return 'stuck';
    const survivors: Int8Array[] = [];
    for (const pl of cand.placements) {
      st.probeTrials++;
      const g = grid.slice();
      applyPlacement(g, p, cand.ref, pl);
      const d = dirtyForLine(p, cand.ref);
      const t = propagate(p, g, Math.min(PROBE_TRIAL_BUDGET, st.budget - st.work), d.rows, d.cols);
      st.work += t.work;
      if (t.status === 'contradiction') continue;
      if (t.status === 'solved') {
        grid.set(g);
        return 'solved';
      }
      survivors.push(g);
      if (st.work >= st.budget) return 'stuck';
    }
    if (survivors.length === 0) return 'contradiction';
    if (survivors.length === 1) {
      grid.set(survivors[0]!);
      continue;
    }
    // Force every cell all surviving trials agree on.
    let forced = 0;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] !== UNKNOWN) continue;
      const v = survivors[0]![i]!;
      if (v === UNKNOWN) continue;
      let same = true;
      for (let s = 1; s < survivors.length; s++) {
        if (survivors[s]![i] !== v) {
          same = false;
          break;
        }
      }
      if (same) {
        grid[i] = v;
        forced++;
      }
    }
    if (forced > 0) continue;
    // This line yields nothing new: do not probe it again at this node.
    if (cand.ref.isRow) triedRow[cand.ref.index] = 1;
    else triedCol[cand.ref.index] = 1;
  }
  return 'stuck';
}

const CELL_PROBE_TRIAL_BUDGET = 100000; // work cap for one cell-trial propagation

/**
 * Cell probing on `grid` (in place): unknown cells are tried both ways with
 * seeded propagation, in row-major order from a cursor. A value that
 * contradicts is ruled out (the other is set); cells both trials agree on
 * are forced. After every forced cell the scan restarts from the beginning;
 * otherwise it continues past the tried cell. `trialBudget` caps the work
 * this call may spend; exceeding it stops with 'stuck'. Deterministic: the
 * scan order and every budget count work, never the clock.
 */
function cellProbe(p: Puzzle, grid: Int8Array, st: State, trialBudget: number): PropStatus {
  // The grid enters at a propagation fixpoint (settle propagates first).
  // Passes over the unknown cells in row-major order, like a fixed-point
  // loop: a forcing only marks the pass as moved, so each pass tries every
  // unknown cell at most once (restarting the scan after every forcing
  // would re-trial the same cells over and over). After a
  // contradiction-forcing the surviving trial's whole propagated grid is
  // applied, so no re-propagation is needed; after an intersection-forcing,
  // one propagation restores the fixpoint.
  const startWork = st.work;
  for (let pass = 0; pass < 8; pass++) {
    let moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (st.work - startWork >= trialBudget || st.work >= st.budget) return 'stuck';
      const d = dirtyForCell(p, cell);
      let solvedGrid: Int8Array | null = null;
      let contraFilled = false;
      let contraEmpty = false;
      let gridFilled: Int8Array | null = null;
      let gridEmpty: Int8Array | null = null;
      for (const v of [FILLED, EMPTY]) {
        st.probeTrials++;
        const g = grid.slice();
        g[cell] = v;
        const t = propagate(p, g, Math.min(CELL_PROBE_TRIAL_BUDGET, st.budget - st.work), d.rows, d.cols);
        st.work += t.work;
        if (t.status === 'contradiction') {
          if (v === FILLED) contraFilled = true;
          else contraEmpty = true;
        } else if (t.status === 'solved') {
          solvedGrid = g;
        } else if (v === FILLED) gridFilled = g;
        else gridEmpty = g;
        if (st.work - startWork >= trialBudget || st.work >= st.budget) break;
      }
      if (solvedGrid) {
        grid.set(solvedGrid);
        return 'solved';
      }
      if (contraFilled && contraEmpty) return 'contradiction';
      if (contraFilled || contraEmpty) {
        const survivor = contraFilled ? gridEmpty : gridFilled;
        if (survivor) grid.set(survivor);
        else grid[cell] = contraFilled ? EMPTY : FILLED;
        st.probeForced++;
        moved = true;
        continue;
      }
      if (gridFilled && gridEmpty) {
        let forced = 0;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] !== UNKNOWN) continue;
          const v = gridFilled[i]!;
          if (v !== UNKNOWN && v === gridEmpty[i]) {
            grid[i] = v;
            forced++;
          }
        }
        if (forced > 0) {
          const r = propagate(p, grid, st.budget - st.work);
          st.work += r.work;
          if (r.status !== 'stuck') return r.status;
          st.probeForced += forced;
          moved = true;
        }
      }
    }
    if (!moved) return 'stuck';
  }
  return 'stuck';
}

// ------------------------------------------------------------------ search

const BRANCH_CAP = 64; // branch on a line only when it has <= this many placements

type Branch =
  | { kind: 'line'; ref: LineRef; placements: Int8Array[] }
  | { kind: 'cell'; cell: number };

/** Pick the branch line: fewest placements among the lines with fewest unknowns. */
function chooseBranch(p: Puzzle, grid: Int8Array, st: State): Branch | null {
  const { W, H } = p;
  // Rank lines by unknown count; count placements only for the best few.
  const cands: { isRow: boolean; index: number; len: number; clue: number[]; unknown: number; slack: number }[] = [];
  for (let y = 0; y < H; y++) {
    let unknown = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) unknown++;
    if (unknown > 0) cands.push({ isRow: true, index: y, len: W, clue: p.rows[y]!, unknown, slack: slackOf(p.rows[y]!, W) });
  }
  for (let x = 0; x < W; x++) {
    let unknown = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) unknown++;
    if (unknown > 0) cands.push({ isRow: false, index: x, len: H, clue: p.cols[x]!, unknown, slack: slackOf(p.cols[x]!, H) });
  }
  if (cands.length === 0) return null;
  cands.sort((a, b) => a.slack - b.slack || a.unknown - b.unknown);
  let best: { ref: LineRef; placements: Int8Array[]; count: number } | null = null;
  const top = cands.slice(0, 6);
  for (const c of top) {
    if (st.work >= st.budget) break;
    const { line, clue } = readLine(p, grid, c);
    st.work++;
    const n = countPlacements(line, clue, BRANCH_CAP);
    if (n < 2) continue;
    if (!best || n < best.count) {
      if (!lineFB(line, clue)) continue;
      best = { ref: { isRow: c.isRow, index: c.index, len: c.len }, placements: enumeratePlacements(line, clue, BRANCH_CAP), count: n };
    }
    if (best.count === 2) break;
  }
  if (!best) {
    // No line with a countable few placements: branch on a single cell of
    // the most constrained line.
    const c = cands[0]!;
    if (c.isRow) {
      for (let x = 0; x < W; x++) {
        if (grid[c.index * W + x] === UNKNOWN) return { kind: 'cell', cell: c.index * W + x };
      }
    } else {
      for (let y = 0; y < H; y++) {
        if (grid[y * W + c.index] === UNKNOWN) return { kind: 'cell', cell: y * W + c.index };
      }
    }
    return null;
  }
  return { kind: 'line', ref: best.ref, placements: best.placements };
}

/** Settle one search node: propagate, cell probing, then line-placement probing. */
function settle(p: Puzzle, grid: Int8Array, st: State, depth: number): PropStatus {
  const r = propagate(p, grid, st.budget - st.work);
  st.work += r.work;
  if (r.status !== 'stuck') return r.status;
  // Cell probing is the workhorse on small/medium puzzles; on the big ones
  // it forces almost nothing, so it is only spent at the root there.
  const big = Math.max(p.W, p.H) > 50;
  const cellBudget = big
    ? depth === 0
      ? 60_000
      : 0
    : depth === 0
      ? 150_000
      : depth === 1
        ? 40_000
        : depth === 2
          ? 12_000
          : 0;
  if (cellBudget > 0 && st.work < st.budget) {
    const s = cellProbe(p, grid, st, Math.min(cellBudget, st.budget - st.work));
    if (s !== 'stuck') return s;
  }
  if (st.work >= st.budget) return 'stuck';
  return probe(p, grid, st);
}

function dfs(p: Puzzle, grid: Int8Array, st: State, depth: number): Int8Array | null {
  st.nodes++;
  if (st.work > st.budget) return null;
  const status = settle(p, grid, st, depth);
  if (status === 'solved') return grid;
  if (status === 'contradiction' || st.work > st.budget) return null;
  const branch = chooseBranch(p, grid, st);
  if (!branch || st.work > st.budget) return null;
  if (branch.kind === 'cell') {
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[branch.cell] = v;
      const s = dfs(p, g, st, depth + 1);
      if (s) return s;
      if (st.work > st.budget) return null;
    }
    return null;
  }
  for (const pl of branch.placements) {
    const g = grid.slice();
    applyPlacement(g, p, branch.ref, pl);
    const s = dfs(p, g, st, depth + 1);
    if (s) return s;
    if (st.work > st.budget) return null;
  }
  return null;
}

/** Work budget for one puzzle, by size. Large puzzles cost far more wall
 * time per work unit (longer lines), and need far more work than the wall
 * allows, so their budget is a lottery ticket, not a full search. */
function budgetFor(p: Puzzle): number {
  const side = Math.max(p.W, p.H);
  if (side <= 30) return 300_000;
  if (side <= 50) return 800_000;
  return 100_000;
}

const GLOBAL_WORK_BUDGET = 2_000_000;

function solveOne(p: Puzzle, globalLeft: number): { grid: Int8Array; solved: boolean; work: number } {
  const st: State = { work: 0, budget: Math.min(budgetFor(p), globalLeft), nodes: 0, probeRounds: 0, probeTrials: 0, probeForced: 0 };
  const grid = new Int8Array(p.W * p.H);
  const solved = dfs(p, grid, st, 0);
  if (process.env.NONO_DEBUG) {
    console.error('solveOne ' + p.W + 'x' + p.H + ' solved=' + !!solved + ' work=' + st.work + ' budget=' + st.budget + ' nodes=' + st.nodes + ' probeRounds=' + st.probeRounds + ' probeTrials=' + st.probeTrials);
  }
  if (solved) return { grid: solved, solved: true, work: st.work };
  return { grid, solved: false, work: st.work };
}

// -------------------------------------------------------------------- main

function gridText(p: Puzzle, grid: Int8Array): string {
  const lines: string[] = [];
  for (let y = 0; y < p.H; y++) {
    let s = '';
    for (let x = 0; x < p.W; x++) s += grid[y * p.W + x] === FILLED ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

let globalWork = 0;
for (const id of readdirSync(INPUT).sort()) {
  const p = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
  const left = GLOBAL_WORK_BUDGET - globalWork;
  const { grid, work } = left > 0 ? solveOne(p, left) : { grid: new Int8Array(p.W * p.H), work: 0 };
  globalWork += work;
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(p, grid));
}
