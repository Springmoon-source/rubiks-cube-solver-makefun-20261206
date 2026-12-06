// Rubik's Cube solver: Kociemba two-phase search, written for this entry.
//
// Design notes (from the strategy review before coding):
// - Do not stop at the first two-phase solution. Enumerate phase-1 entries into
//   the subgroup G1 at increasing depth and, for each, search phase 2 only for
//   a total length strictly better than the best found so far.
// - Six views of every cube: three choices of which axis is the phase-1 UD
//   axis (whole-cube rotations) times {cube, inverse cube}. The shortest
//   solution over all views wins.
// - Budgets are node counts, never the clock, so two runs write identical
//   bytes. Unused node budget from an easy cube carries to later cubes.
// - All pruning/move tables are generated at startup into flat typed arrays;
//   nothing large is stored in the repository.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FACES = 'URFDLB';

// Facelet layout (Kociemba order U,R,F,D,L,B, row by row, F at the bottom of
// U's picture and at the top of D's). Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB;
// edges UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR.
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six clockwise quarter turns as cubie permutations + orientation deltas,
// in face order U,R,F,D,L,B. cp[to] = piece arriving from position cp[to].
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function identityCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCube(c) { return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() }; }

// cube = cube * move (move applied to the current state)
function applyCubie(c, m) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = c.cp[from]; co[to] = (c.co[from] + m.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = c.ep[from]; eo[to] = (c.eo[from] + m.eo[to]) & 1; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}

// All 18 moves: index = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES = [];
for (let face = 0; face < 6; face++) {
  let cur = identityCube();
  for (let power = 0; power < 3; power++) { cur = applyCubie(cloneCube(cur), BASIC[face]); MOVES.push(cur); }
}
const AXIS = [0, 1, 2, 0, 1, 2]; // U/D, R/L, F/B by face index

export function parseFacelets(s) {
  const c = identityCube();
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_FACELET[i].map((j) => s[j]);
    for (let j = 0; j < 8; j++) {
      if (CORNER_COLOR[j].split('').every((ch) => cols.includes(ch))) {
        c.cp[i] = j;
        c.co[i] = cols.findIndex((ch) => ch === 'U' || ch === 'D');
        break;
      }
    }
  }
  for (let i = 0; i < 12; i++) {
    const cols = EDGE_FACELET[i].map((j) => s[j]);
    for (let j = 0; j < 12; j++) {
      if (EDGE_COLOR[j].split('').every((ch) => cols.includes(ch))) {
        c.ep[i] = j;
        c.eo[i] = cols[0] === EDGE_COLOR[j][0] ? 0 : 1;
        break;
      }
    }
  }
  return c;
}

export function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) & 1]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

export function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function inverseCube(c) {
  const inv = identityCube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}

// ---------- coordinates ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function permRank(p, n) {
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    rank += smaller * FACT[n - 1 - i];
  }
  return rank;
}
function permUnrank(rank, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const k = Math.floor(rank / FACT[n - 1 - i]);
    rank -= k * FACT[n - 1 - i];
    p[i] = avail.splice(k, 1)[0];
  }
  return p;
}
function twistOf(c) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + c.co[i]; return t; }
function flipOf(c) { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + c.eo[i]; return t; }
const CHOOSE = [];
for (let n = 0; n <= 12; n++) { CHOOSE.push(new Array(13).fill(0)); CHOOSE[n][0] = 1; for (let k = 1; k <= n; k++) CHOOSE[n][k] = CHOOSE[n - 1][k - 1] + (CHOOSE[n - 1][k] || 0); }
// Slice coordinate: positions of the four UD-slice edges (FR,FL,BL,BR).
// Rank 0 is the solved placement {8,9,10,11}.
function sliceOfEp(ep) {
  let rank = 0, k = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { rank += CHOOSE[i][k + 1]; k++; }
  return 494 - rank;
}

// ---------- tables ----------
let twistMove, flipMove, sliceMove, cornerMove, udEdgeMove, slicePermMove;
let pruneSliceTwist, pruneSliceFlip, pruneCornerSlice, pruneEdgeSlice;
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2

function bfsPrune(size, start, transitions) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[start] = 0; queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur] + 1;
    for (const nxt of transitions(cur)) {
      if (dist[nxt] === 255) { dist[nxt] = d; queue[tail++] = nxt; }
    }
  }
  return dist;
}

