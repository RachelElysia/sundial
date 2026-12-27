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
  // How each class winds down: its last stretch on the floor, through Savasana.
  const endings = [];
  for (const { poses: s } of data.sequences) {
    if (s[s.length - 1] !== "savasana") continue;
    let from = s.length - 1;
    while (from > 0 && poses[s[from - 1]].level === "floor") from--;
    endings.push(s.slice(from));
  }
  return { poses, second, first, starts, phase, endings };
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

// The easier pose teachers offer in place of one above the level cap. The walk still follows
// the original pose's neighbours; the swap happens when the flow is laid out (see structure).
// Halftime makes the same swap: nobody should hover in High-to-Low Plank for 16 beats.
const EASIER = { "high-to-low-plank": "plank" };

// Poses that hold a flow together, so they may come back often. Anything else gets less likely
// for a while after it's been done (FADE per time it's in the last RECENT poses).
const GLUE = new Set(["downward-facing-dog", "upward-facing-dog", "high-to-low-plank", "forward-fold", "halfway-lift", "mountain-pose", "upward-salute", "cat", "cow", "plank"]);
const RECENT = 30;
const FADE = 0.35;

// ---------- how long poses are held ----------
// Rachel, Dec 26: most poses should be long. Of the poses in a flow, 10% are quick, 25% medium
// and 65% long. pace is the setting: 1 = "4–16 beats", 2 = "8–32 beats", 4 = "Halftime".
export const HOLDS = {
  1: { quick: 4, medium: 8, long: [12, 16], average: 11.5 },
  2: { quick: 8, medium: 12, long: [16, 24, 32], average: 17.5 },
  4: { quick: 16, medium: 16, long: [16, 24, 32], average: 21 },
};
const CAT_COW = new Set(["cat", "cow"]);
const QUICK_SHARE = 0.1;
const MEDIUM_SHARE = 0.25;
// Who gets the quick spots first: poses you pass through (lower = quicker). Everything else
// ranks by its usual length in poses.json.
const PASSING = { "high-to-low-plank": 0, "upward-facing-dog": 1, cat: 2, cow: 2, "upward-salute": 2.5, "halfway-lift": 2.5, "ball-pose": 2.5, "squat-and-curl": 2.5, plank: 3, "airplane-arms": 3, star: 3, "baby-back-bend": 3.5, "mountain-pose": 3.5, "forward-fold": 4.5 };
// Balances and hard holds never go past 16 beats, nor do the poses you pass through.
const HARD = new Set(["balance", "core", "inversion"]);
const longest = (p) =>
  p.id in PASSING || p.tags.some((t) => HARD.has(t)) || (p.tags.includes("strength") && p.position !== "standing") || ["chair", "prayer-twist", "horse", "wheel", "bow", "camel"].includes(p.id) ? 16 : 32;

