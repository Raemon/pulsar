import type { Game } from "../Game";
import { Alien } from "../Alien";
import { Asteroid, isPhasedKind } from "../Asteroid";
import { Bullet } from "../Bullet";
import { Canister } from "../Canister";
import { Comet } from "../Comet";
import { Gem } from "../Gem";
import { ParticleSystem, type Particle } from "../Particle";
import { Pulsar } from "../Pulsar";
import { Shard } from "../Shard";
import { Ship } from "../Ship";
import { SoundwaveRadiator } from "../SoundwaveRadiator";
import { Trail } from "../Trail";
import { HighlightTimeline } from "./highlightTimeline";
import { LaserBeam } from "./laserShot";

// A cached title-reel clip: twenty seconds of a top run's longest rhythm chain,
//   recorded as the state the renderer draws rather than as inputs to re-sim.
//   It plays the moment it arrives — no catch-up from frame 0 — and is drawn by
//   the game's own renderer. See scripts/reel-cache/ for how clips are made.
//
// Format: every object the recorded Game fields reach has an id and a class
//   name (`nodes`). Each frame lists, per id, only the fields that changed.
//   Id 0 is the Game itself.
export type CachedReelClip = {
  v: 1;
  run: { id: number; name: string; peak: number; startFrame: number };
  w: number;
  h: number;
  nodes: Record<string, string>;
  combos: number[];
  frames: CachedReelFrame[];
  // The clip's soundtrack (an mp3 beside the json), its t=0 at frames[0].
  audio?: string;
};

type Encoded =
  | number
  | string
  | boolean
  | null
  | { "#": number }
  | { "@": string }
  | { "[": Encoded[]; t?: string }
  | { n: string }
  | { "~": 1 };

type CachedReelFrame = {
  d: Record<string, Record<string, Encoded>>;
  // The recorded frame's dt, in seconds.
  t: number;
  // Particles born this frame, with their state as the frame ended:
  //   [x, y, vx, vy, life, maxLife, size, hue, shrink, drag].
  p?: number[][];
  // The dts the sim integrated particles with this frame.
  u?: number[];
};

const CLASSES: Record<string, { prototype: object }> = {
  Alien, Asteroid, Bullet, Canister, Comet, Gem, ParticleSystem, Pulsar, Shard, Ship,
  SoundwaveRadiator, Trail, HighlightTimeline, LaserBeam,
};

// Game fields the clip carries but must not take over: they steer the title
//   screen's own flow (start, calibration, leaderboard, settings), not what is
//   drawn.
const KEEP_LIVE = /^(state|w|h|dpr|startPending|settingsOpen|debugMode|betaMode|runSeed|hasSpawnedFirstLevel|beatIntensityRamp|titleReel)$|^(leaderboard|parade|replay|coreControls|intro|calibrat|controlsHint|pilotLog|aimHint|scoreSubmit|lastRunScore|showNeighborhood)/;

// Canvases an entity bakes in its constructor aren't in the clip (they're
//   pixels, not state); bake them once the entity's recorded fields are in.
type Bakeable = { sprite?: unknown; kind?: unknown; buildSprite?: () => unknown; buildWarbleBlurSprite?: (s: unknown) => unknown; warbleBlurSprite?: unknown };
const BAKE: Record<string, (o: Bakeable) => void> = {
  Asteroid: (a) => {
    a.sprite = a.buildSprite?.() ?? null;
    if (a.sprite && isPhasedKind(a.kind as Asteroid["kind"])) a.warbleBlurSprite = a.buildWarbleBlurSprite?.(a.sprite) ?? null;
  },
  Alien: (a) => { a.sprite = a.buildSprite?.(); },
};

const DELETE = Symbol("delete");
const SKIP = Symbol("skip");

const copyPlainData = (v: unknown, depth = 0): unknown => {
  if (v === null || typeof v !== "object") return typeof v === "function" ? SKIP : v;
  if (depth > 6) return SKIP;
  if (Array.isArray(v)) return v.map((x) => { const c = copyPlainData(x, depth + 1); return c === SKIP ? null : c; });
  if (ArrayBuffer.isView(v)) return (v as unknown as { slice: () => unknown }).slice();
  if (Object.getPrototypeOf(v) !== Object.prototype) return SKIP;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const c = copyPlainData(x, depth + 1);
    if (c !== SKIP) out[k] = c;
  }
  return out;
};

