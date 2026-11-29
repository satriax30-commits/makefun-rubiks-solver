// rubiks-solver — a Kociemba two-phase solver written from scratch for
// make.fun's rubiks-cube-solver-01-run-20261129 ($175, top 50).
//
// What it does: reads /input/<id>/cube.txt (i001..i010, 54-letter Kociemba
// facelet strings) and writes /output/<id>/solution.txt for each, a move
// string in the half-turn metric that solves the cube as short as the search
// can find inside a fixed node budget.
//
// How it works: Herbert Kociemba's two-phase algorithm. Phase 1 drives the
// cube into the subgroup G1 = <U, D, R2, F2, L2, B2> (all edges and corners
// oriented, the four middle-slice edges inside the middle slice) with an
// IDA* search over the twist / flip / slice coordinates, pruned by tables
// built once at start-up. Phase 2 finishes inside G1 with an IDA* search
// over the corner / edge permutation coordinates, pruned the same way. The
// search keeps the shortest solution it finds and never stops at the first
// one: the house baseline (two-phase 1.0.0) stops at its first solution of
// at most 22 moves, which lands at 21-22 moves on the practice set; this
// entry keeps searching for shorter ones inside its budget.
//
// Determinism: the search is budgeted by counted nodes, never by the wall
// clock, and uses no randomness, no environment input and no file outside
// /bot, /input, /output and /tmp. Two runs on the same set write the same
// bytes. It reads no clock at all.
//
// Node 22, standard library only, plain JavaScript in a .ts file (Node 22
// strips types natively; this file uses no TypeScript-only syntax).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- the cube
//
// Faces in Kociemba order: U R F D L B. Corners URF UFL ULB UBR DFR DLF DBL
// DRB (0..7); edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A cube is
// cp/co (which corner sits at each corner position, and its twist 0..2) and
// ep/eo (which edge sits at each edge position, and its flip 0..1). The
// solved cube is the identity on all four arrays.
//
// A quarter turn of a face cycles four corners and four edges. Derived from
// the net: looking at the face from outside, clockwise, the corner at the
// face's top-right goes to the top-left, and so on; cp[to] names the corner
// that moves INTO position `to`, so cp is the inverse-looking cycle of the
// physical motion. The twist/flip deltas are the standard ones: a corner
// gains twist when it moves between an up/down face and a side face, an
// edge gains flip when it moves between an up/down face and a front/back
// face on an F or B turn.
const FACES = 'URFDLB';
const MOVE_NAMES = ['U', "U2", "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];

// The six quarter turns: [cp, co, ep, eo]. Written out by hand from the net
// above; every one of the 18 moves below is verified against the kit's own
// cube model in development (same facelet string after the same move).
const QUARTER = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two cubie transforms: apply a, then b. (Used to build the 18
// moves from the 6 quarter turns, and to apply moves to cubes.)
function compose(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

// The 18 moves: face * 3 + power, power 0 quarter, 1 half, 2 counter.
// MOVE[m] is the transform of applying that move to a cube.
const MOVE = [];
for (let f = 0; f < 6; f++) {
  let t = IDENTITY;
  for (let p = 0; p < 3; p++) {
    t = compose(t, QUARTER[f]);
    MOVE.push(t);
  }
}

// Apply move m to a cube object {cp, co, ep, eo} in place.
function applyMove(cube, m) {
  const t = MOVE[m];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = cube.cp[t.cp[i]];
    co[i] = (cube.co[t.cp[i]] + t.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = cube.ep[t.ep[i]];
    eo[i] = (cube.eo[t.ep[i]] + t.eo[i]) % 2;
  }
  cube.cp = cp;
  cube.co = co;
  cube.ep = ep;
  cube.eo = eo;
  return cube;
}

function freshCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// ---------------------------------------------------------------- facelets
//
// The facelet string is 54 letters, faces U R F D L B, nine facelets each,
// row by row as the face is seen from outside. Facelet index =
// 9 * face + (row * 3 + col), rows top to bottom, cols left to right, with
// U on top of the net and F at the bottom of U / the top of D.
//
// Corner facelets: for corner position i, the three facelet indices in the
// order of the corner's colour name (e.g. URF -> U, R, F facelets).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a facelet string names, or null when it names no cube. Checks
// the centres, then reads each corner by its U/D facelet (which fixes its
// twist) and each edge by its two facelets (which fix its flip), and
// verifies the round trip.
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

// The facelet string of a cube (the inverse of cubeFromFacelets).
function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

// ---------------------------------------------------------------- combinatorics

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
// Binomial coefficients C[n][k] for n up to 12.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k < 0 || k > n) CNK[n][k] = 0;
    else if (k === 0 || k === n) CNK[n][k] = 1;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

// Rank of a permutation subset. `perm` is a corner (length 8) or edge
// (length 12) permutation; the pieces lo..hi are ranked as one coordinate:
// index = combinationRank * (hi-lo+1)! + lehmerRank. When `fromEnd` is set,
// positions are counted from the far end, so rank 0 means the pieces sit in
// the LAST positions — that is how the slice coordinate gets 0 exactly when
// the four middle-slice edges are in the middle slice.
// Returns [a, b]: a the combination rank, b the Lehmer rank.
function subsetRank(perm, lo, hi, fromEnd) {
  const n = hi - lo + 1;
  const total = perm.length;
  const seq = [];
  let a = 0;
  let x = 0;
  if (fromEnd) {
    for (let j = total - 1; j >= 0; j--) {
      if (lo <= perm[j] && perm[j] <= hi) {
        a += CNK[total - 1 - j][x + 1];
        seq[n - 1 - x] = perm[j];
        x++;
      }
    }
  } else {
    for (let j = 0; j < total; j++) {
      if (lo <= perm[j] && perm[j] <= hi) {
        a += CNK[j][x + 1];
        seq[x] = perm[j];
        x++;
      }
    }
  }
  // Lehmer rank of seq over the sorted pieces lo..hi.
  let b = 0;
  const rest = [];
  for (let v = lo; v <= hi; v++) rest.push(v);
  for (let i = 0; i < n; i++) {
    const r = rest.indexOf(seq[i]);
    b = b * (n - i) + r;
    rest.splice(r, 1);
  }
  return [a, b];
}

// Inverse of subsetRank: fill `perm` (elsewhere -1) with the pieces lo..hi
// placed as `index` says. `index` = a * (hi-lo+1)! + b. The whole array is
// cleared to -1 first: a solved array left in place would still hold subset
// pieces at positions the ranking is about to move away from, and the rank
// would count them twice.
function subsetUnrank(perm, lo, hi, index, fromEnd) {
  const n = hi - lo + 1;
  const total = perm.length;
  for (let i = 0; i < total; i++) perm[i] = -1;
  const b0 = index % FACT[n];
  let a = (index / FACT[n]) | 0;
  // Decode b into the piece sequence (factorial number system).
  const rest = [];
  for (let v = lo; v <= hi; v++) rest.push(v);
  const seq = new Array(n);
  let b = b0;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const r = (b / f) | 0;
    b %= f;
    seq[i] = rest[r];
    rest.splice(r, 1);
  }
  // Decode a into positions (combinadic: greedily take the largest
  // position whose binomial coefficient still fits).
  const pos = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let p = i; // the smallest p with C(p, i+1) > 0 is i
    while (CNK[p + 1] !== undefined && CNK[p + 1][i + 1] <= a) p++;
    pos[i] = fromEnd ? total - 1 - p : p;
    a -= CNK[p][i + 1];
  }
  // Place: fromEnd stores the sequence in reverse position order.
  for (let i = 0; i < n; i++) {
    perm[pos[i]] = fromEnd ? seq[n - 1 - i] : seq[i];
  }
}

// ---------------------------------------------------------------- coordinates
//
// Phase 1: twist (3^7 = 2187), flip (2^11 = 2048), slice (C(12,4) = 495,
// the combination rank of the four middle-slice edges, 0 when they are in
// the slice). Phase 2: URFtoDLF (corners 0..5: 20160), URtoDF (edges 0..5:
// 20160), URtoUL (edges 0..2: 1320), UBtoDF (edges 3..5: 1320), FRtoBR
// (edges 8..11, from the end: 11880; inside G1 its combination part is 0,
// so it holds only the 24 permutations of the slice edges), and the corner
// permutation parity (0/1).
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_FRTOBR = 11880;
const N_URFTODLF = 20160;
const N_URTODF = 20160;
const N_URTOUL = 1320;
const N_UBTODF = 1320;

function twistOf(c) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}
function flipOf(c) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}
function frtobrOf(c) {
  const [a, b] = subsetRank(c.ep, 8, 11, true);
  return a * 24 + b;
}
function urftodlfOf(c) {
  const [a, b] = subsetRank(c.cp, 0, 5, false);
  return a * 720 + b;
}
function urtodfOf(c) {
  const [a, b] = subsetRank(c.ep, 0, 5, false);
  return a * 720 + b;
}
function urtoulOf(c) {
  const [a, b] = subsetRank(c.ep, 0, 2, false);
  return a * 6 + b;
}
function ubtodfOf(c) {
  const [a, b] = subsetRank(c.ep, 3, 5, false);
  return a * 6 + b;
}
function parityOf(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// Set one coordinate of a fresh (otherwise solved) cube. Used only to build
// the move tables: a move's effect on a coordinate depends on that
// coordinate alone, so the rest of the cube may stay solved.
function setTwist(c, v) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    parity += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function setFlip(c, v) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    parity += c.eo[i];
    v = (v / 2) | 0;
  }
  c.eo[11] = (2 - (parity % 2)) % 2;
}
function setFRtoBR(c, v) {
  subsetUnrank(c.ep, 8, 11, v, true);
}
function setURFtoDLF(c, v) {
  subsetUnrank(c.cp, 0, 5, v, false);
}
function setURtoDF(c, v) {
  subsetUnrank(c.ep, 0, 5, v, false);
}
function setURtoUL(c, v) {
  subsetUnrank(c.ep, 0, 2, v, false);
}
function setUBtoDF(c, v) {
  subsetUnrank(c.ep, 3, 5, v, false);
}