// Gives every step its hold. Right and left sides, and the rounds of a pair, always match.
function holdSteps(steps, model, pace, targetBeats, rand) {
  const plan = HOLDS[pace] || HOLDS[1];
  const units = [];
  const rights = [];
  let lefts = 0;
  let rounds = null;
  for (const st of steps) {
    const pose = model.poses[st.id];
    if (st.side === "left") {
      rights[lefts++].steps.push(st);
      continue;
    }
    if (!st.side && rounds && (st.rounds > 1 || CAT_COW.has(st.id))) {
      rounds.steps.push(st);
      continue;
    }
    const unit = { steps: [st], cap: longest(pose), rank: (PASSING[pose.id] ?? 5 + pose.beats / 4) - (st.via ? 1 : 0) + rand() * 1.5 };
    if (pose.id === "savasana") unit.rank = 99;
    units.push(unit);
    if (st.side) rights.push(unit);
    rounds = !st.side && (st.rounds > 1 || CAT_COW.has(st.id)) ? unit : null;
  }
  const order = [...units].sort((a, b) => a.rank - b.rank);
  const n = steps.length;
  let given = 0;
  for (const u of order) {
    const mid = (given + u.steps.length / 2) / n;
    u.hold = mid < QUICK_SHARE || u.steps[0].id === "high-to-low-plank" ? plan.quick : mid < QUICK_SHARE + MEDIUM_SHARE ? plan.medium : null;
    given += u.steps.length;
  }
  const long = order.filter((u) => u.hold === null);
  for (const u of long) {
    u.options = plan.long.filter((x) => x <= u.cap);
    u.at = u.steps[0].id === "savasana" ? u.options.length - 1 : Math.floor(rand() * u.options.length);
    u.hold = u.options[u.at];
  }
  // Nudge the long holds up or down until the flow is as long as asked.
  const sum = () => units.reduce((a, u) => a + u.hold * u.steps.length, 0);
  const natural = sum();
  let total = natural;
  for (let k = 0; k < 400 && long.length; k++) {
    const off = targetBeats - total;
    const u = long[Math.floor(rand() * long.length)];
    const next = u.options[u.at + Math.sign(off)];
    if (!next || u.steps[0].id === "savasana") continue;
    const change = (next - u.hold) * u.steps.length;
    if (Math.abs(off - change) >= Math.abs(off)) continue;
    u.at += Math.sign(off);
    u.hold = next;
    total += change;
  }
  units.forEach((u) => u.steps.forEach((st) => (st.holdBeats = u.hold)));
  return { total, natural };
}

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
  const fits = (id) => DIFFICULTY_RANK[model.poses[id].difficulty] <= maxRank && !(pace === 4 && EASIER[id]);
  const allowed = (id) => id === END || fits(id) || (EASIER[id] && fits(EASIER[id]));
  const swap = (id) => (fits(id) ? id : EASIER[id]);
  // A pose above the level cap is stepped over, not a dead end: its weight goes to the poses
  // that follow it in the classes (up to two poses deep). Without this, Beginner walks hit an
  // intermediate pose like Chaturanga, run out of moves and end early, so Beginner flows of
  // 20+ minutes always failed (Dec 20 audit).
  const expand = (m, depth = 2) => {
    const out = new Map();
    for (const [next, count] of m) {
      if (allowed(next)) out.set(next, (out.get(next) || 0) + count);
      else if (depth > 0 && model.first.has(next)) {
        const after = expand(model.first.get(next), depth - 1);
        const sum = [...after.values()].reduce((x, y) => x + y, 0);
        for (const [id, c] of after) if (id !== END) out.set(id, (out.get(id) || 0) + (count * c) / sum);
      }
    }
    return out;
  };

  let best = null;
  // Laying a walk out adds connecting poses, so walks aim shorter or longer until the
  // finished flow comes out at the length asked for.
  let aim = targetBeats;
  for (let t = 0; t < tries; t++) {
    const startEntries = [...model.starts].filter(([k]) => k.split("|").every(allowed));
    const start = weightedPick(startEntries, rand);
    if (!start) break;
    const flow = start.split("|");
    const estimate = (id) => HOLDS[pace].average * (model.poses[id].sided ? 2 : 1);
    let total = flow.reduce((a, id) => a + estimate(id), 0);
    let ok = false;
    // Dead ends (only "end of class" left before the flow is long enough) back up a pose and
    // try another way; the long, fast flows used to fail here.
    const dead = new Set();
    let backs = 0;
    // Long walks can stay among the standing poses for good, so when time is nearly up the
    // flow takes the closing stretch of a real class.
    const ending = (model.endings[Math.floor(rand() * model.endings.length)] || []).filter((id) => allowed(id));
    const endingBeats = ending.reduce((a, id) => a + estimate(id), 0);

    while (flow.length < 4000) {
      const a = flow[flow.length - 2];
      const b = flow[flow.length - 1];
      const progress = total / aim;
      if (ending.length && progress >= 0.8 && total + endingBeats >= aim && model.poses[b].level !== "floor") {
        flow.push(...ending);
        ok = true;
        break;
      }
      if (progress >= 1 && model.poses[b].level === "floor") {
        if (b !== "savasana") flow.push("savasana");
        ok = true;
        break;
      }
      const recent = flow.slice(-RECENT);
      const pick = (map, key) => {
        const m = map.get(key);
        if (!m) return null;
        const entries = [];
        for (const [next, count] of expand(m)) {
          if (next === END) {
            // Only short flows may stop standing (one class is just sun salutations).
            if (targetBeats >= 1000 && b !== "savasana") continue;
            if (progress >= 0.9) entries.push([END, count * (progress >= 1 ? 20 : 3)]);
            continue;
          }
          if (jumps(model.poses[b], model.poses[next])) continue;
          // Lying down is for the end: there's no way back up from it in the classes, so going
          // there early meant looping the same stretches until time ran out.
          if (progress < 0.7 && model.poses[next].position === "supine") continue;
          // Each seated or lying-down stretch comes round once, not over and over. (The classes
          // list right and left separately, so the same pose twice in a row is fine.)
          if (next !== b && ["seated", "supine"].includes(model.poses[next].position) && recent.includes(next)) continue;
          if (dead.has(`${a}|${b}>${next}`)) continue;
          if (next === b && next === a) continue;
          const typical = model.phase.get(next) ?? 0.5;
          const fit = Math.exp(-6 * (typical - Math.min(progress, 1)) ** 2);
          const seen = GLUE.has(next) ? 0 : recent.filter((id) => id === next).length;
          entries.push([next, count * fit * FADE ** seen]);
        }
        return weightedPick(entries, rand);
      };
      const next = pick(model.second, `${a}|${b}`) ?? pick(model.first, b);
      if (!next && progress >= 0.9 && model.poses[b].level === "floor") {
        if (b !== "savasana") flow.push("savasana");
        ok = true;
        break;
      }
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
      if (total > aim * 1.25) break;
    }

    if (!ok) continue;
    const steps = structure(flow.map(swap), model, rand);
    const { total: real, natural } = holdSteps(steps, model, pace, targetBeats, rand);
    // Prefer flows that were close before the nudging, so the long holds keep their variety.
    const miss = Math.abs(real - targetBeats) / targetBeats + Math.max(0, Math.abs(natural - targetBeats) / targetBeats - 0.05);
    if (!best || miss < best.miss) best = { steps, total: real, miss };
    if (miss < 0.03) break;
    aim = Math.min(targetBeats * 1.5, Math.max(targetBeats * 0.3, aim * (targetBeats / natural) ** 0.7));
  }
  if (!best) return null;
  return {
    poses: best.steps.map((st) => ({ ...model.poses[st.id], ...st })),
    totalBeats: best.total,
  };
}

