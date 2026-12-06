import type { Asteroid, AsteroidKind } from "../Asteroid";
import { drawGlow } from "../glow";
import { TAU } from "../vec";
import { ENTITY_STATS } from "./entityConfig";
import { BEAT_GRID } from "./rhythmConstants";

// Beat cubes are relics in nested shields. The ruby big tier and the blue middle
// tier are translucent shields, each showing the two pieces it breaks into
// turning inside it — one full turn per two beats, settling square on every
// beat — and the gold last tier is the solid relic itself. On each beat an
// energy wave runs out from the centre through every layer, lighting the
// shield's lattice as it passes and flaring the rim as it arrives; the flare
// lands on the beat, the instant the shield lets a hit through.
// Everything paints in the cube's square frame (Asteroid.squareTilt), where the
// rock's radius is the half-side and the corners sit at (±R, ±R). Live state
// comes from the beatShieldClock field tickBeatShields copies onto the rock.
// A shield's lit rim, sheen and glint are drawn live against the screen's light,
// so they hold still as the glass turns; everything else turns with the rock.

type Light = { x: number; y: number };
// The game's light, from the upper left of the screen.
const WORLD_LIGHT: Light = { x: -0.7, y: -0.72 };
// The relic's flat table face, as a fraction of its half-side.
const RELIC_TABLE = 0.55;
// The two pieces inside a shield: half-side as a fraction of the shell's, and
// the gap between their corners along the diagonal they sit on — sized so they
// never touch each other or the rim at any angle.
const PIECE_SCALE = 0.36;
const PIECE_GAP = 0.04;
const PIECE_ALPHA = 0.62;
// How long the spin lingers square around each beat (0 = steady, 1 = stops dead).
const SPIN_DWELL = 0.75;
// Seconds the wave takes from the centre to the rim, arriving on the beat, and
// the life of the ring it sheds after.
const WAVE_LEAD = 0.16;
const WAVE_TRAIL = 0.2;

const pieceKind = (kind: AsteroidKind): AsteroidKind | null =>
  kind === "beatShieldCrystal" ? "beatShieldCrystalSmall"
  : kind === "beatShieldCrystalSmall" ? "beatShieldCrystalTiny"
  : null;

const hueOf = (kind: AsteroidKind): number => ENTITY_STATS[kind]!.hue!;

const traceSquare = (ctx: CanvasRenderingContext2D, h: number) => {
  ctx.beginPath();
  ctx.rect(-h, -h, h * 2, h * 2);
};

// A square band from half-side `outer` inward by `width`.
const fillSquareRing = (ctx: CanvasRenderingContext2D, outer: number, width: number) => {
  if (outer <= 0) return;
  const inner = Math.max(0, outer - width);
  ctx.beginPath();
  ctx.rect(-outer, -outer, outer * 2, outer * 2);
  ctx.rect(-inner, -inner, inner * 2, inner * 2);
  ctx.fill("evenodd");
};

const rotateLight = (l: Light, angle: number): Light => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return { x: l.x * c - l.y * s, y: l.x * s + l.y * c };
};

const corner = (k: number, half: number) => {
  const a = Math.PI / 4 + (k * Math.PI) / 2;
  return { x: Math.cos(a) * half * Math.SQRT2, y: Math.sin(a) * half * Math.SQRT2 };
};

// The two piece slots, on the diagonal away from the lit corner.
const pieceSlots = (h: number) => {
  const c = h * (PIECE_SCALE + PIECE_GAP / Math.SQRT2);
  return [{ x: c, y: -c }, { x: -c, y: c }];
};

