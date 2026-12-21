// Sundial v2 flow generator: a weighted second-order Markov chain over poses,
// learned from real classes, steered by pose data (difficulty, up/mid/floor level)
// and by where each pose usually sits in a class (warm-up early, cool-down late).

const END = "__end__";
const DIFFICULTY_RANK = { beginner: 0, intermediate: 1, advanced: 2 };

export function train(data) {
  const poses = Object.fromEntries(data.poses.map((p) => [p.id, p]));
  const second = new Map();
  const first = new Map();
  const starts = new Map();
  const phaseSum = new Map();
  const phaseCount = new Map();

  const bump = (map, key, next) => {
    if (!map.has(key)) map.set(key, new Map());
    const m = map.get(key);
    m.set(next, (m.get(next) || 0) + 1);
  };

  for (const seq of data.sequences) {
    const s = seq.poses;
    if (s.length < 3) continue;
    const k = `${s[0]}|${s[1]}`;
    starts.set(k, (starts.get(k) || 0) + 1);
    s.forEach((id, i) => {
      phaseSum.set(id, (phaseSum.get(id) || 0) + i / (s.length - 1));
      phaseCount.set(id, (phaseCount.get(id) || 0) + 1);
      const next = i + 1 < s.length ? s[i + 1] : END;
      bump(first, id, next);
      if (i > 0) bump(second, `${s[i - 1]}|${id}`, next);
    });
  }
  const phase = new Map([...phaseSum].map(([id, sum]) => [id, sum / phaseCount.get(id)]));
  return { poses, second, first, starts, phase };
}

function weightedPick(entries, rand) {
  const total = entries.reduce((a, [, w]) => a + w, 0);
  if (total <= 0) return null;
  let r = rand() * total;
  for (const [k, w] of entries) {
    r -= w;
    if (r <= 0) return k;
  }
  return entries[entries.length - 1][0];
}

// The easier pose teachers offer in place of one above the level cap.
const EASIER = {};

const jumps = (a, b) => (a.level === "up" && b.level === "floor") || (a.level === "floor" && b.level === "up");

export function generate(model, opts = {}) {
  const {
    targetBeats = 400,
    maxDifficulty = "intermediate",
    pace = 1,
    rand = Math.random,
    tries = 400,
  } = opts;
  const maxRank = DIFFICULTY_RANK[maxDifficulty] ?? 1;
  const allowed = (id) => id === END || DIFFICULTY_RANK[model.poses[id].difficulty] <= maxRank;
  const beatsOf = (id) => model.poses[id].beats * pace;
  // A pose above the level cap is stepped over, not a dead end: its weight goes to the poses
  // that follow it in the classes (up to two poses deep). Without this, Beginner walks hit an
  // intermediate pose like Chaturanga, run out of moves and end early, so Beginner flows of
  // 20+ minutes always failed (Dec 20 audit).
  const expand = (m, depth = 2) => {
    const out = new Map();
    for (const [next, count] of m) {
      if (allowed(next)) out.set(next, (out.get(next) || 0) + count);
      else if (EASIER[next] && allowed(EASIER[next])) out.set(EASIER[next], (out.get(EASIER[next]) || 0) + count);
      else if (depth > 0 && model.first.has(next)) {
        const after = expand(model.first.get(next), depth - 1);
        const sum = [...after.values()].reduce((x, y) => x + y, 0);
        for (const [id, c] of after) if (id !== END) out.set(id, (out.get(id) || 0) + (count * c) / sum);
      }
    }
    return out;
  };

  let best = null;
  for (let t = 0; t < tries; t++) {
    const startEntries = [...model.starts].filter(([k]) => k.split("|").every(allowed));
    const start = weightedPick(startEntries, rand);
    if (!start) break;
    const flow = start.split("|");
    const estimate = (id) => beatsOf(id) * (model.poses[id].sided ? 2 : 1);
    let total = flow.reduce((a, id) => a + estimate(id), 0);
    let ok = false;
    // Dead ends (only "end of class" left before the flow is long enough) back up a pose and
    // try another way; the long, fast flows used to fail here.
    const dead = new Set();
    let backs = 0;

    while (flow.length < 4000) {
      const a = flow[flow.length - 2];
      const b = flow[flow.length - 1];
      const progress = total / targetBeats;
      const pick = (map, key) => {
        const m = map.get(key);
        if (!m) return null;
        const entries = [];
        for (const [next, count] of expand(m)) {
          if (next === END) {
            if (progress >= 0.9) entries.push([END, count * (progress >= 1 ? 20 : 3)]);
            continue;
          }
          if (jumps(model.poses[b], model.poses[next])) continue;
          if (dead.has(`${a}|${b}>${next}`)) continue;
          if (next === b && next === a) continue;
          const typical = model.phase.get(next) ?? 0.5;
          const fit = Math.exp(-6 * (typical - Math.min(progress, 1)) ** 2);
          entries.push([next, count * fit]);
        }
        return weightedPick(entries, rand);
      };
      const next = pick(model.second, `${a}|${b}`) ?? pick(model.first, b);
      if (!next) {
        if (backs++ >= 200 || flow.length <= 3) break;
        const gone = flow.pop();
        total -= estimate(gone);
        dead.add(`${flow[flow.length - 2]}|${flow[flow.length - 1]}>${gone}`);
        continue;
      }
      if (next === END) {
        ok = true;
        break;
      }
      flow.push(next);
      total += estimate(next);
      if (total > targetBeats * 1.25) break;
    }

    if (!ok) continue;
    const steps = structure(flow, model, rand);
    const holdOf = (st) => beatsOf(st.id) * (st.breaths || 1);
    const real = steps.reduce((a, st) => a + holdOf(st), 0);
    const miss = Math.abs(real - targetBeats) / targetBeats;
    if (!best || miss < best.miss) best = { steps, total: real, miss };
    if (miss < 0.08) break;
  }
  if (!best) return null;
  return {
    poses: best.steps.map((st) => ({ ...model.poses[st.id], ...st, holdBeats: beatsOf(st.id) * (st.breaths || 1) })),
    totalBeats: best.total,
  };
}

