const assert = require("assert");
// NOTE: vid.mycima.cc sits behind Cloudflare, which answers Node.js fetch() with
// "403 Just a moment". Run this inside Nuvio, or stub global.fetch with a client
// Cloudflare accepts (curl/Python/browser TLS); plain `node tests/mycima.test.js`
// cannot reach the site.
const { getStreams } = require("../providers/mycima.js");

const cases = [
  ["Inception 2010 (movie, English title)", 27205, "movie", null, null],
  ["Victorian Psycho 2026 (movie, verified mixdrop/vidmoly/hgcloud)", 1379486, "movie", null, null],
  ["Breaking Bad S1E1 (series, season/episode title match)", 1396, "tv", 1, 1],
  ["Breaking Bad S5E16 (series, later season)", 1396, "tv", 5, 16],
  ["The Night Was Completely Ruined 2026 (Arabic title match)", 1693535, "movie", null, null],
  ["House of the Dragon S1E1 (series)", 94997, "tv", 1, 1],
];

(async () => {
  let failed = 0;
  for (const [label, id, type, s, e] of cases) {
    try {
      const streams = await getStreams(id, type, s, e);
      assert(streams.length > 0, "no streams");
      assert(streams.every((x) => /^https?:/.test(x.url)), "non-http url");
      assert(streams.every((x) => x.provider === "mycima"), "missing provider tag");
      console.log("PASS", label, `(${streams.length} streams)`);
    } catch (err) {
      failed++;
      console.log("FAIL", label, "-", err.message);
    }
  }
  process.exit(failed ? 1 : 0);
})();