// The gold relic: a step cut — a flat table ringed by four bevels, each
// flat-shaded by its true normal against the light — lit from within.
const paintRelic = (ctx: CanvasRenderingContext2D, h: number, H: number, light: Light = WORLD_LIGHT) => {
  const table = h * RELIC_TABLE;
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  traceSquare(ctx, h);
  ctx.clip();

  const body = ctx.createRadialGradient(light.x * h * 0.5, light.y * h * 0.5, h * 0.05, 0, 0, h * 1.4);
  body.addColorStop(0, `hsla(${H - 6}, 80%, 38%, 1)`);
  body.addColorStop(0.5, `hsla(${H + 2}, 85%, 18%, 1)`);
  body.addColorStop(1, `hsla(${H + 10}, 90%, 7%, 1)`);
  ctx.fillStyle = body;
  ctx.fillRect(-h, -h, h * 2, h * 2);

  for (let k = 0; k < 4; k++) {
    const o0 = corner(k, h * 1.05), o1 = corner(k + 1, h * 1.05);
    const i0 = corner(k, table), i1 = corner(k + 1, table);
    const nx = (o0.x + o1.x) / 2, ny = (o0.y + o1.y) / 2;
    const f = (nx * light.x + ny * light.y) / (Math.hypot(nx, ny) || 1);
    const L = Math.max(5, 12 + Math.max(0, f) * 30 + Math.min(0, f) * 7);
    ctx.fillStyle = `hsla(${H - f * 6}, ${80 + Math.max(0, f) * 8}%, ${L}%, 0.7)`;
    ctx.beginPath();
    ctx.moveTo(o0.x, o0.y);
    ctx.lineTo(o1.x, o1.y);
    ctx.lineTo(i1.x, i1.y);
    ctx.lineTo(i0.x, i0.y);
    ctx.closePath();
    ctx.fill();
  }

  traceSquare(ctx, table);
  const face = ctx.createLinearGradient(-table, -table, table, table);
  face.addColorStop(0, `hsla(${H - 8}, 82%, 34%, 0.85)`);
  face.addColorStop(1, `hsla(${H + 6}, 88%, 15%, 0.85)`);
  ctx.fillStyle = face;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = `hsla(${H - 12}, 80%, 74%, 0.4)`;
  ctx.stroke();

  ctx.globalCompositeOperation = "lighter";
  const core = ctx.createRadialGradient(0, 0, 0, 0, 0, h * 0.75);
  core.addColorStop(0, `hsla(${H - 14}, 95%, 55%, 0.3)`);
  core.addColorStop(1, `hsla(${H - 14}, 95%, 50%, 0)`);
  ctx.fillStyle = core;
  ctx.fillRect(-h, -h, h * 2, h * 2);
  ctx.globalCompositeOperation = "source-over";

  const sx = light.x * h * 0.6, sy = light.y * h * 0.6;
  const spec = ctx.createRadialGradient(sx, sy, 0, sx, sy, h * 0.4);
  spec.addColorStop(0, `hsla(${H - 20}, 70%, 88%, 0.45)`);
  spec.addColorStop(0.4, `hsla(${H - 12}, 70%, 66%, 0.14)`);
  spec.addColorStop(1, `hsla(${H}, 70%, 50%, 0)`);
  ctx.fillStyle = spec;
  ctx.fillRect(-h, -h, h * 2, h * 2);
  ctx.restore();

  ctx.save();
  ctx.lineJoin = "miter";
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = `hsla(${H + 10}, 70%, 6%, 0.85)`;
  traceSquare(ctx, h);
  ctx.stroke();
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = `hsla(${H - 10}, 85%, 78%, 0.9)`;
  traceSquare(ctx, h * 0.97);
  ctx.stroke();
  const glint = litCorner(h * 0.88, light);
  ctx.fillStyle = `hsla(${H - 24}, 60%, 95%, 0.8)`;
  ctx.beginPath();
  ctx.arc(glint.x, glint.y, Math.max(1.1, h * 0.07), 0, TAU);
  ctx.fill();
  ctx.restore();
};

const litCorner = (half: number, light: Light) => {
  let best = corner(0, half), bestF = -Infinity;
  for (let k = 0; k < 4; k++) {
    const p = corner(k, half);
    const f = p.x * light.x + p.y * light.y;
    if (f > bestF) { bestF = f; best = p; }
  }
  return best;
};

