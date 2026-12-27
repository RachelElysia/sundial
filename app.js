import { train, generate } from "./generator.js";
import { initLibrary } from "./library.js";

const $ = (id) => document.getElementById(id);
const screens = ["setup", "preview", "player", "library", "pose"];
const TABS = ["setup", "library"];
const show = (name) => {
  screens.forEach((s) => ($(s).hidden = s !== name));
  $("tabs").hidden = !TABS.includes(name);
  document.querySelectorAll("#tabs button").forEach((b) => (b.dataset.tab === name ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
};
// Each tab comes back where you left it.
const tabScroll = {};
$("tabs").onclick = (e) => {
  const to = e.target.closest("button")?.dataset.tab;
  if (!to) return;
  const from = TABS.find((t) => !$(t).hidden);
  if (to === from) return window.scrollTo({ top: 0, behavior: "smooth" });
  tabScroll[from] = window.scrollY;
  show(to);
  window.scrollTo(0, tabScroll[to] || 0);
};

const saved = JSON.parse(localStorage.getItem("sundial-settings") || "{}");
const settings = { minutes: 4, level: "intermediate", pace: 1, bpm: 100, voice: "off", intention: "none", ...saved };
const save = () => localStorage.setItem("sundial-settings", JSON.stringify(settings));

let model = null;
let flow = null;

// iPhones: Sundial plays as "ambient" audio so your music keeps going underneath, and
// iOS mutes ambient audio when the phone is in Silent mode. There's no way for a web
// page to read the switch, so the app says so on the setup screen and the "Settle in" card.
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const SILENT_HINT = "No sound? Turn off Silent mode.";

// ---------- setup ----------
const syncChips = () =>
  document.querySelectorAll(".chips").forEach((group) =>
    group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.value == settings[group.dataset.field]))));
