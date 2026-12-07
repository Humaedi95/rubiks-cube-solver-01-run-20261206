// SPDX-License-Identifier: MIT
// Copyright (c) 2026 A HUMAEDI
//
// Rubik's Cube solver: a fresh two-phase solver (Kociemba's idea, written
// from scratch for this bounty). It reads every scrambled cube of a set and
// writes a short move string that solves it, in the half-turn metric.
//
// How it works:
//   * The cube is kept in cubie form (corner/edge permutation + orientation).
//   * Phase 1 drives the cube into the subgroup G1 (all corners and edges
//     oriented, the four middle-slice edges inside the middle slice) with an
//     IDA* search guided by two pruning tables (twist x slice, flip x slice).
//   * Phase 2 finishes the cube with only the moves of G1 (quarter turns of
//     U and D, half turns of the other faces), guided by five pruning tables:
//     corner permutation, UD-edge permutation, middle-edge permutation, and
//     two joint tables (corners x middle edges, UD edges x middle edges).
//   * All tables are built once at startup by breadth-first search, so the
//     program is fully deterministic: no clock, no randomness, no network.
//     The search budget is counted in nodes, never in seconds.
//   * For every cube the solver first finds the shortest phase-1 length,
//     gathers phase-1 solutions up to three moves longer, ranks them by
//     their lower bound on the total length, and runs the expensive minimal
//     phase-2 search on the most promising ones first, keeping the shortest
//     complete solution found inside the node budget.
//
// Input:  $MAKEFUN_INPUT_DIR/<id>/cube.txt (54-letter Kociemba facelet string)
// Output: $MAKEFUN_OUTPUT_DIR/<id>/solution.txt (moves separated by spaces)

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- moves
// The 18 moves: face * 3 + power (0 = quarter turn, 1 = half turn,
// 2 = counter-quarter). Face order U R F D L B.
const MOVE_NAMES = [
  'U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'",
  'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'",
];
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B
// Phase-2 moves: quarter turns of U and D, half turns of R L F B.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];

// The six quarter turns as cubie permutations and orientation deltas.
// cp/co index the 8 corners (URF UFL ULB UBR DFR DLF DBL DRB),
// ep/eo the 12 edges (UR UF UL UB DR DF DL DB FR FL BL BR).
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet positions (Kociemba order U R F D L B, 9 each) of each cubie.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ---------------------------------------------------------------- helpers
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  for (let k = 0; k <= 12; k++) {
    CNK[n][k] = k === 0 || k === n ? 1 : k > n ? 0 : CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

// Factorial-number-system encode/decode for a permutation of n items.
function permToIndex(p) {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[p.length - 1 - i];
  }
  return idx;
}
function indexToPerm(idx, n) {
  const p = new Array(n);
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = avail.splice(q, 1)[0];
  }
  return p;
}

