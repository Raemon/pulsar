import type { Game } from "../Game";
import type { Bullet } from "../Bullet";
import type { Ship } from "../Ship";
import type { Asteroid, AsteroidKind, AsteroidSize } from "../Asteroid";
import type { Alien } from "../Alien";
import { COMET_HALO_REACH, type Comet } from "../Comet";
import { TAU } from "../vec";
import { drawGlow } from "../glow";
import { ENTITY_CONFIG } from "./entityConfig";
import {
  WARP_MAX_CHARGE, WARP_SIZE_LADDER, warpChargeAt, warpChargeShowing, warpChargeToNext, warpSecondsSinceTierUp, warpVoiceKey, warpWavesAway,
} from "./warpCharge";
import { BEAT_GRID } from "./rhythmConstants";
import { enqueueBeatCue } from "./beatCues";
import type { Pos } from "../Sound";
import {
  type Wormhole,
  type LensBackdrop,
  type PortalShape,
  type Dive,
  renderPortalLens,
  renderBakedMouth,
  renderThroughPortal,
  spawnWormhole,
  portalLongAxis,
  lensScaleForMouth,
  planDiveInto,
  diveAt,
} from "./wormhole";

// The Warp Cannon upgrade. Each shot is a small flying wormhole — the same
// lens the departure and skip portals paint (renderPortalLens), its mouth the
// shot's hitbox, wobbling as it flies and shedding ripples behind it. It's
// held to charge (warpCharge.ts): the longer the hold, the bigger the pellet.
// Whatever it strikes falls into a portal torn open where the shot landed,
// exactly as the ship falls into a skip portal (renderThroughPortal), and the
// kill pays for the body plus every fragment it would have broken into — with
// none of a break-up's aftermath (killEffects). A pellet too small for a rock
// takes only a bite of it (warpBite).
//
// The swallowed body leaves play the frame it's struck. Its fall is ticked in
// the sim (so it's deterministic and replays); the body itself is held in
// game.warpedOut and climbs back out as a later wave starts — one wave on per
// tier the shot was charged to (warpWavesAway, warpReturn.ts). The shot's wobble and ripples are render-only.

// ── The bite ──────────────────────────────────────────────────────────────────
// A pellet swallows a rock whole only up to its tier's size: tier 0 takes a
// small, tier 1 a medium, and so on. A bigger rock loses a bite of the
// pellet's size and leaves ONE smaller rock behind — tier+1 steps down the
// ladder. Only kinds that break down the plain size ladder (Asteroid's
// splitRegular) can be bitten; every other swallowable body goes whole.
const BITEABLE_KINDS: ReadonlySet<AsteroidKind> = new Set<AsteroidKind>(["normal", "asteroidWithGem", "chime", "warble"]);

// `biteKind` is what falls in; the leftover keeps the rock's own kind, so a
// gem-bearer keeps its gem for the shot that finally breaks it.
export type WarpBite = { bite: AsteroidSize; biteKind: AsteroidKind; leftover: AsteroidSize };

// null = the shot swallows `a` whole.
export const warpBite = (a: Asteroid, shot: Bullet): WarpBite | null => {
  if (!BITEABLE_KINDS.has(a.kind)) return null;
  const size = WARP_SIZE_LADDER.indexOf(a.size);
  const cap = shot.warpCharge;
  if (size <= cap) return null;
  const biteKind = a.kind === "asteroidWithGem" ? "normal" : a.kind;
  return { bite: WARP_SIZE_LADDER[cap], biteKind, leftover: WARP_SIZE_LADDER[size - cap - 1] };
};

// ── The shot ──────────────────────────────────────────────────────────────────
// Seconds a fresh shot takes to tear fully open off the muzzle.
const TEAR_OPEN_SEC = 0.08;
// The wake: a ripple is shed every RIPPLE_EVERY seconds where the shot is, and
// spreads to RIPPLE_SPREAD× the mouth as it fades over RIPPLE_LIFE.
const RIPPLE_EVERY = 0.035;
const RIPPLE_LIFE = 0.3;
const RIPPLE_SPREAD = 4;

export type WarpRipple = { x: number; y: number; age: number };

