// Runs inside a Pulsar page (any replay-format version) via page.evaluate.
//   Re-sims replay `id` to `startFrame`, then records `seconds` of recorded time of the
//   render-relevant Game state as a delta-encoded object graph:
//     nodes: every object/array reachable from the recorded Game fields gets an
//            id the first frame it is seen, with its class name;
//     frames[i]: { [id]: { field: value } } — only fields that changed.
//   Values: number | string | boolean | null | { "#": id } (reference) |
//           { "@": rootName } (a Game field that is not recorded, e.g. sound).
//   Numbers are rounded to 2 decimals — this is for drawing, not simulating.
async function captureInPage({ id, startFrame, seconds, skipRoots }) {
  const g = window.__game;
  const A = await import("/src/game/replayApi.ts");
  const L = await import("/src/game/lifecycle.ts");
  const U = await import("/src/game/gameUpdate.ts");
  const bytes = await A.fetchReplay(id);
  await L.startReplay(g, bytes);
  if (g.replayPlayer) g.replayPlayer.logDivergences = false;
  g.replayFastForwarding = true;
  for (let f = 0; f < startFrame; f++) if (!U.__stepReplayFrameForTest(g)) break;
  g.replayFastForwarding = false;

  const skip = new Set(skipRoots);
  const rootNames = Object.keys(g).filter((k) => !skip.has(k) && !k.endsWith("El") && typeof g[k] !== "function");
  const excludedObjs = new Map();
  for (const k of Object.keys(g)) if (!rootNames.includes(k) && g[k] && typeof g[k] === "object") excludedObjs.set(g[k], k);

  const ids = new WeakMap();
  let nextId = 1;
  const nodes = {}; // id -> class name ("Object", "Array", "Map", "Set", or a class)
  const prev = new Map(); // id -> previous shallow record (JSON per field)
  const isOpaque = (v) =>
    (typeof Node !== "undefined" && v instanceof Node) ||
    (typeof CanvasRenderingContext2D !== "undefined" && v instanceof CanvasRenderingContext2D) ||
    (typeof OffscreenCanvas !== "undefined" && v instanceof OffscreenCanvas) ||
    (typeof ImageBitmap !== "undefined" && v instanceof ImageBitmap) ||
    (typeof AudioNode !== "undefined" && v instanceof AudioNode) ||
    (typeof AudioParam !== "undefined" && v instanceof AudioParam) ||
    (typeof Path2D !== "undefined" && v instanceof Path2D) ||
    (typeof CanvasGradient !== "undefined" && v instanceof CanvasGradient) ||
    (typeof Promise !== "undefined" && v instanceof Promise) ||
    v instanceof WeakMap || v instanceof WeakSet;
  const round = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : { n: String(n) });

  const encodeValue = (v, queue) => {
    if (v === null || v === undefined) return null;
    const t = typeof v;
    if (t === "number") return round(v);
    if (t === "string" || t === "boolean") return v;
    if (t === "function" || t === "symbol" || t === "bigint") return undefined;
    if (excludedObjs.has(v)) return { "@": excludedObjs.get(v) };
    if (isOpaque(v)) return undefined;
    if (Array.isArray(v)) return { "[": v.map((x) => { const e = encodeValue(x, queue); return e === undefined ? null : e; }) };
    if (ArrayBuffer.isView(v)) return { "[": Array.from(v, round), t: v.constructor.name };
    let id = ids.get(v);
    if (!id) {
      id = nextId++;
      ids.set(v, id);
      nodes[id] = v instanceof Map ? "Map" : v instanceof Set ? "Set" : (v.constructor && v.constructor.name) || "Object";
    }
    queue.push([id, v]);
    return { "#": id };
  };

  const shallow = (v, queue) => {
    const rec = {};
    if (v instanceof Map) {
      let i = 0;
      for (const [k, val] of v) { rec[i++] = [encodeValue(k, queue), encodeValue(val, queue)]; }
      rec.length = i;
    } else if (v instanceof Set) {
      let i = 0;
      for (const val of v) rec[i++] = encodeValue(val, queue);
      rec.length = i;
    } else {
      const frozen = LOCAL_FIELDS[nodes[ids.get(v)]];
      const known = prev.has(ids.get(v));
      for (const k of Object.keys(v)) {
        if (frozen && known && frozen.includes(k)) continue;
        if (v === g.particles && k === "particles") continue;
        const e = encodeValue(v[k], queue);
        if (e !== undefined) rec[k] = e;
      }
    }
    return rec;
  };

  // Fields that playback advances itself, so they are sent once, when the
  //   object is first seen, and never again.
  const LOCAL_FIELDS = { Trail: ["buf", "head", "count", "lastX", "lastY"] };
  // Particles: each is sent once, the frame it appears, with its state after
  //   that frame; playback integrates them with the dt the sim used.
  const seenParticles = new WeakSet();
  let particleDts = [];
  const realUpdate = g.particles.update;
  g.particles.update = function (dt) { particleDts.push(round(dt * 1e4) / 1e4); return realUpdate.call(this, dt); };
  const takeParticles = () => {
    const born = [];
    for (const p of g.particles.particles) {
      if (seenParticles.has(p)) continue;
      seenParticles.add(p);
      born.push([round(p.pos.x), round(p.pos.y), round(p.vel.x), round(p.vel.y), round(p.life), round(p.maxLife), round(p.size), round(p.hue), p.shrink ? 1 : 0, round(p.drag)]);
    }
    return born;
  };
  const frames = [];
  const captureFrame = () => {
    const delta = {};
    const seen = new Set();
    const queue = [];
    const rootRec = {};
    for (const k of rootNames) {
      const e = encodeValue(g[k], queue);
      if (e !== undefined) rootRec[k] = e;
    }
    const pending = [[0, rootRec, true]];
    while (queue.length || pending.length) {
      let id, rec;
      if (pending.length) { [id, rec] = pending.pop(); }
      else {
        const [qid, v] = queue.pop();
        if (seen.has(qid)) continue;
        seen.add(qid);
        id = qid; rec = shallow(v, queue);
      }
      const before = prev.get(id) || {};
      const changed = {};
      let any = false;
      for (const k of Object.keys(rec)) {
        const s = JSON.stringify(rec[k]);
        if (before[k] !== s) { changed[k] = rec[k]; before[k] = s; any = true; }
      }
      const frozen = LOCAL_FIELDS[nodes[id]] || [];
      for (const k of Object.keys(before)) if (!(k in rec) && !frozen.includes(k)) { changed[k] = { "~": 1 }; delete before[k]; any = true; }
      prev.set(id, before);
      if (any) delta[id] = changed;
    }
    // Forget nodes no longer reachable so a recycled object re-sends in full.
    for (const id of [...prev.keys()]) if (id !== 0 && !seen.has(id)) prev.delete(id);
    const born = takeParticles();
    const frame = { d: delta, t: lastDt };
    if (born.length) frame.p = born;
    if (particleDts.length) frame.u = particleDts;
    particleDts = [];
    frames.push(frame);
  };

  const combos = [];
  let lastDt = 1 / 60;
  captureFrame();
  combos.push(g.beatCombo);
  for (let elapsed = 0; elapsed < seconds; elapsed += lastDt) {
    if (!U.__stepReplayFrameForTest(g)) break;
    const pf = g.replayPlayer.payload.frames;
    lastDt = Math.round(pf[Math.min(g.replayPlayer.position(), pf.length) - 1][0] * 1e5) / 1e5;
    captureFrame();
    combos.push(g.beatCombo);
  }
  g.particles.update = realUpdate;
  return { nodes, frames, w: g.w, h: g.h, combos };
}
