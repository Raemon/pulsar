// Builds the home screen's cached reel clips (public/reel-cache/N.json): the
//   first 20 seconds of the longest rhythm chain of each of the top runs, as
//   recorded render state that src/game/cachedReel.ts plays without a re-sim.
//   Each clip's soundtrack goes beside it (N.mp3), rendered offline from the
//   same re-sim, for the title screen to play faintly under the clip.
//
// A replay only re-sims faithfully on the build that recorded it, so each run
//   is captured on its own commit: a temporary git worktree, its own Vite dev
//   server, and headless Chromium driving scripts/reel-cache/captureInPage.js.
//   Replays come from the production API.
//
// Usage: node scripts/reel-cache/build.mjs   (needs ffmpeg on PATH)
//
// To change the runs, edit RUNS. Each commit must re-sim its run without a
//   checkpoint divergence before the end of the clip — check with the
//   "firstDiv" this prints, which must be null or past startFrame + clip.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const API = "https://playpulsar.com";
const SECONDS = 20;
// Frames are merged down to this rate: recordings from 120Hz screens would
//   otherwise double the file for frames a 60Hz display never shows.
const OUTPUT_FPS = 60;
const PORT = 5297;
// Audio capture opens this many recorded frames before the clip, so drones and
//   loops already running at its first frame are sounding there too.
const AUDIO_PREROLL_FRAMES = 300;
// The soundtrack runs this far past the clip's last frame, fading out, to
//   cover the veil's fade to black.
const AUDIO_TAIL_SECONDS = 1;

// The top runs by peak rhythm whose replays re-sim faithfully, each with
//   the commit that recorded it (found by trying every commit at that run's
//   replay format version).
const RUNS = [
  { id: 596, commit: "e21bce7" },
  { id: 556, commit: "1236913" },
  { id: 538, commit: "020c22b" },
  { id: 613, commit: "6e71e63^" },
];

// Game fields that are not what the screen shows: the shell around the game,
//   audio, input, the leaderboard, and the replay machinery itself.
const SKIP_ROOTS = [
  "canvas", "ctx", "input", "localInput", "sound", "recorder", "replayPlayer", "titleReel",
  "highlightClip", "highlightLoop", "leaderboardRows", "leaderboardAllRows", "leaderboardTopPilots",
  "neighborhoodFetch", "killedSnapshots", "paradeEntries", "killTally", "lastRunReplay", "runSummary",
  "waveEvents", "starfield",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const waitForServer = async (url) => {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await sleep(500);
  }
  throw new Error(`dev server at ${url} never came up`);
};

const openPage = async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  // Nothing may advance the sim but the capture itself.
  await page.addInitScript(() => { window.requestAnimationFrame = () => 1; });
  await page.route(/\/api\/(highscores|replays)/, async (route) => {
    const u = new URL(route.request().url());
    const r = await fetch(API + u.pathname + u.search);
    await route.fulfill({ status: r.status, body: Buffer.from(await r.arrayBuffer()), headers: { "content-type": "application/json" } });
  });
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForFunction(() => !!window.__game);
  return { browser, page };
};

// The run's longest chain, read off the recording's own checkpoint samples.
const findChain = (page, id) => page.evaluate(async (id) => {
  const A = await import("/src/game/replayApi.ts");
  const F = await import("/src/game/replayFormat.ts");
  const cps = (await F.decodeReplay(await A.fetchReplay(id))).checkpoints;
  let best = null, start = null, peak = 0;
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i].beatCombo;
    if (c > 0) {
      if (start === null) { start = i; peak = 0; }
      peak = Math.max(peak, c);
      if (!best || peak > best.peak) best = { startFrame: cps[start].frame, peak };
    } else start = null;
  }
  return best;
}, id);

const firstDivergence = (page) => page.evaluate(() => {
  const d = window.__game.replayPlayer?.divergences ?? [];
  return d[0]?.frame ?? null;
});

// Merge consecutive frames until each carries at least 1/OUTPUT_FPS of time.
//   Later field values win; particle births and integration steps concatenate.
const downsample = (frames) => {
  const out = [];
  let acc = null;
  for (const f of frames) {
    if (!acc) acc = { d: {}, t: 0 };
    for (const [id, fields] of Object.entries(f.d)) acc.d[id] = { ...(acc.d[id] ?? {}), ...fields };
    acc.t += f.t;
    if (f.u) acc.u = [...(acc.u ?? []), ...f.u];
    if (f.p) acc.p = [...(acc.p ?? []), ...f.p];
    // A little under a full 60th, so a pair of 120Hz or 144Hz frames counts.
    if (acc.t >= 0.8 / OUTPUT_FPS) {
      acc.t = Math.round(acc.t * 1e5) / 1e5;
      out.push(acc);
      acc = null;
    }
  }
  if (acc) out.push(acc);
  return out;
};