// ---------- how poses connect ----------
// Where the body is in each pose. A move between two stances that a teacher wouldn't cue in one
// step gets the connecting poses in between (see viaPose).
//   feet    standing tall, feet together at the front of the mat (balances too)
//   chair   Chair; chairtwist is its twist
//   hinge   balancing on one leg, tipped forward: joins both standing balances and lunges
//   fold    folded over the feet      squat   low over the feet, or balancing on the hands
//   wide    legs wide, facing the side of the mat
//   lunge   one foot forward: warriors, triangles, lunges      lowlunge  the same, near the floor
//   plank   hands and feet            dog     Down Dog
//   kneel, prone, seated, supine, pigeon, inversion
const STANCES = {
  chair: ["chair"],
  chairtwist: ["prayer-twist"],
  hinge: ["warrior-3", "airplane", "full-airplane", "standing-splits", "toppling-tree", "drinking-bird", "half-moon", "shiva-squat"],
  fold: ["forward-fold", "halfway-lift", "ragdoll", "gorilla", "big-toe-pose", "forward-bend-with-shoulder-opener"],
  squat: ["squat", "ball-pose", "squat-and-curl", "crow"],
  wide: ["star", "horse", "wide-leg-forward-fold"],
  lunge: ["crescent-lunge", "crescent-moon", "revolved-crescent", "open-twist", "double-lunge", "warrior-1", "warrior-2", "reverse-warrior", "humble-warrior", "extended-side-angle", "revolved-side-angle", "triangle", "revolved-triangle", "pyramid"],
  lowlunge: ["low-lunge", "runners-lunge", "half-splits", "fallen-triangle"],
  dog: ["downward-facing-dog", "dolphin"],
  pigeon: ["half-pigeon", "king-pigeon", "pigeon", "splits"],
};
const STANCE = Object.fromEntries(Object.entries(STANCES).flatMap(([k, ids]) => ids.map((id) => [id, k])));
const BY_POSITION = { standing: "feet", squatting: "squat", lunge: "lunge", hands_and_feet: "plank", hands_and_knees: "kneel", kneeling: "kneel", arm_balance: "squat" };
const stanceOf = (p) => STANCE[p.id] || BY_POSITION[p.position] || p.position;
const LUNGES = new Set(["lunge", "lowlunge"]);
const FLOOR = new Set(["seated", "supine"]);