// Turn a raw walk into class structure:
//  - runs of one-sided poses become a block done on the right, then repeated on the left;
//  - back-and-forth pairs the classes use both ways (Cat <-> Cow) play twice.
// Each step: { id, side: "right"|"left"|null, round, rounds }.
const MAX_SIDE_BLOCK = 4;
export function structure(walk, model, rand = Math.random) {
  const ids = walk.filter((id, i) => id !== walk[i - 1]);
  const linked = (a, b) => model.first.get(a)?.has(b) && model.first.get(b)?.has(a);
  const out = [];
  let lastPairAt = -99;
  for (let i = 0; i < ids.length; ) {
    const p = model.poses[ids[i]];
    if (p.sided) {
      const block = [];
      while (i < ids.length && model.poses[ids[i]].sided && block.length < MAX_SIDE_BLOCK) block.push(ids[i++]);
      block.forEach((id) => out.push({ id, side: "right", round: 1, rounds: 2 }));
      const via = sideSwitch(model, block[block.length - 1], block[0]);
      if (via) out.push({ id: via, side: null, round: 1, rounds: 1 });
      block.forEach((id) => out.push({ id, side: "left", round: 2, rounds: 2 }));
      continue;
    }
    const b = ids[i + 1];
    if (b && !model.poses[b].sided && linked(ids[i], b) && out.length - lastPairAt > 6 && rand() < 0.75) {
      for (let r = 1; r <= 2; r++) {
        out.push({ id: ids[i], side: null, round: r, rounds: 2 });
        out.push({ id: b, side: null, round: r, rounds: 2 });
      }
      lastPairAt = out.length;
      i += 2;
      while (ids[i] === ids[i - 2] && ids[i] !== undefined) i++;
      continue;
    }
    out.push({ id: ids[i], side: null, round: 1, rounds: 1 });
    i++;
  }
  return withBridges(out, model);
}

// Transitions teachers always break up with a connecting pose (from -> to: via).
const BRIDGES = {
  "halfway-lift": { "high-to-low-plank": "forward-fold", plank: "forward-fold" },
};

function withBridges(steps, model) {
  const out = [];
  steps.forEach((st, i) => {
    const prev = out[out.length - 1];
    const via = prev && BRIDGES[prev.id]?.[st.id];
    if (via && model.poses[via]) out.push({ id: via, side: null, round: 1, rounds: 1, breaths: 2 });
    out.push(st);
  });
  return out;
}

// How you get from the right side to the left: if the block starts from standing tall
// (balances, Chair Twist, Standing Side Bend), come back to Mountain; if it starts in a
// lunge stance (warriors, triangles, lunges) or ends in a pigeon or plank, go through Down Dog.
// Seated and lying-down blocks just switch sides.
const VIA_DOG = new Set(["half-pigeon", "king-pigeon", "splits"]);
const TALL_STARTS = new Set(["side-body-stretch", "prayer-twist"]);
function sideSwitch(model, lastId, firstId) {
  const last = model.poses[lastId];
  const first = model.poses[firstId];
  const fromFeet = ["standing", "lunge", "squatting", "hands_and_feet"].includes(last.position) || VIA_DOG.has(lastId);
  if (!fromFeet) return null;
  const tall = first.level === "up" && (first.tags.includes("balance") || TALL_STARTS.has(firstId));
  const via = tall ? "mountain-pose" : "downward-facing-dog";
  if (via === lastId || via === firstId || !model.poses[via]) return null;
  return via;
}