export const tickWarpRipples = (b: Bullet, dt: number): void => {
  for (const r of b.warpRipples) r.age += dt;
  while (b.warpRipples.length > 0 && b.warpRipples[0].age >= RIPPLE_LIFE) b.warpRipples.shift();
  b.warpRippleClock += dt;
  if (b.warpRippleClock >= RIPPLE_EVERY) {
    b.warpRippleClock %= RIPPLE_EVERY;
    b.warpRipples.push({ x: b.pos.x, y: b.pos.y, age: 0 });
  }
};

// Full lens scale of a shot: its mouth is exactly its hitbox.
const shotLensScale = (b: Bullet): number => lensScaleForMouth(b.hitRadius());

// Mouth-open fraction: tears open off the muzzle, then closes down across the
// same post-reticule tail a stock shot fades over. Reads the shot's life, so a
// swallow must take it before the hit consumes the shot.
const shotOpen = (b: Bullet): number => {
  const tear = Math.min(1, (b.maxLife - b.life) / TEAR_OPEN_SEC);
  return (1 - (1 - tear) * (1 - tear)) * b.rangeAlpha();
};

// Per-shot phase, from where it was fired — deterministic without touching
// either RNG stream.
const shotPhase = (b: Bullet): number => (b.firedFrom.x * 0.0131 + b.firedFrom.y * 0.0173) % TAU;

// The slow breath in a mouth's size.
const mouthBreath = (t: number): number => 1 + 0.06 * Math.sin(t * 19 + 1.3);

// The mouth's wobble: drawn out along its flight, with a second stretch that
// pulses and turns over the first, and a slow breath in its size — a hole in
// space that quivers as it's dragged through it.
const shotShape = (b: Bullet, tSec: number): PortalShape => {
  const heading = Math.atan2(b.vel.y, b.vel.x);
  const t = tSec + shotPhase(b);
  const breathe = mouthBreath(t);
  const along = 0.16;
  const wobble = 0.1 * Math.sin(t * 34);
  const wobbleAxis = heading + Math.PI / 4 + t * 4.5;
  const c = along * Math.cos(2 * heading) + wobble * Math.cos(2 * wobbleAxis);
  const s = along * Math.sin(2 * heading) + wobble * Math.sin(2 * wobbleAxis);
  return { a: breathe * (1 + c), b: breathe * s, d: breathe * (1 - c) };
};

// The shot's tier reads on its limb and wake, in the stock bullet's palette:
// pale cyan off-beat, yellow piercing, blue on-beat, gold boosted, white
// super-boosted.
const OFF_BEAT_TINT = "185, 90%";
const tierTint = (b: Bullet): string =>
  b.superBoosted ? "0, 0%" : b.boosted ? "45, 100%" : b.onBeat ? "222, 100%" : b.pierce ? "60, 100%" : OFF_BEAT_TINT;

const strokeRing = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, style: string): void => {
  ctx.strokeStyle = style;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.stroke();
};

// Whether any of the shot — its ripples reach furthest — lands on the canvas
// in this wrap copy of the world layer (the scroll camera paints up to four).
const shotOnCanvas = (ctx: CanvasRenderingContext2D, b: Bullet): boolean => {
  const m = ctx.getTransform();
  const sx = m.a * b.pos.x + m.e;
  const sy = m.d * b.pos.y + m.f;
  const ext = b.hitRadius() * RIPPLE_SPREAD * 1.6 * Math.abs(m.a) + RIPPLE_LIFE * Math.hypot(b.vel.x, b.vel.y) * Math.abs(m.a);
  return sx + ext >= 0 && sy + ext >= 0 && sx - ext <= ctx.canvas.width && sy - ext <= ctx.canvas.height;
};

