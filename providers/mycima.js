const TMDB_KEY = "1c29a5198ee1854bd5eb45dbe8d17d92";
const TMDB = "https://api.themoviedb.org/3";

const BASE = "https://vid.mycima.cc";

// Optional Cloudflare-clearing proxy. vid.mycima.cc is fronted by Cloudflare, which only
// challenges non-browser clients (Node.js fetch gets 403; curl/Python/OkHttp pass), so
// leaving this empty is normally fine. If a request ever is challenged, point this at a
// proxy exposing POST /fetch {url, method, headers, body} -> {status, ok, body}.
// Only *.my-cima.net / *.mycima.cc requests go through it; embed hosts stay direct.
const PROXY = "";

const UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const HEADERS = {
  "User-Agent": UA,
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
};

const log = (...a) => console.log("[MyCima]", ...a);

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

const hostOf = (url) => {
  const m = String(url || "").match(/^https?:\/\/([^/:?#]+)/i);
  return m ? m[1].toLowerCase() : "";
};

const originOf = (url) => {
  const m = String(url || "").match(/^(https?:\/\/[^/?#]+)/i);
  return m ? m[1] : "";
};

const unescapeHtml = (s) =>
  String(s || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");

const cleanText = (s) =>
  unescapeHtml(String(s || "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

const pad2 = (n) => (n < 10 ? "0" : "") + n;

const AR_DIACRITICS = /[\u064B-\u0652\u0640]/g;
const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(AR_DIACRITICS, "")
    .replace(/[\u0623\u0625\u0622\u0671]/g, "\u0627") // أ إ آ ٱ -> ا
    .replace(/\u0649/g, "\u064a") // ى -> ي
    .replace(/\u0629/g, "\u0647") // ة -> ه
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, "");

const isDirect = (url) => /\.(mp4|m3u8|mpd|mkv|webm)$/i.test(String(url || "").split("?")[0]);

/* ------------------------------------------------------------------ */
/* http                                                                */
/* ------------------------------------------------------------------ */

let blocked = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function viaProxy(url, method, body, headers) {
  try {
    const res = await fetch(PROXY.replace(/\/+$/, "") + "/fetch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url,
        method,
        headers: Object.assign({}, HEADERS, headers || {}),
        body: body == null ? null : String(body),
      }),
    });
    const data = await res.json();
    return {
      ok: !!data.ok,
      status: data.status || 0,
      url: data.url || url,
      text: data.body || "",
      error: data.error,
    };
  } catch (err) {
    return { ok: false, status: 0, url, text: "", error: "proxy: " + (err && err.message) };
  }
}

const useProxy = (url) => PROXY && /(^|\.)(my-cima\.net|mycima\.cc)$/i.test(hostOf(url));

async function httpGet(url, headers) {
  if (useProxy(url)) return viaProxy(url, "GET", null, headers);
  try {
    const res = await fetch(url, { headers: Object.assign({}, HEADERS, headers || {}) });
    const text = await res.text();
    return { ok: !!res.ok, status: res.status, url: res.url || url, text: text || "" };
  } catch (err) {
    return { ok: false, status: 0, url, text: "", error: err && err.message };
  }
}

async function httpPost(url, body, headers) {
  if (useProxy(url)) return viaProxy(url, "POST", body, headers);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: Object.assign({}, HEADERS, headers || {}),
      body,
    });
    const text = await res.text();
    return { ok: !!res.ok, status: res.status, url: res.url || url, text: text || "" };
  } catch (err) {
    return { ok: false, status: 0, url, text: "", error: err && err.message };
  }
}

function isChallenge(r) {
  if (!r) return false;
  if (r.status !== 403 && r.status !== 503) return false;
  return /just a moment|\u0644\u062d\u0638\u0629|challenge-platform|__cf_chl|cf-mitigated|attention required|checking your browser/i.test(
    r.text || ""
  );
}

/* ------------------------------------------------------------------ */
/* TMDB                                                                */
/* ------------------------------------------------------------------ */

async function tmdbInfo(tmdbId, mediaType) {
  const type = mediaType === "tv" ? "tv" : "movie";
  let d = {};
  try {
    const res = await fetch(
      `${TMDB}/${type}/${tmdbId}?api_key=${TMDB_KEY}&append_to_response=alternative_titles,translations`
    );
    d = await res.json();
  } catch (err) {
    return { titles: [], year: null };
  }
  if (!d || d.success === false) {
    try {
      const res = await fetch(`${TMDB}/${type}/${tmdbId}?api_key=${TMDB_KEY}&append_to_response=alternative_titles,translations`);
      d = await res.json();
    } catch (err) {
      return { titles: [], year: null };
    }
  }
  const push = (arr, v) => {
    const s = String(v || "").trim();
    if (s && arr.indexOf(s) < 0) arr.push(s);
  };
  const titles = [];
  push(titles, d.title || d.name);
  push(titles, d.original_title || d.original_name);
  // The site is Arabic: try Arabic translations right after the original titles.
  const arabic = [];
  const other = [];
  for (const t of (d.translations || {}).translations || []) {
    const data = t.data || {};
    const name = data.title || data.name;
    if (t.iso_639_1 === "ar") push(arabic, name);
    else push(other, name);
  }
  for (const t of arabic) push(titles, t);
  for (const t of other) push(titles, t);
  for (const t of (d.alternative_titles || {}).results || []) push(titles, t.title);
  const year = parseInt(String(d.first_air_date || d.release_date || "").slice(0, 4), 10) || null;
  return { titles, year };
}

/* ------------------------------------------------------------------ */
/* Arabic ordinal helpers (seasons / episodes)                         */
/* ------------------------------------------------------------------ */

const SEASON_WORD = [
  "",
  "\u0627\u0644\u0627\u0648\u0644", // الاول
  "\u0627\u0644\u062b\u0627\u0646\u064a", // الثاني
  "\u0627\u0644\u062b\u0627\u0644\u062b", // الثالث
  "\u0627\u0644\u0631\u0627\u0628\u0639", // الرابع
  "\u0627\u0644\u062e\u0627\u0645\u0633", // الخامس
  "\u0627\u0644\u0633\u0627\u062f\u0633", // السادس
  "\u0627\u0644\u0633\u0627\u0628\u0639", // السابع
  "\u0627\u0644\u062b\u0627\u0645\u0646", // الثامن
  "\u0627\u0644\u062a\u0627\u0633\u0639", // التاسع
  "\u0627\u0644\u0639\u0627\u0634\u0631", // العاشر
];

const ORDINAL_WORDS = {
  "\u0627\u0644\u0627\u0648\u0644": 1, "\u0627\u0644\u0627\u0648\u0644\u0649": 1, "\u0627\u0644\u0627\u0648\u0644\u064a": 1,
  "\u0627\u0644\u0627\u0648\u0644\u064a": 1, "\u0627\u0644\u062d\u0627\u062f\u064a": 1, "\u0627\u0644\u0627\u0648\u0644\u0649": 1,
  "\u0627\u0644\u062b\u0627\u0646\u064a": 2, "\u0627\u0644\u062b\u0627\u0646\u064a\u0647": 2, "\u0627\u0644\u062b\u0627\u0646\u064a\u0629": 2,
  "\u0627\u0644\u062b\u0627\u0644\u062b": 3, "\u0627\u0644\u062b\u0627\u0644\u062b\u0647": 3, "\u0627\u0644\u062b\u0627\u0644\u062b\u0629": 3,
  "\u0627\u0644\u0631\u0627\u0628\u0639": 4, "\u0627\u0644\u0631\u0627\u0628\u0639\u0647": 4, "\u0627\u0644\u0631\u0627\u0628\u0639\u0629": 4,
  "\u0627\u0644\u062e\u0627\u0645\u0633": 5, "\u0627\u0644\u062e\u0627\u0645\u0633\u0647": 5, "\u0627\u0644\u062e\u0627\u0645\u0633\u0629": 5,
  "\u0627\u0644\u0633\u0627\u062f\u0633": 6, "\u0627\u0644\u0633\u0627\u062f\u0633\u0647": 6, "\u0627\u0644\u0633\u0627\u062f\u0633\u0629": 6,
  "\u0627\u0644\u0633\u0627\u0628\u0639": 7, "\u0627\u0644\u0633\u0627\u0628\u0639\u0647": 7, "\u0627\u0644\u0633\u0627\u0628\u0639\u0629": 7,
  "\u0627\u0644\u062b\u0627\u0645\u0646": 8, "\u0627\u0644\u062b\u0627\u0645\u0646\u0647": 8, "\u0627\u0644\u062b\u0627\u0645\u0646\u0629": 8,
  "\u0627\u0644\u062a\u0627\u0633\u0639": 9, "\u0627\u0644\u062a\u0627\u0633\u0639\u0647": 9, "\u0627\u0644\u062a\u0627\u0633\u0639\u0629": 9,
  "\u0627\u0644\u0639\u0627\u0634\u0631": 10, "\u0627\u0644\u0639\u0627\u0634\u0631\u0647": 10, "\u0627\u0644\u0639\u0627\u0634\u0631\u0629": 10,
};

function ordinalValue(word) {
  const w = norm(word);
  if (!w) return null;
  if (/^\d+$/.test(w)) return parseInt(w, 10);
  return ORDINAL_WORDS[w] || null;
}

function parseSeason(title) {
  const m = String(title || "").match(/\u0627\u0644\u0645\u0648\u0633\u0645\s+(\S+)(?:\s+(\S+))?/);
  if (!m) return 1;
  if (/^\d+$/.test(m[1])) return parseInt(m[1], 10);
  const base = ordinalValue(m[1]);
  if (base && m[2] && norm(m[2]) === "\u0639\u0634\u0631") return base + 10;
  return base || 1;
}

function parseEpisode(title) {
  const t = String(title || "");
  const m = t.match(/\u0627\u0644\u062d\u0644\u0642\u0629\s*(\d+)/);
  if (m) return parseInt(m[1], 10);
  const m2 = t.match(/\u0627\u0644\u062d\u0644\u0642\u0629\s+(\S+)/);
  if (m2) return ordinalValue(m2[1]);
  return null;
}

const siteYear = (title) => {
  const ys = String(title || "").match(/\b(19\d{2}|20\d{2})\b/g);
  return ys ? parseInt(ys[ys.length - 1], 10) : null;
};

/* ------------------------------------------------------------------ */
/* site search (search.php, falls back to ajax-search.php)             */
/* ------------------------------------------------------------------ */

function parseWatchLinks(html) {
  const out = [];
  const seen = new Set();
  const add = (vid, title) => {
    const t = cleanText(title || "");
    if (!vid || !t || seen.has(vid)) return;
    seen.add(vid);
    out.push({ vid, title: t });
  };
  let m;
  const re = /<a[^>]*href="[^"]*watch\.php\?vid=([A-Za-z0-9]+)"[^>]*title="([^"]*)"/gi;
  while ((m = re.exec(html))) add(m[1], m[2]);
  if (!out.length) {
    // ajax-search.php list items: <li data-video-id="...">...<img alt="TITLE">...</li>
    const re2 = /<li[^>]*data-video-id="([^"]+)"[^>]*>([\s\S]*?)<\/li>/gi;
    while ((m = re2.exec(html))) {
      const inner = m[2];
      const tm = inner.match(/alt="([^"]*)"/i) || inner.match(/<a[^>]*>([\s\S]*?)<\/a>/i);
      add(m[1], tm ? tm[1] : inner);
    }
  }
  return out;
}