// This page load's clip. index.html picks one and starts the fetch before the
//   app's own scripts load, so by the time the title screen boots it is
//   usually already here. Every visit to the title screen opens on it.
export const pendingCachedClip = (): Promise<CachedReelClip | null> | null =>
  (window as unknown as { __reelCache?: Promise<CachedReelClip | null> }).__reelCache ?? null;

export class CachedReelPlayback {
  readonly clip: CachedReelClip;
  private readonly game: Game;
  private readonly objs = new Map<number, unknown>();
  private readonly unbaked: number[] = [];
  private readonly collectionRecords = new Map<number, Record<string, unknown>>();
  private readonly saved = new Map<string, unknown>();
  private readonly trailOwners = new Map<object, { x: number; y: number }>();
  private cursor = 0;
  private carry = 0;
  private played = 0;
  failed = false;

  constructor(game: Game, clip: CachedReelClip) {
    this.game = game;
    this.clip = clip;
    for (const frame of clip.frames) {
      for (const k of Object.keys(frame.d[0] ?? {})) {
        if (!KEEP_LIVE.test(k) && !this.saved.has(k)) this.saved.set(k, (game as unknown as Record<string, unknown>)[k]);
      }
    }
    game.replayLockedDims = { w: clip.w, h: clip.h, dpr: window.devicePixelRatio || 1 };
    game.resize();
    game.state = "replaying";
    try {
      this.applyFrame(clip.frames[0]);
    } catch (err) {
      this.restore();
      throw err;
    }
    this.cursor = 1;
  }

  // Recorded seconds played so far: where the soundtrack is, if it starts late.
  get elapsed(): number {
    return this.played + this.carry;
  }

  get done(): boolean {
    return this.cursor >= this.clip.frames.length;
  }

  // Advance by a tick of wall time, at the recording's own frame pacing.
  advance(liveDt: number) {
    this.carry = Math.min(this.carry + liveDt, 0.25);
    while (!this.done && this.carry >= this.clip.frames[this.cursor].t) {
      const frame = this.clip.frames[this.cursor++];
      this.carry -= frame.t;
      this.played += frame.t;
      this.applyFrame(frame);
    }
  }

  // Hand the title screen its own world back.
  restore() {
    const g = this.game as unknown as Record<string, unknown>;
    for (const [k, v] of this.saved) g[k] = v;
    this.game.replayLockedDims = null;
    this.game.resize();
  }

  private applyFrame(frame: CachedReelFrame) {
    const g = this.game as unknown as Record<string, unknown>;
    for (const [idText, fields] of Object.entries(frame.d)) {
      const id = Number(idText);
      if (id === 0) {
        for (const [k, v] of Object.entries(fields)) {
          if (KEEP_LIVE.test(k)) continue;
          const value = this.decode(v);
          if (value !== DELETE) g[k] = value;
        }
        continue;
      }
      const kind = this.clip.nodes[idText];
      if (kind === "Map" || kind === "Set") {
        this.applyCollection(id, kind, fields);
        continue;
      }
      const obj = this.obj(id) as Record<string, unknown>;
      for (const [k, v] of Object.entries(fields)) {
        const value = this.decode(v);
        if (value === DELETE) delete obj[k];
        else obj[k] = value;
      }
    }
    for (const id of this.unbaked.splice(0)) {
      const bake = BAKE[this.clip.nodes[String(id)]];
      try {
        bake?.(this.objs.get(id) as Bakeable);
      } catch {
        // A body that can't be baked draws without its sprite; the clip goes on.
      }
    }
    this.stepParticles(frame);
    this.stepTrails(frame.t);
  }

  private applyCollection(id: number, kind: "Map" | "Set", fields: Record<string, Encoded>) {
    const rec = this.collectionRecords.get(id) ?? {};
    for (const [k, v] of Object.entries(fields)) {
      if (v && typeof v === "object" && "~" in v) delete rec[k];
      else rec[k] = v;
    }
    this.collectionRecords.set(id, rec);
    const length = Number(rec.length ?? 0);
    if (kind === "Map") {
      const map = this.obj(id) as Map<unknown, unknown>;
      map.clear();
      for (let i = 0; i < length; i++) {
        const pair = rec[i] as [Encoded, Encoded] | undefined;
        if (pair) map.set(this.decode(pair[0]), this.decode(pair[1]));
      }
    } else {
      const set = this.obj(id) as Set<unknown>;
      set.clear();
      for (let i = 0; i < length; i++) set.add(this.decode(rec[i] as Encoded));
    }
  }