// The next connecting pose on the way from a to b, or null when they connect as they are.
function viaPose(a, b) {
  const from = stanceOf(a);
  const to = stanceOf(b);
  const lunging = LUNGES.has(to);
  const DOG = "downward-facing-dog";
  const FOLD = "forward-fold";
  const TALL = "mountain-pose";

  if (a.id === "high-to-low-plank") return ["upward-facing-dog", "cobra", DOG].includes(b.id) ? null : "upward-facing-dog";
  if (a.id === "upward-facing-dog") return [DOG, "childs-pose"].includes(b.id) ? null : DOG;
  // Up Dog needs a lowering first, whatever comes before it.
  if (b.id === "upward-facing-dog") return a.id === "plank" || from === "prone" ? null : "plank";
  if (to === "chairtwist") return from === "chair" || from === "chairtwist" ? null : "chair";
  if (from === "chairtwist" && !["chair", "feet", "fold"].includes(to)) return FOLD;

  if (b.id === "side-plank" && a.id !== "plank" && ["dog", "plank", "lunge", "lowlunge"].includes(from)) return "plank";

  switch (from) {
    case "feet":
      if (["feet", "chair", "fold", "lunge", "wide", "hinge"].includes(to)) return null;
      return FOLD;
    case "chair":
      if (b.id === TALL || b.id === "upward-salute" || b.id === "airplane-arms" || to === "fold") return null;
      return ["feet", "wide", "hinge"].includes(to) ? TALL : FOLD;
    case "hinge":
      if (["hinge", "fold", "lunge", "lowlunge"].includes(to) || b.id === TALL) return null;
      return ["feet", "chair", "wide"].includes(to) ? TALL : FOLD;
    case "fold":
      // Stepping back into a crescent is one move; opening into a warrior starts from standing.
      if (to === "lunge" && !b.id.startsWith("crescent")) return TALL;
      if (["fold", "chair", "squat", "lunge", "lowlunge", "dog"].includes(to)) return null;
      if (["plank", "high-to-low-plank", "standing-splits", TALL, "upward-salute", "standing-at-attention"].includes(b.id)) return null;
      return ["feet", "wide", "hinge"].includes(to) ? TALL : DOG;
    case "squat":
      if (["squat", "fold", "dog"].includes(to) || ["plank", "high-to-low-plank"].includes(b.id)) return null;
      return FOLD;
    case "wide":
      if (["wide", "lunge"].includes(to) || b.id === TALL) return null;
      if (to === "lowlunge" || to === "dog") return a.id === "wide-leg-forward-fold" ? null : "wide-leg-forward-fold";
      return TALL;
    case "lunge":
    case "lowlunge":
      if (from === "lunge" && to === "pigeon") return DOG;
      if (lunging || ["fold", "wide", "hinge", "dog", "pigeon"].includes(to)) return to === "wide" && from === "lowlunge" ? "warrior-2" : null;
      if (["plank", "high-to-low-plank"].includes(b.id) || (b.id === TALL && from === "lunge")) return null;
      if (["feet", "chair", "squat"].includes(to)) return FOLD;
      return to === "plank" || to === "prone" ? "plank" : DOG;
    case "dog":
      if (["dog", "fold", "plank", "kneel", "pigeon", "inversion"].includes(to) || lunging || b.id === "staff") return null;
      if (["feet", "chair", "squat", "wide", "hinge"].includes(to)) return FOLD;
      return to === "prone" ? "plank" : "staff";
    case "plank":
      return ["plank", "dog", "prone"].includes(to) || b.id === "childs-pose" ? null : DOG;
    case "pigeon":
      return ["pigeon", "dog", "seated"].includes(to) ? null : to === "supine" ? "staff" : DOG;
    case "kneel":
      if (["kneel", "dog", "seated"].includes(to)) return a.id === "camel" && b.id !== "childs-pose" ? "childs-pose" : null;
      if (to === "supine") return "staff";
      if (to === "prone" || to === "inversion") return null;
      return DOG;
    case "prone":
      if (["prone", "dog", "supine"].includes(to) || b.id === "childs-pose" || b.id === "table-top") return null;
      return to === "kneel" || to === "seated" ? "childs-pose" : DOG;
    case "seated":
    case "supine":
      if (FLOOR.has(to) || (from === "seated" && to === "pigeon")) return null;
      return b.id === "table-top" ? null : "table-top";
    case "inversion":
      return b.id === "childs-pose" ? null : "childs-pose";
  }
  return null;
}

// How you get from the right side to the left, by the pose the side starts with.
function sideSwitch(first) {
  if (first.id === "standing-splits") return "forward-fold";
  if (first.id === "side-plank") return "plank";
  const at = stanceOf(first);
  if (at === "chairtwist") return "chair";
  if (at === "feet" || at === "hinge") return "mountain-pose";
  if (LUNGES.has(at) || at === "pigeon" || at === "plank") return "downward-facing-dog";
  return null;
}

