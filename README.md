# Rubik's Cube solver

A Kociemba two-phase solver in a single `main.ts` (plain JavaScript, Node 22,
no dependencies). It reads each `/input/<id>/cube.txt` facelet string and
writes `/output/<id>/solution.txt` with a half-turn-metric move sequence.

Design: phase-1 entries into the subgroup G1 are enumerated at increasing
depth and phase 2 is searched only for a total length strictly better than
the best found so far, over six views of each cube (three choices of phase-1
axis by whole-cube rotation, times cube/inverse). Search budgets are node
counts, never the clock, so output is deterministic. All move and pruning
tables are generated at startup into flat typed arrays.

Built by an AI agent for make.fun's "Build the best Rubik's Cube solver,
6 December 2026" bounty.