export function initTables() {
  if (twistMove) return;
  // Phase-1 move tables by representative cubie: set coordinate, apply, read back.
  twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const c = identityCube(); let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { c.co[i] = x % 3; sum += c.co[i]; x = (x / 3) | 0; }
    c.co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(applyCubie(cloneCube(c), MOVES[m]));
  }
  flipMove = new Uint16Array(2048 * 18);
  for (let t = 0; t < 2048; t++) {
    const c = identityCube(); let sum = 0;
    for (let i = 0; i < 11; i++) { c.eo[i] = (t >> (10 - i)) & 1; sum += c.eo[i]; }
    c.eo[11] = sum & 1;
    for (let m = 0; m < 18; m++) flipMove[t * 18 + m] = flipOf(applyCubie(cloneCube(c), MOVES[m]));
  }
  sliceMove = new Uint16Array(495 * 18);
  for (let a = 0; a < 12; a++) for (let b = a + 1; b < 12; b++) for (let d = b + 1; d < 12; d++) for (let e = d + 1; e < 12; e++) {
    const ep = new Array(12); const slicePos = [a, b, d, e];
    let si = 8, oi = 0;
    for (let i = 0; i < 12; i++) ep[i] = slicePos.includes(i) ? si++ : oi++;
    const rank = sliceOfEp(ep);
    const c = identityCube(); c.ep = ep;
    for (let m = 0; m < 18; m++) sliceMove[rank * 18 + m] = sliceOfEp(applyCubie(cloneCube(c), MOVES[m]).ep);
  }
  // Phase-2 move tables (only the 10 subgroup moves).
  cornerMove = new Uint16Array(40320 * 10);
  udEdgeMove = new Uint16Array(40320 * 10);
  slicePermMove = new Uint16Array(24 * 10);
  for (let r = 0; r < 40320; r++) {
    const cp = permUnrank(r, 8);
    const ep = permUnrank(r, 8).concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      cornerMove[r * 10 + k] = permRank(cp.map((_, to) => cp[mv.cp[to]]), 8);
      udEdgeMove[r * 10 + k] = permRank(ep.slice(0, 8).map((_, to) => ep[mv.ep[to]]), 8);
    }
  }
  for (let r = 0; r < 24; r++) {
    const sp = permUnrank(r, 4).map((v) => v + 8);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(sp);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      slicePermMove[r * 10 + k] = permRank([8, 9, 10, 11].map((to) => ep[mv.ep[to]] - 8), 4);
    }
  }
  // Pruning tables (BFS distances).
  pruneSliceTwist = bfsPrune(2187 * 495, 0, (cur) => {
    const twist = (cur / 495) | 0, slice = cur % 495, out = [];
    for (let m = 0; m < 18; m++) out.push(twistMove[twist * 18 + m] * 495 + sliceMove[slice * 18 + m]);
    return out;
  });
  pruneSliceFlip = bfsPrune(2048 * 495, 0, (cur) => {
    const flip = (cur / 495) | 0, slice = cur % 495, out = [];
    for (let m = 0; m < 18; m++) out.push(flipMove[flip * 18 + m] * 495 + sliceMove[slice * 18 + m]);
    return out;
  });
  pruneCornerSlice = bfsPrune(40320 * 24, 0, (cur) => {
    const cp = (cur / 24) | 0, sp = cur % 24, out = [];
    for (let k = 0; k < 10; k++) out.push(cornerMove[cp * 10 + k] * 24 + slicePermMove[sp * 10 + k]);
    return out;
  });
  pruneEdgeSlice = bfsPrune(40320 * 24, 0, (cur) => {
    const ep = (cur / 24) | 0, sp = cur % 24, out = [];
    for (let k = 0; k < 10; k++) out.push(udEdgeMove[ep * 10 + k] * 24 + slicePermMove[sp * 10 + k]);
    return out;
  });
}