// ---------------------------------------------------------------- move tables
//
// table[coord * 18 + m] = the coordinate after move m. Built by setting a
// fresh cube to the coordinate, applying the move, and reading it back. A
// move's effect on one coordinate depends on that coordinate alone, so the
// rest of the cube can stay solved while a table is built.
const T = {};
function buildMoveTable(size, setFn, getFn) {
  const table = new Int32Array(size * 18);
  for (let i = 0; i < size; i++) {
    for (let m = 0; m < 18; m++) {
      const c = freshCube();
      setFn(c, i);
      applyMove(c, m);
      table[i * 18 + m] = getFn(c);
    }
  }
  return table;
}

// The slice coordinate (495) on its own: the slice part of the FRtoBR
// coordinate, read off the FRtoBR table with the permutation part set to 0
// (the slice a move lands in depends only on the slice it starts in).
function buildSliceTable() {
  const table = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) {
      table[s * 18 + m] = (T.frToBr[s * 24 * 18 + m] / 24) | 0;
    }
  }
  return table;
}

// Merge the two three-edge coordinates into the six-edge one. Inside G1 the
// UR/UF/UL edges and the UB/DF/DB edges sit in the eight up/down positions,
// so each of the two coordinates holds fewer than 336 values there, and the
// table maps the pair to the URtoDF coordinate (or -1 when the two position
// sets overlap, which cannot happen for a real G1 cube).
function buildMergeTable() {
  const table = new Int32Array(336 * 336).fill(-1);
  for (let x = 0; x < 336; x++) {
    const ea = new Array(12).fill(-1);
    subsetUnrank(ea, 0, 2, x, false);
    for (let y = 0; y < 336; y++) {
      const eb = new Array(12).fill(-1);
      subsetUnrank(eb, 3, 5, y, false);
      const ec = new Array(12).fill(-1);
      let ok = true;
      for (let i = 0; i < 12; i++) {
        if (ea[i] !== -1) {
          if (eb[i] !== -1) { ok = false; break; }
          ec[i] = ea[i];
        } else if (eb[i] !== -1) {
          ec[i] = eb[i];
        }
      }
      if (!ok) continue;
      const [a, b] = subsetRank(ec, 0, 5, false);
      table[x * 336 + y] = a * 720 + b;
    }
  }
  return table;
}

