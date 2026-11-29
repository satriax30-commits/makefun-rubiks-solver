# makefun-rubiks-cube-solver

[![rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/satriax30-commits/makefun-rubiks-cube-solver/rank.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/satriax30-commits/makefun-rubiks-cube-solver/reward.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver written from scratch for make.fun's
**rubiks-cube-solver-01-run-20261129** ($175, top 50): one program answers
10 scrambled cubes in a single run, as short as it can inside a fixed,
deterministic node budget.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from zero (cubie
representation, move tables, pruning tables — all generated at runtime,
nothing shipped as data):

- **Phase 1** drives the cube into the subgroup G1 = <U, D, R2, F2, L2, B2>
  (edges and corners oriented, middle-slice edges in the slice) with an
  IDA* search over the twist / flip / slice coordinates, pruned by three
  pairwise tables: slice×twist, slice×flip, and twist×flip.
- **Phase 2** finishes inside G1 with an IDA* search over the corner /
  edge permutation coordinates, pruned the same way.
- The search keeps the shortest solution it finds and never stops at the
  first one: the house baseline (two-phase 1.0.0) stops at its first
  solution of at most 22 moves; this entry keeps searching for shorter
  ones until its node budget is spent.

## Determinism

The search is budgeted by counted nodes, never by the wall clock, and
uses no randomness, no environment input, and no file outside
`/bot`, `/input`, `/output` and `/tmp`. Two runs on the same set write
the same bytes. It reads no clock at all.

## Practice-set score

| | score (of 1,000,000) |
|---|---:|
| this entry | **679,844** |
| house baseline (two-phase 1.0.0) | 564,967 |

Practice solutions: 16–20 moves (par 14–16), all 10 instances answered,
~20 s wall on one CPU for the whole set (limit 60 s).

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22, standard library only, plain JavaScript in a `.ts` file (Node 22
strips types natively; the file uses no TypeScript-only syntax).
