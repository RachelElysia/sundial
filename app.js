import { train, generate } from "./generator.js";

const $ = (id) => document.getElementById(id);
const screens = ["setup", "preview", "player"];
const show = (name) => screens.forEach((s) => ($(s).hidden = s !== name));

const saved = JSON.parse(localStorage.getItem("sundial-settings") || "{}");
const settings = { minutes: 4, level: "intermediate", pace: 1, bpm: 100, ...saved };
const save = () => localStorage.setItem("sundial-settings", JSON.stringify(settings));

let model = null;
let flow = null;

// ---------- setup ----------
document.querySelectorAll(".chips").forEach((group) => {
  const field = group.dataset.field;
  const sync = () =>
    group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.value == settings[field])));
  group.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    settings[field] = field === "level" ? b.dataset.value : Number(b.dataset.value);
    save();
    sync();
  });
  sync();
});

const setBpm = (v) => {
  settings.bpm = Math.max(50, Math.min(180, Math.round(v)));
  $("bpm").textContent = settings.bpm;
  save();
};
setBpm(settings.bpm);
$("bpm-down").onclick = () => setBpm(settings.bpm - 1);
$("bpm-up").onclick = () => setBpm(settings.bpm + 1);

let taps = [];
$("tap").onclick = () => {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now);
  taps = taps.slice(-8);
  $("tap").classList.add("flash");
  setTimeout(() => $("tap").classList.remove("flash"), 90);
  if (taps.length >= 3) {
    const gaps = taps.slice(1).map((t, i) => t - taps[i]);
    setBpm(60000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length));
    $("tap").textContent = `Tap along to the beat (${taps.length} taps)`;
  } else {
    $("tap").textContent = "Keep tapping…";
  }
};

// ---------- flow ----------
const sideLabel = (poses, i) => {
  const p = poses[i];
  if (p.side) return p.side === "right" ? "Right side" : "Left side";
  if (p.rounds > 1) return p.round === 1 ? "Round 1 of 2" : "Round 2 of 2";
  return "";
};
const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

function makeFlow() {
  const targetBeats = settings.minutes * settings.bpm;
  flow = generate(model, { targetBeats, maxDifficulty: settings.level, pace: settings.pace });
  if (!flow) {
    alert("Couldn't build a flow with those settings. Try another length or level.");
    return;
  }
  let beat = 0;
  flow.starts = flow.poses.map((p) => ((beat += p.holdBeats), beat - p.holdBeats));
  const secs = (flow.totalBeats * 60) / settings.bpm;
  $("summary").textContent = `${flow.poses.length} poses · ${fmt(secs)} at ${settings.bpm} BPM`;
  $("list").replaceChildren(
    ...flow.poses.map((p, i) => {
      const li = document.createElement("li");
      const side = sideLabel(flow.poses, i);
      li.innerHTML = `<img src="${p.icon || "./img/sun.svg"}" alt="" loading="lazy" class="${p.icon ? "" : "fallback"}">
        <div class="meta"><div class="name"></div><div class="detail"></div></div>
        <span class="count">${p.holdBeats}</span>`;
      li.querySelector(".name").textContent = p.name + (side ? ` · ${side.toLowerCase()}` : "");
      li.querySelector(".detail").textContent = [p.difficulty, p.position.replaceAll("_", " ")].join(" · ");
      return li;
    }),
  );
  show("preview");
  window.scrollTo(0, 0);
}

$("generate").onclick = makeFlow;
$("reroll").onclick = makeFlow;
$("back").onclick = () => show("setup");

// ---------- player ----------
// Timing runs on the wall clock (performance.now), not the audio clock: iPhones freeze
// AudioContext time when Safari's audio is suspended or interrupted (e.g. by Spotify).
// The click track is optional and only follows the wall clock.
let ctx = null;
let startWall = 0;
let pausedAt = null;
let nextClick = 0;
let timer = null;
let raf = null;
let wakeLock = null;
let shownPose = -1;
let soundOn = true;
const beatMs = () => 60000 / settings.bpm;
const beatFloat = () => ((pausedAt ?? performance.now()) - startWall) / beatMs();
const currentBeat = () => Math.max(0, Math.floor(beatFloat()));

function audio() {
  if (!ctx) {
    try {
      if (navigator.audioSession) navigator.audioSession.type = "ambient";
      ctx = new (window.AudioContext || window.webkitAudioContext)();
    } catch {
      ctx = null;
    }
  }
  if (ctx && ctx.state !== "running") ctx.resume().catch(() => {});
  return ctx;
}

function click(when, accent) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = accent ? 1320 : 880;
  gain.gain.setValueAtTime(accent ? 0.5 : 0.25, when);
  gain.gain.exponentialRampToValueAtTime(0.001, when + 0.06);
  osc.connect(gain).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.07);
}

function schedule() {
  if (pausedAt !== null) return;
  const now = performance.now();
  const canPlay = soundOn && ctx && ctx.state === "running";
  while (nextClick < flow.totalBeats) {
    const at = startWall + nextClick * beatMs();
    if (at > now + 120) break;
    if (canPlay && at >= now - 30) click(ctx.currentTime + Math.max(0, (at - now) / 1000), flow.starts.includes(nextClick));
    nextClick++;
  }
}

const poseAt = (beat) => {
  let i = 0;
  while (i + 1 < flow.starts.length && flow.starts[i + 1] <= beat) i++;
  return i;
};

