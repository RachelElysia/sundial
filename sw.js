// Sundial's offline cache (Dec 21). scripts/deploy.sh stamps BUILD with a hash of the app,
// so a new deploy installs a new shell cache and drops the old one.
//
// - Shell (pages, code, data, icons): network first, so updates show up right away, with the
//   cached copy after 3 s or when offline.
// - Voice clips: one long-lived cache per voice, cache first. The page asks for the chosen
//   voice to be downloaded in the background ({ type: "cache-voice", voice }); this compares
//   voice/<voice>/index.json (clip text) and voice.txt (voice recipe) with the copies saved
//   last time and only fetches clips that are new or changed, so a re-recording doesn't mean
//   downloading all 14 MB again.
const BUILD = "2fb8b95e69";
const SHELL = `sundial-shell-${BUILD}`;
const VOICE = "sundial-voice";
const SHELL_FILES = ["./", "./index.html", "./app.js", "./generator.js", "./library.js", "./app.css", "./data.json", "./manifest.webmanifest", "./awake.mp4"];

self.addEventListener("install", (e) => {
  e.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await cache.addAll(SHELL_FILES.map((u) => new Request(u, { cache: "reload" })));
      const data = await (await cache.match("./data.json")).json();
      const art = new Set(data.poses.map((p) => p.icon).filter(Boolean));
      ["./img/sun.svg", "./img/icon-180.png", "./img/icon-192.png", "./img/icon-512.png"].forEach((x) => art.add(x));
      await Promise.all([...art].map((u) => cache.add(new Request(u, { cache: "reload" })).catch(() => {})));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("sundial-shell-") && k !== SHELL) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

const timeout = (ms) => new Promise((_, no) => setTimeout(no, ms));

async function networkFirst(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await Promise.race([fetch(req), timeout(3000)]);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = (await cache.match(req, { ignoreSearch: true })) || (req.mode === "navigate" && (await cache.match("./index.html")));
    if (hit) return hit;
    return fetch(req);
  }
}

async function cacheFirst(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.includes("/voice/") && url.pathname.endsWith(".mp3")) e.respondWith(cacheFirst(e.request, VOICE));
  else if (url.pathname.includes("/icons/") || url.pathname.includes("/img/")) e.respondWith(cacheFirst(e.request, SHELL));
  else e.respondWith(networkFirst(e.request));
});

const syncing = new Map();
async function cacheVoice(voice) {
  const cache = await caches.open(VOICE);
  const base = new URL(`./voice/${voice}/`, self.registration.scope);
  const [index, recipe] = await Promise.all([
    fetch(new URL("index.json", base), { cache: "no-store" }).then((r) => r.json()),
    fetch(new URL("voice.txt", base), { cache: "no-store" }).then((r) => r.text()),
  ]);
  const old = await cache.match(new URL("index.json", base)).then((r) => (r ? r.json() : {}));
  const oldRecipe = await cache.match(new URL("voice.txt", base)).then((r) => (r ? r.text() : ""));
  const all = recipe !== oldRecipe;
  const heard = new Set((await cache.keys()).map((r) => r.url).filter((u) => u.startsWith(base.href)).map((u) => u.slice(base.href.length, -4)));
  for (const key of Object.keys(old)) if (!(key in index) || all) await cache.delete(new URL(`${key}.mp3`, base));
  const have = new Set((await cache.keys()).map((r) => r.url));
  // The pose library's how-to clips (learn-*, ~14 MB a voice) aren't downloaded up front: each is kept
  // once it's been listened to, and only those are refreshed when their text changes.
  const wanted = (k) => !k.startsWith("learn-") || heard.has(k);
  const todo = Object.keys(index).filter((k) => wanted(k) && (all || old[k] !== index[k]));
  const need = todo.filter((k) => all || old[k] !== undefined || !have.has(new URL(`${k}.mp3`, base).href));
  for (let i = 0; i < need.length; i += 8) {
    await Promise.all(
      need.slice(i, i + 8).map(async (k) => {
        const u = new URL(`${k}.mp3`, base);
        const res = await fetch(u, { cache: "no-store" });
        if (res.ok) await cache.put(u, res);
      }),
    );
  }
  await cache.put(new URL("index.json", base), new Response(JSON.stringify(index)));
  await cache.put(new URL("voice.txt", base), new Response(recipe));
}

self.addEventListener("message", (e) => {
  const voice = e.data?.type === "cache-voice" && e.data.voice;
  if (!["female", "male"].includes(voice) || syncing.has(voice)) return;
  const job = cacheVoice(voice)
    .catch(() => {})
    .finally(() => syncing.delete(voice));
  syncing.set(voice, job);
  e.waitUntil?.(job);
});