// A wake ripple: a thin crest in the shot's tint, split chromatically like the
// lensed starlight — blue just inside, red just outside.
const renderRipples = (ctx: CanvasRenderingContext2D, b: Bullet, mouth: number, tint: string): void => {
  const fade = b.rangeAlpha();
  ctx.lineWidth = 1;
  for (const r of b.warpRipples) {
    const k = r.age / RIPPLE_LIFE;
    const a = (1 - k) * (1 - k) * 0.32 * fade;
    if (a < 0.01) continue;
    const rad = mouth * (1 + (RIPPLE_SPREAD - 1) * Math.sqrt(k));
    strokeRing(ctx, r.x, r.y, rad * 0.95, `hsla(212, 95%, 70%, ${(a * 0.5).toFixed(3)})`);
    strokeRing(ctx, r.x, r.y, rad, `hsla(${tint}, 84%, ${a.toFixed(3)})`);
    strokeRing(ctx, r.x, r.y, rad * 1.05, `hsla(2, 95%, 64%, ${(a * 0.5).toFixed(3)})`);
  }
};

// A reticule-crossing flash swells the mouth for a beat.
const shotFlash = (b: Bullet): number => (b.flashTimer > 0 ? Math.min(1, b.flashTimer / 0.06) : 0);


const shotLook = (b: Bullet) => ({ x: b.pos.x, y: b.pos.y, radius: shotLensScale(b), seed: shotPhase(b), hueShift: 0 });

// The front of a shot: wake ripples, the far-sky mouth (a baked view, turning
// slowly), and its limb in the tier's colour — a soft band and a fine bright
// edge, drawn through the same wobble so they hug the mouth.
const renderWarpShotFront = (ctx: CanvasRenderingContext2D, b: Bullet, tSec: number): void => {
  const tint = tierTint(b);
  const mouth = b.hitRadius();
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  renderRipples(ctx, b, mouth, tint);
  ctx.restore();
  const flash = shotFlash(b);
  const open = shotOpen(b) * (1 + 0.25 * flash);
  if (open < 0.02) return;
  const shape = shotShape(b, tSec);
  renderBakedMouth(ctx, shotLook(b), open, shape, (tSec + shotPhase(b)) * 1.6);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.translate(b.pos.x, b.pos.y);
  ctx.transform(shape.a, shape.b, shape.b, shape.d, 0, 0);
  const r = mouth * open;
  ctx.lineWidth = Math.max(1.5, r * 0.35);
  strokeRing(ctx, 0, 0, r * 1.1, `hsla(${tint}, 65%, ${(0.2 + 0.25 * flash).toFixed(3)})`);
  ctx.lineWidth = Math.max(0.8, r * 0.08);
  strokeRing(ctx, 0, 0, r, `hsla(${tint}, 88%, ${(0.7 + 0.3 * flash).toFixed(3)})`);
  ctx.restore();
};

// The lens a shot drags through the starfield — the dark lens body and the
// starlight it bends. It stands in for the starfield, so it's painted with the
// portals, under the bodies: a shot brushing a rock mustn't black it out.
export const renderWarpShotLenses = (
  ctx: CanvasRenderingContext2D, bullets: ReadonlyArray<Bullet>, backdrop: LensBackdrop | null, timeMs: number,
): void => {
  const tSec = timeMs * 0.001;
  for (const b of bullets) {
    if (!b.warp || b.life <= 0 || !shotOnCanvas(ctx, b)) continue;
    const open = shotOpen(b) * (1 + 0.25 * shotFlash(b));
    renderPortalLens(ctx, shotLook(b), open, backdrop, shotShape(b, tSec), "lens");
  }
};

// The shots themselves, with the other bullets.
export const renderWarpShots = (ctx: CanvasRenderingContext2D, bullets: ReadonlyArray<Bullet>, timeMs: number): void => {
  for (const b of bullets) {
    if (b.warp && b.life > 0 && shotOnCanvas(ctx, b)) renderWarpShotFront(ctx, b, timeMs * 0.001);
  }
};

