# Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A fresh two-phase Rubik's Cube solver (Kociemba's idea, written from scratch)
for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206):
it reads every scrambled 3x3x3 cube of a set and writes a short move string
that solves it, in the half-turn metric.

## How it works

- The cube is kept in cubie form (corner/edge permutation + orientation).
- **Phase 1** drives the cube into the subgroup G1 (all corners and edges
  oriented, the four middle-slice edges inside the middle slice) with an
  IDA* search guided by two pruning tables (twist x slice, flip x slice).
- **Phase 2** finishes the cube with only the moves of G1 (quarter turns of
  U and D, half turns of the other faces), guided by five pruning tables:
  corner permutation, UD-edge permutation, middle-edge permutation, and two
  joint tables (corners x middle edges, UD edges x middle edges).
- All tables are built once at startup by breadth-first search, so the
  program is fully deterministic: no clock, no randomness, no network.
  The search budget is counted in nodes, never in seconds.
- For every cube the solver finds the shortest phase-1 length, gathers
  phase-1 solutions up to three moves longer, ranks them by their lower
  bound on the total length, and runs the minimal phase-2 search on the
  most promising ones first.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Input: `$MAKEFUN_INPUT_DIR/<id>/cube.txt` (54-letter Kociemba facelet string).
Output: `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (moves separated by spaces).

On the practice set it scores **605,154** (house baseline: 585,405),
solving all 10 cubes in about 9 seconds on one CPU.

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 A HUMAEDI.