// One cubie state: cp/co (8 corners), ep/eo (12 edges).
function solvedCubie() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function cloneCubie(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply one quarter turn of a face (in place).
function quarterTurn(c, face) {
  const cp = BASIC_CP[face], co = BASIC_CO[face];
  const ep = BASIC_EP[face], eo = BASIC_EO[face];
  const ncp = new Array(8), nco = new Array(8);
  const nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) {
    ncp[i] = c.cp[cp[i]];
    nco[i] = (c.co[cp[i]] + co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    nep[i] = c.ep[ep[i]];
    neo[i] = (c.eo[ep[i]] + eo[i]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}
// Apply one of the 18 moves (in place).
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, face);
}
function applyMoves(c, moves) {
  const out = cloneCubie(c);
  for (const m of moves) applyMove(out, m);
  return out;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Parse a 54-letter facelet string into a cubie state (null if invalid).
function parseFacelets(s) {
  if (!s || s.length < 54) return null;
  const cp = new Array(8), co = new Array(8);
  const ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const a = s[CORNER_FACELET[i][0]];
    const b = s[CORNER_FACELET[i][1]];
    const d = s[CORNER_FACELET[i][2]];
    let idx = -1;
    for (let k = 0; k < 8; k++) {
      const col = CORNER_COLOR[k];
      if (
        (col[0] === a || col[0] === b || col[0] === d) &&
        (col[1] === a || col[1] === b || col[1] === d) &&
        (col[2] === a || col[2] === b || col[2] === d)
      ) { idx = k; break; }
    }
    if (idx < 0) return null;
    cp[i] = idx;
    const ud = CORNER_COLOR[idx][0];
    co[i] = a === ud ? 0 : b === ud ? 1 : 2;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let idx = -1;
    for (let k = 0; k < 12; k++) {
      const col = EDGE_COLOR[k];
      if ((col[0] === a && col[1] === b) || (col[0] === b && col[1] === a)) { idx = k; break; }
    }
    if (idx < 0) return null;
    ep[i] = idx;
    eo[i] = a === EDGE_COLOR[idx][0] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- coordinates
function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function coFromTwist(t) {
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function eoFromFlip(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    f = (f / 2) | 0;
    sum += eo[i];
  }
  eo[11] = sum % 2;
  return eo;
}
// Slice coordinate: which 4 of the 12 edge positions hold the middle-slice
// edges (FR FL BL BR). Ranked by the combinatorial number system; the solved
// cube (slice edges at positions 8,9,10,11) has coordinate 494.
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return CNK[pos[0]][1] + CNK[pos[1]][2] + CNK[pos[2]][3] + CNK[pos[3]][4];
}
function epFromSlice(s) {
  const pos = new Array(4);
  let rest = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (CNK[p + 1][k] <= rest) p++;
    pos[k - 1] = p;
    rest -= CNK[p][k];
  }
  const ep = new Array(12);
  let sliceEdge = 8, other = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) ep[i] = sliceEdge++;
    else ep[i] = other++;
  }
  return ep;
}
function cpOf(cp) { return permToIndex(cp); }
function epUDOf(ep) { return permToIndex(ep.slice(0, 8)); }
function mpermOf(ep) { return permToIndex(ep.slice(8, 12).map((v) => v - 8)); }

// ---------------------------------------------------------------- tables
let twistMove, flipMove, sliceMove;
let cpMove, epMove, mMove;
let prunTF, prunFF; // phase 1: [slice * 2187 + twist], [slice * 2048 + flip]
let dCP, dEP, dM, dCPM, dEPM; // phase 2 depths

function buildMoveTables() {
  twistMove = new Int16Array(2187 * 18);
  flipMove = new Int16Array(2048 * 18);
  sliceMove = new Int16Array(495 * 18);
  for (let t = 0; t < 2187; t++) {
    const base = solvedCubie();
    base.co = coFromTwist(t);
    for (let m = 0; m < 18; m++) {
      const c = cloneCubie(base);
      applyMove(c, m);
      twistMove[t * 18 + m] = twistOf(c.co);
    }
  }
  for (let f = 0; f < 2048; f++) {
    const base = solvedCubie();
    base.eo = eoFromFlip(f);
    for (let m = 0; m < 18; m++) {
      const c = cloneCubie(base);
      applyMove(c, m);
      flipMove[f * 18 + m] = flipOf(c.eo);
    }
  }
  for (let s = 0; s < 495; s++) {
    const base = solvedCubie();
    base.ep = epFromSlice(s);
    for (let m = 0; m < 18; m++) {
      const c = cloneCubie(base);
      applyMove(c, m);
      sliceMove[s * 18 + m] = sliceOf(c.ep);
    }
  }
  cpMove = new Int32Array(40320 * 10);
  epMove = new Int32Array(40320 * 10);
  mMove = new Int8Array(24 * 10);
  for (let i = 0; i < 40320; i++) {
    const base = solvedCubie();
    base.cp = indexToPerm(i, 8);
    for (let k = 0; k < 10; k++) {
      const c = cloneCubie(base);
      applyMove(c, P2_MOVES[k]);
      cpMove[i * 10 + k] = cpOf(c.cp);
    }
  }
  for (let i = 0; i < 40320; i++) {
    const base = solvedCubie();
    base.ep = indexToPerm(i, 8).concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) {
      const c = cloneCubie(base);
      applyMove(c, P2_MOVES[k]);
      epMove[i * 10 + k] = epUDOf(c.ep);
    }
  }
  for (let i = 0; i < 24; i++) {
    const base = solvedCubie();
    base.ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(indexToPerm(i, 4).map((v) => v + 8));
    for (let k = 0; k < 10; k++) {
      const c = cloneCubie(base);
      applyMove(c, P2_MOVES[k]);
      mMove[i * 10 + k] = mpermOf(c.ep);
    }
  }
}