// ── The charge ────────────────────────────────────────────────────────────────
// The pellet forming in the ship's bulb (the Warp Cannon round on its belly)
// while the trigger is held: a dark mouth that swells smoothly the whole time
// it's held, and around it one tilted horizon per tier banked, each precessing
// at its own rate so they cross and lens each other like nested warps. Count
// the bright horizons and you know the shot. The next tier's horizon is already
// forming: a faint, wobbling ring that condenses in from outside as the tier
// nears and snaps bright onto its orbit as it ticks in, the mouth springing the
// last of its step open with it and throwing off a split ripple like the
// shot's wake. Starlight spirals in throughout. At full charge the horizons
// stop wandering and fall into line on every beat, one white limb throbbing
// in time: release. Kept small — the growth flattens tier on tier, so a full
// charge never dwarfs the hull. Reads the sim's perceived beat clock, the same
// one the release is judged on.
const CHARGE_MOTES = 7;
const CHARGE_PULL_SEC = 0.55;
// Mouth radius: from a bulb-sized pinhole, flattening toward its ceiling.
const BULB_R0 = 2.6;
const BULB_RMAX = 8;
// The share of each tier's step the mouth grows across the hold; the rest springs in at the tier-up.
const BULB_HOLD_SHARE = 0.8;
// Each tier's horizon colour, cooling from the off-beat cyan to violet, then white-hot.
const TIER_HUE = [185, 212, 250, 0];
const RIPPLE_SEC = 0.3;

const bulbRadius = (x: number): number => BULB_R0 + (BULB_RMAX - BULB_R0) * (1 - Math.exp(-0.6 * Math.max(-0.4, x)));

// 0→1 with an overshoot that rings out: the snap of a step landing.
const springIn = (sec: number): number => 1 - Math.exp(-11 * sec) * Math.cos(16 * sec);

const tierTintOf = (tier: number): string => (tier >= WARP_MAX_CHARGE ? "0, 0%" : `${TIER_HUE[tier]}, 90%`);

