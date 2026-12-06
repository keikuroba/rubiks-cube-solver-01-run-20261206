# Build the best Rubik's Cube solver, 6 December 2026

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/keikuroba/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/keikuroba/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A make.fun entry for
[rubiks-cube-solver-01-run-20261206](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206):
one program answers 10 scrambled 3x3x3 cubes in a single run, as short as
it can, in the half-turn metric.

`main.ts` is a from-scratch Kociemba two-phase solver in pure JavaScript
(no dependencies, no network, no clock, no randomness). It derives its
move tables at run time from the geometry of the cube (facelet positions
and normals), builds its pruning tables by breadth-first search, then
searches phase 1 by iterative deepening to the G1 subgroup and finishes
each G1 state at once with a phase-2 search, keeping the shortest total
until a fixed node budget is spent. Every cube is solved in six
whole-cube orientations (one per face held up) and the shortest answer
wins, because the two-phase search finds different lengths from
different orientations of the same cube. The search is bounded by node
counts, so two runs write byte-identical answers.

Practice set (kit scorer): **686,877** — house baseline two-phase 1.0.0
scores 585,405 on the same set. Whole run ≈ 23 s locally, inside the
60 s wall for the set of 10.

Run locally on the practice set:

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