const writeSoundtrackMp3 = (cap, dir, index) => {
  const wav = join(dir, "clip.wav");
  writeFileSync(wav, Buffer.from(cap.audio, "base64"));
  execFileSync("ffmpeg", [
    "-y", "-loglevel", "error", "-ss", String(cap.audioStart), "-t", String(cap.audioSeconds + AUDIO_TAIL_SECONDS), "-i", wav,
    // Mono and modest: it is only ever heard low-passed and far off.
    "-af", `afade=t=out:st=${cap.audioSeconds}:d=${AUDIO_TAIL_SECONDS}`, "-ac", "1", "-b:a", "64k",
    join(ROOT, `public/reel-cache/${index}.mp3`),
  ]);
  rmSync(wav);
};

// index.html picks a clip by number; keep its count and the files matching RUNS.
const syncClipCount = () => {
  const html = join(ROOT, "index.html");
  writeFileSync(html, readFileSync(html, "utf8").replace(/var CLIPS = \d+;/, `var CLIPS = ${RUNS.length};`));
  for (const f of readdirSync(join(ROOT, "public/reel-cache"))) {
    if (Number(f.split(".")[0]) >= RUNS.length) rmSync(join(ROOT, "public/reel-cache", f));
  }
};

const names = new Map();
const pilotName = async (id, version) => {
  if (!names.has(version)) {
    const body = await (await fetch(`${API}/api/highscores?mode=reel&v=${version}`)).json();
    names.set(version, new Map(body.scores.map((r) => [r.id, r.name])));
  }
  return names.get(version).get(id) ?? "Pilot";
};

const captureSrc = readFileSync(join(ROOT, "scripts/reel-cache/captureInPage.js"), "utf8").replace(/^[\s\S]*?async function/, "async function");
mkdirSync(join(ROOT, "public/reel-cache"), { recursive: true });

for (const [index, run] of RUNS.entries()) {
  const dir = mkdtempSync(join(tmpdir(), "reel-cache-"));
  execFileSync("git", ["worktree", "add", "--detach", dir, run.commit], { cwd: ROOT, stdio: "ignore" });
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  const server = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], { cwd: dir, stdio: "ignore", detached: true });
  try {
    await waitForServer(`http://localhost:${PORT}/`);
    const { browser, page } = await openPage();
    const chain = await findChain(page, run.id);
    // A second before the chain's first sampled hit, so it opens at rhythm 0.
    const startFrame = Math.max(0, chain.startFrame - 60);
    const cap = await page.evaluate(([src, args]) => (0, eval)(`(${src})`)(args), [captureSrc, { id: run.id, startFrame, seconds: SECONDS, skipRoots: SKIP_ROOTS, prerollFrames: AUDIO_PREROLL_FRAMES }]);
    const firstDiv = await firstDivergence(page);
    const version = Number(execFileSync("git", ["show", `${run.commit}:src/game/replayFormat.ts`], { cwd: ROOT }).toString().match(/REPLAY_FORMAT_VERSION = (\d+)/)[1]);
    const doc = {
      v: 1,
      run: { id: run.id, name: await pilotName(run.id, version), peak: chain.peak, startFrame },
      w: cap.w,
      h: cap.h,
      nodes: cap.nodes,
      combos: cap.combos,
      frames: downsample(cap.frames),
      audio: `/reel-cache/${index}.mp3`,
    };
    writeFileSync(join(ROOT, `public/reel-cache/${index}.json`), JSON.stringify(doc));
    writeSoundtrackMp3(cap, dir, index);
    console.log(JSON.stringify({ index, id: run.id, commit: run.commit, startFrame, peak: chain.peak, recordedFrames: cap.frames.length, frames: doc.frames.length, firstDiv, rhythm: [cap.combos[0], cap.combos.at(-1)] }));
    await browser.close();
  } finally {
    try { process.kill(-server.pid); } catch {}
    execFileSync("git", ["worktree", "remove", "--force", dir], { cwd: ROOT, stdio: "ignore" });
  }
}
syncClipCount();
