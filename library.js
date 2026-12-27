// The Poses tab: every pose by level, with how to do it and a Listen button.
// Text comes from "how" in data/poses.json; the clips are learn-<pose id> (scripts/build_voice.py).

const $ = (id) => document.getElementById(id);
const LEVELS = ["beginner", "intermediate", "advanced"];
const GROUPS = [
  ["standing", "Standing"],
  ["lunge", "Low lunges"],
  ["squatting", "Squats"],
  ["hands_and_feet", "Hands and feet"],
  ["arm_balance", "Arm balances"],
  ["inversion", "Upside down"],
  ["hands_and_knees", "Hands and knees"],
  ["kneeling", "Kneeling"],
  ["seated", "Seated"],
  ["prone", "On your belly"],
  ["supine", "On your back"],
];
const GROUP_NAME = Object.fromEntries(GROUPS);
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const learnText = (p) =>
  [`${p.name}.`, p.how.set, p.how.hold, p.sided && "Then switch sides.", "To go easier.", p.how.ease].filter(Boolean).join(" ");

// listen(key, text) plays a clip and resolves when it ends or is stopped; hush() stops it.
export function initLibrary({ poses, show, listen, hush, silentHint }) {
  let level = localStorage.getItem("sundial-library-level");
  if (!LEVELS.includes(level)) level = "beginner";
  let shown = [];
  let at = 0;
  let scroll = 0;
  let playing = 0;

  const list = () => {
    const q = plain($("pose-search").value);
    const match = (p) => [p.name, p.sanskrit || "", ...(p.aliases || [])].some((n) => plain(n).includes(q));
    // A search looks through every level.
    const found = poses.filter((p) => (q ? match(p) : p.difficulty === level));
    shown = GROUPS.flatMap(([key]) => found.filter((p) => p.position === key));
    document.querySelectorAll("#library-levels button").forEach((b) => b.setAttribute("aria-pressed", String(!q && b.dataset.value === level)));
    const out = [];
    let group = null;
    shown.forEach((p, i) => {
      if (p.position !== group) {
        group = p.position;
        const h = document.createElement("h2");
        h.textContent = GROUP_NAME[group];
        const ul = document.createElement("ul");
        ul.className = "library-list";
        out.push(h, ul);
      }
      const li = document.createElement("li");
      li.innerHTML = `<button type="button"><img alt="" loading="lazy"><span class="meta"><strong></strong><small></small></span><span class="chevron" aria-hidden="true">›</span></button>`;
      li.querySelector("img").src = p.icon || "./img/sun.svg";
      li.querySelector("strong").textContent = p.name;
      li.querySelector("small").textContent = [q && cap(p.difficulty), p.sanskrit].filter(Boolean).join(" · ");
      li.querySelector("button").onclick = () => {
        scroll = window.scrollY;
        open(i);
      };
      out[out.length - 1].append(li);
    });
    $("library-groups").replaceChildren(...out);
    $("library-empty").hidden = shown.length > 0;
  };

  const stop = () => {
    playing++;
    hush();
    $("pose-listen").textContent = "▶ Listen";
  };

  const open = (i) => {
    stop();
    at = i;
    const p = shown[i];
    $("pose-icon").src = p.icon || "./img/sun.svg";
    $("pose-name").textContent = p.name;
    $("pose-sanskrit").textContent = p.sanskrit || "";
    $("pose-facts").replaceChildren(
      ...[cap(p.difficulty), GROUP_NAME[p.position], p.sided && "Do both sides"].filter(Boolean).map((t) => {
        const s = document.createElement("span");
        s.textContent = t;
        return s;
      }),
    );
    $("pose-drawing").hidden = !p.drawing_of;
    $("pose-drawing").textContent = p.drawing_of ? `This drawing is a stand-in: it shows ${p.drawing_of}. Go by the words below.` : "";
    $("pose-set").textContent = p.how.set;
    $("pose-hold").textContent = p.how.hold;
    $("pose-ease").textContent = p.how.ease;
    $("pose-aka").hidden = !p.aliases;
    $("pose-aka").textContent = p.aliases ? `Also called ${p.aliases.join(", ")}.` : "";
    for (const [id, j] of [["pose-prev", i - 1], ["pose-next", i + 1]]) {
      $(id).disabled = !shown[j];
      $(id).querySelector("strong").textContent = shown[j]?.name || "";
    }
    show("pose");
    window.scrollTo(0, 0);
  };

  $("library-levels").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    level = b.dataset.value;
    localStorage.setItem("sundial-library-level", level);
    $("pose-search").value = "";
    list();
  };
  $("pose-search").oninput = list;
  $("pose-prev").onclick = () => open(at - 1);
  $("pose-next").onclick = () => open(at + 1);
  $("pose-back").onclick = () => {
    stop();
    show("library");
    window.scrollTo(0, scroll);
  };
  $("pose-listen").onclick = async () => {
    if ($("pose-listen").textContent !== "▶ Listen") return stop();
    const run = ++playing;
    $("pose-listen").textContent = "■ Stop";
    await listen(`learn-${shown[at].id}`, learnText(shown[at]));
    if (run === playing) $("pose-listen").textContent = "▶ Listen";
  };
  document.querySelectorAll("#library-levels button").forEach((b) => {
    b.querySelector("small").textContent = `${poses.filter((p) => p.difficulty === b.dataset.value).length} poses`;
  });
  $("pose-silent").hidden = !silentHint;
  list();
}