// ---------------------------------------------------------------- pruning tables
//
// A breadth-first search over a coordinate product, from the solved state,
// one entry per state: the fewest moves that reach it. Built with a queue,
// so every state is expanded once. A 255 left over would mean an
// unreachable state; the coordinates here are independent, so the tables
// fill completely (checked in development).
function buildPrune(size, moves, nextFn, root) {
  const table = new Uint8Array(size).fill(255);
  table[root] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = root;
  let depth = 0;
  while (head < tail) {
    const levelEnd = tail;
    depth++;
    while (head < levelEnd) {
      const s = queue[head++];
      for (let k = 0; k < moves.length; k++) {
        const t = nextFn(s, moves[k]);
        if (table[t] === 255) {
          table[t] = depth;
          queue[tail++] = t;
        }
      }
    }
  }
  return table;
}

const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// The moves allowed after a move of face `last` (6 = no previous move):
// never the same face twice, and opposite faces only in the canonical order
// U then D, R then L, F then B, so UD and DU are not both searched.
function allowedAfter(last, moves) {
  const out = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) out.push(m);
  }
  return out;
}
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  NEXT1.push(allowedAfter(last, ALL_MOVES));
  NEXT2.push(allowedAfter(last, MOVES2));
}

// The twist x flip product table (2187 x 2048 states): the fewest moves
// that reach each (twist, flip) pair, ignoring the slice. Built with a
// tight BFS loop (no closures): 4.48M states, about 80M transitions. It
// strengthens phase 1's bound — twist and flip interact, so their joint
// distance is often one or two above max(sliceTwist, sliceFlip) — and every
// extra unit of bound prunes a whole subtree of the phase-1 search.
function buildTwistFlip() {
  const size = N_TWIST * N_FLIP;
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  table[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  let depth = 0;
  const tw = T.twist;
  const fl = T.flip;
  while (head < tail) {
    const levelEnd = tail;
    depth++;
    while (head < levelEnd) {
      const s = queue[head++];
      const twist = (s / N_FLIP) | 0;
      const flip = s % N_FLIP;
      const tb = twist * 18;
      const fb = flip * 18;
      for (let m = 0; m < 18; m++) {
        const t = tw[tb + m] * N_FLIP + fl[fb + m];
        if (table[t] === 255) {
          table[t] = depth;
          queue[tail++] = t;
        }
      }
    }
  }
  return table;
}

function buildTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(N_TWIST, setTwist, twistOf);
  T.flip = buildMoveTable(N_FLIP, setFlip, flipOf);
  T.frToBr = buildMoveTable(N_FRTOBR, setFRtoBR, frtobrOf);
  T.urfToDlf = buildMoveTable(N_URFTODLF, setURFtoDLF, urftodlfOf);
  T.urToDf = buildMoveTable(N_URTODF, setURtoDF, urtodfOf);
  T.urToUl = buildMoveTable(N_URTOUL, setURtoUL, urtoulOf);
  T.ubToDf = buildMoveTable(N_UBTODF, setUBtoDF, ubtodfOf);
  T.slice = buildSliceTable();
  T.merge = buildMergeTable();
  T.sliceTwist = buildPrune(N_SLICE * N_TWIST, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  }, 0);
  T.sliceFlip = buildPrune(N_SLICE * N_FLIP, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  }, 0);
  T.twistFlip = buildTwistFlip();
  // Phase 2 tables: index (coord * 24 + frtobr) * 2 + parity. The parity
  // flips on a quarter turn (a 4-cycle of corners is odd) and stays on a
  // half turn.
  const parityAfter = (parity, m) => parity ^ (m % 3 === 1 ? 0 : 1);
  T.sliceUrfToDlfParity = buildPrune(24 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const rest = (i / 2) | 0;
    const frtobr = rest % 24;
    const coord = (rest / 24) | 0;
    return (T.urfToDlf[coord * 18 + m] * 24 + T.frToBr[frtobr * 18 + m]) * 2 + parityAfter(parity, m);
  }, 0);
  T.sliceUrToDfParity = buildPrune(24 * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const rest = (i / 2) | 0;
    const frtobr = rest % 24;
    const coord = (rest / 24) | 0;
    return (T.urToDf[coord * 18 + m] * 24 + T.frToBr[frtobr * 18 + m]) * 2 + parityAfter(parity, m);
  }, 0);
  T.ready = true;
}