// Breadth-first search filling a depth table. `size` is the table size,
// `start` the solved index, `next(state, move)` the neighbour index.
function bfsFill(size, start, next, moveCount) {
  const depth = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  depth[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = depth[s];
    for (let k = 0; k < moveCount; k++) {
      const n = next(s, k);
      if (depth[n] < 0) {
        depth[n] = d + 1;
        queue[tail++] = n;
      }
    }
  }
  return depth;
}

function buildPruningTables() {
  prunTF = bfsFill(495 * 2187, 494 * 2187 + 0, (s, m) => {
    const slice = (s / 2187) | 0;
    const twist = s % 2187;
    return sliceMove[slice * 18 + m] * 2187 + twistMove[twist * 18 + m];
  }, 18);
  prunFF = bfsFill(495 * 2048, 494 * 2048 + 0, (s, m) => {
    const slice = (s / 2048) | 0;
    const flip = s % 2048;
    return sliceMove[slice * 18 + m] * 2048 + flipMove[flip * 18 + m];
  }, 18);
  dCP = bfsFill(40320, 0, (s, k) => cpMove[s * 10 + k], 10);
  dEP = bfsFill(40320, 0, (s, k) => epMove[s * 10 + k], 10);
  dM = bfsFill(24, 0, (s, k) => mMove[s * 10 + k], 10);
  dCPM = bfsFill(40320 * 24, 0, (s, k) => {
    const cp = (s / 24) | 0;
    const m = s % 24;
    return cpMove[cp * 10 + k] * 24 + mMove[m * 10 + k];
  }, 10);
  dEPM = bfsFill(40320 * 24, 0, (s, k) => {
    const ep = (s / 24) | 0;
    const m = s % 24;
    return epMove[ep * 10 + k] * 24 + mMove[m * 10 + k];
  }, 10);
}

// ---------------------------------------------------------------- search
// Node budget per cube (deterministic: counted in search nodes, never time).
const NODE_LIMIT = 6000000;
// Per-call node cap, set while a single search runs, Infinity otherwise.
let callLimit = Infinity;
let nodes = 0;
const ABORT = { aborted: true };

function h1(twist, flip, slice) {
  const a = prunTF[slice * 2187 + twist];
  const b = prunFF[slice * 2048 + flip];
  return a > b ? a : b;
}
function h2(cp, ep, m) {
  let h = dCP[cp];
  if (dEP[ep] > h) h = dEP[ep];
  if (dM[m] > h) h = dM[m];
  const a = dCPM[cp * 24 + m];
  if (a > h) h = a;
  const b = dEPM[ep * 24 + m];
  if (b > h) h = b;
  return h;
}

// IDA* phase 1: collect up to `maxCollect` move sequences of length <= limit
// that reach G1 (twist 0, flip 0, slice 494). Returns true when enough found.
function dfs1(twist, flip, slice, depth, limit, prevFace, path, out, maxCollect) {
  if (++nodes > NODE_LIMIT || nodes > callLimit) throw ABORT;
  const h = h1(twist, flip, slice);
  if (h === 0) {
    out.push(path.slice());
    return out.length >= maxCollect;
  }
  if (depth + h > limit) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && OPP[prevFace] === face && face < prevFace) continue;
    path.push(m);
    const done = dfs1(
      twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m],
      depth + 1, limit, face, path, out, maxCollect,
    );
    path.pop();
    if (done) return true;
  }
  return false;
}

// IDA* phase 2: find the shortest G1-move sequence solving the cube.
// The most promising moves (lowest child heuristic) are tried first, so the
// successful depth level finds its solution early instead of sweeping the
// whole level.
function dfs2(cp, ep, m, depth, limit, prevFace, path, out) {
  if (++nodes > NODE_LIMIT || nodes > callLimit) throw ABORT;
  const h = h2(cp, ep, m);
  if (h === 0) {
    out.push(path.slice());
    return true;
  }
  if (depth + h > limit) return false;
  const order = [];
  for (let k = 0; k < 10; k++) {
    const face = P2_FACE[k];
    if (face === prevFace) continue;
    if (prevFace >= 0 && OPP[prevFace] === face && face < prevFace) continue;
    const ncp = cpMove[cp * 10 + k];
    const nep = epMove[ep * 10 + k];
    const nm = mMove[m * 10 + k];
    order.push([h2(ncp, nep, nm), k, ncp, nep, nm]);
  }
  order.sort((a, b) => a[0] - b[0]);
  for (const [, k, ncp, nep, nm] of order) {
    path.push(P2_MOVES[k]);
    const done = dfs2(ncp, nep, nm, depth + 1, limit, P2_FACE[k], path, out);
    path.pop();
    if (done) return true;
  }
  return false;
}