async function siteSearch(query) {
  if (blocked) return [];
  const r = await httpGet(BASE + "/search.php?keywords=" + encodeURIComponent(query), { Referer: BASE + "/" });
  if (isChallenge(r)) {
    blocked = true;
    log("blocked by Cloudflare challenge on search:", r.status);
    return [];
  }
  if (r.ok && (r.text || "").length > 5000) return parseWatchLinks(r.text);
  // search.php is empty for plain single words/phrases like "Victorian Psycho";
  // ajax-search.php handles those (exact title substrings only), so use it as fallback.
  const a = await httpPost(BASE + "/ajax-search.php", "queryString=" + encodeURIComponent(query), {
    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    "X-Requested-With": "XMLHttpRequest",
    "Referer": BASE + "/",
    "Origin": BASE,
  });
  if (isChallenge(a)) {
    blocked = true;
    log("blocked by Cloudflare challenge on search:", a.status);
    return [];
  }
  return a.ok ? parseWatchLinks(a.text) : [];
}

async function searchForItem(queries, matcher) {
  const pool = [];
  const seen = new Set();
  const add = (res) => {
    for (const r of res || []) {
      if (seen.has(r.vid)) continue;
      seen.add(r.vid);
      pool.push(r);
    }
  };
  // Ask a few title variants at once: one round trip instead of one per variant
  // (VyseTV gives a plugin 17 s of network time, so round trips matter).
  for (let i = 0; i < queries.length; i += 4) {
    const batch = queries.slice(i, i + 4);
    const results = await Promise.all(batch.map((q) => siteSearch(q).catch(() => [])));
    for (const res of results) add(res);
    const hit = matcher(pool);
    if (hit) return hit;
    if (blocked) break;
  }
  return matcher(pool);
}