// Motes falling into the mouth along a tightening spiral. A mote's fall runs
// k 0→1 from `reach` down to the lip, winding in faster as it nears.
const paintInfall = (ctx: CanvasRenderingContext2D, mouth: number, charge: number, tSec: number, hue: number): void => {
  const reach = mouth * 2.2 + 12;
  const count = CHARGE_MOTES + charge * 2;
  const pull = CHARGE_PULL_SEC / (1 + 0.2 * charge);
  const wind = 2.2 + 0.25 * charge;
  ctx.strokeStyle = `hsl(${hue}, 90%, 80%)`;
  ctx.lineWidth = 0.8;
  for (let i = 0; i < count; i++) {
    const seed = i * 2.399;
    const at = (k: number) => {
      const fall = k * k;
      const r = mouth + (reach - mouth) * (1 - fall);
      const a = seed + fall * wind + tSec * 0.7;
      return { x: Math.cos(a) * r, y: Math.sin(a) * r, fall };
    };
    const k = (tSec / pull + i / count) % 1;
    const head = at(k);
    const tail = at(Math.max(0, k - 0.12));
    const alpha = Math.sin(k * Math.PI) * (0.18 + 0.05 * charge);
    drawGlow(ctx, head.x, head.y, 2 + 1.5 * head.fall, hue, alpha);
    ctx.globalAlpha = alpha * 0.6;
    ctx.beginPath();
    ctx.moveTo(tail.x, tail.y);
    ctx.lineTo(head.x, head.y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
};

// One horizon: a ring at `r`, tilted to `spin` and squashed to `tilt` (1 =
// face-on), its rim rippled by a three-lobed wobble of `wobble`.
const strokeHorizon = (
  ctx: CanvasRenderingContext2D, r: number, spin: number, tilt: number, wobble: number, tSec: number, style: string, width: number,
): void => {
  ctx.save();
  ctx.rotate(spin);
  ctx.scale(1, tilt);
  ctx.lineWidth = width;
  ctx.strokeStyle = style;
  ctx.beginPath();
  if (wobble < 0.005) {
    ctx.arc(0, 0, r, 0, TAU);
  } else {
    for (let s = 0; s <= 36; s++) {
      const a = (s / 36) * TAU;
      const rr = r * (1 + wobble * Math.cos(3 * a + tSec * 5));
      if (s === 0) ctx.moveTo(rr, 0);
      else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
  }
  ctx.stroke();
  ctx.restore();
};

// Horizon i's orbit around a mouth of radius `mouth`.
const horizonOrbit = (mouth: number, i: number): number => mouth * (1.18 + 0.14 * i);

// The banked horizons, and the next one condensing in. `lock` (0..1) pulls
// them all into one face-on limb — the full charge's beat.
const paintHorizons = (
  ctx: CanvasRenderingContext2D, mouth: number, charge: number, toNext: number, since: number, lock: number, tSec: number,
): void => {
  const pop = Math.max(0, 1 - since / 0.25);
  for (let i = 1; i <= charge; i++) {
    const wander = 1 - lock;
    const spin = wander * (tSec * (0.6 + 0.35 * i) * (i % 2 ? 1 : -1) + i * 2.1);
    const tilt = 1 - wander * (0.5 - 0.08 * i);
    const fresh = i === charge ? pop : 0;
    const alpha = 0.5 - 0.06 * i + 0.4 * fresh + 0.4 * lock;
    strokeHorizon(ctx, horizonOrbit(mouth, i), spin, tilt, 0, tSec, `hsla(${tierTintOf(i)}, 82%, ${alpha.toFixed(3)})`, 0.9 + 0.8 * fresh);
  }
  if (charge >= WARP_MAX_CHARGE) return;
  const next = charge + 1;
  const k = toNext * toNext;
  const r = horizonOrbit(mouth, next) * (1 + 1.3 * (1 - k));
  const spin = tSec * 2.2 * (next % 2 ? 1 : -1) + next * 2.1;
  strokeHorizon(ctx, r, spin, 0.55 + 0.3 * k, 0.12 * (1 - k), tSec, `hsla(${tierTintOf(next)}, 78%, ${(0.06 + 0.32 * k).toFixed(3)})`, 0.7);
};

// The split ripple a tier-up throws off: blue just inside, red just outside, like the shot's wake.
const paintTierUpRipple = (ctx: CanvasRenderingContext2D, mouth: number, since: number, tint: string): void => {
  if (since >= RIPPLE_SEC) return;
  const k = since / RIPPLE_SEC;
  const a = 0.5 * (1 - k) ** 2;
  const r = mouth * (1.2 + 1.6 * Math.sqrt(k));
  ctx.lineWidth = 1;
  strokeRing(ctx, 0, 0, r * 0.94, `hsla(212, 95%, 70%, ${(a * 0.6).toFixed(3)})`);
  strokeRing(ctx, 0, 0, r, `hsla(${tint}, 84%, ${a.toFixed(3)})`);
  strokeRing(ctx, 0, 0, r * 1.06, `hsla(2, 95%, 64%, ${(a * 0.6).toFixed(3)})`);
};

export const renderWarpCharge = (ctx: CanvasRenderingContext2D, ship: Ship, beatTime: number, timeMs: number): void => {
  if (!warpChargeShowing(ship)) return;
  const charge = warpChargeAt(ship, beatTime);
  const full = charge >= WARP_MAX_CHARGE;
  const toNext = warpChargeToNext(ship, beatTime);
  const since = warpSecondsSinceTierUp(ship, beatTime);
  const tSec = timeMs * 0.001;
  const beatPhase = ((beatTime / BEAT_GRID) % 1 + 1) % 1;
  const lock = full ? (1 - beatPhase) ** 3 : 0;
  // Grows across the hold, then springs the rest of its step in at the tier-up
  // (and open from a pinhole on the press).
  const level = charge - (1 - BULB_HOLD_SHARE) * (1 - springIn(since)) + BULB_HOLD_SHARE * toNext ** 1.5;
  const mouth = bulbRadius(level) * (1 + 0.06 * lock) * mouthBreath(tSec);
  const tint = tierTintOf(charge);
  const hue = full ? 220 : TIER_HUE[charge];

  ctx.save();
  ctx.translate(ship.pos.x, ship.pos.y);
  ctx.rotate(ship.heading);
  ctx.globalCompositeOperation = "lighter";
  drawGlow(ctx, 0, 0, mouth * 2.4, hue, 0.1 + 0.035 * charge + 0.12 * lock);
  paintInfall(ctx, mouth, charge, tSec, hue);
  ctx.restore();

  renderBakedMouth(ctx, { x: ship.pos.x, y: ship.pos.y, radius: lensScaleForMouth(mouth), seed: 0, hueShift: 0 }, 1, null, tSec * (1.6 + 0.3 * charge));

  ctx.save();
  ctx.translate(ship.pos.x, ship.pos.y);
  ctx.rotate(ship.heading);
  ctx.globalCompositeOperation = "lighter";
  ctx.lineWidth = Math.max(0.8, mouth * 0.14);
  strokeRing(ctx, 0, 0, mouth, `hsla(${tint}, 88%, ${(0.8 + 0.2 * lock).toFixed(3)})`);
  paintHorizons(ctx, mouth, charge, toNext, since, lock, tSec);
  if (charge > 0) paintTierUpRipple(ctx, mouth, since, tint);
  ctx.restore();
};

// The held charge's drone (Sound.startWarpCharge) follows the trigger: it
// starts on the press, climbs each tier, and cuts on the release. Audio only,
// read off the same clock as the render.
export const tickWarpChargeSound = (game: Game): void => {
  const { ship } = game;
  if (game.state !== "playing" || !ship.alive || !ship.warpCannonActive || !ship.warpChargeActive) {
    game.sound.stopWarpCharge();
    return;
  }
  const beatTime = game.perceivedBeatTime;
  const tier = warpChargeAt(ship, beatTime);
  game.sound.startWarpCharge(tier, beatTime);
  game.sound.setWarpChargeTier(tier, beatTime);
};

// ── The swallow ───────────────────────────────────────────────────────────────
// Anything a shot can swallow — held in game.warpedOut until it returns.
export type WarpedBody =
  | { kind: "asteroid"; body: Asteroid }
  | { kind: "alien"; body: Alien }
  | { kind: "comet"; body: Comet };

// A swallowed body and the wave it comes back on.
export type WarpedOut = { warped: WarpedBody; returnWave: number };

// Furthest a warped body paints from its centre (halo included), for the lens buffer.
const warpedReach = (w: WarpedBody): number =>
  w.kind === "asteroid" ? w.body.radius * 1.6
  : w.kind === "alien" ? w.body.radius * 2.2
  : COMET_HALO_REACH * w.body.scale;

const drawWarpedBody = (w: WarpedBody, g: CanvasRenderingContext2D, timeMs: number): void => {
  if (w.kind === "comet") w.body.render(g);
  else w.body.render(g, timeMs);
};

// Draw a warped body passing through `portal` at `depth` (0 = clear of it,
// 1 = gone down the throat) — the fall in, and run backwards, the climb out.
// A big rock's pass spans a lot of screen and a prong volley can send several
// at once, so the per-pixel lens buffer is capped.
const WARP_PASS_MAX_PX = 200;
export const renderWarpedThroughPortal = (
  ctx: CanvasRenderingContext2D, w: WarpedBody, portal: Wormhole, depth: number,
  throatX: number, throatY: number, timeMs: number,
): void => {
  const { pos } = w.body;
  renderThroughPortal(
    ctx, portal, depth, { x: pos.x, y: pos.y, reach: warpedReach(w) },
    throatX - pos.x, throatY - pos.y, (g) => drawWarpedBody(w, g, timeMs), WARP_PASS_MAX_PX,
  );
};

// A body a shot has swallowed, plunging through the portal it tore open. Same
// plunge as an alien warping out or the ship diving into a skip portal: it
// carries its own drift into the throat rather than stopping at the lip. It
// comes back next wave (warpReturn.ts).
export type Swallow = {
  portal: Wormhole;
  // The body itself; its pos is moved down the dive in place.
  warped: WarpedBody;
  dive: Dive;
  // Warp progress 0→1 over dive.sec.
  t: number;
};

// Bosses and the Sepulchre's bier party are encounters, not rocks: too massive
// to swallow, a Warp Cannon shot lands on them as an ordinary hit.
export const canSwallow = (a: Asteroid): boolean => !a.isEncounter();

// Mouth-open fraction a portal sized for `bodyRadius` is born at so it grows
// straight out of the shot's own mouth. Take it before the hit consumes the shot.
export const swallowOpenFrom = (shot: Bullet, bodyRadius: number): number =>
  Math.min(1, (shotOpen(shot) * shotLensScale(shot)) / portalLongAxis(bodyRadius));

// The swallow's voice tier: the body's radius against the rock sizes, split halfway.
const ROCK_RADIUS = ENTITY_CONFIG.asteroid.radius;
const swallowSizeTier = (radius: number): number =>
  radius < (ROCK_RADIUS.small + ROCK_RADIUS.medium) / 2 ? 0 : radius < (ROCK_RADIUS.medium + ROCK_RADIUS.large) / 2 ? 1 : 2;

// The swallow sounds the shot's own note back (Sound.buildWarpSwallowGraph).
// An on-beat swallow also lands the taiko an on-beat kill gets, with the warp
// layer over it in the shot's chord (Sound.buildWarpBoomBeatGraph). An on-beat
// hit can connect a little either side of the beat, so its sound is put on the
// beat it was scored on: held for it if the hit came early, played at once if
// it's already passed.
export const playSwallowSound = (game: Game, key: number, pos: Pos, onBeat: boolean, taiko = false): void => {
  if (!onBeat) {
    game.sound.play("warpSwallow", key, pos);
    return;
  }
  const at = Math.round(game.perceivedBeatTime / BEAT_GRID) * BEAT_GRID;
  const p = { x: pos.x, y: pos.y };
  enqueueBeatCue(game, { at, name: "warpSwallow", pitch: key, pos: p, tag: "warpSwallow" });
  if (!taiko) return;
  enqueueBeatCue(game, { at, name: "asteroidBoomBeat", pitch: 1, pos: p, tag: "warpSwallow" });
  enqueueBeatCue(game, { at, name: "warpBoomBeat", pitch: key, pos: p, tag: "warpSwallow" });
};

// The voice key of a body climbing back out with no shot behind it: its size.
export const returnVoiceKey = (game: Game, radius: number): number => warpVoiceKey(swallowSizeTier(radius), game.beatTime);

// Drop `warped` into `portal` — or, by default, a fresh one torn open where the
// shot struck — and hold it for its return a wave on per tier of the shot. Call before the hit
// consumes the shot (see swallowOpenFrom).
export const swallowIntoWarp = (
  game: Game, warped: WarpedBody, shot: Bullet, onBeat: boolean, portal: Wormhole | null = null,
): void => {
  const { body } = warped;
  playSwallowSound(game, shot.warpVoiceKey, shot.pos, onBeat, warped.kind === "asteroid" && warped.body.kind === "normal");
  if (!portal) {
    portal = spawnWormhole(
      game.wormholes, shot.pos, body.radius, Math.atan2(shot.vel.y, shot.vel.x),
      { openFrom: swallowOpenFrom(shot, body.radius) },
    );
  }
  game.swallows.push({ portal, warped, dive: planDiveInto(body.pos, body.vel, portal, game.w, game.h), t: 0 });
  game.warpedOut.push({ warped, returnWave: game.wave + warpWavesAway(shot.warpCharge) });
};

// Seconds until every body still falling into `portal` is through — how long
// its mouth must stay wide before it may start to collapse.
export const swallowTimeLeft = (game: Game, portal: Wormhole): number => {
  let left = 0;
  for (const s of game.swallows) if (s.portal === portal) left = Math.max(left, (1 - s.t) * s.dive.sec);
  return left;
};

// musicDt, like the portals and every other dive, so slow-mo stretches both.
export const updateSwallows = (list: Swallow[], dt: number): Swallow[] => {
  for (const s of list) {
    s.t += dt / s.dive.sec;
    const p = diveAt(s.dive, Math.min(1, s.t));
    s.warped.body.pos.x = p.x;
    s.warped.body.pos.y = p.y;
  }
  return list.filter((s) => s.t < 1);
};

export const renderSwallows = (ctx: CanvasRenderingContext2D, list: ReadonlyArray<Swallow>, timeMs: number): void => {
  for (const s of list) {
    renderWarpedThroughPortal(ctx, s.warped, s.portal, Math.min(1, s.t), s.dive.x1, s.dive.y1, timeMs);
  }
};
