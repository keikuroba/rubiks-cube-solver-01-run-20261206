// main.ts — Rubik's Cube solver: Kociemba two-phase, written from scratch.
//
// One program answers 10 scrambled 3x3x3 cubes in a single run, as short as
// it can, in the half-turn metric. Pure JavaScript, no dependencies, no
// network, no clock, no randomness: every table is derived at run time from
// the geometry of the cube (facelet positions and normals), the pruning
// tables are built by breadth-first search, and every search is bounded by
// a node count, so two runs write byte-identical answers.
//
// Method: the cube is a cubie state (corner/edge permutation + orientation).
// Phase 1 drives the cube into the G1 subgroup (twist = flip = slice = 0)
// with an iterative-deepening search pruned by (slice, twist) and
// (slice, flip) tables; phase 2 finishes it with only quarter turns of U/D
// and half turns of R/L/F/B, pruned by (slice-permutation, corners) and
// (slice-permutation, edges) tables. Several phase-1 solutions are tried
// per cube and the shortest total is kept.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FACES = 'URFDLB';
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------------------
// Cube geometry: facelets, corners, edges
// ---------------------------------------------------------------------------
// A facelet is a (position, normal) pair. Facelet index = face*9 + row*3 +
// col, rows and columns read as the face is seen from outside the cube with
// U up (F at the bottom of U's picture, F at the top of D's).
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]]; // U R F D L B
function faceletPos(face, row, col) {
  if (face === 0) return [col - 1, 1, row - 1]; // U: row 0 is the B side, col 0 the L side
  if (face === 1) return [1, 1 - row, 1 - col]; // R: col 0 is the F side
  if (face === 2) return [col - 1, 1 - row, 1]; // F
  if (face === 3) return [col - 1, -1, 1 - row]; // D: row 0 is the F side
  if (face === 4) return [-1, 1 - row, col - 1]; // L: col 0 is the B side
  return [1 - col, 1 - row, -1]; // B: col 0 is the R side
}
const FACELET_POS = [];
const FACELET_NOR = [];
const FACELET_BY_PN = new Map();
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const idx = f * 9 + r * 3 + c;
      const p = faceletPos(f, r, c);
      FACELET_POS[idx] = p;
      FACELET_NOR[idx] = NORMALS[f];
      FACELET_BY_PN.set(p.join(',') + '|' + NORMALS[f].join(','), idx);
    }
  }
}
const faceletAt = (p, n) => FACELET_BY_PN.get(p.join(',') + '|' + n.join(','));

// Corner positions in the usual order URF UFL ULB UBR DFR DLF DBL DRB;
// edge positions UR UF UL UB DR DF DL DB FR FL BL BR.
const CORNER_POS = [[1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1], [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1]];
const EDGE_POS = [[1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1], [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1], [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1]];
const det3 = (a, b, c) =>
  a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
// Face priority for an edge's first facelet: U, D, F, B, R, L.
const FACE_PRI = [0, 4, 2, 1, 5, 3]; // by face index U R F D L B

// CORNER_FACELET[i]: the 3 facelets of corner position i, the U/D facelet
// first, then the other two in the cyclic order that makes det = -1.
// EDGE_FACELET[i]: the 2 facelets of edge position i, first by FACE_PRI.
const CORNER_FACELET = [];
const EDGE_FACELET = [];
for (let i = 0; i < 8; i++) {
  const p = CORNER_POS[i];
  const fs = [];
  for (let f = 0; f < 6; f++) {
    const idx = faceletAt(p, NORMALS[f]);
    if (idx !== undefined) fs.push(idx);
  }
  const first = fs.find((idx) => FACELET_NOR[idx][1] !== 0);
  const rest = fs.filter((idx) => idx !== first);
  if (det3(FACELET_NOR[first], FACELET_NOR[rest[0]], FACELET_NOR[rest[1]]) !== -1) rest.reverse();
  CORNER_FACELET.push([first, rest[0], rest[1]]);
}
for (let i = 0; i < 12; i++) {
  const p = EDGE_POS[i];
  const fs = [];
  for (let f = 0; f < 6; f++) {
    const idx = faceletAt(p, NORMALS[f]);
    if (idx !== undefined) fs.push(idx);
  }
  fs.sort((a, b) => FACE_PRI[(a / 9) | 0] - FACE_PRI[(b / 9) | 0]);
  EDGE_FACELET.push([fs[0], fs[1]]);
}
const CORNER_COLOR = CORNER_FACELET.map((fl) => fl.map((idx) => FACES[(idx / 9) | 0]).join(''));
const EDGE_COLOR = EDGE_FACELET.map((fl) => fl.map((idx) => FACES[(idx / 9) | 0]).join(''));