/* ------------------------------------------------------------------ */
/* title matching                                                      */
/* ------------------------------------------------------------------ */

function titleLenMatch(nt, wanted) {
  let len = 0;
  for (const q of wanted) if (q.length >= 3 && nt.indexOf(q) >= 0 && q.length > len) len = q.length;
  return len;
}

function pickMovie(pool, titles, year) {
  const wanted = titles.map(norm).filter((q) => q.length >= 3);
  let best = null;
  let bestScore = -1;
  for (const r of pool) {
    const nt = norm(r.title);
    if (!nt) continue;
    if (/\u0627\u0644\u062d\u0644\u0642\u0647|^.*\u0645\u0633\u0644\u0633\u0644|\u0627\u0646\u0645\u064a|\u0628\u0631\u0646\u0627\u0645\u062c/.test(nt)) continue;
    const len = titleLenMatch(nt, wanted);
    if (!len) continue;
    const y = siteYear(r.title);
    if (year && y && Math.abs(y - year) > 1) continue;
    let score = len;
    if (year && y === year) score += 100;
    if (nt.indexOf("\u0641\u064a\u0644\u0645") >= 0) score += 20;
    if (nt.indexOf("\u0645\u062a\u0631\u062c\u0645") >= 0) score += 5; // prefer subtitled over dubbed
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  return best;
}

function pickEpisode(pool, titles, season, episode) {
  const wanted = titles.map(norm).filter((q) => q.length >= 3);
  let best = null;
  let bestScore = -1;
  for (const r of pool) {
    const nt = norm(r.title);
    if (!/\u0627\u0644\u062d\u0644\u0642\u0647\d/.test(nt)) continue;
    const len = titleLenMatch(nt, wanted);
    if (!len) continue;
    if (parseSeason(r.title) !== season || parseEpisode(r.title) !== episode) continue;
    // Prefer a title that names the season explicitly ("الموسم الاول") over one that
    // only implies it ("اللعبة 4 الحلقة 11").
    const explicitSeason = /الموسم/.test(norm(r.title)) ? 5 : 0;
    const score = len + explicitSeason;
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* play page -> server list                                            */
/* ------------------------------------------------------------------ */

function parsePlayPage(html) {
  const servers = [];
  const seen = new Set();
  const re = /<li([^>]*)>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = re.exec(html || ""))) {
    const attrs = m[1];
    const de = attrs.match(/data-embed="([^"]*)"/i);
    if (!de) continue;
    const embed = unescapeHtml(de[1]);
    const srcM = embed.match(/src=['"]([^'"]+)['"]/i);
    if (!srcM) continue;
    const url = srcM[1].trim();
    if (!/^https?:/i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const label = cleanText((m[2].match(/<strong>([\s\S]*?)<\/strong>/i) || [])[1]) || hostOf(url) || "Server";
    servers.push({ label, url });
  }
  if (!servers.length) {
    const re2 = /<iframe[^>]*src=['"]([^'"]+)['"]/gi;
    while ((m = re2.exec(html || ""))) {
      const url = m[1].trim();
      if (!/^https?:/i.test(url) || seen.has(url)) continue;
      seen.add(url);
      servers.push({ label: hostOf(url) || "Server", url });
    }
  }
  return servers;
}

/* ------------------------------------------------------------------ */
/* packed JS unpacker                                                  */
/* ------------------------------------------------------------------ */

function extractPackerCall(html) {
  const text = String(html || "");
  const idx = text.search(/eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e/);
  if (idx < 0) return null;
  const open = text.indexOf("(", idx);
  if (open < 0) return null;
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

function unpackPackedJs(html) {
  const call = extractPackerCall(html);
  if (!call) return null;
  try {
    const fn = new Function("return (" + call + ")");
    const res = fn();
    return typeof res === "string" ? res : null;
  } catch (err) {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* stream url extraction                                               */
/* ------------------------------------------------------------------ */

const STREAM_PATTERNS = [
  /sources\s*:\s*\[\s*\{[^}]*?file\s*:\s*['"]([^'"]+)['"]/i,
  /["']?file["']?\s*:\s*['"](https?:[^'"]+)['"]/i,
  /(https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*)/i,
  /(https?:\/\/[^"'\s<>]+\.mp4[^"'\s<>]*)/i,
];

function extractStreamUrl(code) {
  const text = String(code || "");
  for (const re of STREAM_PATTERNS) {
    const m = text.match(re);
    if (m && m[1]) {
      let u = m[1].replace(/\\\//g, "/").trim();
      if (u.indexOf("//") === 0) u = "https:" + u;
      if (/^https?:\/\//i.test(u)) return u;
    }
  }
  return null;
}

function parseHlsLinks(code) {
  const text = String(code || "");
  const m = text.match(/links\s*=\s*(\{[\s\S]*?\})\s*[;,]/);
  if (m) {
    try {
      const obj = JSON.parse(m[1]);
      if (obj && typeof obj === "object") return obj;
    } catch (err) {}
  }
  const out = {};
  const re = /"(hls\d?|sd|hd|file)"\s*:\s*"([^"]+)"/gi;
  let mm;
  while ((mm = re.exec(text))) out[mm[1]] = mm[2].replace(/\\\//g, "/");
  return out;
}

/* ------------------------------------------------------------------ */
/* per-host extractors                                                 */
/* ------------------------------------------------------------------ */

// StreamHG player domains used by hgcloud.to / hglink.to
const STREAMHG_PLAYERS = ["audinifer.com"];

function hlsQualityFromText(text) {
  let max = 0;
  const re = /RESOLUTION=\d+x(\d+)/g;
  let m;
  while ((m = re.exec(String(text || "")))) max = Math.max(max, parseInt(m[1], 10));
  if (!max) return "Auto";
  if (max >= 900) return "1080p";
  if (max >= 650) return "720p";
  if (max >= 450) return "480p";
  if (max >= 330) return "360p";
  return "Auto";
}

// One request checks an HLS URL and reads its RESOLUTION: { ok, quality } / { ok:false } for a
// page that is not a playlist / { err:true } when the request itself failed.
async function probeHls(url, headers) {
  try {
    const res = await fetch(url, {
      headers: Object.assign({}, headers || {}, { Range: "bytes=0-4095" }),
    });
    if (res.status !== 200 && res.status !== 206) return { err: true };
    const text = typeof res.text === "function" ? String((await res.text()) || "") : "";
    if (!/#EXTM3U/.test(text)) return { ok: false };
    return { ok: true, quality: hlsQualityFromText(text) };
  } catch (err) {
    return { err: true };
  }
}

async function resolveMoly(url, label, streamTitle, out) {
  const r = await httpGet(url, { Referer: BASE + "/" });
  if (!r.ok) return false;
  let file = extractStreamUrl(r.text);
  if (!file) {
    const unpacked = unpackPackedJs(r.text);
    if (unpacked) file = extractStreamUrl(unpacked);
  }
  if (!file) return false;
  const headers = { "User-Agent": UA, Referer: r.url || url, Origin: originOf(r.url || url) };
  const stream = mkStream(label, file, streamTitle, headers, "Auto");
  if (/\.(m3u8|txt)(\?|$)/i.test(file)) {
    const p = await probeHls(file, headers);
    if (p.ok === false) return false;
    if (p.ok) {
      stream.quality = p.quality;
      stream._checked = true;
    }
  }
  out.push(stream);
  return true;
}

async function resolveMixdrop(url, label, streamTitle, out) {
  const r = await httpGet(url, { Referer: BASE + "/" });
  if (!r.ok) return false;
  const unpacked = unpackPackedJs(r.text);
  const code = unpacked || r.text;
  let target = (code.match(/MDCore\.wurl\s*=\s*["']([^"']+)["']/) || [])[1];
  if (!target || !/^\/\/|^https?:/i.test(target.trim())) {
    target = (code.match(/MDCore\.(?:wurl|furl)\s*=\s*["']([^"']+)["']/) || [])[1];
  }
  if (!target || target.trim() === "") target = extractStreamUrl(code);
  if (!target) return false;
  target = target.trim();
  if (target.indexOf("//") === 0) target = "https:" + target;
  if (!/^https?:/i.test(target)) return false;
  out.push(mkStream(label, target, streamTitle, { "User-Agent": UA, Referer: r.url || url }, "Auto"));
  return true;
}

async function resolveStreamHg(url, label, streamTitle, out) {
  let r = await httpGet(url, { Referer: BASE + "/" });
  if (!r.ok) return false;
  let pageUrl = r.url || url;

  if (/Loading\.\.\./i.test(r.text) && /main\.js/i.test(r.text)) {
    // The loader page hops to the StreamHG player on a rotating domain; try the known player hosts.
    const idM = String(pageUrl).match(/\/e\/([A-Za-z0-9]+)/);
    const id = idM ? idM[1] : null;
    if (id) {
      for (const h of STREAMHG_PLAYERS) {
        const cand = `https://${h}/e/${id}`;
        const r2 = await httpGet(cand, { Referer: pageUrl });
        if (r2.ok && r2.text && r2.text.length > 500 && /jwplayer|links\s*=|hls/i.test(r2.text)) {
          r = r2;
          pageUrl = r2.url || cand;
          break;
        }
      }
    }
  }

  const unpacked = unpackPackedJs(r.text);
  const code = unpacked || r.text;
  const links = parseHlsLinks(code);
  const headers = { "User-Agent": UA, Referer: pageUrl, Origin: originOf(pageUrl) };

  const cands = [];
  const add = (u) => {
    if (!u) return;
    let v = String(u).trim();
    if (v.indexOf("//") === 0) v = "https:" + v;
    if (!/^https?:/i.test(v) || cands.indexOf(v) >= 0) return;
    cands.push(v);
  };
  const abs = (u) => {
    if (!u) return null;
    try {
      return new URL(u, pageUrl).toString();
    } catch (err) {
      return null;
    }
  };
  add(abs(links.hls4));
  add(links.hls2);
  add(links.hls3);
  add(extractStreamUrl(code));

  for (const file of cands) {
    const stream = mkStream(label, file, streamTitle, headers, "Auto");
    if (/\.(m3u8|txt)(\?|$)/i.test(file)) {
      const p = await probeHls(file, headers);
      if (p.ok === false) continue;
      if (p.ok) {
        stream.quality = p.quality;
        stream._checked = true;
      }
    } else if (!(await playable(stream))) continue;
    out.push(stream);
    return true;
  }
  return false;
}

async function resolveGeneric(url, label, streamTitle, out) {
  const r = await httpGet(url, { Referer: BASE + "/" });
  if (!r.ok) return false;
  let file = extractStreamUrl(r.text);
  if (!file) {
    const unpacked = unpackPackedJs(r.text);
    if (unpacked) file = extractStreamUrl(unpacked);
  }
  if (!file) {
    const links = parseHlsLinks(r.text);
    file = links.hls2 || links.hls3 || null;
  }
  if (!file) return false;
  const headers = { "User-Agent": UA, Referer: r.url || url, Origin: originOf(r.url || url) };
  const stream = mkStream(label, file, streamTitle, headers, "Auto");
  if (/\.(m3u8|txt)(\?|$)/i.test(file)) {
    const p = await probeHls(file, headers);
    if (p.ok === false) return false;
    if (p.ok) {
      stream.quality = p.quality;
      stream._checked = true;
    }
  }
  out.push(stream);
  return true;
}

// Never let one dead embed host (DNS blackhole, hung TLS) eat the whole time budget:
// runtimes like VyseTV give a plugin ~17 s of network time.
function withTimeout(promise, ms) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve(false);
      }
    }, ms);
    Promise.resolve(promise)
      .then((v) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(v);
        }
      })
      .catch(() => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(false);
        }
      });
  });
}

