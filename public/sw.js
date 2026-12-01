// Bump this string on every deploy that changes the app shell. Changing it
// makes `activate` drop every older cache.
const CACHE_NAME = "fluence-cache-v8";

// Everything below is resolved against the worker's own location, never the
// domain root. On GitHub Pages the app is served from /<repo>/, so hardcoded
// "/..." paths would miss every file.
const BASE = new URL("./", self.location).pathname;

// Only truly static, rarely-changing files are precached. The HTML and the
// JS/CSS bundles are deliberately NOT in here: caching those with a
// stale-while-revalidate strategy is what made a refresh keep showing the old
// build (and, with it, stale data) until the second reload.
const PRECACHE_URLS = [
  "./manifest.json",
  "./icon-192.png",
  "./icon-512.png",
  "./fluence_logo.png",
].map((path) => new URL(path, self.location).href);

/** The app itself. All its screens are this one page (the rest is after the #). */
const PAGE_URL = new URL("./", self.location).href;
const isAppPage = (url) => url.pathname === BASE || url.pathname === `${BASE}index.html`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      // A whole copy of the app. "activate" throws the old one away, and a
      // phone without internet would be left with nothing.
      .then(() => fetch(PAGE_URL, { cache: "no-cache" }))
      .then(keepPage)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

// Vite emits content-hashed filenames under <base>/assets/, so those are
// immutable and safe to serve from cache forever.
const isImmutableAsset = (url) =>
  url.pathname.startsWith(`${BASE}assets/`) ||
  /\.(png|jpe?g|svg|webp|woff2?)$/.test(url.pathname);

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    // `cache: "no-cache"` forces a revalidation against the server rather than
    // letting the browser's own HTTP cache answer.
    //
    // Without it "network first" was a half-truth. GitHub Pages serves
    // index.html with `Cache-Control: max-age=600`, so for ten minutes after a
    // deploy the browser could satisfy this fetch from its own cache without
    // touching the network — returning HTML that names the previous bundle
    // hash. That bundle is under assets/, which is cache-first and immutable,
    // so it loaded happily from cache too. The result was a fully cached old
    // app on a good connection, with nothing in the SW to blame: every deploy
    // had a ten-minute window where a reload changed nothing.
    //
    // This still revalidates rather than re-downloads: an unchanged file comes
    // back 304 on its ETag and costs one round trip.
    const response = await fetch(request, { cache: "no-cache" });
    if (response && response.status === 200 && response.type === "basic") {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw err;
  }
}

/**
 * Saves the page for opening without internet, but only once every script and
 * style it asks for is saved too. The page alone opens as a white screen, and
 * it would replace a copy that works.
 */
async function keepPage(response) {
  if (!response.ok || response.type !== "basic") throw new Error("not the app page");
  const html = await response.text();
  const cache = await caches.open(CACHE_NAME);

  const parts = new Set(html.match(/assets\/[\w.-]+\.(?:js|css)/g));
  if (parts.size === 0) throw new Error("not the app page");
  const missing = [];
  await Promise.all(
    [...parts].map(async (part) => {
      const url = new URL(part, PAGE_URL).href;
      if (await cache.match(url)) return;
      const file = await fetch(url);
      if (!file.ok) throw new Error("a part is missing");
      const copy = file.clone();
      // To the end, and not only until it starts to arrive.
      await file.arrayBuffer();
      missing.push([url, copy]);
    })
  );
  try {
    await Promise.all(missing.map(([url, copy]) => cache.put(url, copy)));
    await cache.put(PAGE_URL, new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
  } catch {
    // Everything arrived, and only saving it failed. openApp needs to know the
    // difference, and browsers do not agree on the name of this error.
    throw Object.assign(new Error("could not save"), { downloaded: true });
  }
}

/** How long opening the app waits for a very slow connection. */
const OPEN_WAIT_MS = 5000;

/**
 * Opening the app.
 *
 * The new page is shown only once everything it needs has arrived (`kept`).
 * Right after a deploy on weak internet, the small page came at once, its big
 * script did not, and the screen stayed white although a good copy was on the
 * phone. Now that copy is shown, and also when the server is very slow or
 * answers with an error. The download goes on behind it, and the app checks for
 * a newer version by itself (see keepUpToDate in registerSW.ts).
 */
async function openApp(download, kept) {
  const saved = async () => (await caches.open(CACHE_NAME)).match(PAGE_URL);
  const slow = new Promise((resolve) => setTimeout(resolve, OPEN_WAIT_MS));
  // A phone with full storage cannot keep the new page. It must not stay on the
  // old one for ever because of that.
  const ready = kept.then(
    () => true,
    (err) => err?.downloaded === true
  );
  try {
    const response = await Promise.race([download, slow]);
    if (response && response.type !== "basic") return response;
    if (response?.ok && (await Promise.race([ready, slow]))) return response;
    return (await saved()) ?? (await download);
  } catch (err) {
    const copy = await saved();
    if (copy) return copy;
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.status === 200 && response.type === "basic") {
    cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Let everything cross-origin through untouched. Most importantly the
  // Supabase REST and realtime calls: caching those would serve stale scores.
  if (url.origin !== self.location.origin) return;
  if (!url.protocol.startsWith("http")) return;
  // Another project on the same github.io domain is none of our business.
  if (!url.pathname.startsWith(BASE)) return;
  // The app asking which version is newest (see newestPage in busy.ts). It wants
  // the server's answer or none, and saving that page here would replace the
  // one that works without internet.
  if (request.cache === "no-store") return;

  if (request.mode === "navigate" && isAppPage(url)) {
    // "no-cache" for the same reason as in networkFirst.
    const download = fetch(request, { cache: "no-cache" });
    // First in line for the answer, so it is copied before the page uses it up.
    const kept = download.then((response) => keepPage(response.clone()));
    event.waitUntil(kept.catch(() => undefined));
    event.respondWith(openApp(download, kept));
    return;
  }
  event.respondWith(isImmutableAsset(url) ? cacheFirst(request) : networkFirst(request));
});