// ---------------------------------------------------------------------------
// Cubie state and the facelet string
// ---------------------------------------------------------------------------
export function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const key = s[fl[ori]] + s[fl[(ori + 1) % 3]] + s[fl[(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(key);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let j = EDGE_COLOR.indexOf(a + b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.indexOf(b + a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  const st = { cp, co, ep, eo };
  if (cubeToFacelets(st) !== s) return null;
  return st;
}

export function cubeToFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + st.co[i]) % 3]] = CORNER_COLOR[st.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + st.eo[i]) % 2]] = EDGE_COLOR[st.ep[i]][n];
  }
  return out.join('');
}

export function cloneState(st) {
  return { cp: st.cp.slice(), co: st.co.slice(), ep: st.ep.slice(), eo: st.eo.slice() };
}

export function stateSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Move tables, derived from the geometry: a face turn rotates the layer's
// cubies by a quarter turn about the face axis, clockwise seen from outside.
// ---------------------------------------------------------------------------
const ROT = [
  (p) => [-p[2], p[1], p[0]], // U
  (p) => [p[0], p[2], -p[1]], // R
  (p) => [p[1], -p[0], p[2]], // F
  (p) => [p[2], p[1], -p[0]], // D
  (p) => [p[0], -p[2], p[1]], // L
  (p) => [-p[1], p[0], p[2]], // B
];
const posKey = (p) => p.join(',');