// The shell's far side, baked into the rock's own sprite under the pieces: a
// faint tint lit from the upper left that thickens toward the edges, the way a
// bubble does, so the middle stays clear enough to see into.
const paintShieldBack = (ctx: CanvasRenderingContext2D, h: number, H: number) => {
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  traceSquare(ctx, h);
  ctx.clip();
  const body = ctx.createRadialGradient(-h * 0.4, -h * 0.5, h * 0.05, 0, 0, h * 1.5);
  body.addColorStop(0, `hsla(${H - 8}, 70%, 58%, 0.2)`);
  body.addColorStop(0.55, `hsla(${H}, 80%, 36%, 0.13)`);
  body.addColorStop(1, `hsla(${H + 10}, 85%, 18%, 0.32)`);
  ctx.fillStyle = body;
  ctx.fillRect(-h, -h, h * 2, h * 2);
  // Strokes centred on the edge, of which the clip keeps the inner half.
  for (const [width, alpha] of [[1.1, 0.06], [0.6, 0.09], [0.26, 0.15]]) {
    ctx.lineWidth = h * width;
    ctx.strokeStyle = `hsla(${H}, 85%, 52%, ${alpha})`;
    traceSquare(ctx, h);
    ctx.stroke();
  }
  ctx.restore();
};

// The shell's near side, drawn over the pieces: a thin glaze, the inner face
// that gives the wall its thickness, and the rim's dark outer stroke. Its lit
// inner stroke, sheen and glint are paintShieldLight's.
const paintShieldFront = (ctx: CanvasRenderingContext2D, h: number, H: number) => {
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.save();
  traceSquare(ctx, h);
  ctx.clip();
  const glaze = ctx.createLinearGradient(-h, -h, h, h);
  glaze.addColorStop(0, `hsla(${H - 10}, 80%, 75%, 0.1)`);
  glaze.addColorStop(1, `hsla(${H + 8}, 80%, 30%, 0.03)`);
  ctx.fillStyle = glaze;
  ctx.fillRect(-h, -h, h * 2, h * 2);

  const wall = h * 0.86;
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = `hsla(${H - 10}, 70%, 80%, 0.22)`;
  ctx.beginPath();
  ctx.rect(-wall, -wall, wall * 2, wall * 2);
  for (let k = 0; k < 4; k++) {
    const o = corner(k, h), i = corner(k, wall);
    ctx.moveTo(o.x, o.y);
    ctx.lineTo(i.x, i.y);
  }
  ctx.stroke();
  ctx.restore();

  ctx.lineJoin = "miter";
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = `hsla(${H + 10}, 60%, 7%, 0.6)`;
  traceSquare(ctx, h);
  ctx.stroke();
  ctx.restore();
};