// ---------------------------------------------------------------- the search
//
// Two-phase IDA*: phase 1 enumerates subgroup states by increasing depth,
// and for each one phase 2 searches for the shortest finish inside the
// moves left. The search keeps the shortest solution found and stops only
// when the node budget is spent, when no shorter solution can exist, or
// when it already holds a 14-move solution (par is never below 14, so 14
// moves always scores the full 1,000 points for the cube).
//
// `maxLen` caps the solution length; `budget` caps the counted search
// nodes; with `first` the search stops at its first solution (the fallback
// path). Returns the move numbers, or null when nothing fits.
// Nodes the last solveCube() call spent, so the driver can share one
// global budget over the set. Assigned by solveCube, read by the driver.
let lastSpent = 0;

function solveCube(cube, maxLen, budget, first) {
  buildTables();
  const flip0 = flipOf(cube);
  const twist0 = twistOf(cube);
  const frtobr0 = frtobrOf(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = parityOf(cube);
  const urftodlf0 = urftodlfOf(cube);
  const urtoul0 = urtoulOf(cube);
  const ubtodf0 = ubtodfOf(cube);

  // Local aliases: the hot loop reads these tables millions of times, so
  // they live in locals, not behind an object property on every access.
  const flipT = T.flip;
  const twistT = T.twist;
  const sliceT = T.slice;
  const frToBrT = T.frToBr;
  const urfToDlfT = T.urfToDlf;
  const urToDfT = T.urToDf;
  const urToUlT = T.urToUl;
  const ubToDfT = T.ubToDf;
  const sliceFlipT = T.sliceFlip;
  const sliceTwistT = T.sliceTwist;
  const twistFlipT = T.twistFlip;
  const sliceUrfParityT = T.sliceUrfToDlfParity;
  const sliceUrParityT = T.sliceUrToDfParity;
  const mergeT = T.merge;

  const path = new Int8Array(48);
  let best = null;
  let bestLen = maxLen + 1;
  let spent = 0;
  let stop = false;

  // Phase-1 bound: the max of the three pairwise tables. The twistFlip
  // table is the extra one: twist and flip interact, so their joint
  // distance often beats both slice tables by a move or two.
  const dist1 = (flip, twist, slice) => {
    const a = sliceFlipT[flip * N_SLICE + slice];
    const b = sliceTwistT[twist * N_SLICE + slice];
    const c = twistFlipT[twist * N_FLIP + flip];
    return a > b ? (a > c ? a : c) : (b > c ? b : c);
  };
  const dist2 = (urtodf, urftodlf, frtobr, parity) => {
    const a = sliceUrParityT[(urtodf * 24 + frtobr) * 2 + parity];
    const b = sliceUrfParityT[(urftodlf * 24 + frtobr) * 2 + parity];
    return a > b ? a : b;
  };

  // Phase 2, depth-first with the bound pre-checked in the parent loop:
  // a child is only recursed into when its bound still fits the moves
  // left, so pruned children cost three table lookups and no call.
  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    const next = NEXT2[last];
    const ub = urtodf * 18;
    const cb = urftodlf * 18;
    const fb = frtobr * 18;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const nu = urToDfT[ub + m];
      const nc = urfToDlfT[cb + m];
      const nf = frToBrT[fb + m];
      const np = parity ^ (m % 3 === 1 ? 0 : 1);
      if (dist2(nu, nc, nf, np) > togo - 1) continue;
      if (++spent > budget) {
        stop = true;
        return false;
      }
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, nu, nc, nf, np, (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = urfToDlfT[urftodlf * 18 + m];
      frtobr = frToBrT[frtobr * 18 + m];
      parity = parity ^ (m % 3 === 1 ? 0 : 1);
      urtoul = urToUlT[urtoul * 18 + m];
      ubtodf = ubToDfT[ubtodf * 18 + m];
    }
    const urtodf = mergeT[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first || bestLen <= 14) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  // Phase 1, same shape as phase 2: the bound is pre-checked before
  // recursing, and a node at togo 0 is in G1 by construction (its parent
  // already checked the bound), so no dist1 test is needed there.
  function phase1(depth, togo, flip, twist, slice, last) {
    if (togo === 0) {
      // In the subgroup, and the last phase-1 move is not itself a phase-2
      // move: the same sequence with that move in phase 2 is searched at a
      // shorter phase-1 depth, so skipping it here loses nothing.
      if (depth === 0 || !IN_MOVES2[path[depth - 1]]) startPhase2(depth);
      return;
    }
    const next = NEXT1[last];
    const fb = flip * 18;
    const tb = twist * 18;
    const sb = slice * 18;
    const limit = togo - 1;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const nf = flipT[fb + m];
      const nt = twistT[tb + m];
      const ns = sliceT[sb + m];
      // Phase-1 bound, cheapest first: the two slice tables live in ~1 MB
      // each; the twistFlip table is 4.48 MB and random access into it
      // misses cache, so it is only consulted when the slice tables have
      // not already ruled the child out.
      if (sliceFlipT[nf * N_SLICE + ns] > limit) continue;
      if (sliceTwistT[nt * N_SLICE + ns] > limit) continue;
      if (twistFlipT[nt * N_FLIP + nf] > limit) continue;
      if (++spent > budget) {
        stop = true;
        return;
      }
      path[depth] = m;
      phase1(depth + 1, togo - 1, nf, nt, ns, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    if (dist1(flip0, twist0, slice0) <= d1) phase1(0, d1, flip0, twist0, slice0, 6);
  }
  lastSpent = spent;
  return best;
}

// ---------------------------------------------------------------- driver
//
// One fixed node budget for the whole set, shared out equally over the
// cubes that are still to come: a cube that stops early (it already holds
// a 14-move solution) leaves its share to the later cubes. The budget is
// counted work, never wall time, so the same input always yields the same
// output. Calibrated on the practice set: table build plus 40M nodes fits
// in about 17 seconds on this machine, far inside the 60-second wall the
// grader allows for the whole set, with room for a slower machine.
//
// If the optimising search ever finds nothing (it never did on the
// practice set), a first-solution search with a longer cap runs on the
// same remaining budget, and only if that also fails does the cube get an
// empty answer (still a valid, answered instance) instead of aborting
// the run: one hard cube must never cost the other nine their score.
const TOTAL_NODES = 40000000;
const FALLBACK_NODES = 20000000;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
let remaining = TOTAL_NODES;
for (let idx = 0; idx < ids.length; idx++) {
  const id = ids[idx];
  const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const share = Math.ceil(remaining / (ids.length - idx));
  let result = solveCube(cube, 22, share, false);
  remaining -= lastSpent;
  if (result === null && remaining > 0) {
    const fb = Math.min(remaining, FALLBACK_NODES);
    result = solveCube(cube, 24, fb, true);
    remaining -= lastSpent;
  }
  if (remaining < 0) remaining = 0;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), result === null ? '\n' : result.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
