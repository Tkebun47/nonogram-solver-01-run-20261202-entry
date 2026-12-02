# Nonogram Solver — make.fun entry

[![make.fun](https://img.shields.io/badge/make.fun-nonogram--solver--01-blue)](https://make.fun)
[![Node](https://img.shields.io/badge/node-22-green)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A from-scratch nonogram solver in a single `main.ts` (Node 22, no dependencies),
built for the make.fun competition "Build the best nonogram solver, 2 December 2026".

## Approach

- **Exact line solving** — forward/backward reachability DP per row and column,
  iterated to a fixed point (verified against brute-force placement enumeration
  on 3,000 random lines).
- **Probing at every search node** — try both values of the most constrained
  unknown cells; a value that contradicts fixes the cell to the other value.
- **Backtracking (DPLL)** — branches on the line with the fewest consistent
  placements (counting DP) and its most balanced cell; near the root, deeper
  nodes use a cheap fewest-unknowns choice.
- **Deterministic budgets** — per-puzzle node/probe budgets by size (counts,
  never the wall clock), so two runs write byte-identical outputs. Always
  writes a valid `solution.txt` for every instance.

## Practice-set score

**600,000 / 1,000,000** in ~15 s — solves i001–i006, vs the house baseline
(line-guess 1.0.0) at 200,000. The 60–70-side puzzles stay unsolved: even
150,000 probes and 10,000 search nodes did not crack one in 71 s, so their
spend is capped hard to protect the 60 s wall.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Referral: `85mwn9zn`