function basicMove(face) {
  const R = ROT[face];
  // The layer a face turn rotates: U y=+1, R x=+1, F z=+1, D y=-1, L x=-1, B z=-1.
  const axis = [1, 0, 2, 1, 0, 2][face];
  const sign = [1, 1, 1, -1, -1, -1][face];
  const inLayer = (p) => p[axis] === sign;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    if (!inLayer(CORNER_POS[to])) {
      cp[to] = to;
      co[to] = 0;
      continue;
    }
    let from = -1;
    for (let i = 0; i < 8; i++) {
      if (posKey(R(CORNER_POS[i])) === posKey(CORNER_POS[to])) {
        from = i;
        break;
      }
    }
    cp[to] = from;
    // The cubie arriving here, in its reference orientation, has its U/D
    // sticker on the U/D facelet of `from`; the rotation carries that
    // sticker's normal to R(n). Its twist is the index of that normal
    // among the facelets of `to`.
    const rn = R([0, CORNER_POS[from][1], 0]);
    co[to] = CORNER_FACELET[to].findIndex(
      (idx) => FACELET_NOR[idx][0] === rn[0] && FACELET_NOR[idx][1] === rn[1] && FACELET_NOR[idx][2] === rn[2],
    );
  }
  for (let to = 0; to < 12; to++) {
    if (!inLayer(EDGE_POS[to])) {
      ep[to] = to;
      eo[to] = 0;
      continue;
    }
    let from = -1;
    for (let i = 0; i < 12; i++) {
      if (posKey(R(EDGE_POS[i])) === posKey(EDGE_POS[to])) {
        from = i;
        break;
      }
    }
    ep[to] = from;
    const nf = FACELET_NOR[EDGE_FACELET[from][0]];
    const rn = R(nf);
    const target = FACELET_NOR[EDGE_FACELET[to][0]];
    eo[to] = rn[0] === target[0] && rn[1] === target[1] && rn[2] === target[2] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// composeMove(a, b): the table for move a followed by move b.
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const mid = b.cp[to];
    cp[to] = a.cp[mid];
    co[to] = (a.co[mid] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const mid = b.ep[to];
    ep[to] = a.ep[mid];
    eo[to] = (a.eo[mid] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

const BASIC = [0, 1, 2, 3, 4, 5].map(basicMove);
// MOVE18[m], m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVE18 = [];
for (let f = 0; f < 6; f++) {
  let acc = BASIC[f];
  MOVE18.push(acc);
  acc = composeMove(acc, BASIC[f]);
  MOVE18.push(acc);
  acc = composeMove(acc, BASIC[f]);
  MOVE18.push(acc);
}

export function applyMoveState(st, m) {
  const t = MOVE18[m];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = st.cp[t.cp[i]];
    co[i] = (st.co[t.cp[i]] + t.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = st.ep[t.ep[i]];
    eo[i] = (st.eo[t.ep[i]] + t.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Kociemba coordinates
// ---------------------------------------------------------------------------
const Cnk = [];
for (let n = 0; n <= 12; n++) {
  Cnk[n] = [];
  for (let k = 0; k <= 12; k++) Cnk[n][k] = 0;
}
for (let n = 0; n <= 12; n++) {
  Cnk[n][0] = 1;
  Cnk[n][n] = 1;
  for (let k = 1; k < n; k++) Cnk[n][k] = Cnk[n - 1][k - 1] + Cnk[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function twistEncode(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistDecode(t) {
  const co = new Array(8);
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    s += co[i];
  }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function flipEncode(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipDecode(f) {
  const eo = new Array(12);
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    f = (f / 2) | 0;
    s += eo[i];
  }
  eo[11] = s % 2;
  return eo;
}
// Slice coordinate: the rank of the 4 positions holding the UD-slice edges
// (FR, FL, BL, BR) among the 12 edge positions, ranked so the solved cube
// is 0: scanning from the top (position 11 down), the x-th slice edge found
// (x = 0..3) contributes C(11 - position, x + 1).
function sliceEncode(ep) {
  let r = 0;
  let x = 0;
  for (let j = 11; j >= 0; j--) {
    if (ep[j] >= 8) {
      r += Cnk[11 - j][x + 1];
      x++;
    }
  }
  return r;
}
function sliceDecode(s) {
  // Unrank: the mirrored positions q = 11 - p form a set ranked in the
  // standard combinatorial order, so unrank that set, then mirror back.
  const q = new Array(4);
  let rem = s;
  for (let i = 3; i >= 0; i--) {
    let v = i;
    while (Cnk[v + 1][i + 1] <= rem) v++;
    q[i] = v;
    rem -= Cnk[v][i + 1];
  }
  const pos = new Set(q.map((v) => 11 - v));
  const ep = new Array(12);
  let u = 0;
  let sl = 8;
  for (let i = 0; i < 12; i++) ep[i] = pos.has(i) ? sl++ : u++;
  return ep;
}
function permEncode(arr, n) {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
function permDecode(r, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const arr = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (r / f) | 0;
    r -= d * f;
    arr[i] = avail.splice(d, 1)[0];
  }
  return arr;
}
const cornerEncode = (cp) => permEncode(cp, 8);
const edgeEncode = (ep) => permEncode(ep.slice(0, 8), 8);
const slicePermEncode = (ep) => permEncode([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4);

// ---------------------------------------------------------------------------
// Coordinate move tables and pruning tables (built once, at run time)
// ---------------------------------------------------------------------------
const ALL18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
// Phase-2 moves: quarter turns of U and D, half turns of R, L, F, B.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let twistMove;
let flipMove;
let sliceMove;
let cornerMove10;
let edgeMove10;
let slicePermMove10;
let pTS; // (slice, twist) -> phase-1 distance
let pFS; // (slice, flip) -> phase-1 distance
let pCS; // (slice-perm, corners) -> phase-2 distance
let pES; // (slice-perm, edges) -> phase-2 distance

function buildPrune(moveA, sizeA, moveB, sizeB, moveIdx, stride) {
  const N = sizeA * sizeB;
  const dist = new Uint8Array(N).fill(255);
  const q = new Int32Array(N);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const a = (s / sizeB) | 0;
    const b = s % sizeB;
    const d = dist[s];
    for (let k = 0; k < moveIdx.length; k++) {
      const mi = moveIdx[k] * 1;
      const ns = moveA[a * stride + mi] * sizeB + moveB[b * stride + mi];
      if (dist[ns] === 255) {
        dist[ns] = d + 1;
        q[tail++] = ns;
      }
    }
  }
  return dist;
}

export function buildTables() {
  if (pTS) return;
  twistMove = new Uint16Array(2187 * 18);
  flipMove = new Uint16Array(2048 * 18);
  sliceMove = new Uint16Array(495 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = twistDecode(t);
    for (let m = 0; m < 18; m++) {
      const mt = MOVE18[m];
      let nc = 0;
      for (let i = 6; i >= 0; i--) nc = nc * 3 + ((co[mt.cp[i]] + mt.co[i]) % 3);
      twistMove[t * 18 + m] = nc;
    }
  }
  for (let f = 0; f < 2048; f++) {
    const eo = flipDecode(f);
    for (let m = 0; m < 18; m++) {
      const mt = MOVE18[m];
      let nf = 0;
      for (let i = 10; i >= 0; i--) nf = nf * 2 + ((eo[mt.ep[i]] + mt.eo[i]) % 2);
      flipMove[f * 18 + m] = nf;
    }
  }
  for (let s = 0; s < 495; s++) {
    const ep = sliceDecode(s);
    for (let m = 0; m < 18; m++) {
      const mt = MOVE18[m];
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[mt.ep[i]];
      sliceMove[s * 18 + m] = sliceEncode(nep);
    }
  }
  cornerMove10 = new Uint16Array(40320 * 10);
  edgeMove10 = new Uint16Array(40320 * 10);
  slicePermMove10 = new Uint16Array(24 * 10);
  for (let k = 0; k < 10; k++) {
    const m = P2MOVES[k];
    const mt = MOVE18[m];
    for (let c = 0; c < 40320; c++) {
      const cp = permDecode(c, 8);
      const ncp = new Array(8);
      for (let i = 0; i < 8; i++) ncp[i] = cp[mt.cp[i]];
      cornerMove10[c * 10 + k] = permEncode(ncp, 8);
    }
    for (let e = 0; e < 40320; e++) {
      const ep = permDecode(e, 8).concat([8, 9, 10, 11]);
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[mt.ep[i]];
      edgeMove10[e * 10 + k] = permEncode(nep.slice(0, 8), 8);
    }
    for (let s = 0; s < 24; s++) {
      const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(permDecode(s, 4).map((v) => v + 8));
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[mt.ep[i]];
      slicePermMove10[s * 10 + k] = permEncode([nep[8] - 8, nep[9] - 8, nep[10] - 8, nep[11] - 8], 4);
    }
  }
  pTS = buildPrune(sliceMove, 495, twistMove, 2187, ALL18, 18);
  pFS = buildPrune(sliceMove, 495, flipMove, 2048, ALL18, 18);
  pCS = buildPrune(slicePermMove10, 24, cornerMove10, 40320, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 10);
  pES = buildPrune(slicePermMove10, 24, edgeMove10, 40320, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 10);
  return { twistMove, flipMove, sliceMove, cornerMove10, edgeMove10, slicePermMove10, pTS, pFS, pCS, pES };
}

// Debug helper (used by tests, not by the driver): coordinates of a state.
export function debugCoords(st) {
  return {
    twist: twistEncode(st.co),
    flip: flipEncode(st.eo),
    slice: sliceEncode(st.ep),
    corner: cornerEncode(st.cp),
    edge: edgeEncode(st.ep),
    slicePerm: slicePermEncode(st.ep),
  };
}

// Debug helper: solve with diagnostics (levels tried, G1 states, nodes).
export function probeSolve(st, budget) {
  buildTables();
  if (stateSolved(st)) return { levels: [], nodes: 0, best: 0, moves: [] };
  const twist0 = twistEncode(st.co);
  const flip0 = flipEncode(st.eo);
  const slice0 = sliceEncode(st.ep);
  const lb1 = Math.max(pTS[slice0 * 2187 + twist0], pFS[slice0 * 2048 + flip0]);
  NODE_COUNT = 0;
  NODE_LIMIT = budget ?? NODE_BUDGET;
  ABORTED = false;
  PHASE2_LIMIT = Infinity;
  let best = null;
  const levels = [];
  if (twist0 === 0 && flip0 === 0 && slice0 === 0) {
    const m2 = phase2Solve(cornerEncode(st.cp), edgeEncode(st.ep), slicePermEncode(st.ep), 22, P2_NODE_CAP);
    if (m2 !== null) best = m2;
  }
  for (let d1 = lb1; d1 <= lb1 + 4 && !ABORTED; d1++) {
    const nBefore = NODE_COUNT;
    const g1s = [];
    const path1 = new Int8Array(24);
    dfs1(twist0, flip0, slice0, 0, d1, -1, path1, g1s, 100);
    const nAfterCollect = NODE_COUNT;
    const seen = new Set();
    const ranked = [];
    for (const g of g1s) {
      let cur = st;
      for (let i = 0; i < g.depth; i++) cur = applyMoveState(cur, g.path[i]);
      const corner = cornerEncode(cur.cp);
      const edge = edgeEncode(cur.ep);
      const sp = slicePermEncode(cur.ep);
      const key = (corner * 40320 + edge) * 24 + sp;
      if (seen.has(key)) continue;
      seen.add(key);
      const lb2 = Math.max(pCS[sp * 40320 + corner], pES[sp * 40320 + edge]);
      if (lb2 > 22 - g.depth) continue;
      ranked.push({ g, corner, edge, sp, lb2, totalLB: g.depth + lb2 });
    }
    ranked.sort((a, b) => a.totalLB - b.totalLB);
    let tried = 0;
    let bestLB = ranked.length ? ranked[0].totalLB : null;
    for (const cand of ranked) {
      if (ABORTED) break;
      if (best !== null && cand.totalLB >= best.length) continue;
      tried++;
      const m2 = phase2Solve(cand.corner, cand.edge, cand.sp, 22 - cand.g.depth, P2_NODE_CAP);
      if (m2 !== null) {
        const moves = cand.g.path.concat(m2);
        if (best === null || moves.length < best.length) best = moves;
        if (best.length <= 16) break;
      }
    }
    levels.push({ d1, g1found: g1s.length, ranked: ranked.length, tried, bestLB, collectNodes: nAfterCollect - nBefore, phase2Nodes: NODE_COUNT - nAfterCollect, bestSoFar: best ? best.length : null });
    if (best !== null && best.length <= 16) break;
  }
  return { lb1, levels, nodes: NODE_COUNT, aborted: ABORTED, best: best ? best.length : null, moves: best };
}

// ---------------------------------------------------------------------------
// Search. Bounded by node counts only — never by the clock.
// ---------------------------------------------------------------------------
let NODE_COUNT = 0;
let NODE_LIMIT = 0;
let ABORTED = false;
// Per phase-2 call node cap: hitting it abandons that call only, it does
// not abort the whole solve.
let PHASE2_LIMIT = Infinity;

function node() {
  if (++NODE_COUNT > NODE_LIMIT) {
    ABORTED = true;
    return false;
  }
  return true;
}

// Phase-2 depth-first search for a solution of length at most maxDepth.
// Returns the solution length, or -1 when none exists within the limit.
function dfs2(corner, edge, sp, depth, maxDepth, lastFace, path) {
  if (ABORTED) return -1;
  if (!node()) return -1;
  if (NODE_COUNT > PHASE2_LIMIT) return -1;
  if (corner === 0 && edge === 0 && sp === 0) return depth;
  if (depth === maxDepth) return -1;
  if (Math.max(pCS[sp * 40320 + corner], pES[sp * 40320 + edge]) > maxDepth - depth) return -1;
  for (let k = 0; k < 10; k++) {
    const m = P2MOVES[k];
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && ((f + 3) % 6) === lastFace && f < lastFace) continue;
    path[depth] = m;
    const r = dfs2(cornerMove10[corner * 10 + k], edgeMove10[edge * 10 + k], slicePermMove10[sp * 10 + k], depth + 1, maxDepth, f, path);
    if (r >= 0) return r;
    if (ABORTED) return -1;
  }
  return -1;
}

// Phase-1 depth-first search: collects up to `cap` states in the G1 subgroup
// (twist = flip = slice = 0) reachable within maxDepth. `path` is filled
// with the moves taken; each recorded state keeps its depth and path copy.
function dfs1(twist, flip, slice, depth, maxDepth, lastFace, path, out, cap) {
  if (ABORTED || out.length >= cap) return;
  if (!node()) return;
  if (twist === 0 && flip === 0 && slice === 0 && depth > 0) {
    out.push({ depth, path: Array.from(path.slice(0, depth)) });
    if (out.length >= cap) return;
  }
  if (depth === maxDepth) return;
  if (Math.max(pTS[slice * 2187 + twist], pFS[slice * 2048 + flip]) > maxDepth - depth) return;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    // Opposite faces commute: allow each unordered pair in one order only.
    if (lastFace >= 0 && ((f + 3) % 6) === lastFace && f < lastFace) continue;
    path[depth] = m;
    dfs1(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depth + 1, maxDepth, f, path, out, cap);
    if (ABORTED || out.length >= cap) return;
  }
}

// Shortest phase-2 solution for one G1 state, at most maxP2 moves.
// Each depth attempt gets its own node cap, so a costly failed attempt
// at one depth cannot starve the attempts at greater depths.
function phase2Solve(corner, edge, sp, maxP2, maxNodes) {
  const lb2 = Math.max(pCS[sp * 40320 + corner], pES[sp * 40320 + edge]);
  const savedLimit = PHASE2_LIMIT;
  let out = null;
  for (let p2 = lb2; p2 <= maxP2 && !ABORTED; p2++) {
    PHASE2_LIMIT = NODE_COUNT + (maxNodes ?? 1000000000);
    const path2 = new Int8Array(24);
    const r = dfs2(corner, edge, sp, 0, p2, -1, path2);
    if (r >= 0) {
      out = Array.from(path2.slice(0, r));
      break;
    }
    if (NODE_COUNT >= PHASE2_LIMIT) {
      // This depth's attempt ran out of nodes; still try the next depth,
      // which may hold a solution the search reaches sooner.
      continue;
    }
  }
  PHASE2_LIMIT = savedLimit;
  return out;
}

// Node budget per cube (revision 1: one orientation).
const NODE_BUDGET = 8000000;
// Nodes a single phase-2 depth attempt may spend.
const P2_NODE_CAP = 50000;

export function solveCube(st, budget) {
  buildTables();
  if (stateSolved(st)) return [];
  const twist0 = twistEncode(st.co);
  const flip0 = flipEncode(st.eo);
  const slice0 = sliceEncode(st.ep);
  const lb1 = Math.max(pTS[slice0 * 2187 + twist0], pFS[slice0 * 2048 + flip0]);
  NODE_COUNT = 0;
  NODE_LIMIT = budget ?? NODE_BUDGET;
  ABORTED = false;
  PHASE2_LIMIT = Infinity;
  let best = null;
  // The initial state itself may already be in G1.
  if (twist0 === 0 && flip0 === 0 && slice0 === 0) {
    const m2 = phase2Solve(cornerEncode(st.cp), edgeEncode(st.ep), slicePermEncode(st.ep), 22, P2_NODE_CAP);
    if (m2 !== null) best = m2;
  }
  for (let d1 = lb1; d1 <= lb1 + 4 && !ABORTED; d1++) {
    const g1s = [];
    const path1 = new Int8Array(24);
    dfs1(twist0, flip0, slice0, 0, d1, -1, path1, g1s, 100);
    // Rank the collected states by their total lower bound (phase-1 depth
    // plus phase-2 lower bound) and try the most promising first.
    const seen = new Set();
    const ranked = [];
    for (const g of g1s) {
      let cur = st;
      for (let i = 0; i < g.depth; i++) cur = applyMoveState(cur, g.path[i]);
      const corner = cornerEncode(cur.cp);
      const edge = edgeEncode(cur.ep);
      const sp = slicePermEncode(cur.ep);
      const key = (corner * 40320 + edge) * 24 + sp;
      if (seen.has(key)) continue;
      seen.add(key);
      const lb2 = Math.max(pCS[sp * 40320 + corner], pES[sp * 40320 + edge]);
      if (lb2 > 22 - g.depth) continue;
      ranked.push({ g, corner, edge, sp, lb2, totalLB: g.depth + lb2 });
    }
    ranked.sort((a, b) => a.totalLB - b.totalLB);
    for (const cand of ranked) {
      if (ABORTED) break;
      if (best !== null && cand.totalLB >= best.length) continue;
      const m2 = phase2Solve(cand.corner, cand.edge, cand.sp, 22 - cand.g.depth, P2_NODE_CAP);
      if (m2 !== null) {
        const moves = cand.g.path.concat(m2);
        if (best === null || moves.length < best.length) best = moves;
        if (best.length <= 16) break;
      }
    }
    if (best !== null && best.length <= 16) break;
  }
  if (best === null) {
    // Fallback: first solution found, with a fresh generous budget.
    NODE_COUNT = 0;
    NODE_LIMIT = 4000000;
    ABORTED = false;
    PHASE2_LIMIT = Infinity;
    for (let d1 = 8; d1 <= 13 && best === null && !ABORTED; d1++) {
      const g1s = [];
      const path1 = new Int8Array(24);
      dfs1(twist0, flip0, slice0, 0, d1, -1, path1, g1s, 1);
      for (const g of g1s) {
        let cur = st;
        for (let i = 0; i < g.depth; i++) cur = applyMoveState(cur, g.path[i]);
        const m2 = phase2Solve(cornerEncode(cur.cp), edgeEncode(cur.ep), slicePermEncode(cur.ep), 22 - g.depth, 500000);
        if (m2 !== null) {
          best = g.path.concat(m2);
          break;
        }
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Driver: one run answers every instance in the input directory.
// ---------------------------------------------------------------------------
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildTables();
  for (const id of readdirSync(I).sort()) {
    const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(s);
    if (cube === null) throw new Error(id + '/cube.txt names no cube');
    const moves = solveCube(cube) ?? [];
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

const isMain = process.argv[1] ? fileURLToPath(import.meta.url) === resolve(process.argv[1]) : false;
if (isMain) main();
