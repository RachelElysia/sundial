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
  if (!p.sided) return "";
  if (poses[i - 1]?.id === p.id) return "Left side";
  if (poses[i + 1]?.id === p.id) return "Right side";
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
let ctx = null;
let origin = 0;
let nextClick = 0;
let timer = null;
let raf = null;
let wakeLock = null;
let shownPose = -1;
let soundOn = true;
const beatDur = () => 60 / settings.bpm;

function click(time, accent) {
  if (!soundOn) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = accent ? 1320 : 880;
  gain.gain.setValueAtTime(accent ? 0.5 : 0.25, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.06);
  osc.connect(gain).connect(ctx.destination);
  osc.start(time);
  osc.stop(time + 0.07);
}

function schedule() {
  const horizon = ctx.currentTime + 0.12;
  while (nextClick < flow.totalBeats && origin + nextClick * beatDur() < horizon) {
    click(origin + nextClick * beatDur(), flow.starts.includes(nextClick));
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

function render() {
  const beat = Math.floor((ctx.currentTime - origin) / beatDur());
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
    fillStep("step-prev", i - 1);
    fillStep("step-next", i + 1);
    fillStep("step-then", i + 2);
    $("beats").replaceChildren(...Array.from({ length: p.holdBeats }, () => document.createElement("i")));
    $("beats").style.gridTemplateColumns = `repeat(${Math.min(p.holdBeats, 8)}, 14px)`;
  }
  const within = b - flow.starts[i];
  const left = p.holdBeats - within;
  if (flow.poses[i + 1]) $("step-next").querySelector("small").textContent = left === 1 ? "now" : `in ${left} beats`;
  [...$("beats").children].forEach((dot, k) => (dot.className = k < within ? "done" : k === within ? "now" : ""));
  $("progress-bar").style.width = `${(100 * b) / flow.totalBeats}%`;
  $("clock").textContent = `${fmt((b * 60) / settings.bpm)} / ${fmt((flow.totalBeats * 60) / settings.bpm)}`;
  raf = requestAnimationFrame(render);
}

function jumpTo(i) {
  i = Math.max(0, Math.min(flow.poses.length - 1, i));
  origin = ctx.currentTime - flow.starts[i] * beatDur();
  nextClick = flow.starts[i];
  shownPose = -1;
}

async function start() {
  ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
  await ctx.resume();
  show("player");
  jumpTo(0);
  origin += 0.3;
  clearInterval(timer);
  timer = setInterval(schedule, 25);
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(render);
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
  ctx?.suspend();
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
$("pause").onclick = async () => {
  if (ctx.state === "running") {
    await ctx.suspend();
    $("pause").textContent = "▶";
  } else {
    await ctx.resume();
    $("pause").textContent = "❚❚";
    raf = requestAnimationFrame(render);
    clearInterval(timer);
    timer = setInterval(schedule, 25);
  }
};
const currentBeat = () => Math.max(0, Math.floor((ctx.currentTime - origin) / beatDur()));
$("prev").onclick = () => {
  const i = poseAt(currentBeat());
  jumpTo(currentBeat() - flow.starts[i] > 2 ? i : i - 1);
};
$("next").onclick = () => jumpTo(poseAt(currentBeat()) + 1);
$("sound").onclick = () => {
  soundOn = !soundOn;
  $("sound").setAttribute("aria-pressed", String(soundOn));
  $("sound").textContent = soundOn ? "♪ Click on" : "♪ Click off";
};
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && !$("player").hidden && ctx?.state === "running") {
    try {
      wakeLock = await navigator.wakeLock?.request("screen");
    } catch {}
  }
});

// ---------- boot ----------
const data = await fetch("./data.json").then((r) => r.json());
model = train(data);