document.querySelectorAll(".chips").forEach((group) => {
  const field = group.dataset.field;
  const sync = syncChips;
  group.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    settings[field] = ["minutes", "pace"].includes(field) ? Number(b.dataset.value) : b.dataset.value;
    if (field === "voice" && settings.voice !== "off") {
      say([line("hi", "Hi, I'll guide your flow.")]);
      cacheVoice();
    }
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
  // Very long, fast flows of quick poses (45 min at 180 BPM is 1,000+ poses) can run out of
  // ways to continue; holding each pose twice as long always works there.
  const made =
    generate(model, { targetBeats, maxDifficulty: settings.level, pace: settings.pace }) ||
    (settings.pace < 2 ? generate(model, { targetBeats, maxDifficulty: settings.level, pace: 2 }) : null);
  if (!made) {
    alert("Couldn't build a flow with those settings. Try another length or level.");
    return;
  }
  made.key = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  showPreview(made);
}

function showPreview(f) {
  flow = f;
  syncHearts();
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

// ---------- guidance: breath cues, voice, intentions ----------
// The breath you move into each pose on, the way teachers cue it: folding, twisting,
// sinking and releasing = exhale; reaching up, lifting, opening and backbending = inhale.
// Only Mountain, Standing at Attention, Table Top, Easy Seat and Lotus are left neutral
// (they take whichever breath comes next). Long holds then alternate breaths.
const INHALE = new Set(["upward-salute", "halfway-lift", "upward-facing-dog", "cow", "cobra", "crescent-lunge", "crescent-moon", "warrior-1", "chair", "baby-back-bend", "upward-plank", "camel", "bridge", "wheel", "reverse-warrior", "side-body-stretch", "seated-side-bend", "sphinx", "locust", "fish", "plank", "side-plank", "wild-thing", "fallen-triangle", "headstand", "forearm-stand", "handstand", "pigeon", "king-pigeon", "bow", "staff", "boat", "half-boat", "shoulder-stand", "supported-bridge", "star", "warrior-2", "warrior-3", "half-moon", "tree", "dancer", "extended-hand-to-toe", "airplane-arms"]);
const EXHALE = new Set(["forward-fold", "high-to-low-plank", "downward-facing-dog", "cat", "childs-pose", "ragdoll", "seated-forward-fold", "head-to-knee", "pyramid", "prayer-twist", "revolved-crescent", "revolved-side-angle", "revolved-triangle", "supine-twist", "half-lord-of-the-fishes", "marichyasana", "low-lunge", "wide-leg-forward-fold", "knees-to-chest", "ball-pose", "squat-and-curl", "thread-the-needle", "crow", "dolphin", "runners-lunge", "half-splits", "wide-leg-seated-forward-fold", "butterfly", "half-pigeon", "double-pigeon", "splits", "squat", "shiva-squat", "forward-bend-with-shoulder-opener", "gorilla", "big-toe-pose", "half-bound-lotus-forward-fold", "drinking-bird", "airplane", "full-airplane", "open-twist", "double-lunge", "humble-warrior", "extended-side-angle", "triangle", "horse", "toppling-tree", "eagle", "standing-splits", "plow", "happy-baby", "supine-figure-4", "reclined-bound-angle", "savasana"]);
const entryBreath = (p) => (INHALE.has(p.id) ? "inhale" : EXHALE.has(p.id) ? "exhale" : null);
const BREATH_LABEL = { inhale: "Inhale ↑", exhale: "Exhale ↓" };
const flip = (k) => (k === "inhale" ? "exhale" : "inhale");

// Every breath lasts an even 4, 6 or 8 beats (2 when needed to keep the breath in step),
// so breaths sit on 4/4 music.
// Each pose's hold is split into even breaths, aiming for about 4 seconds per breath at
// the current tempo. Flowing poses start on their movement's breath (fold = exhale, lift = inhale); held poses carry on from the
// last breath. Returns, per pose, [{ start, len, kind }] with absolute beat starts.
function planBreaths(f, bpm) {
  const target = Math.min(8, Math.max(4, 2 * Math.round((2 * bpm) / 60)));
  const split = (hold) => {
    const pairs = Math.floor(hold / 2);
    const minN = Math.max(1, Math.ceil(pairs / 4));
    const maxN = Math.max(minN, Math.floor(pairs / 2));
    let n = minN;
    for (let k = minN; k <= maxN; k++) if (Math.abs(hold / k - target) < Math.abs(hold / n - target)) n = k;
    return even(hold, n);
  };
  // Change a pose's breath count by one (16 as 6+6+4 becomes 8+8, 12 as 6+6 becomes 4+4+4,
  // 4 becomes 2+2) so the next movement still lands on its own breath without two inhales
  // in a row. Every breath stays even, 2 to 8 beats; 2-beat breaths only appear here.
  const even = (hold, n) => {
    const pairs = hold / 2;
    return Array.from({ length: n }, (_, k) => 2 * (Math.floor((pairs * (k + 1)) / n) - Math.floor((pairs * k) / n)));
  };
  const reparity = (sizes) => {
    const hold = sizes.reduce((a, b) => a + b, 0);
    const options = [sizes.length - 1, sizes.length + 1]
      .filter((n) => n >= 1)
      .map((n) => even(hold, n))
      .filter((o) => o.every((x) => x >= 2 && x <= 8));
    options.sort((a, b) => Math.min(...b) - Math.min(...a));
    return options[0] ?? null;
  };
  const sizes = f.poses.map((p) => split(p.holdBeats));
  const first = [];
  const lastOf = (i) => (sizes[i].length % 2 ? first[i] : flip(first[i]));
  f.poses.forEach((p, i) => {
    const prevLast = i ? lastOf(i - 1) : "exhale";
    const want = entryBreath(p);
    first[i] = want ?? flip(prevLast);
    if (!want || want !== prevLast || !i) return;
    for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
      const fixed = reparity(sizes[j]);
      if (fixed) {
        sizes[j] = fixed;
        for (let k = j + 1; k < i; k++) first[k] = entryBreath(f.poses[k]) ?? flip(lastOf(k - 1));
        return;
      }
      if (entryBreath(f.poses[j])) return;
    }
  });
  return f.poses.map((p, i) => {
    let at = f.starts[i];
    let kind = first[i];
    return sizes[i].map((len, k) => {
      const seg = { start: at, len, kind: k === 0 ? kind : (kind = flip(kind)) };
      at += len;
      return seg;
    });
  });
}

// Spoken when the flow ends (about 30 seconds), before "Namaste." Each closes on its
// intention; build_voice.py reads them with the intro's slower pauses.
const OUTROS = {
  none: "That's the end of our practice. Let your body be completely still, and let your breath find its own natural rhythm. Notice how you feel right now, compared to when you first arrived. Take one more deep breath in. And let it all go. Thank yourself for making this time. When you're ready, bring your hands together at your heart.",
  little: "That's the end of our practice. Let your body be completely still, and let your breath find its own natural rhythm. Notice one small thing you feel right now: the weight of your body, the air on your skin. Take one more deep breath in. And let it all go. Carry that attention to the little things into the rest of your day. When you're ready, bring your hands together at your heart.",
  letgo: "That's the end of our practice. Let your body be completely still, and let your breath find its own natural rhythm. Notice how much lighter you feel than when you first arrived. Take one more deep breath in. And let it all go. Whatever you were holding, you can leave it here on the mat. When you're ready, bring your hands together at your heart.",
  gratitude: "That's the end of our practice. Let your body be completely still, and let your breath find its own natural rhythm. Think of everything your body just did for you, and thank it. Take one more deep breath in. And let it all go. Take that gratitude with you into the rest of your day. When you're ready, bring your hands together at your heart.",
  strength: "That's the end of our practice. Let your body be completely still, and let your breath find its own natural rhythm. Feel the steadiness you built today, from the ground up. Take one more deep breath in. And let it all go. Remember this strength whenever you need it. When you're ready, bring your hands together at your heart.",
};

const INTENTIONS = {
  little: ["Today, let's notice the little things.", "Notice something small: your feet on the mat, the air on your skin.", "Carry that attention to the little things into the rest of your day."],
  letgo: ["Today, let's practice letting stress go.", "You're halfway through. Notice what's already lighter, and keep letting it go.", "Whatever you were holding, you can leave it here on the mat."],
  gratitude: ["Today, let's move with gratitude.", "Think of one thing your body did for you today, and thank it.", "Take that gratitude with you."],
  strength: ["Today, let's connect to your inner strength.", "You're halfway through, and still going strong. Feel how much power you have left.", "Remember this strength when you need it."],
};

// Spoken before the first pose (about 35 seconds), about the chosen intention. It stays
// position-neutral: startLine() then says where the first pose begins.
const INTROS = {
  none: "Welcome to your flow. Wherever you are right now, take a moment to arrive. Let your shoulders drop away from your ears, and soften your jaw. Close your eyes if that feels good. Take a deep breath in through your nose, filling your belly, your ribs, your chest. And let it all go. Notice how your body feels today, without trying to change anything. Maybe there's tightness, maybe there's ease. Both are welcome here. Let the day fall away. This time is yours.",
  little: "Welcome. Today's flow is about noticing the little things. So often we rush right past them: the warmth of the sun, a good cup of coffee, a deep breath. Take a moment to arrive. Let your shoulders soften and your jaw relax. Notice the places your body touches the ground. Feel the air on your skin, and the quiet sound of your breath. Take a slow breath in through your nose, and let it out. As we move today, stay curious about the small details. They're where the good stuff lives.",
  letgo: "Welcome. Today, we're practicing letting stress go. Whatever you've been carrying, the to-do list, the conversations, the worries, you can set it down for the next few minutes. It will be there later if you need it. Let your shoulders drop and your jaw unclench. Breathe in deeply through your nose, and sigh it out through your mouth. One more time, in, and let it go. With every exhale today, let a little more tension leave your body. You don't have to hold on to anything right now.",
  gratitude: "Welcome. Today, let's move with gratitude. Your body carries you through every single day: it breathes for you, it heals, it holds the people you love. This practice is a way of saying thank you. Take a moment to arrive. Soften your shoulders and your face. Take a deep breath in, and as you breathe out, think of one thing you're grateful for right now. Something big, or something small. Hold it in your mind, and let it warm you as we begin to move.",
  strength: "Welcome. Today, let's connect to your inner strength. Strength isn't only about muscles. It's showing up, staying steady, and breathing through the hard parts. It's already in you. Take a moment to arrive. Find your ground and lengthen your spine. Feel how the earth supports you. Take a strong breath in, filling yourself all the way up, and let it go. When a pose feels challenging today, come back to your breath. Steady breath, steady mind. That's where your strength lives.",
};

// Spoken during holds of 16 beats or more, after the how-to tip (one per pose, at least
// 20 seconds apart). Mostly body awareness; a line on the class's intention is sprinkled in
// on every 4th to 8th long pose (Rachel, Dec 20; see planMicro), none when there's no
// intention. build_voice.py records reflect-<key>-<n>.
const REFLECT = {
  body: ["Notice where you feel this pose the most, and breathe into that space.", "Scan from your feet up to your jaw. Soften anything you don't need.", "Feel your breath move your ribs, front, sides and back.", "Let your face soften. Relax your jaw, and the space between your eyebrows.", "Notice the ground beneath you, holding you up.", "If your mind wanders, that's okay. Gently come back to your breath.", "Find the edge of the stretch, then back off, just a little.", "Let each exhale settle you a little deeper into the shape.", "Unclench your hands and your toes, if they're gripping.", "Let your shoulders slide down, away from your ears.", "Feel the difference between effort and tension. Keep one, and drop the other.", "Send your breath to the back of your ribs.", "Let your tongue rest, and your throat soften.", "Notice where your weight is, and spread it out evenly.", "See if you can make your next breath a little smoother than the last.", "Grow a little longer through your spine.", "Check in with your neck. Give it all the space it needs.", "Follow one whole breath, from the very start to the very end.", "Make this shape your own. It doesn't have to look like anyone else's.", "If you need to come out early, come out. That's good practice too.", "Draw your belly in gently, and feel your center wake up.", "Feel the warmth you've been building.", "Let your eyes rest on one still point.", "Notice if one side feels different from the other. Just notice.", "Listen for the sound of your own breath.", "Take up a little more room here.", "Settle in. You've got time.", "Let your skin be soft, even while your muscles work.", "Feel your heartbeat, wherever it shows up.", "Bend a little more, or a little less. Your body knows which."],
  little: ["Notice one small sensation you'd usually miss: a pulse, some warmth, the brush of air.", "Tiny adjustments matter. Shift your weight a little, and notice what changes.", "Listen to the sounds around you, near and far, without judging them.", "Feel the texture of the mat under your hands or feet.", "Notice the rise and fall of your belly, one small breath at a time.", "Feel where your fingertips meet the mat. Even that small contact is grounding you.", "Notice the little pause at the top of your inhale, and at the bottom of your exhale.", "Bring your attention to just one part of your body, and stay curious about it.", "Notice the temperature of the air as it comes in, and as it goes out.", "Look at one small thing in front of you, as if you'd never seen it before.", "Feel the weight of your own hands.", "Catch the exact moment your breath turns around.", "What's the quietest sound you can hear right now?", "Notice the fabric on your skin as you breathe.", "Is there a part of you that feels good right now? Spend a breath there.", "Find one tiny place that just got softer."],
  letgo: ["Find one place you're gripping, maybe your shoulders or your jaw, and let it go.", "With your next exhale, imagine the tension draining down into the floor.", "You don't have to hold everything right now. Just this breath.", "Let your thoughts pass like clouds. You don't need to follow them.", "Let your exhale be a little longer than your inhale, and let it carry something away.", "Notice what you're holding on to right now, and see if you can loosen your grip.", "There's nowhere else you need to be. Let this moment be enough.", "Soften your belly. Let go of the need to hold it in.", "Picture setting down a heavy bag. Feel your shoulders without it.", "Nothing to fix here. Nothing to finish.", "Drop the corners of your eyes, and let your forehead go smooth.", "If a worry shows up, wave to it, and let it walk on by.", "Loosen your fingers, one at a time.", "Give the floor a little more of your weight.", "Sigh, if it feels good. Nobody's listening.", "Trade one tight thought for one slow breath."],
  gratitude: ["Thank the part of your body that's working hardest right now.", "Think of someone who makes your life easier, and send them a little thanks.", "Notice your breath. It's been with you all day, without asking for anything.", "Appreciate what your body can do today, exactly as it is.", "Feel your heart beating, steady and loyal, and thank it.", "Think of a small moment from today that made you smile.", "Thank your breath for carrying you through this practice.", "Let gratitude fill you on the inhale, and share it on the exhale.", "Say a quiet thank you to your feet, for everywhere they've taken you.", "Picture a face you love, and breathe with it for a moment.", "Thank yourself for showing up today.", "Remember someone who taught you something good.", "Think of a place that feels like home.", "Be glad for one ordinary thing: clean water, a warm bed, a favorite song.", "Think of something hard that turned out okay.", "Smile a little, just because you can."],
  strength: ["Feel the muscles working to hold you here. That's your strength.", "When it gets hard, steady your breath. Strength is staying calm.", "Root down to rise up. Press into the ground, and feel it push back.", "You can do hard things. Stay with it, one more breath.", "Notice how much steadier you are than when you began.", "Your breath is your anchor. Hold it steady, and you hold steady.", "Strength is also softness. Find ease inside the effort.", "Stay here one more breath. You're more capable than you think.", "Find your center, and move from there.", "Feel both sides of your body working together.", "You've done hard things before this one.", "Stand your ground, softly.", "Let your exhale be the strong part.", "Shaking is just strength on its way in.", "Lift from the inside, not from your shoulders.", "You choose how deep to go. That's power too."],
};
const bodyLines = () => REFLECT.body.map((t, n) => line(`reflect-body-${n}`, t));
const intentionLines = () => (REFLECT[settings.intention] || []).map((t, n) => line(`reflect-${settings.intention}-${n}`, t));

// Spoken once, after the second breath, in any pose held longer than 12 beats
// ("Ragdoll. Exhale for 6." ... "Exhale for 6. Grab opposite elbows and sway side to side.").
// scripts/build_voice.py reads this block to record tip-<pose id>.
const TIPS = {
  "mountain-pose": "Press your feet down and let the crown of your head lift.",
  "standing-at-attention": "Palms together at your heart. Stand tall and still.",
  "upward-salute": "Reach your fingertips high and soften your shoulders.",
  "side-body-stretch": "Lengthen through the side of your waist.",
  "baby-back-bend": "Lift your heart and keep your neck long.",
  "forward-fold": "Soften your knees, grab your elbows, and let your head hang heavy.",
  "forward-bend-with-shoulder-opener": "Clasp your hands behind you and let your arms fall forward.",
  "ragdoll": "Grab opposite elbows, and shake it out side to side.",
  "halfway-lift": "Hands to your shins, and lengthen your spine forward.",
  "gorilla": "Slide your hands under your feet and let your head hang.",
  "big-toe-pose": "Hook your big toes, and pull gently to lengthen your spine.",
  "half-bound-lotus-forward-fold": "Keep your standing leg strong and fold slowly.",
  "chair": "Sit your hips back, and shift your weight into your heels.",
  "airplane-arms": "Arms wide like wings, and lift through your chest.",
  "prayer-twist": "Hook your elbow outside your knee and twist from your heart.",
  "drinking-bird": "Hinge at your hips and keep your back long.",
  "airplane": "Hips square to the floor, and reach back through your lifted heel.",
  "full-airplane": "Find a spot to gaze at, and breathe steady.",
  "crescent-lunge": "Sink your hips, and reach up through your fingertips.",
  "crescent-moon": "Reach up and over, and feel the stretch along your side.",
  "revolved-crescent": "Press your palms together and twist a little deeper on each exhale.",
  "open-twist": "Open your arm up toward the sky and follow it with your gaze.",
  "double-lunge": "Sink low and keep your chest lifted.",
  "warrior-1": "Square your hips forward and press through your back heel.",
  "warrior-2": "Front knee over your ankle, and gaze past your middle finger.",
  "reverse-warrior": "Slide your back hand down your leg and reach up and back.",
  "humble-warrior": "Let your shoulders fall inside your front knee, and let your head hang.",
  "warrior-3": "Reach forward and back, long like a T.",
  "extended-side-angle": "Reach your top arm long over your ear.",
  "revolved-side-angle": "Hook your elbow and twist your heart open.",
  "triangle": "Stack your shoulders and reach your top hand to the sky.",
  "revolved-triangle": "Keep both legs strong and twist from your belly.",
  "pyramid": "Hips square, and fold over your front leg.",
  "wide-leg-forward-fold": "Let the crown of your head reach toward the floor.",
  "star": "Spread your fingers and toes, and take up space.",
  "horse": "Knees out over your toes, and sink a little lower.",
  "tree": "Press your foot and leg into each other, and find a steady gaze.",
  "toppling-tree": "Tip forward slowly, and keep your hips level.",
  "eagle": "Wrap and squeeze, and sink a little lower.",
  "dancer": "Kick your foot into your hand, and reach forward.",
  "extended-hand-to-toe": "Stand tall through your supporting leg.",
  "half-moon": "Stack your hips, and reach out through your lifted heel.",
  "standing-splits": "Let your head hang, and lift your back leg high.",
  "squat": "Press your elbows into your knees and lift your chest.",
  "shiva-squat": "Find a steady spot to gaze at, and breathe.",
  "ball-pose": "Hug yourself into a tight little ball.",
  "squat-and-curl": "Tuck your chin and round your back.",
  "high-to-low-plank": "Hug your elbows in tight to your ribs.",
  "plank": "Press the floor away, and keep your belly strong.",
  "upward-facing-dog": "Roll your shoulders back and lift your heart.",
  "downward-facing-dog": "Pedal out your feet, bending one knee and then the other.",
  "runners-lunge": "Let your hips sink toward the floor.",
  "side-plank": "Lift your hips high, and reach your top arm up.",
  "wild-thing": "Lift your hips and let your heart open toward the sky.",
  "dolphin": "Walk your feet in, and press your forearms down.",
  "table-top": "Wrists under shoulders, knees under hips.",
  "cat": "Tuck your chin and round your back up to the ceiling.",
  "cow": "Drop your belly and lift your gaze.",
  "thread-the-needle": "Rest your shoulder and cheek on the mat and relax.",
  "childs-pose": "Let your forehead rest, and breathe into your back.",
  "low-lunge": "Let your hips sink forward and down.",
  "half-splits": "Flex your front foot, and fold over your leg.",
  "fallen-triangle": "Lift your hips, and reach your top arm overhead.",
  "camel": "Hands to your lower back, and lift your heart.",
  "easy-seat": "Sit tall, and let your hands rest on your knees.",
  "seated-side-bend": "Ground down through your sitting bones and reach over.",
  "staff": "Flex your feet and sit up tall.",
  "lotus": "Sit tall and soften your shoulders.",
  "seated-forward-fold": "Lead with your heart and let your back round only at the end.",
  "head-to-knee": "Fold over your straight leg, and let your neck relax.",
  "wide-leg-seated-forward-fold": "Walk your hands forward a little more with each exhale.",
  "butterfly": "Hold your feet, and let your knees fall open.",
  "marichyasana": "Hug your knee, and twist a little deeper on each exhale.",
  "half-lord-of-the-fishes": "Lengthen up as you breathe in, and twist as you breathe out.",
  "boat": "Lift your chest and balance on your sitting bones.",
  "half-boat": "Keep your shins lifted and your belly strong.",
  "upward-plank": "Press up through your hands and lift your hips.",
  "half-pigeon": "Fold forward over your front leg and let your hips sink.",
  "double-pigeon": "Stack your shins, and flex your feet.",
  "pigeon": "Square your hips and lift your chest.",
  "king-pigeon": "Reach back for your foot, and lift your heart.",
  "splits": "Use your hands for support and breathe into it.",
  "cobra": "Press your hips down and lift with your back, not your hands.",
  "sphinx": "Forearms down, and let your shoulders soften away from your ears.",
  "locust": "Lift your chest and legs, and reach back through your toes.",
  "bow": "Kick your feet into your hands to lift your chest.",
  "knees-to-chest": "Hug your knees in, and rock gently side to side.",
  "bridge": "Press into your feet, and lift your hips.",
  "wheel": "Press into your hands and feet, and lift your heart.",
  "supported-bridge": "Let your hips rest on the block and relax.",
  "fish": "Lift your heart and let your head gently tilt back.",
  "reclined-bound-angle": "Let your knees fall open, and rest your hands on your belly.",
  "supine-figure-4": "Cross your ankle over your knee and draw your legs in.",
  "supine-twist": "Let your knees fall to one side and look the other way.",
  "happy-baby": "Grab your feet and gently rock side to side.",
  "shoulder-stand": "Support your back with your hands and lift your legs.",
  "plow": "Let your toes reach toward the floor behind you.",
  "savasana": "Let your whole body be heavy. There's nothing left to do.",
  "crow": "Lean forward and squeeze your knees into your arms.",
  "headstand": "Press your forearms down, and lift through your legs.",
  "forearm-stand": "Press your forearms down and keep your belly strong.",
  "handstand": "Spread your fingers wide and stack your hips over your shoulders.",
};

// More tips for the same poses, so a pose that comes back (or its left side) gets a new line.
// Within a flow no tip or reflection is ever said twice; when a pose runs out, it stays quiet
// (Rachel, Dec 26). build_voice.py records tipmore-<pose id>-<n>.
const MORE_TIPS = {
  "downward-facing-dog": ["Press the floor away, and send your hips up and back.", "Let your head hang, and look back toward your knees.", "Soften your knees, and lengthen your back.", "Spread your fingers wide, and press through your knuckles.", "Melt your heels toward the floor. They don't need to touch.", "Shake your head gently, yes and no.", "Wrap your outer arms in, and make space around your neck."],
  "childs-pose": ["Reach your arms long, or rest them back by your feet.", "Let your hips sink back toward your heels."],
  "chair": ["Lift your chest, and keep your weight off your toes.", "Draw your lower ribs in, and sink one inch deeper.", "Knees together, and reach up through your fingertips."],
  "plank": ["Reach back through your heels.", "Make one long line, from your head to your heels.", "Spread your shoulder blades, and look just ahead of your hands."],
  "forward-fold": ["Let gravity do the work here."],
  "ragdoll": ["Nod your head yes, and shake it no.", "Let your upper body be heavy, and your knees be soft."],
  "warrior-1": ["Lift up out of your lower back, and reach high.", "Bend your front knee a little more, and keep your back leg strong.", "Relax your shoulders, even with your arms up."],
  "warrior-2": ["Stack your shoulders over your hips.", "Press the outside edge of your back foot down.", "Reach out in both directions, as if someone's pulling your hands."],
  "low-lunge": ["Rest the top of your back foot down, and lift your chest.", "Draw your front hip back, and feel the front of your back thigh open."],
  "crescent-lunge": ["Stay light on the ball of your back foot.", "Tuck your tailbone, and lift your chest."],
  "extended-side-angle": ["Make one long line, from your back heel to your fingertips.", "Stay light on your lower arm, and roll your chest open."],
  "reverse-warrior": ["Keep your front knee bent as you reach back.", "Open your side ribs, like a fan."],
  "triangle": ["Lengthen both sides of your waist.", "Put your lower hand wherever you can still open your chest."],
  "pyramid": ["Take a small bend in your front knee if you need it.", "Lengthen forward first, then let your head drop."],
  "revolved-triangle": ["Reach your chest forward before you turn.", "Press down through your back heel to stay steady."],
  "standing-splits": ["Point your toes, and press through your standing foot.", "Hands on the floor, or on your shin. Either one works."],
  "wide-leg-forward-fold": ["Press into the outside edges of your feet.", "Walk your hands back between your feet."],
  "horse": ["Tuck your tailbone under, and sit up tall."],
  "tree": ["Grow your branches any way you like.", "If you wobble, let yourself wobble. Trees sway."],
  "supine-twist": ["Let both shoulders be heavy on the mat.", "Breathe into the side that's opening."],
  "happy-baby": ["Press your tailbone down toward the mat."],
  "open-twist": ["Press your lower hand down, and stretch your top arm away from it."],
  "double-lunge": ["Bend both knees, and stay tall through your middle."],
  "crescent-moon": ["Stay long on both sides, even as you lean."],
  "revolved-crescent": ["Keep your back leg strong while your chest turns."],
  "half-splits": ["Pull your front hip back, and lengthen your chest forward."],
  "runners-lunge": ["Reach back through your heel, and look forward."],
  "revolved-side-angle": ["Stay strong through your back leg, and lengthen before you turn."],
  "humble-warrior": ["Keep your front knee bent, and let your hands lift behind you."],
  "fallen-triangle": ["Press down through your lower hand, and shine your chest open."],
  "shiva-squat": ["Sit low, and keep your chest open."],
  "toppling-tree": ["Let your standing knee stay soft."],
  "drinking-bird": ["Let your belly hold you up, and keep your neck long."],
  "airplane": ["Press down through your big toe to find your balance."],
  "full-airplane": ["Spread your arms wide, and fly."],
  "warrior-3": ["Point your back toes at the floor, and keep your hips level."],
  "half-moon": ["Start with your lower fingertips down, and float from there."],
  "eagle": ["Lift your elbows, and feel the space between your shoulder blades."],
  "dancer": ["Keep your standing leg strong, and your chest lifting."],
  "extended-hand-to-toe": ["Bend your lifted knee if your back wants to round."],
  "half-bound-lotus-forward-fold": ["Go only as far as your knee is happy."],
  "prayer-twist": ["Keep your knees side by side as you turn."],
  "side-plank": ["Drop your lower knee down any time you like."],
  "wild-thing": ["Press through your feet, and let your head hang back softly."],
  "thread-the-needle": ["Press your hips up, and let your shoulder melt."],
  "half-pigeon": ["Come up on your elbows if that's kinder on your hip.", "Keep your back leg long and heavy.", "Stay with the sensation, and let your hip soften around it."],
  "double-pigeon": ["Sit up tall, or fold forward if there's room."],
  "king-pigeon": ["Keep your hips heavy as your chest lifts."],
  "splits": ["Stay lifted wherever your edge is today."],
  "head-to-knee": ["Bend your long leg a little if the back of it feels tight."],
  "marichyasana": ["Sit up on both hips, and look over your shoulder."],
  "half-lord-of-the-fishes": ["Keep both hips heavy, and turn from your ribs."],
  "seated-side-bend": ["Let your ribs open like an accordion."],
  "seated-forward-fold": ["Soften your knees, and let your belly come toward your thighs."],
  "supine-figure-4": ["Keep your lifted foot flexed, and your lower back heavy."],
  "side-body-stretch": ["Press down through both feet as you lean."],
  "gorilla": ["Rock your weight toward your toes."],
  "big-toe-pose": ["Bend your elbows out to the sides as you fold."],
  "standing-at-attention": ["Feel all four corners of your feet."],
  "cobra": ["Keep your elbows close, and shine your chest forward."],
  "bridge": ["Roll your shoulders under, and breathe into your chest."],
  "squat": ["Lift the crown of your head, and let your hips be heavy."],
  "crow": ["Look ahead, not down, and get light on your toes."],
};
const tipLines = (id) =>
  TIPS[id] ? [line(`tip-${id}`, TIPS[id]), ...(MORE_TIPS[id] || []).map((t, n) => line(`tipmore-${id}-${n}`, t))] : [];

// Which lines the last flows used, saved on the phone, so the next flow starts with the ones
// not heard for longest.
const HEARD = "sundial-heard";
const heard = () => JSON.parse(localStorage.getItem(HEARD) || "{}");
function freshest(lines, seen) {
  return lines
    .map((x) => [x, seen[x.key] || 0, Math.random()])
    .sort((a, b) => a[1] - b[1] || a[2] - b[2])
    .map(([x]) => x);
}

// Spoken right after the intro (Rachel, Dec 20): breaths with no spoken count are usually 4 beats.
const BREATH_NOTE = "One more thing. When I don't call out the breath, it's usually four beats in, and four beats out.";

// After the intro: "We're going to start with Cat, so let's begin on our hands and knees."
// One line per position; scripts/build_voice.py reads this block to record start-<pose id>.
const START_PLACE = {
  standing: "standing at the top of our mat",
  squatting: "standing at the top of our mat",
  seated: "in a comfortable seat",
  supine: "lying on our backs",
  prone: "lying on our bellies",
  kneeling: "kneeling on our mat",
  hands_and_knees: "on our hands and knees",
  hands_and_feet: "on our hands and knees",
  lunge: "on our hands and knees",
  inversion: "on our hands and knees",
  arm_balance: "on our hands and knees",
};
const startLine = (p) =>
  line(`start-${p.id}`, `We're going to start with ${p.name}, so let's begin ${START_PLACE[p.position] || START_PLACE.standing}.`);

// Spoken cues are clips pre-recorded with Kokoro (Kori is af_nicole + af_kore, Corey a george/michael/onyx blend; see
// scripts/build_voice.py), played through the same AudioContext as the click track.
// If a clip is missing or the audio context isn't running, the phone's built-in voice reads it.
const FEMALE = ["samantha", "ava", "allison", "susan", "karen", "moira", "tessa", "serena", "zoe", "victoria", "fiona", "kate", "nicky", "joelle", "female", "zira", "aria", "jenny", "libby", "sonia", "google us english"];
const MALE = ["daniel", "alex", "aaron", "arthur", "fred", "tom", "evan", "nathan", "oliver", "rishi", "lee", "gordon", "male", "david", "guy", "ryan", "google uk english male"];
function pickVoice(kind) {
  const voices = (window.speechSynthesis?.getVoices() || []).filter((v) => v.lang?.toLowerCase().startsWith("en"));
  const names = kind === "male" ? MALE : FEMALE;
  const rank = (v) => {
    const n = v.name.toLowerCase();
    const at = names.findIndex((x) => n.includes(x));
    if (at < 0) return -1;
    return 100 - at + (/(enhanced|premium|natural|neural)/.test(n) ? 50 : 0);
  };
  return voices.map((v) => [v, rank(v)]).filter(([, r]) => r >= 0).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}
window.speechSynthesis?.addEventListener?.("voiceschanged", () => {});

function speakFallback(text, onend) {
  if (!window.speechSynthesis || !text) return onend?.();
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice(settings.voice);
  if (v) u.voice = v;
  u.rate = 0.85;
  u.pitch = settings.voice === "male" ? 0.9 : 1;
  if (onend) u.onend = u.onerror = onend;
  speechSynthesis.speak(u);
}

const clips = new Map();
function clip(key, voice = settings.voice) {
  const id = `${voice}/${key}`;
  if (!clips.has(id)) {
    const c = audio();
    clips.set(
      id,
      c
        ? fetch(`./voice/${id}.mp3`)
            .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
            .then((b) => c.decodeAudioData(b))
            .catch(() => (clips.delete(id), null))
        : Promise.resolve(null),
    );
  }
  return clips.get(id);
}

let voiceSources = [];
let voiceSeq = 0;
let voiceEnd = 0;
function hush() {
  voiceSeq++;
  voiceEnd = 0;
  voiceSources.forEach((s) => {
    try {
      s.stop();
    } catch {}
  });
  voiceSources = [];
  window.speechSynthesis?.cancel();
}

// The pose library's Listen button: one clip in the chosen voice (Kori when the voice guide is
// off). Resolves when it ends or is stopped. The clip is let go afterwards, since a decoded
// 20-second one takes about 4 MB.
async function listen(key, text) {
  hush();
  const seq = voiceSeq;
  const c = audio();
  const voice = settings.voice === "off" ? "female" : settings.voice;
  const buffer = await clip(key, voice);
  clips.delete(`${voice}/${key}`);
  if (seq !== voiceSeq) return;
  if (c && c.state !== "running") await Promise.race([c.resume().catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
  if (seq !== voiceSeq) return;
  return new Promise((done) => {
    if (!buffer || c?.state !== "running") return speakFallback(text, done);
    const src = c.createBufferSource();
    src.buffer = buffer;
    src.connect(c.destination);
    src.onended = () => {
      voiceSources = voiceSources.filter((s) => s !== src);
      done();
    };
    voiceSources.push(src);
    src.start();
  });
}

// parts: [{ key, text }] spoken back to back. Resolves to how many seconds the speech
// lasts from now (an estimate when the phone's voice reads it), or 0 if nothing is said.
// queue: wait for whatever is being said to finish instead of cutting it off.
// latest / fit: with queue, say nothing and resolve to -1 if it couldn't start within
// `latest` seconds or couldn't finish within `fit` seconds.
async function say(parts, { queue = false, latest = Infinity, fit = Infinity } = {}) {
  parts = parts.filter((x) => x && x.text);
  if (settings.voice === "off" || !parts.length) return 0;
  if (!queue) hush();
  const seq = voiceSeq;
  const c = audio();
  const buffers = await Promise.all(parts.map((x) => (x.key ? clip(x.key) : null)));
  if (seq !== voiceSeq) return 0;
  if (!c || c.state !== "running" || buffers.some((b) => !b)) {
    if (queue && (latest < Infinity || fit < Infinity) && window.speechSynthesis?.speaking) return -1;
    const text = parts.map((x) => x.text).join(" ");
    speakFallback(text);
    return text.split(/\s+/).length / 2.3;
  }
  const t0 = c.currentTime;
  let at = Math.max(c.currentTime + 0.02, queue ? voiceEnd : 0);
  const length = buffers.reduce((a, b, n) => a + b.duration + 0.25 - (n && parts[n].tight ? 0.17 : 0), -0.25);
  if (at - c.currentTime > latest || at + length - c.currentTime > fit) return -1;
  for (const [n, b] of buffers.entries()) {
    if (n && parts[n].tight) at -= 0.17;
    const src = c.createBufferSource();
    const gain = c.createGain();
    gain.gain.value = 1;
    src.buffer = b;
    src.connect(gain).connect(c.destination);
    src.start(at);
    src.onended = () => (voiceSources = voiceSources.filter((s) => s !== src));
    voiceSources.push(src);
    at += b.duration + 0.25;
  }
  voiceEnd = at - 0.1;
  return at - 0.25 - t0;
}

// Cues come in three phrasings. Poses that flow together (a run in the same position, like
// Cat/Cow on hands and knees) keep one phrasing; moving to a new position starts the next
// phrasing with "Now transition to" (see planVoice):
//   0  "Inhale, Cow, for 4."           2  "Cow. Breathe in for 4."
//   1  "Cow. Inhale for 4."               (later breaths in a pose: "Inhale for 6." / "Breathe in for 6.")
// Breaths are 2, 4, 6 or 8 beats (see planBreaths). Every clip is pre-recorded by scripts/build_voice.py.
const STYLES = 3;
const BREATH_WORD = { inhale: ["Inhale", "Breathe in"], exhale: ["Exhale", "Breathe out"] };
const poseKey = (p) => [p.id, p.side || ""].filter(Boolean).join("-");
const poseText = (p) => `${p.name}${p.side ? `, ${p.side} side` : ""}`;

// Changes of height get their own lead-in instead of "Now transition to":
// coming up into an upright standing pose is "Rise up to", coming up off the floor
// is "Come up to", and going lower (standing to the floor, a fold to Plank, Down Dog to
// Child's Pose) is "Moving down to". Folds count as half-height, so Forward Fold to
// Mountain rises, and Mountain to Forward Fold or Forward Fold to Halfway Lift says nothing extra.
// Each kind has a few wordings, used in turn (planVoice). build_voice.py records lead-<kind>-<n>.
const LEADS = {
  rise: ["Rise up to", "Slowly rise to", "Come on up to", "Lift up into"],
  come: ["Come up to", "Press up into", "Make your way up to"],
  down: ["Moving down to", "Lower down to", "Ease down to", "Come down to"],
  move: ["Now transition to", "Flow into", "Make your way into", "Find your way to"],
  and: ["And", "And now,", "Next,", "From here,"],
};
const height = (p) =>
  p.level === "up" ? (p.tags?.includes("forward_fold") || p.id === "halfway-lift" ? 1.5 : 2) : p.level === "mid" ? 1 : 0;
function shiftOf(a, b) {
  if (!a || !b) return null;
  const ha = height(a), hb = height(b);
  if (hb > ha) return hb === 2 ? "rise" : hb === 1 && ha === 0 ? "come" : null;
  if (hb < ha) return hb <= 1 ? "down" : null;
  return null;
}

// A lone Down Dog, lunge or squat between two runs is a pass-through, not a new section.
const PASS_THROUGH = new Set(["hands_and_feet", "lunge", "squatting"]);
function planVoice(f) {
  let style = Math.floor(Math.random() * STYLES);
  let section = f.poses[0]?.position;
  let plain = 0;
  const turn = Object.fromEntries(Object.entries(LEADS).map(([k, v]) => [k, Math.floor(Math.random() * v.length)]));
  const leadFor = (kind) => {
    const n = turn[kind]++ % LEADS[kind].length;
    return line(`lead-${kind}-${n}`, LEADS[kind][n]);
  };
  const out = [];
  for (let i = 0; i < f.poses.length; ) {
    const pos = f.poses[i].position;
    let end = i;
    while (end + 1 < f.poses.length && f.poses[end + 1].position === pos) end++;
    const major = end > i || !PASS_THROUGH.has(pos);
    const moved = i > 0 && major && pos !== section;
    if (moved) style = (style + 1) % STYLES;
    if (major) section = pos;
    for (let k = i; k <= end; k++) {
      const shift = shiftOf(f.poses[k - 1], f.poses[k]);
      const first = moved && k === i;
      // Every third cue with no other lead-in gets a soft "And now," / "Next," so the poses link up.
      const kind = shift || (first ? "move" : k > 0 && ++plain % 3 === 0 ? "and" : null);
      out.push({ style, lead: kind && leadFor(kind) });
    }
    i = end + 1;
  }
  return out;
}

function breathLine(seg, style = 1) {
  if (!seg) return null;
  const soft = style === 2;
  return line(`${soft ? "breathe-" : ""}${seg.kind}-${seg.len}`, `${BREATH_WORD[seg.kind][soft ? 1 : 0]} for ${seg.len}.`);
}

// short: skip the lead-in ("Now transition to…"), for poses too quick to fit it.
// tiny: just "Inhale, Cat," for the quickest poses (the card shows the count).
// Just the breath word ("Inhale." / "Breathe in."), no count.
function bareLine(seg, style = 1) {
  if (!seg) return null;
  const soft = style === 2;
  return line(`${soft ? "breathe-" : ""}word-${seg.kind}`, `${BREATH_WORD[seg.kind][soft ? 1 : 0]}.`);
}

// Micro-cues (a TIPS how-to, then a REFLECT line on 16+ beat holds) are planned up front:
// which breath of which pose each one lands on, only where it fits before the next pose cue
// (rough length: 2.9 words a second, what the recorded clips average), reflections at least 20 seconds apart. A pose with a
// micro-cue says no beat counts at all (Rachel: counts plus a micro-cue is too busy): its cue is
// "Cow. Inhale.", the breath just before the micro-cue is silent, the others are bare words.
function planMicro(f, bpm) {
  const beatSec = 60 / bpm;
  const est = (t) => t.split(/\s+/).length / 2.9 + 0.3;
  const seen = heard();
  const body = freshest(bodyLines(), seen);
  const own = freshest(intentionLines(), seen);
  const tips = {};
  const used = [];
  // Take a line out of its pool, so it can't come up again in this flow.
  const take = (pool, x) => (pool.splice(pool.indexOf(x), 1), used.push(x.key), x);
  const gap = () => 4 + Math.floor(Math.random() * 5);
  let long = 0;
  let nextOwn = 2 + Math.floor(Math.random() * 3);
  let lastReflect = -Infinity;
  const plans = f.poses.map((p, i) => {
    const segs = f.breaths[i];
    const room = (k) => (f.starts[i] + p.holdBeats - segs[k].start - (f.poses[i + 1] ? 3 : 0)) * beatSec;
    const usable = (k, t) => segs[k].len >= 4 && room(k) >= est(t);
    const plan = {};
    let from = 1;
    const intent = p.holdBeats >= 16 && own.length && long + 1 >= nextOwn;
    if (intent) {
      // A due intention wins the pose: on a later breath if it fits, otherwise right after the
      // pose is named (breath 0, leaving ~1.5 s for "Cow. Inhale.").
      long++;
      const r = own[0];
      let k = segs.findIndex((sg, k) => k >= 1 && usable(k, r.text));
      if (k < 0 && room(0) >= est(r.text) + 1.5) k = 0;
      if (k >= 0) (plan[k] = take(own, r)), (nextOwn = long + gap()), (lastReflect = segs[k].start);
      return Object.keys(plan).length ? plan : null;
    }
    if (p.holdBeats > 12) {
      const pool = (tips[p.id] ??= freshest(tipLines(p.id), seen));
      for (const tip of pool) {
        const k = segs.findIndex((sg, k) => k >= 1 && usable(k, tip.text));
        if (k < 0) continue;
        plan[k] = take(pool, tip);
        from = k + 2;
        break;
      }
    }
    if (p.holdBeats >= 16) {
      long++;
      const r = body[0];
      const k = r ? segs.findIndex((sg, k) => k >= from && usable(k, r.text) && (sg.start - lastReflect) * beatSec >= 20) : -1;
      if (k > 0) (plan[k] = take(body, r)), (lastReflect = segs[k].start);
    }
    return Object.keys(plan).length ? plan : null;
  });
  if (settings.voice !== "off") {
    const now = Date.now();
    used.forEach((key) => (seen[key] = now));
    localStorage.setItem(HEARD, JSON.stringify(seen));
  }
  return plans;
}

// Spoken counts (Rachel, Dec 20): now and then the end of a long breath is counted out loud on
// the beat, "Inhale for 8. … 5, 6, 7, 8" (or "4, 5, 6" for a 6-beat breath). Only on 6 and
// 8-beat breaths, never on a pose with a micro-cue, one per pose at most, every other chance
// and 15+ seconds apart so it stays occasional. When the counted breath ends the pose, the
// next pose's cue waits for the "8" and plays on the change instead of 3 beats early (see
// cueAfterCount), so that only happens when the next pose is long enough to hold its cue.
// Returns the breath index to count for each pose, or -1.
const COUNT_FROM = { 6: 4, 8: 5 };
const cueAfterCount = (f, i) => !!f.poses[i + 1] && f.counts?.[i] === f.breaths[i].length - 1;
function planCounts(f, bpm) {
  let n = 0;
  let last = -Infinity;
  return f.poses.map((p, i) => {
    if (f.micro?.[i]) return -1;
    const segs = f.breaths[i];
    // A later breath first: the first one starts under the pose's own cue, which can run long.
    const ok = (sg, k) => COUNT_FROM[sg.len] && (k < segs.length - 1 || !f.poses[i + 1] || f.poses[i + 1].holdBeats >= 8);
    const later = segs.findIndex((sg, k) => k > 0 && ok(sg, k));
    const k = later > 0 ? later : segs.findIndex(ok);
    if (k < 0 || ((segs[k].start - last) * 60) / bpm < 15 || n++ % 2) return -1;
    last = segs[k].start;
    return k;
  });
}

// Plays the count clips (count-5…count-8, read fast so each fits in a beat) right on their
// beats. Skipped when the tempo is too quick for the clips, when the phone's built-in voice is
// standing in, or when something is still being said as the count would start.
async function sayCount(seg) {
  if (settings.voice === "off" || !COUNT_FROM[seg.len]) return;
  const seq = voiceSeq;
  const c = audio();
  const nums = [];
  for (let n = COUNT_FROM[seg.len]; n <= seg.len; n++) nums.push(n);
  const bufs = await Promise.all(nums.map((n) => clip(`count-${n}`)));
  if (seq !== voiceSeq || pausedAt !== null || !c || c.state !== "running" || bufs.some((b) => !b)) return;
  if (Math.max(...bufs.map((b) => b.duration)) > 60 / settings.bpm + 0.02) return;
  const now = performance.now();
  const at = nums.map((n) => c.currentTime + (startWall + (seg.start + n - 1) * beatMs() - now) / 1000);
  // If a cue is still running, start the count late ("6, 7, 8"), but never with fewer than 3
  // numbers on an 8-beat breath or 2 on a 6.
  const from = at.findIndex((t) => t >= c.currentTime + 0.05 && t >= voiceEnd);
  if (from < 0 || nums.length - from < nums.length - 1) return;
  bufs.forEach((b, k) => {
    if (k < from) return;
    const src = c.createBufferSource();
    src.buffer = b;
    src.connect(c.destination);
    src.start(at[k]);
    src.onended = () => (voiceSources = voiceSources.filter((s) => s !== src));
    voiceSources.push(src);
  });
  voiceEnd = Math.max(voiceEnd, at[at.length - 1] + bufs[bufs.length - 1].duration + 0.1);
}

function cueFor(i, { short = false, tiny = false } = {}) {
  const p = flow.poses[i];
  const seg = flow.breaths?.[i]?.[0];
  if (tiny && seg) return [line(`${seg.kind}-${poseKey(p)}`, `${BREATH_WORD[seg.kind][0]}, ${poseText(p)},`)];
  const { style = 1 } = flow.voice?.[i] || {};
  const lead = short ? null : flow.voice?.[i]?.lead || null;
  if (flow.micro?.[i] && seg) {
    if (style === 0 && !lead) return [line(`${seg.kind}-${poseKey(p)}`, `${BREATH_WORD[seg.kind][0]}, ${poseText(p)},`)];
    return [lead, { ...line(poseKey(p), `${poseText(p)}.`), tight: !!lead }, bareLine(seg, style)];
  }
  if (style === 0 && seg && !lead)
    return [lead, { ...line(`${seg.kind}-${poseKey(p)}`, `${BREATH_WORD[seg.kind][0]}, ${poseText(p)},`), tight: !!lead }, { ...line(`for-${seg.len}`, `for ${seg.len}.`), tight: true }];
  return [lead, { ...line(poseKey(p), `${poseText(p)}.`), tight: !!lead }, breathLine(seg, style)];
}

const intentLine = (n) => {
  const t = INTENTIONS[settings.intention]?.[n];
  return t ? { key: `intent-${settings.intention}-${n}`, text: t } : null;
};
const line = (key, text) => ({ key, text });
const outroLine = () => line(`outro-${settings.intention in OUTROS ? settings.intention : "none"}`, OUTROS[settings.intention] || OUTROS.none);
const introLine = () => line(`intro-${settings.intention in INTROS ? settings.intention : "none"}`, INTROS[settings.intention] || INTROS.none);

// Fetch and decode every clip this flow can play, so cues start on time.
function preloadVoice() {
  if (settings.voice === "off" || !flow) return;
  [introLine().key, outroLine().key, "breath-note", startLine(flow.poses[0]).key, "begin", "namaste", "word-inhale", "word-exhale", "breathe-word-inhale", "breathe-word-exhale", ...[0, 1, 2].map((n) => intentLine(n)?.key)].filter(Boolean).forEach(clip);
  const keys = new Set();
  flow.poses.forEach((p, i) => {
    [...cueFor(i), ...cueFor(i, { short: true }), ...cueFor(i, { tiny: true })].forEach((x) => x && keys.add(x.key));
    flow.breaths[i].forEach((sg) => keys.add(breathLine(sg, flow.voice[i].style).key));
    Object.values(flow.micro?.[i] || {}).forEach((x) => keys.add(x.key));
    const k = flow.counts?.[i] ?? -1;
    if (k >= 0) for (let n = COUNT_FROM[flow.breaths[i][k].len]; n <= flow.breaths[i][k].len; n++) keys.add(`count-${n}`);
  });
  keys.forEach(clip);
}

// ---------- practice: stats, ratings, favorites (saved on this phone) ----------
const store = {
  get: (k) => JSON.parse(localStorage.getItem(k) || "[]"),
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};
const HISTORY = "sundial-history";
const FAVS = "sundial-favorites";
const stepsOf = (f) => f.poses.map((p) => ({ id: p.id, side: p.side ?? null, round: p.round ?? 1, rounds: p.rounds ?? 1, holdBeats: p.holdBeats }));
const flowFromSteps = (steps, key) => {
  const poses = steps.filter((st) => model.poses[st.id]).map((st) => ({ ...model.poses[st.id], ...st }));
  return { key, poses, totalBeats: poses.reduce((a, p) => a + p.holdBeats, 0) };
};
const isFav = (key) => store.get(FAVS).some((f) => f.key === key);
const flowTitle = (f) => {
  const n = f.poses.length;
  const middle = f.poses.slice(Math.floor(n * 0.25), Math.ceil(n * 0.8));
  const score = (p) => (DIFF[p.difficulty] ?? 0) * 10 + (p.side ? 3 : 0) + (p.level === "up" ? 2 : 0) + p.holdBeats / 16;
  const peak = [...(middle.length ? middle : f.poses)].sort((a, b) => score(b) - score(a))[0];
  return `${peak?.name ?? "Sundial"} flow`;
};
const DIFF = { beginner: 0, intermediate: 1, advanced: 2 };
const INTENTION_NAMES = { little: "Little things", letgo: "Let stress go", gratitude: "Gratitude", strength: "Inner strength" };

function toggleFav() {
  const favs = store.get(FAVS);
  const at = favs.findIndex((f) => f.key === flow.key);
  if (at >= 0) favs.splice(at, 1);
  else
    favs.unshift({
      key: flow.key,
      title: flowTitle(flow),
      savedAt: Date.now(),
      minutes: Math.round((flow.totalBeats * 60) / settings.bpm / 60),
      level: settings.level,
      bpm: settings.bpm,
      intention: settings.intention,
      steps: stepsOf(flow),
    });
  store.set(FAVS, favs);
  syncHearts();
  renderPractice();
}

function syncHearts() {
  const on = flow && isFav(flow.key);
  for (const id of ["fav-preview", "fav-done"]) {
    $(id).setAttribute("aria-pressed", String(on));
  }
  $("fav-preview").textContent = on ? "♥" : "♡";
  $("fav-done").textContent = on ? "♥ Saved to favorites" : "♡ Save to favorites";
}

function rate(value) {
  const hist = store.get(HISTORY);
  const last = hist[hist.length - 1];
  if (!last || last.key !== flow.key) return;
  last.rating = last.rating === value ? 0 : value;
  store.set(HISTORY, hist);
  const favs = store.get(FAVS);
  const fav = favs.find((f) => f.key === flow.key);
  if (fav) {
    fav.rating = last.rating;
    store.set(FAVS, favs);
  }
  $("rate-up").setAttribute("aria-pressed", String(last.rating === 1));
  $("rate-down").setAttribute("aria-pressed", String(last.rating === -1));
}

function recordDone() {
  const hist = store.get(HISTORY);
  const full = (flow.totalBeats * 60) / settings.bpm;
  hist.push({ key: flow.key, at: Date.now(), seconds: Math.round(Math.min(full, practicedMs / 1000)), poses: flow.poses.length, rating: 0 });
  store.set(HISTORY, hist);
  renderPractice();
}

function renderPractice() {
  const hist = store.get(HISTORY);
  const favs = store.get(FAVS);
  const weekAgo = Date.now() - 7 * 86400000;
  $("stat-done").textContent = hist.length;
  $("stat-week").textContent = hist.filter((h) => h.at >= weekAgo).length;
  $("stat-min").textContent = Math.round(hist.reduce((a, h) => a + h.seconds, 0) / 60);
  $("practice").hidden = hist.length === 0 && favs.length === 0;
  $("favs-wrap").hidden = favs.length === 0;
  $("favs").replaceChildren(
    ...favs.map((f) => {
      const li = document.createElement("li");
      li.innerHTML = `<button type="button" class="fav-open"><strong></strong><small></small></button>
        <button type="button" class="fav-del" aria-label="Remove from favorites">✕</button>`;
      li.querySelector("strong").textContent = f.title + (f.rating === 1 ? " 👍" : f.rating === -1 ? " 👎" : "");
      li.querySelector("small").textContent = [
        new Date(f.savedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        `${f.minutes} min`,
        f.level,
        f.bpm && `${f.bpm} BPM`,
        INTENTION_NAMES[f.intention],
      ].filter(Boolean).join(" · ");
      // A favorite plays back at the tempo and intention it was saved with (older favorites,
      // saved before Dec 20, keep whatever is set now).
      li.querySelector(".fav-open").onclick = () => {
        if (f.bpm) setBpm(f.bpm);
        if (f.intention) settings.intention = f.intention;
        save();
        syncChips();
        showPreview(flowFromSteps(f.steps, f.key));
      };
      li.querySelector(".fav-del").onclick = () => {
        store.set(FAVS, store.get(FAVS).filter((x) => x.key !== f.key));
        renderPractice();
      };
      return li;
    }),
  );
}

$("fav-preview").onclick = toggleFav;
$("fav-done").onclick = toggleFav;
$("rate-up").onclick = () => rate(1);
$("rate-down").onclick = () => rate(-1);
$("done-btn").onclick = () => {
  hush();
  keepAwake(false);
  show("setup");
};

$("generate").onclick = makeFlow;
$("reroll").onclick = makeFlow;
$("back").onclick = () => show("setup");

// ---------- player ----------
// Timing runs on the wall clock (performance.now), not the audio clock: iPhones freeze
// AudioContext time when Safari's audio is suspended or interrupted (e.g. by Spotify).
// The click track is optional and only follows the wall clock.
let ctx = null;
let startWall = 0;
let practicedMs = 0;
let spokenFor = -1;
let midSaid = false;
let introRun = 0;
let lastTick = 0;
let pausedAt = null;
let nextClick = 0;
let timer = null;
let raf = null;
let wakeLock = null;
let wakeVideo = null;
let awake = false;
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

// Keep the screen on the whole time the player is open, paused or not, until Stop (Rachel,
// Dec 20: the phone kept going to sleep mid-flow). The Wake Lock API is re-taken whenever the
// phone drops it, and a tiny silent looping video plays alongside, because home-screen web
// apps on iPhones before iOS 18.4 accept the lock but ignore it, while a playing video works.
async function keepAwake(on) {
  awake = on;
  if (!on) {
    wakeVideo?.pause();
    const lock = wakeLock;
    wakeLock = null;
    lock?.release?.().catch?.(() => {});
    return;
  }
  if (!wakeVideo) {
    wakeVideo = document.createElement("video");
    wakeVideo.src = "./awake.mp4";
    wakeVideo.muted = true;
    wakeVideo.loop = true;
    wakeVideo.playsInline = true;
    wakeVideo.setAttribute("playsinline", "");
    wakeVideo.setAttribute("muted", "");
    wakeVideo.setAttribute("aria-hidden", "true");
    wakeVideo.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0.01;pointer-events:none";
    document.body.append(wakeVideo);
  }
  wakeVideo.play().catch(() => {});
  if (document.visibilityState !== "visible" || (wakeLock && !wakeLock.released)) return;
  try {
    const lock = await navigator.wakeLock?.request("screen");
    if (!lock) return;
    if (!awake) return lock.release();
    wakeLock = lock;
    lock.addEventListener("release", () => {
      if (wakeLock === lock) wakeLock = null;
      if (awake) setTimeout(() => awake && keepAwake(true), 1000);
    });
  } catch {}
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

// Before the first pose (while the intro is spoken) the player shows a "Settle in" card
// and counts down the last 3 beats into the first pose.
function drawIntro() {
  if (shownPose !== -2) {
    shownPose = -2;
    $("now-name").textContent = "Settle in";
    $("now-sanskrit").textContent = IOS ? SILENT_HINT : "";
    $("now-side").textContent = "";
    $("now-breath").textContent = "";
    $("now-breath").dataset.seg = "";
    $("now-icon").src = "./img/sun.svg";
    $("now-icon").className = "fallback";
    $("now-icon").style.opacity = 1;
    $("fade-icon").style.opacity = 0;
    $("beats").replaceChildren();
    fillStep("step-prev", -1);
    fillStep("step-next", 0);
    fillStep("step-then", 1);
  }
  const left = Math.ceil(-beatFloat());
  const counting = Number.isFinite(left) && left <= 3;
  $("step-next").querySelector("small").textContent = !Number.isFinite(left) ? "after the intro" : counting ? `in ${left}` : `in ${fmt(Math.ceil((left * 60) / settings.bpm))}`;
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
  $("progress-bar").style.width = "0%";
  $("clock").textContent = `0:00 / ${fmt((flow.totalBeats * 60) / settings.bpm)}`;
}

function draw() {
  if (beatFloat() < 0) return drawIntro();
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
  const segs = flow.breaths[i];
  const segAt = segs.findLastIndex((sg) => sg.start <= b);
  const seg = segs[Math.max(0, segAt)];
  if ($("now-breath").dataset.seg !== `${i}:${segAt}`) {
    $("now-breath").dataset.seg = `${i}:${segAt}`;
    $("now-breath").textContent = `${BREATH_LABEL[seg.kind]} · ${seg.len} beats`;
    $("now-breath").dataset.breath = seg.kind;
    // Say each new breath after the first (the pose cue covers that one). It has to finish
    // before the next pose is announced (3 beats before the change), so when "Inhale for 4."
    // won't fit it says just "Inhale.", and 2-beat breaths are too quick to say at all.
    // Poses with a micro-cue (see planMicro) play it on its breath with no breath word at all.
    if (segAt === 0 && flow.micro?.[i]?.[0]) {
      // An intention planned on the first breath follows the pose cue.
      const beatSec = 60 / settings.bpm;
      const room = (p.holdBeats - (flow.poses[i + 1] ? 3 : 0)) * beatSec;
      say([flow.micro[i][0]], { queue: true, fit: room });
    }
    if (segAt > 0 && seg.len >= 4) {
      const beatSec = 60 / settings.bpm;
      const fit = (segAt === segs.length - 1 && flow.poses[i + 1] ? seg.len - 3 : seg.len) * beatSec;
      const breath = breathLine(seg, flow.voice[i].style);
      const bare = bareLine(seg, flow.voice[i].style);
      const room = (flow.starts[i] + p.holdBeats - seg.start - (flow.poses[i + 1] ? 3 : 0)) * beatSec;
      const plan = flow.micro?.[i];
      if (plan?.[segAt]) say([plan[segAt]], { queue: true, fit: room });
      else if (plan?.[segAt + 1]) {
        // stay quiet: the micro-cue comes on the next breath
      } else if (plan) say([bare], { queue: true, fit });
      else say([breath], { queue: true, fit }).then((r) => r < 0 && say([bare], { queue: true, fit }));
    }
    // Counts are lined up a beat and a half ahead, after this breath's own line is scheduled.
    if (flow.counts?.[i] === segAt && COUNT_FROM[seg.len]) {
      const mark = `${i}:${segAt}`;
      const wait = startWall + (seg.start + COUNT_FROM[seg.len] - 2.5) * beatMs() - performance.now();
      setTimeout(() => $("now-breath").dataset.seg === mark && sayCount(seg), Math.max(0, wait));
    }
  }
  const left = p.holdBeats - within;
  const counting = Boolean(flow.poses[i + 1]) && left <= 3;
  const fadeBeats = Math.min(3, p.holdBeats - 1);
  const fade = flow.poses[i + 1] ? Math.min(1, Math.max(0, (beatFloat() - (flow.starts[i] + p.holdBeats - fadeBeats)) / fadeBeats)) : 0;
  $("fade-icon").style.opacity = fade;
  $("now-icon").style.opacity = 1 - fade;
  if (flow.poses[i + 1]) $("step-next").querySelector("small").textContent = counting ? `in ${left}` : `in ${left} beats`;
  $("step-next").classList.toggle("soon", counting);
  if (i > 0 && spokenFor !== i && within <= 1 && cueAfterCount(flow, i - 1)) {
    // The last pose ended on a spoken count, so this pose's cue comes now, right after the "8".
    spokenFor = i;
    const beatSec = 60 / settings.bpm;
    const fit = flow.poses[i + 1] ? (p.holdBeats - within - 3) * beatSec - 0.2 : Infinity;
    const opts = { queue: true, latest: beatSec, fit };
    say(cueFor(i, { short: true }), opts).then((r) => r < 0 && say(cueFor(i, { tiny: true })));
  }
  if (counting && spokenFor !== i + 1 && !cueAfterCount(flow, i)) {
    spokenFor = i + 1;
    // The cue has until the one after it starts (3 beats before the next change), so a long
    // lead-in like "Now transition to" only plays when the coming pose is long enough to
    // hold it; quick poses get the short cue, and the quickest just "Inhale, Cat,". Wait for a breath cue to finish, but never
    // more than a beat: the pose name matters most.
    const beatSec = 60 / settings.bpm;
    const fit = flow.poses[i + 2] ? (flow.poses[i + 1].holdBeats + left - 3) * beatSec - 0.2 : Infinity;
    const opts = { queue: true, latest: beatSec, fit };
    say(cueFor(i + 1), opts)
      .then((r) => (r < 0 ? say(cueFor(i + 1, { short: true }), opts) : r))
      .then((r) => r < 0 && say(cueFor(i + 1, { tiny: true })));
  }
  const intent = INTENTIONS[settings.intention];
  if (intent && !midSaid && b >= flow.totalBeats / 2 && !counting) {
    midSaid = true;
    say([intentLine(1)], { queue: true });
  }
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
  const n = performance.now();
  if (pausedAt === null && n > startWall) practicedMs += Math.min(2000, n - lastTick);
  lastTick = n;
  schedule();
  if (document.hidden || pausedAt !== null) return;
  draw();
}

function jumpTo(i) {
  i = Math.max(0, Math.min(flow.poses.length - 1, i));
  const now = pausedAt ?? performance.now();
  if (beatFloat() < 0) {
    introRun++;
    hush();
  }
  startWall = now - flow.starts[i] * beatMs();
  nextClick = flow.starts[i];
  shownPose = -1;
  draw();
}

async function start() {
  keepAwake(true);
  flow.breaths = planBreaths(flow, settings.bpm);
  flow.voice = planVoice(flow);
  flow.micro = planMicro(flow, settings.bpm);
  flow.counts = planCounts(flow, settings.bpm);
  $("now-breath").dataset.seg = "";
  audio();
  spokenFor = 0;
  midSaid = false;
  const intent = INTENTIONS[settings.intention];
  $("intention-line").hidden = !intent;
  $("intention-line").textContent = intent ? intent[0] : "";
  preloadVoice();
  show("player");
  $("player").classList.remove("finished");
  $("done").hidden = true;
  pausedAt = null;
  shownPose = -1;
  // With the voice on, a short intro about the intention plays first and the flow
  // starts when it ends. Until then startWall sits far ahead (the intro card shows).
  const talking = settings.voice !== "off";
  startWall = talking ? performance.now() + 3600e3 : performance.now() + 400;
  if (talking) {
    const run = ++introRun;
    say([introLine(), line("breath-note", BREATH_NOTE), startLine(flow.poses[0]), breathLine(flow.breaths?.[0]?.[0], flow.voice?.[0]?.style)]).then((secs) => {
      if (run !== introRun || pausedAt !== null || beatFloat() >= 0) return;
      startWall = performance.now() + Math.max(400, secs * 1000 + 300);
    });
  }
  practicedMs = 0;
  lastTick = performance.now();
  nextClick = 0;
  clearInterval(timer);
  timer = setInterval(tick, 50);
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(loop);
  $("pause").textContent = "❚❚";
}

function stop() {
  clearInterval(timer);
  cancelAnimationFrame(raf);
}

function finish() {
  stop();
  if ($("player").classList.contains("finished")) return;
  $("player").classList.add("finished");
  recordDone();
  say([outroLine(), line("namaste", "Namaste.")]);
  // Let the screen sleep again a minute after the flow ends (the closing talk is ~30 s).
  setTimeout(() => $("player").classList.contains("finished") && keepAwake(false), 60000);
  $("now-breath").textContent = "";
  syncHearts();
  $("rate-up").setAttribute("aria-pressed", "false");
  $("rate-down").setAttribute("aria-pressed", "false");
  $("done").hidden = false;
  $("countdown").hidden = true;
  $("fade-icon").style.opacity = 0;
  $("now-icon").style.opacity = 1;
  $("now-icon").src = "./img/sun.svg";
  $("now-icon").className = "fallback";
  $("now-name").textContent = "Namaste 🙏";
  $("now-sanskrit").textContent = "Flow complete";
  $("now-side").textContent = "";
  $("beats").replaceChildren();
  $("progress-bar").style.width = "100%";
}

$("start").onclick = start;
$("stop").onclick = () => {
  introRun++;
  hush();
  stop();
  keepAwake(false);
  show("preview");
};
$("pause").onclick = () => {
  if (pausedAt === null) {
    hush();
    pausedAt = performance.now();
    $("pause").textContent = "▶";
  } else {
    const inIntro = beatFloat() < 0;
    startWall += performance.now() - pausedAt;
    pausedAt = null;
    if (inIntro) {
      introRun++;
      startWall = performance.now() + 3000;
      say(cueFor(0));
    }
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
$("next").onclick = () => jumpTo(beatFloat() < 0 ? 0 : poseAt(currentBeat()) + 1);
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
    keepAwake(true);
  }
});

// ---------- boot ----------
if (IOS) $("silent-hint").hidden = false;

// Offline: sw.js keeps the app and the chosen voice's clips on the phone (see sw.js), so
// flows work with weak or no signal. The voice downloads once in the background (~14 MB).
function cacheVoice() {
  if (settings.voice === "off") return;
  navigator.serviceWorker?.ready.then((reg) => reg.active?.postMessage({ type: "cache-voice", voice: settings.voice })).catch(() => {});
}
if ("serviceWorker" in navigator && location.hostname !== "localhost") {
  navigator.serviceWorker.register("./sw.js").then(cacheVoice).catch(() => {});
}
const data = await fetch("./data.json").then((r) => r.json());
model = train(data);
initLibrary({ poses: data.poses, show, listen, hush, silentHint: IOS });
renderPractice();