async function resolveServer(server, streamTitle, out) {
  const url = server.url;
  const host = hostOf(url);
  const label = server.label || host || "Server";

  if (isDirect(url)) {
    out.push(mkStream(label, url, streamTitle, { "User-Agent": UA }, "Auto"));
    return true;
  }
  if (/mixdrop|mxdrop|mrdrop/i.test(host)) return resolveMixdrop(url, label, streamTitle, out);
  if (/vidmoly|vidspeeds|listeamed/i.test(host)) return resolveMoly(url, label, streamTitle, out);
  if (/hgcloud|hglink|audinifer|streamhg|hgvip|hgplay/i.test(host)) return resolveStreamHg(url, label, streamTitle, out);
  return resolveGeneric(url, label, streamTitle, out);
}

/* ------------------------------------------------------------------ */
/* stream objects                                                      */
/* ------------------------------------------------------------------ */

function mkStream(label, url, streamTitle, headers, quality) {
  return {
    name: `MyCima - ${label}`,
    title: streamTitle,
    url,
    quality: quality || "Auto",
    size: "Unknown",
    headers: headers || { "User-Agent": UA },
    provider: "mycima",
  };
}

// First bytes of the link with the headers the player will send: HLS playlist, MP4/MKV, MPEG-TS or WebM.
// Uses res.text() rather than arrayBuffer(): some plugin runtimes (VyseTV's fetch) only have text().
async function playable(stream) {
  if (stream && stream._checked) return true;
  try {
    const res = await fetch(stream.url, {
      headers: Object.assign({}, stream.headers || {}, { Range: "bytes=0-511" }),
    });
    if (res.status !== 200 && res.status !== 206) return false;
    const cl = parseInt((res.headers && res.headers.get && res.headers.get("content-length")) || "0", 10);
    if (res.status === 200 && cl > 2000000) return false;
    let head = "";
    if (typeof res.text === "function") head = String((await res.text()) || "").slice(0, 64);
    else if (typeof res.arrayBuffer === "function") {
      head = String.fromCharCode.apply(null, Array.from(new Uint8Array(await res.arrayBuffer()).slice(0, 16)));
    } else return false;
    const t = head.replace(/^\uFEFF/, "").replace(/^\s+/, "");
    if (t.indexOf("#EXTM3U") === 0) return true;
    if (head.indexOf("ftyp") >= 0 && head.indexOf("ftyp") <= 16) return true; // MP4/M4V
    if (head.charCodeAt(0) === 0x1a && head.charCodeAt(1) === 0x45) return true; // Matroska / WebM
    if (head.charCodeAt(0) === 0x47) return true; // MPEG-TS
    return false;
  } catch (err) {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* getStreams                                                          */
/* ------------------------------------------------------------------ */

async function getStreams(tmdbId, mediaType = "movie", seasonNum = null, episodeNum = null) {
  const isMovie = mediaType !== "tv";
  const s = seasonNum || 1;
  const e = episodeNum || 1;
  log(`tmdb=${tmdbId} type=${mediaType}${isMovie ? "" : ` S${s}E${e}`}`);

  try {
    const { titles, year } = await tmdbInfo(tmdbId, mediaType);
    if (!titles.length) return [];
    const title = titles[0];
    log(`tmdb: "${title}" (${year || "?"})`);

    let item = null;

    if (isMovie) {
      const matcher = (pool) => pickMovie(pool, titles, year);
      const names = titles.slice(0, 4);
      const queries = [];
      for (const t of names) {
        queries.push(t);
        if (year) queries.push(`${t} ${year}`);
      }
      item = await searchForItem(queries, matcher);
    } else {
      const seasonLabel = s >= 1 && s < SEASON_WORD.length ? SEASON_WORD[s] : String(s);
      const matcher = (pool) => pickEpisode(pool, titles, s, e);
      const names = titles.slice(0, 3);
      // The site's search answers some word combinations and not others, so try the
      // variants that work in practice side by side ("X الموسم الاول الحلقة 1" for
      // Latin titles, "X الموسم الاول" for Arabic ones, then the bare title).
      const queries = [];
      for (const t of names) {
        queries.push(`${t} \u0627\u0644\u0645\u0648\u0633\u0645 ${seasonLabel} \u0627\u0644\u062d\u0644\u0642\u0629 ${e}`);
        queries.push(`${t} \u0627\u0644\u0645\u0648\u0633\u0645 ${seasonLabel}`);
        queries.push(t);
      }
      item = await searchForItem(queries, matcher);
      if (!item && !blocked) {
        const more = [];
        for (const t of names.slice(0, 2)) {
          more.push(`${t} \u0627\u0644\u062d\u0644\u0642\u0629 ${e}`);
          more.push(`${t} \u0627\u0644\u0645\u0648\u0633\u0645 ${s} \u0627\u0644\u062d\u0644\u0642\u0629 ${e}`);
        }
        item = await searchForItem(more, matcher);
      }
    }

    if (blocked) {
      log("site is behind a Cloudflare challenge; cannot fetch pages from the plugin runtime");
      return [];
    }
    if (!item) {
      log("not found on MyCima");
      return [];
    }
    log(`matched: "${item.title}" (${item.vid})`);

    const play = await httpGet(`${BASE}/play.php?vid=${item.vid}`, { Referer: `${BASE}/watch.php?vid=${item.vid}` });
    if (isChallenge(play)) {
      blocked = true;
      log("Cloudflare challenge on play page:", play.status);
      return [];
    }
    if (!play.ok) return [];

    const servers = parsePlayPage(play.text);
    if (!servers.length) {
      log("no servers on play page");
      return [];
    }
    log(`servers: ${servers.length} (${servers.map((x) => x.label).join(", ")})`);

    const streamTitle = isMovie ? `${title}${year ? ` (${year})` : ""}` : `${title} S${pad2(s)}E${pad2(e)}`;
    const out = [];
    await Promise.all(servers.map((sv) => withTimeout(resolveServer(sv, streamTitle, out), 7000)));

    const seen = new Set();
    const unique = [];
    for (const x of out) {
      if (x.url && !seen.has(x.url)) {
        seen.add(x.url);
        unique.push(x);
      }
    }
    const ok = await Promise.all(unique.map(playable));
    const streams = unique.filter((_, i) => ok[i]);
    log(`streams: ${streams.length} of ${unique.length} play`);
    return streams;
  } catch (err) {
    log(`error: ${err && err.message}`);
    return [];
  }
}

module.exports = { getStreams };