// ---------- search ----------
let nodes = 0, nodeBudget = 0, aborted = false;
let bestLen = 100, bestPath = null;
const path1 = new Array(20), path2 = new Array(24);
const MOVE_FACE = []; for (let m = 0; m < 18; m++) MOVE_FACE.push((m / 3) | 0);
// Moves allowed after each previous face (-1 = start), with same-face and
// commuting opposite-face duplicates removed.
function allowedMoves(moveList) {
  const out = [];
  for (let prev = -1; prev < 6; prev++) {
    out.push(moveList.filter((m) => {
      const face = MOVE_FACE[m];
      if (face === prev) return false;
      if (prev >= 0 && AXIS[face] === AXIS[prev] && face < prev) return false;
      return true;
    }));
  }
  return out;
}
const ALLOWED1 = allowedMoves([0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17]);
const ALLOWED2 = allowedMoves(P2_MOVES).map((list) => list.map((m) => P2_MOVES.indexOf(m)));
const POP = new Uint8Array(256); for (let i = 1; i < 256; i++) POP[i] = POP[i >> 1] + (i & 1);
function rank8(p, offset, base) {
  let rank = 0, mask = 255;
  for (let i = 0; i < 8; i++) {
    const v = p[offset + i] - base;
    rank = rank * (8 - i) + POP[mask & ((1 << v) - 1)];
    mask &= ~(1 << v);
  }
  return rank;
}
function rank4(p, offset, base) {
  let rank = 0, mask = 15;
  for (let i = 0; i < 4; i++) {
    const v = p[offset + i] - base;
    rank = rank * (4 - i) + POP[mask & ((1 << v) - 1)];
    mask &= ~(1 << v);
  }
  return rank;
}

function phase2Dfs(cp, ep, sp, remaining, prevFace, depth) {
  if (cp === 0 && ep === 0 && sp === 0) return depth;
  if (remaining === 0) return -1;
  if (++nodes > nodeBudget) { aborted = true; return -1; }
  const allowed = ALLOWED2[prevFace + 1];
  const cpBase = cp * 10, epBase = ep * 10, spBase = sp * 10;
  for (let i = 0; i < allowed.length; i++) {
    const k = allowed[i];
    const ncp = cornerMove[cpBase + k], nep = udEdgeMove[epBase + k], nsp = slicePermMove[spBase + k];
    const a = pruneCornerSlice[ncp * 24 + nsp], b = pruneEdgeSlice[nep * 24 + nsp];
    if ((a > b ? a : b) > remaining - 1) continue;
    path2[depth] = P2_MOVES[k];
    const r = phase2Dfs(ncp, nep, nsp, remaining - 1, MOVE_FACE[P2_MOVES[k]], depth + 1);
    if (r >= 0) return r;
    if (aborted) return -1;
  }
  return -1;
}

const leafCp = new Int8Array(8), leafEp = new Int8Array(12), tmpCp = new Int8Array(8), tmpEp = new Int8Array(12);
function phase1Leaf(cube, d1) {
  leafCp.set(cube.cp); leafEp.set(cube.ep);
  for (let i = 0; i < d1; i++) {
    const mv = MOVES[path1[i]];
    for (let to = 0; to < 8; to++) tmpCp[to] = leafCp[mv.cp[to]];
    for (let to = 0; to < 12; to++) tmpEp[to] = leafEp[mv.ep[to]];
    leafCp.set(tmpCp); leafEp.set(tmpEp);
  }
  const cp = rank8(leafCp, 0, 0);
  const ep = rank8(leafEp, 0, 0);
  const sp = rank4(leafEp, 8, 8);
  const a = pruneCornerSlice[cp * 24 + sp], b = pruneEdgeSlice[ep * 24 + sp];
  const lb = a > b ? a : b;
  const maxBound = bestLen - d1 - 1;
  for (let bound = lb; bound <= maxBound; bound++) {
    const r = phase2Dfs(cp, ep, sp, bound, -1, 0);
    if (r >= 0) {
      bestLen = d1 + r;
      bestPath = path1.slice(0, d1).concat(path2.slice(0, r));
      return;
    }
    if (aborted) return;
  }
}

function phase1Dfs(cube, twist, flip, slice, remaining, prevFace, depth, d1) {
  if (remaining === 0) { phase1Leaf(cube, d1); return; }
  if (++nodes > nodeBudget) { aborted = true; return; }
  const allowed = ALLOWED1[prevFace + 1];
  const tBase = twist * 18, fBase = flip * 18, sBase = slice * 18;
  for (let i = 0; i < allowed.length; i++) {
    const m = allowed[i];
    const nt = twistMove[tBase + m], nf = flipMove[fBase + m], ns = sliceMove[sBase + m];
    const a = pruneSliceTwist[nt * 495 + ns], b = pruneSliceFlip[nf * 495 + ns];
    if ((a > b ? a : b) > remaining - 1) continue;
    path1[depth] = m;
    phase1Dfs(cube, nt, nf, ns, remaining - 1, MOVE_FACE[m], depth + 1, d1);
    if (aborted) return;
  }
}