function solvePhase2(cubie) {
  const cp = cpOf(cubie.cp);
  const ep = epUDOf(cubie.ep);
  const m = mpermOf(cubie.ep);
  const h0 = h2(cp, ep, m);
  for (let lim = h0; lim <= 18; lim++) {
    const out = [];
    try {
      dfs2(cp, ep, m, 0, lim, -1, [], out);
    } catch (e) {
      if (e !== ABORT) throw e;
      return null;
    }
    if (out.length) return out[0];
  }
  return null;
}

function solveCube(cubie) {
  callLimit = Infinity;
  const twist = twistOf(cubie.co);
  const flip = flipOf(cubie.eo);
  const slice = sliceOf(cubie.ep);
  // Shortest phase-1 length.
  let d1 = -1;
  const h0 = h1(twist, flip, slice);
  for (let lim = h0; lim <= 12; lim++) {
    const out = [];
    try {
      dfs1(twist, flip, slice, 0, lim, -1, [], out, 1);
    } catch (e) {
      if (e !== ABORT) throw e;
      break;
    }
    if (out.length) {
      d1 = lim;
      break;
    }
  }
  if (d1 < 0) return null;
  // Gather phase-1 candidates at the shortest length and up to three moves
  // longer, then rank them by their lower bound on the total length
  // (phase-1 length + phase-2 heuristic) and spend the expensive minimal
  // phase-2 search on the most promising ones first.
  const cands = [];
  for (let d = d1; d <= d1 + 3 && d <= 12; d++) {
    const out = [];
    try {
      dfs1(twist, flip, slice, 0, d, -1, [], out, 20);
    } catch (e) {
      if (e !== ABORT) throw e;
    }
    for (const s1 of out) {
      const g1 = applyMoves(cubie, s1);
      const lb = d + h2(cpOf(g1.cp), epUDOf(g1.ep), mpermOf(g1.ep));
      cands.push({ s1, d, g1, lb });
    }
    if (nodes > NODE_LIMIT) break;
  }
  cands.sort((a, b) => a.lb - b.lb);
  let best = null;
  for (const c of cands) {
    if (best && c.lb >= best.length) break;
    if (nodes > NODE_LIMIT) break;
    let s2 = null;
    try {
      callLimit = nodes + 400000;
      s2 = solvePhase2(c.g1);
    } catch (e) {
      if (e !== ABORT) throw e;
    }
    callLimit = Infinity;
    if (!s2) {
      // Fallback: take the first solution found within 13 phase-2 moves.
      const cp = cpOf(c.g1.cp);
      const ep = epUDOf(c.g1.ep);
      const m = mpermOf(c.g1.ep);
      try {
        callLimit = nodes + 100000;
        const o2 = [];
        dfs2(cp, ep, m, 0, 13, -1, [], o2);
        if (o2.length) s2 = o2[0];
      } catch (e) {
        if (e !== ABORT) throw e;
      }
      callLimit = Infinity;
    }
    if (s2) {
      const tot = c.s1.concat(s2);
      if (!best || tot.length < best.length) best = tot;
    }
  }
  if (!best && cands.length) {
    // Last resort: any solution at all for the most promising candidate.
    const c = cands[0];
    const cp = cpOf(c.g1.cp);
    const ep = epUDOf(c.g1.ep);
    const m = mpermOf(c.g1.ep);
    try {
      const o2 = [];
      dfs2(cp, ep, m, 0, 15, -1, [], o2);
      if (o2.length) best = c.s1.concat(o2[0]);
    } catch (e) {
      if (e !== ABORT) throw e;
    }
  }
  return best;
}

// ---------------------------------------------------------------- main
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

for (const id of readdirSync(INPUT_DIR).sort()) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cubie = parseFacelets(facelets);
  let moves = [];
  if (cubie) {
    nodes = 0;
    const sol = solveCube(cubie);
    if (sol) moves = sol;
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