  private decode(v: Encoded): unknown {
    if (v === null || typeof v !== "object") return v;
    if ("#" in v) return this.obj(v["#"]);
    if ("@" in v) return (this.game as unknown as Record<string, unknown>)[v["@"]];
    if ("[" in v) {
      const items = v["["].map((x) => this.decode(x));
      if (!v.t) return items;
      const Typed = (globalThis as unknown as Record<string, new (a: unknown[]) => unknown>)[v.t];
      return Typed ? new Typed(items) : items;
    }
    if ("n" in v) return Number(v.n);
    return DELETE;
  }

  // The object behind an id, created the first time it is referenced. A class
  //   instance starts from a live instance's plain values, so a field this
  //   recording's build didn't have still reads as something sensible.
  private obj(id: number): unknown {
    const existing = this.objs.get(id);
    if (existing) return existing;
    const kind = this.clip.nodes[String(id)];
    let created: unknown;
    if (kind === "Map") created = new Map();
    else if (kind === "Set") created = new Set();
    else if (CLASSES[kind]) {
      created = Object.create(CLASSES[kind].prototype);
      Object.assign(created as object, this.defaults(kind));
      if (created instanceof ParticleSystem) created.particles = [];
    } else created = {};
    this.objs.set(id, created);
    if (BAKE[kind]) this.unbaked.push(id);
    return created;
  }

  // A live instance's plain data — scalars, and nested plain objects/arrays
  //   copied deep — so a field the recording's build didn't have (a newer
  //   renderer's state) reads as a fresh one rather than as undefined. Class
  //   instances are left out: sharing one with the title world would let the
  //   clip move it.
  private defaults(kind: string): Record<string, unknown> {
    const live = this.findLiveInstance(CLASSES[kind]);
    const out: Record<string, unknown> = {};
    if (!live) return out;
    for (const [k, v] of Object.entries(live)) {
      const copy = copyPlainData(v);
      if (copy !== SKIP) out[k] = copy;
    }
    return out;
  }

  private findLiveInstance(cls: { prototype: object }): object | null {
    for (const v of this.saved.values()) {
      if (v && typeof v === "object") {
        if (Object.getPrototypeOf(v) === cls.prototype) return v;
        if (Array.isArray(v)) {
          const hit = v.find((x) => x && Object.getPrototypeOf(x) === cls.prototype);
          if (hit) return hit;
        }
      }
    }
    return null;
  }

  private stepParticles(frame: CachedReelFrame) {
    const system = this.game.particles;
    if (!(system instanceof ParticleSystem)) return;
    for (const dt of frame.u ?? []) system.update(dt);
    for (const [x, y, vx, vy, life, maxLife, size, hue, shrink, drag] of frame.p ?? []) {
      const p: Particle = { pos: { x, y } as Particle["pos"], vel: { x: vx, y: vy } as Particle["vel"], life, maxLife, size, hue, shrink, drag };
      system.particles.push(p);
    }
  }

  // Trails keep their own history of where their owner has been; the clip sends
  //   each one once and they are fed the owner's position here, as the sim does,
  //   carried across the screen-wrap seam rather than reset by it.
  private stepTrails(dt: number) {
    const { w, h } = this.clip;
    const seen = new Set<object>();
    for (const obj of this.objs.values()) {
      const o = obj as { trail?: unknown; pos?: { x: number; y: number } };
      if (!(o.trail instanceof Trail) || !o.pos) continue;
      seen.add(o);
      const last = this.trailOwners.get(o);
      if (last) {
        const ox = Math.abs(o.pos.x - last.x) > w / 2 ? Math.sign(o.pos.x - last.x) * w : 0;
        const oy = Math.abs(o.pos.y - last.y) > h / 2 ? Math.sign(o.pos.y - last.y) * h : 0;
        if (ox || oy) o.trail.shift(ox, oy);
        o.trail.update(dt, o.pos.x, o.pos.y);
      }
      this.trailOwners.set(o, { x: o.pos.x, y: o.pos.y });
    }
    for (const o of [...this.trailOwners.keys()]) if (!seen.has(o)) this.trailOwners.delete(o);
  }
}