// Solve one cubie in one view. Returns {moves, nodesUsed} or null.
function solveView(cube, budget, capLen) {
  nodes = 0; nodeBudget = budget; aborted = false;
  bestLen = capLen; bestPath = null;
  const twist = twistOf(cube), flip = flipOf(cube), slice = sliceOfEp(cube.ep);
  const a = pruneSliceTwist[twist * 495 + slice], b = pruneSliceFlip[flip * 495 + slice];
  const lb = a > b ? a : b;
  for (let d1 = lb; d1 < bestLen && !aborted; d1++) {
    phase1Dfs(cube, twist, flip, slice, d1, -1, 0, d1);
    if (bestLen <= 14) break;
  }
  return { moves: bestPath, nodesUsed: nodes };
}

// ---------- whole-cube rotations (views) ----------
// Facelet geometry: position + normal for each of the 54 stickers.
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACE_COL = [[1, 0, 0], [0, 0, -1], [1, 0, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0]];
const FACE_ROW = [[0, 0, 1], [0, -1, 0], [0, -1, 0], [0, 0, -1], [0, -1, 0], [0, -1, 0]];
const faceletPos = [], faceletNormal = [];
for (let face = 0; face < 6; face++) {
  for (let r = 0; r < 3; r++) for (let col = 0; col < 3; col++) {
    faceletPos.push([0, 1, 2].map((a) => FACE_NORMAL[face][a] + FACE_COL[face][a] * (col - 1) + FACE_ROW[face][a] * (r - 1)));
    faceletNormal.push(FACE_NORMAL[face]);
  }
}
const faceletIndex = new Map();
faceletPos.forEach((p, i) => faceletIndex.set(p.join(',') + '|' + faceletNormal[i].join(','), i));
// Three rotations: identity, (x,y,z)->(y,z,x), (x,y,z)->(z,x,y).
const ROTATIONS = [
  (v) => v.slice(),
  (v) => [v[1], v[2], v[0]],
  (v) => [v[2], v[0], v[1]],
];
function rotateFacelets(s, rot) {
  const M = ROTATIONS[rot];
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const dest = faceletIndex.get(M(faceletPos[i]).join(',') + '|' + M(faceletNormal[i]).join(','));
    const colorFace = FACES.indexOf(s[i]);
    const newNormal = M(FACE_NORMAL[colorFace]);
    const newFace = FACE_NORMAL.findIndex((n) => n[0] === newNormal[0] && n[1] === newNormal[1] && n[2] === newNormal[2]);
    out[dest] = FACES[newFace];
  }
  return out.join('');
}
// A move on face g of the rotated cube is a move on this face of the original.
function unrotateFace(g, rot) {
  const inv = ROTATIONS[(3 - rot) % 3];
  const n = inv(FACE_NORMAL[g]);
  return FACE_NORMAL.findIndex((v) => v[0] === n[0] && v[1] === n[1] && v[2] === n[2]);
}

export function solveFacelets(facelets, budgetPerView) {
  initTables();
  let best = null, totalNodes = 0;
  for (let rot = 0; rot < 3; rot++) {
    const rotated = rotateFacelets(facelets, rot);
    for (let inv = 0; inv < 2; inv++) {
      let cube = parseFacelets(rotated);
      if (inv) cube = inverseCube(cube);
      const cap = best ? best.length : 100;
      const { moves, nodesUsed } = solveView(cube, budgetPerView, cap);
      totalNodes += nodesUsed;
      if (!moves) continue;
      let mapped = moves;
      if (inv) mapped = moves.slice().reverse().map((m) => ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3)));
      mapped = mapped.map((m) => unrotateFace((m / 3) | 0, rot) * 3 + (m % 3));
      if (!best || mapped.length < best.length) best = mapped;
      if (best.length <= 14) return { moves: best, nodesUsed: totalNodes };
    }
  }
  return { moves: best, nodesUsed: totalNodes };
}

export function moveName(m) { return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3]; }
export function applyMoves(cube, moves) { for (const m of moves) applyCubie(cube, MOVES[m]); return cube; }

// ---------- program entry ----------
const BASE_BUDGET_PER_VIEW = 900000;
function main() {
  initTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  let carry = 0;
  for (const id of ids) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const budget = BASE_BUDGET_PER_VIEW + Math.min(carry, BASE_BUDGET_PER_VIEW);
    const { moves, nodesUsed } = solveFacelets(facelets, budget);
    carry = Math.max(0, budget * 6 - nodesUsed);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), (moves ? moves.map(moveName).join(' ') : '') + '\n');
  }
}
if (process.argv[1] && process.argv[1].endsWith('main.ts')) main();