function fillStep(id, j) {
  const el = $(id);
  const p = flow.poses[j];
  el.disabled = !p;
  el.dataset.index = j;
  if (!p) return;
  const img = el.querySelector("img");
  img.src = p.icon || "./img/sun.svg";
  img.className = p.icon ? "" : "fallback";
  el.querySelector("strong").textContent = p.name;
  const side = sideLabel(flow.poses, j);
  el.querySelector("small").textContent = side ? side.toLowerCase() : "";
}

["step-prev", "step-next", "step-then"].forEach((id) => ($(id).onclick = () => jumpTo(Number($(id).dataset.index))));

function draw() {
  const beat = Math.floor(beatFloat());
  if (beat >= flow.totalBeats) return finish();
  const b = Math.max(0, beat);
  const i = poseAt(b);
  const p = flow.poses[i];
  if (i !== shownPose) {
    shownPose = i;
    $("now-name").textContent = p.name;
    $("now-sanskrit").textContent = p.sanskrit || "";
    $("now-side").textContent = sideLabel(flow.poses, i);
    $("now-icon").src = p.icon || "./img/sun.svg";
    $("now-icon").className = p.icon ? "" : "fallback";
    const nxt = flow.poses[i + 1];
    $("fade-icon").src = nxt ? nxt.icon || "./img/sun.svg" : "";
    $("fade-icon").className = nxt && !nxt.icon ? "fallback" : "";
    fillStep("step-prev", i - 1);
    fillStep("step-next", i + 1);
    fillStep("step-then", i + 2);
    $("beats").replaceChildren(...Array.from({ length: p.holdBeats }, () => document.createElement("i")));
    $("beats").style.gridTemplateColumns = `repeat(${Math.min(p.holdBeats, 8)}, 14px)`;
  }
  const within = b - flow.starts[i];
  const left = p.holdBeats - within;
  const counting = Boolean(flow.poses[i + 1]) && left <= 3;
  const fadeBeats = Math.min(3, p.holdBeats - 1);
  const fade = flow.poses[i + 1] ? Math.min(1, Math.max(0, (beatFloat() - (flow.starts[i] + p.holdBeats - fadeBeats)) / fadeBeats)) : 0;
  $("fade-icon").style.opacity = fade;
  $("now-icon").style.opacity = 1 - fade;
  if (flow.poses[i + 1]) $("step-next").querySelector("small").textContent = counting ? `in ${left}` : `in ${left} beats`;
  $("step-next").classList.toggle("soon", counting);
  const cd = $("countdown");
  if (!counting) cd.hidden = true;
  else if (cd.hidden || cd.textContent !== String(left)) {
    cd.textContent = left;
    cd.hidden = false;
    cd.classList.remove("pop");
    void cd.offsetWidth;
    cd.classList.add("pop");
  }
  [...$("beats").children].forEach((dot, k) => (dot.className = k < within ? "done" : k === within ? "now" : ""));
  $("progress-bar").style.width = `${(100 * b) / flow.totalBeats}%`;
  $("clock").textContent = `${fmt((b * 60) / settings.bpm)} / ${fmt((flow.totalBeats * 60) / settings.bpm)}`;
}

function loop() {
  draw();
  if (!$("player").hidden && pausedAt === null) raf = requestAnimationFrame(loop);
}

function tick() {
  schedule();
  if (document.hidden || pausedAt !== null) return;
  draw();
}

function jumpTo(i) {
  i = Math.max(0, Math.min(flow.poses.length - 1, i));
  const now = pausedAt ?? performance.now();
  startWall = now - flow.starts[i] * beatMs();
  nextClick = flow.starts[i];
  shownPose = -1;
  draw();
}

async function start() {
  audio();
  show("player");
  pausedAt = null;
  shownPose = -1;
  startWall = performance.now() + 400;
  nextClick = 0;
  clearInterval(timer);
  timer = setInterval(tick, 50);
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(loop);
  $("pause").textContent = "❚❚";
  try {
    wakeLock = await navigator.wakeLock?.request("screen");
  } catch {}
}

function stop() {
  clearInterval(timer);
  cancelAnimationFrame(raf);
  wakeLock?.release?.();
  wakeLock = null;
}

function finish() {
  stop();
  $("now-name").textContent = "Namaste 🙏";
  $("now-sanskrit").textContent = "Flow complete";
  $("now-side").textContent = "";
  $("beats").replaceChildren();
  $("progress-bar").style.width = "100%";
}

$("start").onclick = start;
$("stop").onclick = () => {
  stop();
  show("preview");
};
$("pause").onclick = () => {
  if (pausedAt === null) {
    pausedAt = performance.now();
    $("pause").textContent = "▶";
  } else {
    startWall += performance.now() - pausedAt;
    pausedAt = null;
    audio();
    $("pause").textContent = "❚❚";
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(loop);
  }
};
$("prev").onclick = () => {
  const i = poseAt(currentBeat());
  jumpTo(currentBeat() - flow.starts[i] > 2 ? i : i - 1);
};
$("next").onclick = () => jumpTo(poseAt(currentBeat()) + 1);
$("sound").onclick = () => {
  soundOn = !soundOn;
  if (soundOn) audio();
  $("sound").setAttribute("aria-pressed", String(soundOn));
  $("sound").textContent = soundOn ? "♪ Click on" : "♪ Click off";
};
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && !$("player").hidden) {
    audio();
    cancelAnimationFrame(raf);
    if (pausedAt === null) raf = requestAnimationFrame(loop);
    try {
      wakeLock = await navigator.wakeLock?.request("screen");
    } catch {}
  }
});

// ---------- boot ----------
const data = await fetch("./data.json").then((r) => r.json());
model = train(data);