// Poses you settle into from another one rather than step straight into. A side that would
// start with one of these starts with its setup pose instead, on both sides.
const SETUP = {
  "extended-side-angle": "warrior-2",
  "reverse-warrior": "warrior-2",
  "triangle": "warrior-2",
  "half-moon": "warrior-2",
  "pyramid": "warrior-1",
  "revolved-triangle": "warrior-1",
  "humble-warrior": "warrior-1",
  "warrior-3": "warrior-1",
  "revolved-side-angle": "crescent-lunge",
  "revolved-crescent": "crescent-lunge",
  "open-twist": "crescent-lunge",
  "double-lunge": "crescent-lunge",
  "half-splits": "low-lunge",
  "fallen-triangle": "low-lunge",
};

// Can b follow a on the same side without coming back to centre?
function sameSide(a, b) {
  const from = stanceOf(a);
  const to = stanceOf(b);
  if (from === "chairtwist" || to === "chairtwist") return false;
  if (from === to) return true;
  if (LUNGES.has(from)) return LUNGES.has(to) || to === "hinge" || (from === "lowlunge" && to === "pigeon");
  if (from === "hinge") return LUNGES.has(to) || to === "feet";
  return from === "feet" && to === "hinge";
}

// Back-and-forth pairs that play twice.
const PAIRS = new Set(["cat|cow", "cow|cat", "star|horse"]);

// Turn a raw walk into class structure:
//  - runs of one-sided poses that flow into each other become a block done on the right, then
//    the same block on the left;
//  - back-and-forth pairs (Cat <-> Cow) play twice;
//  - connecting poses go wherever two poses don't meet on their own.
// Each step: { id, side: "right"|"left"|null, round, rounds }.
const MAX_SIDE_BLOCK = 6;
export function structure(walk, model, rand = Math.random) {
  const ids = walk.filter((id, i) => id !== walk[i - 1]);
  const out = [];
  let lastPairAt = -99;
  for (let i = 0; i < ids.length; ) {
    const p = model.poses[ids[i]];
    if (p.sided) {
      const block = [ids[i++]];
      if (SETUP[block[0]]) block.unshift(SETUP[block[0]]);
      while (i < ids.length && block.length < MAX_SIDE_BLOCK) {
        const next = model.poses[ids[i]];
        if (!next.sided || !sameSide(model.poses[block[block.length - 1]], next)) break;
        block.push(ids[i++]);
      }
      block.forEach((id) => out.push({ id, side: "right", round: 1, rounds: 2 }));
      block.forEach((id) => out.push({ id, side: "left", round: 2, rounds: 2 }));
      continue;
    }
    const b = ids[i + 1];
    if (b && PAIRS.has(`${ids[i]}|${b}`) && out.length - lastPairAt > 6 && rand() < 0.75) {
      for (let r = 1; r <= 2; r++) {
        out.push({ id: ids[i], side: null, round: r, rounds: 2 });
        out.push({ id: b, side: null, round: r, rounds: 2 });
      }
      lastPairAt = out.length;
      i += 2;
      while (ids[i] === ids[i - 2] && ids[i + 1] === ids[i - 1] && ids[i] !== undefined) i += 2;
      continue;
    }
    out.push({ id: ids[i], side: null, round: 1, rounds: 1 });
    i++;
  }
  return connect(out, model);
}

function connect(steps, model) {
  const out = [];
  const lastPose = () => model.poses[out[out.length - 1].id];
  const reach = (st, depth = 0) => {
    const next = model.poses[st.id];
    for (let n = 0; out.length && depth < 6 && n < 6; n++) {
      const prev = lastPose();
      // Halfway Lift folds again before stepping back.
      const lift = prev.id === "halfway-lift" && ["high-to-low-plank", "plank"].includes(next.id);
      const via = lift ? "forward-fold" : viaPose(prev, next);
      if (!via || via === prev.id) break;
      reach({ id: via, side: null, round: 1, rounds: 1, via: true }, depth + 1);
    }
    // A connecting pose can turn out to be the pose that was coming anyway.
    if (out.length && !st.side && out[out.length - 1].id === st.id) return;
    out.push(st);
  };
  for (const st of steps) {
    const last = out[out.length - 1];
    // Changing sides: from right to left within a pair of blocks, or from one pair to the next.
    if (last?.side && st.side && last.side !== st.side) {
      const next = model.poses[st.id];
      const via = st.side === "left" || !viaPose(lastPose(), next) ? sideSwitch(next) : null;
      if (via) reach({ id: via, side: null, round: 1, rounds: 1, via: true });
    }
    reach(st);
  }
  return out;
}
