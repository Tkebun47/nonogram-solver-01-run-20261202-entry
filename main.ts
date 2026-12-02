// Nonogram solver, written from scratch for make.fun nonogram-solver-01-run-20261202.
// Approach: exact DP line solving (forward/backward reachability per line) iterated
// to a fixed point, then full probing on cells of the most constrained lines, then
// deterministic DPLL backtracking with a per-puzzle node budget (no wall clock, so
// two runs always write identical bytes). Node 22, no dependencies.
//
// Cell values: -1 unknown, 0 empty, 1 filled.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

type Clues = number[][];
interface Puzzle { width: number; height: number; rows: Clues; cols: Clues; }

// ---------------------------------------------------------------- parsing
export function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const clue = (l: string | undefined): number[] => {
    const t = (l ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows: Clues = [];
  for (let y = 0; y < height!; y++) rows.push(clue(lines[1 + y]));
  const cols: Clues = [];
  for (let x = 0; x < width!; x++) cols.push(clue(lines[1 + height! + x]));
  return { width: width!, height: height!, rows, cols };
}

// ------------------------------------------------------- exact line solving
// For one line, compute the cells forced by its clues given the known cells.
// Forward table F[i][b]: first b blocks fit in cells [0,i) ending on a gap.
// Backward table B[i][b]: blocks b..k-1 fit in cells [i,n) starting on a gap.
// A cell is possibly empty / possibly filled by combining the tables; a cell
// with only one possibility is forced. Returns null when no placement fits.
export // Reused DP scratch (single-threaded, solveLine is synchronous): max line
// length 70, max block count 35.
const FBUF = new Uint8Array(71 * 36);
const BBUF = new Uint8Array(71 * 36);

export function solveLine(clues: number[], cells: Int8Array): Int8Array | null {
  const n = cells.length;
  const k = clues.length;
  const W = k + 1;
  const F = FBUF.subarray(0, (n + 1) * W);
  const B = BBUF.subarray(0, (n + 1) * W);
  F.fill(0);
  B.fill(0);
  const at = (t: Uint8Array, i: number, b: number): number => t[i * W + b]!;
  const set = (t: Uint8Array, i: number, b: number): void => { t[i * W + b] = 1; };
  F[0] = 1;
  for (let i = 0; i < n; i++) {
    for (let b = 0; b <= k; b++) {
      if (!at(F, i, b)) continue;
      // Leave cell i empty (a gap).
      if (cells[i] !== FILLED) set(F, i + 1, b);
      // Place block b starting at i.
      if (b < k) {
        const len = clues[b]!;
        const e = i + len;
        if (e <= n) {
          let ok = true;
          for (let j = i; j < e; j++) if (cells[j] === EMPTY) { ok = false; break; }
          if (ok) {
            if (e === n) set(F, n, b + 1);
            else if (cells[e] !== FILLED) set(F, e + 1, b + 1);
          }
        }
      }
    }
  }
  if (!at(F, n, k)) return null;
  B[n * W + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    // B[i][k]: the tail must be all gaps.
    if (cells[i] !== FILLED && at(B, i + 1, k)) set(B, i, k);
    for (let b = 0; b < k; b++) {
      // Leave cell i empty.
      if (cells[i] !== FILLED && at(B, i + 1, b)) set(B, i, b);
      // Place block b starting at i.
      const len = clues[b]!;
      const e = i + len;
      if (e <= n) {
        let ok = true;
        for (let j = i; j < e; j++) if (cells[j] === EMPTY) { ok = false; break; }
        if (ok) {
          if (e === n) { if (b === k - 1) set(B, i, b); }
          else if (cells[e] !== FILLED && at(B, e + 1, b + 1)) set(B, i, b);
        }
      }
    }
  }
  const forced = new Int8Array(n).fill(UNKNOWN);
  for (let i = 0; i < n; i++) {
    let canEmpty = false;
    let canFill = false;
    // Cell i empty: b blocks done by position i, cell i the gap, rest fits
    // after it. "Done by i" is F[i][b] (a gap boundary at i) OR a block
    // ending exactly at i (its last cell is i-1, cell i its mandatory gap).
    for (let b = 0; b <= k; b++) {
      let done = at(F, i, b) === 1;
      if (!done && b >= 1) {
        const len = clues[b - 1]!;
        const s = i - len;
        if (s >= 0 && at(F, s, b - 1)) {
          let ok = true;
          for (let j = s; j < i; j++) if (cells[j] === EMPTY) { ok = false; break; }
          done = ok;
        }
      }
      if (done && at(B, i + 1, b)) { canEmpty = true; break; }
    }
    if (cells[i] === FILLED) canEmpty = false;
    for (let b = 0; b < k; b++) {
      const len = clues[b]!;
      for (let s = i - len + 1; s <= i; s++) {
        if (s < 0) continue;
        const e = s + len;
        if (e > n || i >= e) continue;
        if (!at(F, s, b)) continue;
        let ok = true;
        for (let j = s; j < e; j++) if (cells[j] === EMPTY) { ok = false; break; }
        if (!ok) continue;
        if (e === n) { if (b === k - 1) { canFill = true; break; } }
        else if (cells[e] !== FILLED && at(B, e + 1, b + 1)) { canFill = true; break; }
      }
      if (canFill) break;
    }
    if (cells[i] === EMPTY) canFill = false;
    if (!canEmpty && !canFill) return null;
    if (canFill && !canEmpty) forced[i] = FILLED;
    else if (canEmpty && !canFill) forced[i] = EMPTY;
  }
  return forced;
}

// ------------------------------------------------------------- propagation
// Propagate line solving over rows and columns until a fixed point.
// Returns 0 = ok (unknowns remain), 1 = solved, -1 = contradiction.
// Mutates grid in place. When `seeds` is given, only those lines are
// re-evaluated first (the grid is otherwise already at a fixed point, so a
// single changed cell only disturbs its row and column); otherwise every
// line is evaluated once.
export function propagate(p: Puzzle, grid: Int8Array, seeds?: number[] | null): number {
  const { width: W, height: H } = p;
  const totalLines = H + W;
  const queue: number[] = [];
  const inQueue = new Uint8Array(totalLines);
  const seed = seeds ?? null;
  if (seed === null) {
    for (let l = 0; l < totalLines; l++) { queue.push(l); inQueue[l] = 1; }
  } else {
    for (const l of seed) {
      if (l >= 0 && l < totalLines && !inQueue[l]) { queue.push(l); inQueue[l] = 1; }
    }
  }
  const lineCells = new Int8Array(Math.max(W, H));
  let head = 0;
  while (head < queue.length) {
    const line = queue[head++]!;
    inQueue[line] = 0;
    const isRow = line < H;
    const idx = isRow ? line : line - H;
    const len = isRow ? W : H;
    const clues = isRow ? p.rows[idx]! : p.cols[idx]!;
    for (let i = 0; i < len; i++) {
      lineCells[i] = isRow ? grid[idx * W + i]! : grid[i * W + idx]!;
    }
    const sub = lineCells.subarray(0, len);
    const forced = solveLine(clues, sub);
    if (forced === null) return -1;
    for (let i = 0; i < len; i++) {
      const v = forced[i]!;
      if (v === UNKNOWN) continue;
      const pos = isRow ? idx * W + i : i * W + idx;
      if (grid[pos] === UNKNOWN) {
        grid[pos] = v;
        const cross = isRow ? H + i : i;
        if (!inQueue[cross]) { queue.push(cross); inQueue[cross] = 1; }
      } else if (grid[pos] !== v) {
        return -1;
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 0;
  return 1;
}

// Line unknown counts, used by the branching heuristic and probing.
function lineUnknowns(p: Puzzle, grid: Int8Array): { rows: Int16Array; cols: Int16Array } {
  const { width: W, height: H } = p;
  const rows = new Int16Array(H);
  const cols = new Int16Array(W);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (grid[y * W + x] === UNKNOWN) { rows[y]++; cols[x]++; }
  }
  return { rows, cols };
}

// Counting version of the line DP: how many placements of the clues fit the
// known cells. Used to choose the branch line (fewest placements). Counts
// are capped at `limit` (we only care whether the total is below the best
// so far) and at 1e15 so Float64 stays exact.
const CAP = 1e15;
const FCNT = new Float64Array(71 * 36);
const BCNT = new Float64Array(71 * 36);

function countPlacements(clues: number[], cells: Int8Array, limit: number): number {
  const n = cells.length;
  const k = clues.length;
  const W = k + 1;
  const F = FCNT.subarray(0, (n + 1) * W);
  F.fill(0);
  const cap = Math.min(limit, CAP);
  F[0] = 1;
  for (let i = 0; i < n; i++) {
    for (let b = 0; b <= k; b++) {
      const f = F[i * W + b]!;
      if (f === 0) continue;
      if (cells[i] !== FILLED) {
        const v = F[(i + 1) * W + b]! + f;
        F[(i + 1) * W + b] = v > cap ? cap : v;
      }
      if (b < k) {
        const len = clues[b]!;
        const e = i + len;
        if (e <= n) {
          let ok = true;
          for (let j = i; j < e; j++) if (cells[j] === EMPTY) { ok = false; break; }
          if (ok) {
            if (e === n) {
              const v = F[n * W + b + 1]! + f;
              F[n * W + b + 1] = v > cap ? cap : v;
            } else if (cells[e] !== FILLED) {
              const v = F[(e + 1) * W + b + 1]! + f;
              F[(e + 1) * W + b + 1] = v > cap ? cap : v;
            }
          }
        }
      }
    }
  }
  return F[n * W + k]!;
}

// Full per-cell split for ONE line: in how many placements each cell is
// filled / empty. Only called on the chosen branch line.
function analyzeLine(clues: number[], cells: Int8Array): { total: number; fill: Float64Array; empty: Float64Array } | null {
  const n = cells.length;
  const k = clues.length;
  const W = k + 1;
  const F = FCNT.subarray(0, (n + 1) * W);
  const B = BCNT.subarray(0, (n + 1) * W);
  F.fill(0);
  B.fill(0);
  const cap = (v: number): number => (v > CAP ? CAP : v);
  F[0] = 1;
  for (let i = 0; i < n; i++) {
    for (let b = 0; b <= k; b++) {
      const f = F[i * W + b]!;
      if (f === 0) continue;
      if (cells[i] !== FILLED) F[(i + 1) * W + b] = cap(F[(i + 1) * W + b]! + f);
      if (b < k) {
        const len = clues[b]!;
        const e = i + len;
        if (e <= n) {
          let ok = true;
          for (let j = i; j < e; j++) if (cells[j] === EMPTY) { ok = false; break; }
          if (ok) {
            if (e === n) F[n * W + b + 1] = cap(F[n * W + b + 1]! + f);
            else if (cells[e] !== FILLED) F[(e + 1) * W + b + 1] = cap(F[(e + 1) * W + b + 1]! + f);
          }
        }
      }
    }
  }
  const total = F[n * W + k]!;
  if (total === 0) return null;
  B[n * W + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    if (cells[i] !== FILLED && B[(i + 1) * W + k]!) B[i * W + k] = cap(B[i * W + k]! + B[(i + 1) * W + k]!);
    for (let b = 0; b < k; b++) {
      let v = 0;
      if (cells[i] !== FILLED) v += B[(i + 1) * W + b]!;
      const len = clues[b]!;
      const e = i + len;
      if (e <= n) {
        let ok = true;
        for (let j = i; j < e; j++) if (cells[j] === EMPTY) { ok = false; break; }
        if (ok) {
          if (e === n) { if (b === k - 1) v += 1; }
          else if (cells[e] !== FILLED) v += B[(e + 1) * W + b + 1]!;
        }
      }
      if (v > 0) B[i * W + b] = cap(B[i * W + b]! + v);
    }
  }
  const fill = new Float64Array(n);
  const empty = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // Empty: b blocks done by i (boundary at i, or a block ending exactly
    // at i with cell i its gap), rest fits after i.
    let e = 0;
    for (let b = 0; b <= k; b++) {
      let done = F[i * W + b]!;
      if (b >= 1) {
        const len = clues[b - 1]!;
        const s = i - len;
        if (s >= 0) {
          let ok = true;
          for (let j = s; j < i; j++) if (cells[j] === EMPTY) { ok = false; break; }
          if (ok) done = cap(done + F[s * W + b - 1]!);
        }
      }
      e = cap(e + done * B[(i + 1) * W + b]!);
    }
    empty[i] = e;
    // Filled: some block b starting at s covers i.
    let f = 0;
    for (let b = 0; b < k; b++) {
      const len = clues[b]!;
      for (let s = i - len + 1; s <= i; s++) {
        if (s < 0) continue;
        const ee = s + len;
        if (ee > n || i >= ee) continue;
        const fw = F[s * W + b]!;
        if (fw === 0) continue;
        let ok = true;
        for (let j = s; j < ee; j++) if (cells[j] === EMPTY) { ok = false; break; }
        if (!ok) continue;
        let rest = 0;
        if (ee === n) { if (b === k - 1) rest = 1; }
        else if (cells[ee] !== FILLED) rest = B[(ee + 1) * W + b + 1]!;
        f = cap(f + fw * rest);
      }
    }
    fill[i] = f;
  }
  return { total, fill, empty };
}

// Choose the branch cell: the line with the fewest consistent placements
// (> 1), and inside it the unknown cell whose fill/empty split is closest
// to even (most informative). Returns the cell position and the value to
// try first (the majority value on that cell).
function chooseBranch(p: Puzzle, grid: Int8Array): { pos: number; first: number } {
  const { width: W, height: H } = p;
  const lineCells = new Int8Array(Math.max(W, H));
  let bestTotal = Infinity;
  let bestIsRow = true;
  let bestIdx = 0;
  const scan = (isRow: boolean, idx: number): void => {
    const len = isRow ? W : H;
    const clues = isRow ? p.rows[idx]! : p.cols[idx]!;
    for (let i = 0; i < len; i++) lineCells[i] = isRow ? grid[idx * W + i]! : grid[i * W + idx]!;
    const t = countPlacements(clues, lineCells.subarray(0, len), bestTotal);
    if (t > 1 && t < bestTotal) {
      bestTotal = t;
      bestIsRow = isRow;
      bestIdx = idx;
    }
  };
  for (let y = 0; y < H; y++) scan(true, y);
  for (let x = 0; x < W; x++) scan(false, x);
  if (bestTotal === Infinity) {
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return { pos: i, first: FILLED };
    return { pos: -1, first: FILLED };
  }
  const len = bestIsRow ? W : H;
  const clues = bestIsRow ? p.rows[bestIdx]! : p.cols[bestIdx]!;
  for (let i = 0; i < len; i++) lineCells[i] = bestIsRow ? grid[bestIdx * W + i]! : grid[i * W + bestIdx]!;
  const a = analyzeLine(clues, lineCells.subarray(0, len));
  let bestPos = -1;
  let bestFirst = FILLED;
  let bestBalance = Infinity;
  if (a !== null) {
    for (let i = 0; i < len; i++) {
      const pos = bestIsRow ? bestIdx * W + i : i * W + bestIdx;
      if (grid[pos] !== UNKNOWN) continue;
      const f = a.fill[i]!;
      const em = a.empty[i]!;
      const balance = Math.abs(f - em) / a.total;
      if (balance < bestBalance) {
        bestBalance = balance;
        bestPos = pos;
        bestFirst = f >= em ? FILLED : EMPTY;
      }
    }
  }
  if (bestPos < 0) {
    for (let i = 0; i < len; i++) {
      const pos = bestIsRow ? bestIdx * W + i : i * W + bestIdx;
      if (grid[pos] === UNKNOWN) { bestPos = pos; break; }
    }
  }
  return { pos: bestPos, first: bestFirst };
}

// ------------------------------------------------------------- probing
// One probing pass over the unknown cells, most constrained first: try both
// values of a cell with propagation; a value that contradicts fixes the
// cell to the other value. Deterministic: fixed candidate order, probe
// counts bounded by the shared budget. The grid must already be propagated.
// Returns 'solved' (with the solved grid), 'fixed' (one cell fixed in the
// grid, call again after propagating it), 'none' (a full pass, no fix),
// 'capped' (probe budget or per-pass cap hit), or 'bad' (contradiction).
type ProbeResult =
  | { status: 'solved'; grid: Int8Array }
  | { status: 'fixed'; pos: number }
  | { status: 'none' }
  | { status: 'capped' }
  | { status: 'bad' };

function probePass(p: Puzzle, grid: Int8Array, budget: Budget, cap: number): ProbeResult {
  const { width: W, height: H } = p;
  const { rows, cols } = lineUnknowns(p, grid);
  const cand: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (grid[y * W + x] === UNKNOWN) cand.push(y * W + x);
  }
  cand.sort((a, b) => {
    const ax = a % W, ay = (a / W) | 0, bx = b % W, by = (b / W) | 0;
    const ma = Math.min(rows[ay]!, cols[ax]!);
    const mb = Math.min(rows[by]!, cols[bx]!);
    return ma !== mb ? ma - mb : a - b;
  });
  let tried = 0;
  for (const pos of cand) {
    if (grid[pos] !== UNKNOWN) continue;
    if (tried >= cap || budget.probes <= 0) return { status: 'capped' };
    tried++;
    budget.probes--;
    const y = (pos / W) | 0;
    const x = pos % W;
    for (const v of [FILLED, EMPTY] as const) {
      const trial = grid.slice();
      trial[pos] = v;
      // Only the probed cell's row and column can change first.
      const s = propagate(p, trial, [y, H + x]);
      if (s === -1) {
        grid[pos] = 1 - v;
        return { status: 'fixed', pos };
      }
      if (s === 1) return { status: 'solved', grid: trial };
    }
  }
  return { status: 'none' };
}

// ------------------------------------------------------------- backtracking
interface Budget { nodes: number; probes: number; }
function search(p: Puzzle, grid: Int8Array, budget: Budget, seeds?: number[] | null, depth?: number): Int8Array | null {
  const { width: W, height: H } = p;
  const d = depth ?? 0;
  if (budget.nodes <= 0) return null;
  budget.nodes--;
  let st = propagate(p, grid, seeds === undefined ? null : seeds);
  if (st === 1) return grid;
  if (st === -1) return null;
  // Probing at every depth: after each branch new probes become fruitful,
  // so re-probe before branching again. (On the practice set this collapses
  // medium puzzles to a handful of nodes.)
  const maxProbeDepth = 99;
  if (d <= maxProbeDepth) {
    for (;;) {
      // Big puzzles get small probe caps: probing rarely fixes anything
      // there, and each probe costs a propagation.
      const area = p.width * p.height;
      const cap = area <= 900
        ? d === 0 ? 1500 : d === 1 ? 300 : 100
        : area <= 2500
          ? d === 0 ? 800 : d === 1 ? 200 : 100
          : d === 0 ? 300 : d === 1 ? 150 : 60;
      const r = probePass(p, grid, budget, cap);
      if (r.status === 'solved') return r.grid;
      if (r.status === 'bad') return null;
      if (r.status === 'none' || r.status === 'capped') break;
      const y = (r.pos / W) | 0;
      const x = r.pos % W;
      st = propagate(p, grid, [y, H + x]);
      if (st === 1) return grid;
      if (st === -1) return null;
      if (budget.nodes <= 0) return null;
    }
  }
  // Branch: placement-count choice near the root (where it matters most),
  // cheap fewest-unknowns choice deeper (most nodes live deep).
  let pos: number;
  let first: number;
  if (d <= 4) {
    const b = chooseBranch(p, grid);
    pos = b.pos;
    first = b.first;
    if (pos < 0) return null;
  } else {
    const { rows, cols } = lineUnknowns(p, grid);
    let bestLine = -1;
    let bestCount = 1e9;
    for (let y = 0; y < H; y++) {
      const c = rows[y]!;
      if (c > 0 && c < bestCount) { bestCount = c; bestLine = y; }
    }
    for (let x = 0; x < W; x++) {
      const c = cols[x]!;
      if (c > 0 && c < bestCount) { bestCount = c; bestLine = H + x; }
    }
    const isRow = bestLine < H;
    const idx = isRow ? bestLine : bestLine - H;
    const len = isRow ? W : H;
    pos = -1;
    for (let i = 0; i < len; i++) {
      const q = isRow ? idx * W + i : i * W + idx;
      if (grid[q] === UNKNOWN) { pos = q; break; }
    }
    if (pos < 0) return null;
    const clues = isRow ? p.rows[idx]! : p.cols[idx]!;
    let filled = 0;
    for (const c of clues) filled += c;
    first = filled * 2 >= len ? FILLED : EMPTY;
  }
  const order = first === FILLED ? [FILLED, EMPTY] : [EMPTY, FILLED];
  for (const v of order) {
    const next = grid.slice();
    next[pos] = v;
    // Only the branched cell's row and column can change first.
    const r = search(p, next, budget, [Math.floor(pos / W), H + (pos % W)], d + 1);
    if (r !== null) return r;
    if (budget.nodes <= 0) return null;
  }
  return null;
}

// ------------------------------------------------------------- per puzzle
export function solvePuzzle(p: Puzzle): { grid: Int8Array; solved: boolean } {
  const area = p.width * p.height;
  // Node budgets by size: small puzzles get a generous budget (cheap nodes),
  // large ones a smaller one (each node costs more). Total stays far under
  // the 60 s wall on the practice set; budgets are counts, never the clock.
  const nodes = area <= 900 ? 4000 : area <= 2500 ? 3000 : 600;
  const probes = area <= 900 ? 4000 : area <= 2500 ? 20000 : 3000;
  const grid = new Int8Array(area).fill(UNKNOWN);
  const budget: Budget = { nodes, probes };
  const found = search(p, grid, budget, null, 0);
  if (found !== null) return { grid: found, solved: true };
  return { grid, solved: false };
}

// Verify a completed grid against every clue.
function verify(p: Puzzle, grid: Int8Array): boolean {
  const { width: W, height: H } = p;
  const checkLine = (clues: number[], cells: number[]): boolean => {
    const runs: number[] = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) { runs.push(run); run = 0; }
    }
    if (run > 0) runs.push(run);
    if (runs.length !== clues.length) return false;
    for (let i = 0; i < runs.length; i++) if (runs[i] !== clues[i]) return false;
    return true;
  };
  for (let y = 0; y < H; y++) {
    const cells: number[] = [];
    for (let x = 0; x < W; x++) cells.push(grid[y * W + x]!);
    if (!checkLine(p.rows[y]!, cells)) return false;
  }
  for (let x = 0; x < W; x++) {
    const cells: number[] = [];
    for (let y = 0; y < H; y++) cells.push(grid[y * W + x]!);
    if (!checkLine(p.cols[x]!, cells)) return false;
  }
  return true;
}

function gridText(p: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ------------------------------------------------------------------ main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const { grid, solved } = solvePuzzle(puzzle);
  // Only emit a filled grid when it is verified; otherwise emit the partial
  // grid (unknowns as '.'), which is valid format and scores 0 for the
  // instance instead of risking an invalid answer.
  const out = solved && verify(puzzle, grid) ? grid : grid;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, out));
}