// The shell's light, given in its own frame: the rim's bright inner stroke,
// strongest on the lit side, two sheen bands across the near half, and a glint
// on whichever corners face the light.
const paintShieldLight = (ctx: CanvasRenderingContext2D, h: number, H: number, light: Light) => {
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  const rim = ctx.createLinearGradient(light.x * h, light.y * h, -light.x * h, -light.y * h);
  rim.addColorStop(0, `hsla(${H - 12}, 90%, 88%, 0.95)`);
  rim.addColorStop(0.5, `hsla(${H - 4}, 85%, 70%, 0.7)`);
  rim.addColorStop(1, `hsla(${H + 8}, 80%, 55%, 0.5)`);
  ctx.lineJoin = "miter";
  ctx.lineWidth = 1.3;
  ctx.strokeStyle = rim;
  traceSquare(ctx, h - 0.6);
  ctx.stroke();

  ctx.save();
  traceSquare(ctx, h);
  ctx.clip();
  ctx.rotate(Math.atan2(light.y, light.x));
  ctx.fillStyle = `hsla(${H - 20}, 60%, 95%, 0.1)`;
  ctx.fillRect(h * 0.74, -h * 2, h * 0.24, h * 4);
  ctx.fillStyle = `hsla(${H - 20}, 60%, 96%, 0.22)`;
  ctx.fillRect(h * 0.6, -h * 2, h * 0.045, h * 4);
  ctx.restore();

  ctx.globalCompositeOperation = "lighter";
  const base = ctx.globalAlpha;
  const len = Math.hypot(light.x, light.y);
  for (let k = 0; k < 4; k++) {
    const p = corner(k, h * 0.92);
    const facing = (p.x * light.x + p.y * light.y) / (Math.hypot(p.x, p.y) * len);
    if (facing <= 0) continue;
    const glow = facing ** 5;
    drawGlow(ctx, p.x, p.y, h * 0.22, 0, 0.55 * glow * base, true);
    ctx.globalAlpha = base;
    ctx.fillStyle = `hsla(${H - 24}, 60%, 98%, ${(0.9 * glow).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(1, h * 0.045), 0, TAU);
    ctx.fill();
  }
  ctx.restore();
};

// A whole tier at rest: the relic, or a shield with its two pieces square inside.
// A shield lit live (renderPieces) bakes without its light.
const paintTier = (ctx: CanvasRenderingContext2D, kind: AsteroidKind, h: number, lit = true) => {
  const H = hueOf(kind);
  const inner = pieceKind(kind);
  if (!inner) {
    paintRelic(ctx, h, H);
    return;
  }
  paintShieldBack(ctx, h, H);
  ctx.save();
  ctx.globalAlpha *= PIECE_ALPHA;
  for (const slot of pieceSlots(h)) {
    ctx.save();
    ctx.translate(slot.x, slot.y);
    paintTier(ctx, inner, h * PIECE_SCALE);
    ctx.restore();
  }
  ctx.restore();
  paintShieldFront(ctx, h, H);
  if (lit) paintShieldLight(ctx, h, H, WORLD_LIGHT);
};

// The shield's energy lattice: a diagonal mesh the wave lights as it passes.
const paintLattice = (ctx: CanvasRenderingContext2D, h: number, H: number) => {
  ctx.save();
  traceSquare(ctx, h);
  ctx.clip();
  const step = h / 3;
  ctx.lineWidth = 0.9;
  ctx.strokeStyle = `hsla(${H - 15}, 90%, 82%, 0.9)`;
  ctx.beginPath();
  for (let c = -2 * h; c <= 2 * h; c += step) {
    ctx.moveTo(c - h, -h);
    ctx.lineTo(c + h, h);
    ctx.moveTo(c + h, -h);
    ctx.lineTo(c - h, h);
  }
  ctx.stroke();
  ctx.restore();
};

type Baked = { canvas: HTMLCanvasElement; half: number };

const bake = (half: number, paint: (ctx: CanvasRenderingContext2D) => void): Baked => {
  const size = Math.ceil(half * 2);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.translate(size / 2, size / 2);
  paint(ctx);
  return { canvas, half: size / 2 };
};

const bakedPerKind = (paintFor: (kind: AsteroidKind, h: number) => Baked) => {
  const cache = new Map<AsteroidKind, Baked>();
  return (kind: AsteroidKind, h: number): Baked => {
    let baked = cache.get(kind);
    if (!baked) {
      baked = paintFor(kind, h);
      cache.set(kind, baked);
    }
    return baked;
  };
};

const frontSprite = bakedPerKind((kind, h) => bake(h + 4, (ctx) => paintShieldFront(ctx, h, hueOf(kind))));
const latticeSprite = bakedPerKind((kind, h) => bake(h + 2, (ctx) => paintLattice(ctx, h, hueOf(kind))));
// Keyed by the shell: its piece at the size it shows inside that shell.
const pieceSprite = bakedPerKind((kind, h) => {
  const q = h * PIECE_SCALE;
  return bake(q * Math.SQRT2 + 4, (ctx) => paintTier(ctx, pieceKind(kind)!, q, false));
});

const blit = (ctx: CanvasRenderingContext2D, sprite: Baked) =>
  ctx.drawImage(sprite.canvas, -sprite.half, -sprite.half);

// Seconds from the nearest beat, negative before it.
const beatOffset = (clock: number): number => clock - Math.round(clock / BEAT_GRID) * BEAT_GRID;

// Half a turn per beat, lingering square around each one.
const spinAngle = (clock: number): number => {
  const beats = clock / BEAT_GRID;
  const n = Math.floor(beats);
  const f = beats - n;
  return Math.PI * (n + f - (SPIN_DWELL * Math.sin(TAU * f)) / TAU);
};

// Where the wave's front is, as a fraction of the half-side: 0 at the centre
// WAVE_LEAD before the beat, 1 at the rim on it.
const waveFront = (s: number): number => (s + WAVE_LEAD) / WAVE_LEAD;
const waveLive = (s: number): boolean => s >= -WAVE_LEAD && s <= WAVE_TRAIL;
// The rim's flare, peaking on the beat.
const rimFlare = (s: number): number => Math.exp(-((s / 0.07) ** 2));

// `frameAngle` turns the shell's frame to the screen's, to light the pieces from it.
const renderPieces = (ctx: CanvasRenderingContext2D, a: Asteroid, s: number, frameAngle: number) => {
  const h = a.radius;
  const piece = pieceKind(a.kind)!;
  const pieceIsShield = pieceKind(piece) !== null;
  const sprite = pieceSprite(a.kind, h);
  const theta = spinAngle(a.beatShieldClock);
  const front = waveFront(s);
  pieceSlots(h).forEach((slot, i) => {
    const u = Math.max(Math.abs(slot.x), Math.abs(slot.y)) / h;
    const lit = waveLive(s) ? Math.exp(-(((front - u) / 0.3) ** 2)) : 0;
    const angle = i === 0 ? theta : -theta;
    ctx.save();
    ctx.translate(slot.x, slot.y);
    ctx.rotate(angle);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = PIECE_ALPHA;
    blit(ctx, sprite);
    if (pieceIsShield) {
      paintShieldLight(ctx, h * PIECE_SCALE, hueOf(piece), rotateLight(WORLD_LIGHT, -(frameAngle + angle)));
    }
    if (lit > 0.01) {
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 0.6 * lit;
      blit(ctx, sprite);
    }
    ctx.restore();
  });
};

// The wave's run through a shield (or, with no lattice, through the relic's
// solid body), the rim's flare as it arrives, and the faint ring it sheds.
const renderWave = (ctx: CanvasRenderingContext2D, a: Asteroid, s: number, lattice: Baked | null) => {
  if (!waveLive(s)) return;
  const h = a.radius, H = a.hue;
  ctx.globalCompositeOperation = "lighter";
  if (s <= 0) {
    const u = waveFront(s);
    const front = h * u;
    // Born unseen at the centre, so it never reads as a third square between the pieces.
    const k = (0.4 + 0.6 * u) * Math.min(1, u / 0.45) ** 2;
    ctx.fillStyle = `hsla(${H - 10}, 90%, 60%, ${(0.07 * k).toFixed(3)})`;
    ctx.fillRect(-front, -front, front * 2, front * 2);
    ctx.fillStyle = `hsla(${H - 10}, 90%, 70%, ${(0.16 * k).toFixed(3)})`;
    fillSquareRing(ctx, front, h * 0.28);
    ctx.fillStyle = `hsla(${H - 15}, 90%, 86%, ${(0.28 * k).toFixed(3)})`;
    fillSquareRing(ctx, front, h * 0.1);
    if (lattice && front > 0) {
      ctx.save();
      const inner = Math.max(0, front - h * 0.3);
      ctx.beginPath();
      ctx.rect(-front, -front, front * 2, front * 2);
      ctx.rect(-inner, -inner, inner * 2, inner * 2);
      ctx.clip("evenodd");
      ctx.globalAlpha = 0.55 * k;
      blit(ctx, lattice);
      ctx.restore();
    }
  }
  const flare = rimFlare(s);
  if (flare > 0.01) {
    ctx.save();
    traceSquare(ctx, h);
    ctx.clip();
    ctx.lineWidth = h * 0.35;
    ctx.strokeStyle = `hsla(${H - 8}, 90%, 62%, ${(0.14 * flare).toFixed(3)})`;
    traceSquare(ctx, h);
    ctx.stroke();
    ctx.restore();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = `hsla(${H - 12}, 95%, 82%, ${(0.6 * flare).toFixed(3)})`;
    traceSquare(ctx, h);
    ctx.stroke();
  }
  if (s > 0) {
    const v = s / WAVE_TRAIL;
    ctx.lineWidth = 1.6 * (1 - v) + 0.4;
    ctx.strokeStyle = `hsla(${H - 10}, 90%, 75%, ${(0.45 * (1 - v) ** 2).toFixed(3)})`;
    traceSquare(ctx, h * (1 + 0.4 * v));
    ctx.stroke();
  }
};

// The relic's heart on the beat: its table goes white-hot inside a warm bloom.
const renderRelicHeart = (ctx: CanvasRenderingContext2D, a: Asteroid, s: number) => {
  const flare = rimFlare(s);
  if (flare <= 0.01) return;
  const h = a.radius;
  ctx.globalCompositeOperation = "lighter";
  drawGlow(ctx, 0, 0, h * 2, a.hue, 0.35 * flare);
  ctx.globalAlpha = 1;
  const table = h * RELIC_TABLE;
  ctx.fillStyle = `hsla(${a.hue}, 100%, 88%, ${(0.5 * flare).toFixed(3)})`;
  ctx.fillRect(-table, -table, table * 2, table * 2);
};

// A shot the shield turned away: the whole lattice and rim light up for the
// glance, instead of the round hit flash other rocks show.
const renderDeflect = (ctx: CanvasRenderingContext2D, a: Asteroid, lattice: Baked | null) => {
  const flash = a.flashAmount;
  if (flash <= 0) return;
  const h = a.radius, H = a.hue;
  ctx.globalCompositeOperation = "lighter";
  if (lattice) {
    ctx.globalAlpha = 0.5 * flash;
    blit(ctx, lattice);
    ctx.globalAlpha = 1;
  } else {
    ctx.fillStyle = `hsla(${H + 30}, 100%, 90%, ${(0.25 * flash).toFixed(3)})`;
    ctx.fillRect(-h, -h, h * 2, h * 2);
  }
  ctx.lineWidth = 2;
  ctx.strokeStyle = `hsla(${H - 12}, 95%, 85%, ${(0.6 * flash).toFixed(3)})`;
  traceSquare(ctx, h);
  ctx.stroke();
};

// Bakes the tier's static body into the rock's sprite: the shell's far side for
// a shield (renderBeatShield draws the rest live), the whole relic for gold.
export const paintBeatCube = (ctx: CanvasRenderingContext2D, a: Asteroid) => {
  const tilt = a.squareTilt();
  ctx.save();
  ctx.rotate(tilt);
  if (pieceKind(a.kind)) paintShieldBack(ctx, a.radius, a.hue);
  else paintRelic(ctx, a.radius, a.hue, rotateLight(WORLD_LIGHT, -tilt));
  ctx.restore();
};

// Drawn in the asteroid's local (translated + rotated) frame, over its sprite:
// the turning pieces, the shell's near side, then the beat wave and any glance.
export const renderBeatShield = (ctx: CanvasRenderingContext2D, a: Asteroid) => {
  const s = beatOffset(a.beatShieldClock);
  const isShield = pieceKind(a.kind) !== null;
  const lattice = isShield ? latticeSprite(a.kind, a.radius) : null;
  const tilt = a.squareTilt();
  ctx.save();
  ctx.rotate(tilt);
  if (isShield) {
    renderPieces(ctx, a, s, a.rotation + tilt);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    blit(ctx, frontSprite(a.kind, a.radius));
    paintShieldLight(ctx, a.radius, a.hue, rotateLight(WORLD_LIGHT, -(a.rotation + tilt)));
  } else {
    renderRelicHeart(ctx, a, s);
  }
  renderWave(ctx, a, s, lattice);
  renderDeflect(ctx, a, lattice);
  ctx.restore();
};
