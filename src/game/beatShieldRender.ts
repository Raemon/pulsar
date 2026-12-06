import type { Asteroid, AsteroidKind } from "../Asteroid";
import { drawGlow } from "../glow";
import { TAU } from "../vec";
import { ENTITY_STATS } from "./entityConfig";
import { BEAT_GRID, BEAT_WINDOW } from "./rhythmConstants";

// Beat cubes are relics in nested shields. The ruby big tier and the blue middle
// tier are force fields: nearly clear in the middle, glowing at the edges, with a
// faint hex mesh for a material. Each shows, as ghosts, the two pieces it breaks
// into — counter-rotating one full turn per two beats, settling square on every
// beat — and the gold last tier is the solid relic itself. The relic is the
// light: every shield glows warm from the gold inside it, and each beat runs
// outward through the layers — the gold flares, then the pieces inside, then a
// wave crosses the outer field and reaches its rim on the beat, the instant the
// shield lets a hit through, and leaves as a soft glow easing outward.
// Everything paints in the cube's square frame (Asteroid.squareTilt), where the
// rock's radius is the half-side and the corners sit at (±R, ±R). Live state
// comes from the beatShieldClock field tickBeatShields copies onto the rock.
// A shield's lit rim, sheen and glint, and the relic's star, are drawn live
// against the screen's light so they hold still as the cube turns.

type Light = { x: number; y: number };
// The game's light, from the upper left of the screen.
const WORLD_LIGHT: Light = { x: -0.7, y: -0.72 };
const RELIC_HUE = ENTITY_STATS.beatShieldCrystalTiny!.hue!;
// The relic's flat table face, as a fraction of its half-side.
const RELIC_TABLE = 0.55;
// A shield's corner radius, as a fraction of its half-side; the relic stays sharp.
const SHELL_ROUND = 0.08;
// The two pieces inside a shield: half-side as a fraction of the shell's, and
// the gap between their corners along the diagonal they sit on — sized so they
// never touch each other or the rim at any angle.
const PIECE_SCALE = 0.36;
const PIECE_GAP = 0.04;
// How a shield shows its pieces. A blue ghost is faint by construction. The gold
// is drawn thin and then added back as light, and skips the shield's glaze, so it
// stays warm instead of mixing with the blue toward olive.
type PieceLook = { alpha: number; glow: number; glaze: boolean; added: number };
const pieceLook = (piece: AsteroidKind): PieceLook =>
  piece === "beatShieldCrystalTiny"
    ? { alpha: 0.28, added: 0.18, glow: 0.16, glaze: false }
    : { alpha: 0.5, added: 0, glow: 0.08, glaze: true };
// The lit rim's core lightness: ruby runs darker so it stays ruby, not neon pink.
const rimLightness = (kind: AsteroidKind): number => (kind === "beatShieldCrystal" ? 66 : 82);
// How long the spin lingers square around each beat (0 = steady, 1 = stops dead).
const SPIN_DWELL = 0.4;
// The beat's cascade, in seconds from the beat: the gold, then the pieces, then
// the wave over the outer field from half-way out to the rim.
const RELIC_PEAK = -0.16;
const PIECE_PEAK = -0.08;
const WAVE_START = -0.1;
const WAVE_FADE_IN = 0.03;
const SHED_LIFE = 0.18;

const pieceKind = (kind: AsteroidKind): AsteroidKind | null =>
  kind === "beatShieldCrystal" ? "beatShieldCrystalSmall"
  : kind === "beatShieldCrystalSmall" ? "beatShieldCrystalTiny"
  : null;

const hueOf = (kind: AsteroidKind): number => ENTITY_STATS[kind]!.hue!;

const rotateLight = (l: Light, angle: number): Light => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return { x: l.x * c - l.y * s, y: l.x * s + l.y * c };
};

const traceSquare = (ctx: CanvasRenderingContext2D, h: number) => {
  ctx.beginPath();
  ctx.rect(-h, -h, h * 2, h * 2);
};

// A square of half-side h with corners rounded to r (r = h is a circle), added
// to the current path.
const addRounded = (ctx: CanvasRenderingContext2D, h: number, r: number) => {
  const k = Math.max(0, Math.min(r, h));
  ctx.moveTo(-h + k, -h);
  ctx.arcTo(h, -h, h, h, k);
  ctx.arcTo(h, h, -h, h, k);
  ctx.arcTo(-h, h, -h, -h, k);
  ctx.arcTo(-h, -h, h, -h, k);
  ctx.closePath();
};

const traceShell = (ctx: CanvasRenderingContext2D, h: number) => {
  ctx.beginPath();
  addRounded(ctx, h, h * SHELL_ROUND);
};

// Light bleeding off the rim into space, falling off with distance: stacked
// strokes, each narrower and brighter, so it reads as glow rather than a band.
const strokeHalo = (ctx: CanvasRenderingContext2D, h: number, H: number, strength: number) => {
  for (const [width, alpha] of [[0.32, 0.022], [0.2, 0.035], [0.1, 0.05]]) {
    ctx.lineWidth = h * width;
    ctx.strokeStyle = `hsla(${H}, 95%, 64%, ${(alpha * strength).toFixed(3)})`;
    traceShell(ctx, h);
    ctx.stroke();
  }
};

// The band of a shell-shaped ring from half-side `outer` inward by `width`.
const traceShellRing = (ctx: CanvasRenderingContext2D, outer: number, width: number, h: number) => {
  const inner = Math.max(0, outer - width);
  ctx.beginPath();
  addRounded(ctx, outer, h * SHELL_ROUND);
  if (inner > 0) addRounded(ctx, inner, h * SHELL_ROUND * (inner / outer));
};

const corner = (k: number, half: number) => {
  const a = Math.PI / 4 + (k * Math.PI) / 2;
  return { x: Math.cos(a) * half * Math.SQRT2, y: Math.sin(a) * half * Math.SQRT2 };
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

// The two piece slots, on the diagonal away from the lit corner.
const pieceSlots = (h: number) => {
  const c = h * (PIECE_SCALE + PIECE_GAP / Math.SQRT2);
  return [{ x: c, y: -c }, { x: -c, y: c }];
};

// A gaussian bump around `peak`, rising over `rise` seconds and falling over `fall`.
const pulse = (s: number, peak: number, rise: number, fall: number): number => {
  const d = (s - peak) / (s < peak ? rise : fall);
  return Math.exp(-d * d);
};

// The gold relic: a step cut — a bright table ringed by four bevels, each
// flat-shaded by its true normal against the light, shadows drifting to amber
// and highlights to cream. A ghost (the relic seen inside a shield) has no
// contact rim.
const paintRelic = (ctx: CanvasRenderingContext2D, h: number, H: number, light: Light, ghost = false) => {
  const table = h * RELIC_TABLE;
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  traceSquare(ctx, h);
  ctx.clip();

  const body = ctx.createRadialGradient(light.x * h * 0.5, light.y * h * 0.5, h * 0.05, 0, 0, h * 1.4);
  body.addColorStop(0, `hsla(${H - 2}, 90%, 52%, 1)`);
  body.addColorStop(0.5, `hsla(${H - 8}, 88%, 34%, 1)`);
  body.addColorStop(1, `hsla(${H - 14}, 85%, 18%, 1)`);
  ctx.fillStyle = body;
  ctx.fillRect(-h, -h, h * 2, h * 2);

  for (let k = 0; k < 4; k++) {
    const o0 = corner(k, h * 1.05), o1 = corner(k + 1, h * 1.05);
    const i0 = corner(k, table), i1 = corner(k + 1, table);
    const nx = (o0.x + o1.x) / 2, ny = (o0.y + o1.y) / 2;
    const f = (nx * light.x + ny * light.y) / (Math.hypot(nx, ny) || 1);
    ctx.fillStyle = f > 0
      ? `hsla(${H + 2 * f}, 95%, ${40 + 20 * f}%, 0.85)`
      : `hsla(${H - 14 + 2 * f}, 85%, ${40 + 18 * f}%, 0.85)`;
    ctx.beginPath();
    ctx.moveTo(o0.x, o0.y);
    ctx.lineTo(o1.x, o1.y);
    ctx.lineTo(i1.x, i1.y);
    ctx.lineTo(i0.x, i0.y);
    ctx.closePath();
    ctx.fill();
  }

  traceSquare(ctx, table);
  const face = ctx.createLinearGradient(light.x * table, light.y * table, -light.x * table, -light.y * table);
  face.addColorStop(0, `hsla(${H + 2}, 100%, 70%, 1)`);
  face.addColorStop(1, `hsla(${H - 6}, 95%, 48%, 1)`);
  ctx.fillStyle = face;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = `hsla(${H + 4}, 100%, 86%, 0.5)`;
  ctx.stroke();

  const sx = light.x * h * 0.6, sy = light.y * h * 0.6;
  const spec = ctx.createRadialGradient(sx, sy, 0, sx, sy, h * 0.4);
  spec.addColorStop(0, `hsla(${H + 4}, 80%, 92%, 0.45)`);
  spec.addColorStop(0.4, `hsla(${H + 2}, 80%, 75%, 0.14)`);
  spec.addColorStop(1, `hsla(${H}, 80%, 60%, 0)`);
  ctx.fillStyle = spec;
  ctx.fillRect(-h, -h, h * 2, h * 2);
  ctx.restore();

  ctx.save();
  ctx.lineJoin = "miter";
  if (!ghost) {
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = `hsla(${H - 20}, 70%, 6%, 0.85)`;
    traceSquare(ctx, h);
    ctx.stroke();
  }
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = `hsla(${H + 2}, 85%, 78%, 0.35)`;
  traceSquare(ctx, h * 0.97);
  ctx.stroke();
  ctx.restore();
};

// The shield's hex mesh, clipped to its shell.
const paintHexes = (ctx: CanvasRenderingContext2D, h: number, H: number, alpha: number, width = 0.7) => {
  ctx.save();
  traceShell(ctx, h);
  ctx.clip();
  const side = h * 0.12;
  const rowStep = side * Math.sqrt(3);
  ctx.beginPath();
  for (let col = 0, x = -h - side; x <= h + side; col++, x += side * 1.5) {
    for (let y = -h - rowStep + ((col % 2) * rowStep) / 2; y <= h + rowStep; y += rowStep) {
      for (let k = 0; k <= 6; k++) {
        const a = (k * Math.PI) / 3;
        const px = x + Math.cos(a) * side, py = y + Math.sin(a) * side;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
    }
  }
  ctx.lineWidth = width;
  ctx.strokeStyle = `hsla(${H - 10}, 90%, 80%, ${alpha})`;
  ctx.stroke();
  ctx.restore();
};

// The force field itself, baked into the rock's own sprite and drawn additive:
// a glow bleeding out into space, an all-but-clear middle, edges thickening
// with light the way a bubble's do, and the faint mesh.
const paintShieldField = (ctx: CanvasRenderingContext2D, h: number, H: number) => {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  strokeHalo(ctx, h, H, 1);

  traceShell(ctx, h);
  ctx.clip();
  const body = ctx.createRadialGradient(-h * 0.4, -h * 0.5, h * 0.05, 0, 0, h * 1.5);
  body.addColorStop(0, `hsla(${H - 8}, 80%, 60%, 0.07)`);
  body.addColorStop(1, `hsla(${H + 6}, 80%, 45%, 0.05)`);
  ctx.fillStyle = body;
  ctx.fillRect(-h, -h, h * 2, h * 2);
  // Strokes centred on the edge, of which the clip keeps the inner half.
  for (const [width, alpha] of [[0.7, 0.025], [0.35, 0.05], [0.14, 0.09], [0.05, 0.18]]) {
    ctx.lineWidth = h * width;
    ctx.strokeStyle = `hsla(${H - 6}, 95%, 62%, ${alpha})`;
    traceShell(ctx, h);
    ctx.stroke();
  }
  ctx.restore();
  paintHexes(ctx, h, H, 0.025);
};

// The shield's near side, over its pieces: a tinted glaze, deepest in the
// middle, so the pieces sit behind glass (left off over gold), and a soft
// underlay for the rim.
const paintShieldFront = (ctx: CanvasRenderingContext2D, h: number, H: number, glazed: boolean) => {
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  traceShell(ctx, h);
  if (glazed) {
    const glaze = ctx.createRadialGradient(0, 0, 0, 0, 0, h * 1.2);
    glaze.addColorStop(0, `hsla(${H}, 60%, 35%, 0.12)`);
    glaze.addColorStop(1, `hsla(${H}, 60%, 35%, 0.03)`);
    ctx.fillStyle = glaze;
    ctx.fill();
  }
  ctx.globalCompositeOperation = "lighter";
  ctx.lineWidth = 3;
  ctx.strokeStyle = `hsla(${H}, 90%, 60%, 0.18)`;
  ctx.stroke();
  ctx.restore();
};

// The shield's light, given in its own frame: the rim's bright stroke, strongest
// on the lit side, a soft sheen across the near half, and a glint on whichever
// corners face the light.
const paintShieldLight = (ctx: CanvasRenderingContext2D, h: number, H: number, light: Light, rimL: number) => {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const rim = ctx.createLinearGradient(light.x * h, light.y * h, -light.x * h, -light.y * h);
  rim.addColorStop(0, `hsla(${H - 2}, 95%, ${rimL}%, 0.85)`);
  rim.addColorStop(1, `hsla(${H}, 90%, ${rimL - 10}%, 0.4)`);
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = rim;
  traceShell(ctx, h - 0.6);
  ctx.stroke();

  ctx.save();
  traceShell(ctx, h);
  ctx.clip();
  ctx.rotate(Math.atan2(light.y, light.x));
  for (const [at, width, alpha] of [[0.78, 0.3, 0.12], [0.5, 0.12, 0.07]]) {
    const lo = h * (at - width / 2), hi = h * (at + width / 2);
    const band = ctx.createLinearGradient(lo, 0, hi, 0);
    band.addColorStop(0, `hsla(${H - 20}, 60%, 95%, 0)`);
    band.addColorStop(0.5, `hsla(${H - 20}, 60%, 95%, ${alpha})`);
    band.addColorStop(1, `hsla(${H - 20}, 60%, 95%, 0)`);
    ctx.fillStyle = band;
    ctx.fillRect(lo, -h * 2, hi - lo, h * 4);
  }
  ctx.restore();

  const len = Math.hypot(light.x, light.y);
  for (let k = 0; k < 4; k++) {
    const p = corner(k, h * 0.9);
    const facing = (p.x * light.x + p.y * light.y) / (Math.hypot(p.x, p.y) * len);
    if (facing <= 0) continue;
    const glow = facing ** 5;
    drawGlow(ctx, p.x, p.y, h * 0.18, 0, 0.45 * glow, true);
    ctx.globalAlpha = 1;
    ctx.fillStyle = `hsla(${H - 24}, 60%, 98%, ${(0.8 * glow).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(0.9, h * 0.035), 0, TAU);
    ctx.fill();
  }
  ctx.restore();
};

// A piece as seen inside its shield: a ghost of a blue shield holding two faint
// gold squares in a soft glow, or a ghost of the gold relic.
const paintPieceGhost = (ctx: CanvasRenderingContext2D, kind: AsteroidKind, q: number) => {
  const H = hueOf(kind);
  if (!pieceKind(kind)) {
    paintRelic(ctx, q, H, WORLD_LIGHT, true);
    return;
  }
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  traceShell(ctx, q);
  ctx.fillStyle = `hsla(${H}, 80%, 55%, 0.1)`;
  ctx.fill();
  ctx.save();
  ctx.clip();
  for (const [width, alpha] of [[0.3, 0.08], [0.1, 0.18]]) {
    ctx.lineWidth = q * width;
    ctx.strokeStyle = `hsla(${H - 6}, 95%, 62%, ${alpha})`;
    traceShell(ctx, q);
    ctx.stroke();
  }
  ctx.restore();
  for (const slot of pieceSlots(q)) {
    const r = q * 0.5;
    const ember = ctx.createRadialGradient(slot.x, slot.y, 0, slot.x, slot.y, r);
    ember.addColorStop(0, `hsla(${RELIC_HUE - 2}, 100%, 65%, 0.2)`);
    ember.addColorStop(1, `hsla(${RELIC_HUE - 2}, 100%, 65%, 0)`);
    ctx.fillStyle = ember;
    ctx.fillRect(slot.x - r, slot.y - r, r * 2, r * 2);
    const half = q * PIECE_SCALE;
    ctx.fillStyle = `hsla(${RELIC_HUE}, 95%, 60%, 0.25)`;
    ctx.fillRect(slot.x - half, slot.y - half, half * 2, half * 2);
  }
  ctx.lineWidth = 1;
  ctx.strokeStyle = `hsla(${H - 10}, 85%, 78%, 0.5)`;
  traceShell(ctx, q - 0.5);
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

const fieldSprite = bakedPerKind((kind, h) => bake(h * 1.2 + 4, (ctx) => paintShieldField(ctx, h, hueOf(kind))));
const frontSprite = bakedPerKind((kind, h) =>
  bake(h + 4, (ctx) => paintShieldFront(ctx, h, hueOf(kind), pieceLook(pieceKind(kind)!).glaze)));
const hexSprite = bakedPerKind((kind, h) => bake(h + 2, (ctx) => paintHexes(ctx, h, hueOf(kind), 0.9, 0.8)));
// Keyed by the shell: its piece at the size it shows inside that shell.
const pieceSprite = bakedPerKind((kind, h) => {
  const q = h * PIECE_SCALE;
  return bake(q * Math.SQRT2 + 4, (ctx) => paintPieceGhost(ctx, pieceKind(kind)!, q));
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

// The outer rim's flare: quick to rise, and held through the back half of the
// hit window.
const rimFlare = (s: number): number => pulse(s, 0, 0.05, 0.1);

// The gold's light under each piece, then the pieces themselves, as the beat
// comes up through them; a little brighter for as long as the shield is open.
const renderPieces = (ctx: CanvasRenderingContext2D, a: Asteroid, s: number) => {
  const h = a.radius;
  const sprite = pieceSprite(a.kind, h);
  const look = pieceLook(pieceKind(a.kind)!);
  const theta = spinAngle(a.beatShieldClock);
  const relicLight = pulse(s, RELIC_PEAK, 0.05, 0.08);
  const pieceLight = 0.5 * pulse(s, PIECE_PEAK, 0.05, 0.08) + (Math.abs(s) < BEAT_WINDOW ? 0.15 : 0);
  ctx.globalCompositeOperation = "lighter";
  for (const slot of pieceSlots(h)) drawGlow(ctx, slot.x, slot.y, h * 0.32, RELIC_HUE - 2, look.glow + 0.3 * relicLight);
  pieceSlots(h).forEach((slot, i) => {
    ctx.save();
    ctx.translate(slot.x, slot.y);
    ctx.rotate(i === 0 ? theta : -theta);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = look.alpha;
    blit(ctx, sprite);
    const added = look.added + pieceLight;
    if (added > 0.01) {
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = added;
      blit(ctx, sprite);
    }
    ctx.restore();
  });
  ctx.globalAlpha = 1;
};

// The wave across the outer field, lighting the mesh where it passes, and the
// field brightening as it arrives on the beat.
const renderFieldWave = (ctx: CanvasRenderingContext2D, a: Asteroid, s: number) => {
  const h = a.radius, H = a.hue;
  ctx.globalCompositeOperation = "lighter";
  if (s >= WAVE_START && s <= 0) {
    const u = 0.5 + (0.5 * (s - WAVE_START)) / -WAVE_START;
    const front = h * u;
    const k = Math.min(1, (s - WAVE_START) / WAVE_FADE_IN);
    ctx.fillStyle = `hsla(${H - 10}, 90%, 70%, ${(0.14 * k).toFixed(3)})`;
    traceShellRing(ctx, front, h * 0.28, h);
    ctx.fill("evenodd");
    ctx.fillStyle = `hsla(${H - 12}, 90%, 80%, ${(0.22 * k).toFixed(3)})`;
    traceShellRing(ctx, front, h * 0.08, h);
    ctx.fill("evenodd");
    ctx.save();
    traceShellRing(ctx, front, h * 0.3, h);
    ctx.clip("evenodd");
    ctx.globalAlpha = 0.6 * k;
    blit(ctx, hexSprite(a.kind, h));
    ctx.restore();
  }
  const flare = rimFlare(s);
  if (flare > 0.01) {
    ctx.globalAlpha = 0.6 * flare;
    blit(ctx, fieldSprite(a.kind, h));
    ctx.globalAlpha = 1;
    strokeHalo(ctx, h, H, 1.8 * flare);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = `hsla(${H - 8}, 95%, 74%, ${(0.6 * flare).toFixed(3)})`;
    traceShell(ctx, h);
    ctx.stroke();
  }
};

// After the beat the shield's energy leaves as a soft glow that eases a little
// way out, its corners softening as it goes.
const renderShedRing = (ctx: CanvasRenderingContext2D, a: Asteroid, s: number) => {
  if (s <= 0 || s > SHED_LIFE) return;
  const h = a.radius;
  const v = s / SHED_LIFE;
  const e = 1 - (1 - v) * (1 - v);
  const r = h * (1 + 0.3 * e);
  const round = h * SHELL_ROUND + (r * 0.35 - h * SHELL_ROUND) * e;
  const fade = (1 - v) * (1 - v);
  ctx.globalCompositeOperation = "lighter";
  for (const [width, alpha] of [[0.16, 0.05], [0.08, 0.08], [0.03, 0.14]]) {
    ctx.lineWidth = h * width;
    ctx.strokeStyle = `hsla(${a.hue - 6}, 100%, 62%, ${(alpha * fade).toFixed(3)})`;
    ctx.beginPath();
    addRounded(ctx, r, round);
    ctx.stroke();
  }
};

// The relic on the beat: a cream bloom from its table, a warm halo, its rim
// lit, and its star glint swelling; the star sits on the lit corner at rest.
const renderRelic = (ctx: CanvasRenderingContext2D, a: Asteroid, s: number, light: Light, screenAngle: number) => {
  const h = a.radius, H = a.hue;
  const flare = rimFlare(s);
  ctx.globalCompositeOperation = "lighter";
  if (flare > 0.01) {
    drawGlow(ctx, 0, 0, h * 2, H, 0.3 * flare);
    ctx.globalAlpha = 1;
    const bloom = ctx.createRadialGradient(0, 0, 0, 0, 0, h * 0.6);
    bloom.addColorStop(0, `hsla(${H + 4}, 100%, 90%, ${(0.55 * flare).toFixed(3)})`);
    bloom.addColorStop(1, `hsla(${H + 4}, 100%, 90%, 0)`);
    ctx.fillStyle = bloom;
    ctx.fillRect(-h * 0.6, -h * 0.6, h * 1.2, h * 1.2);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = `hsla(${H + 2}, 100%, 78%, ${(0.6 * flare).toFixed(3)})`;
    traceSquare(ctx, h);
    ctx.stroke();
  }
  const at = litCorner(h * 0.85, light);
  const arm = h * 0.45 * (0.6 + 0.8 * flare);
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.rotate(-screenAngle);
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const star = ctx.createLinearGradient(-dx * arm, -dy * arm, dx * arm, dy * arm);
    star.addColorStop(0, `hsla(${H + 4}, 100%, 95%, 0)`);
    star.addColorStop(0.5, `hsla(${H + 4}, 100%, 97%, 0.8)`);
    star.addColorStop(1, `hsla(${H + 4}, 100%, 95%, 0)`);
    ctx.strokeStyle = star;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-dx * arm, -dy * arm);
    ctx.lineTo(dx * arm, dy * arm);
    ctx.stroke();
  }
  drawGlow(ctx, 0, 0, h * 0.25 * (0.6 + 0.8 * flare), 0, 0.6, true);
  ctx.globalAlpha = 1;
  ctx.restore();
};

// A shot the shield turned away lights its whole mesh and rim for the glance,
// instead of the round hit flash other rocks show; the relic just flashes.
const renderDeflect = (ctx: CanvasRenderingContext2D, a: Asteroid, isShield: boolean) => {
  const flash = a.flashAmount;
  if (flash <= 0) return;
  const h = a.radius, H = a.hue;
  ctx.globalCompositeOperation = "lighter";
  if (isShield) {
    ctx.globalAlpha = 0.6 * flash;
    blit(ctx, hexSprite(a.kind, h));
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = `hsla(${H - 8}, 95%, 80%, ${(0.5 * flash).toFixed(3)})`;
    traceShell(ctx, h);
  } else {
    ctx.fillStyle = `hsla(${H + 4}, 100%, 90%, ${(0.25 * flash).toFixed(3)})`;
    ctx.fillRect(-h, -h, h * 2, h * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = `hsla(${H + 2}, 100%, 85%, ${(0.6 * flash).toFixed(3)})`;
    traceSquare(ctx, h);
  }
  ctx.stroke();
};

export const isShieldTier = (kind: AsteroidKind): boolean => pieceKind(kind) !== null;

// Bakes the tier's static body into the rock's sprite: the force field for a
// shield (renderBeatShield draws the rest live), the whole relic for gold, lit
// in the rock's own frame like every other baked body.
export const paintBeatCube = (ctx: CanvasRenderingContext2D, a: Asteroid) => {
  const tilt = a.squareTilt();
  ctx.save();
  ctx.rotate(tilt);
  if (isShieldTier(a.kind)) paintShieldField(ctx, a.radius, a.hue);
  else paintRelic(ctx, a.radius, a.hue, rotateLight(WORLD_LIGHT, -tilt));
  ctx.restore();
};

// Drawn in the asteroid's local (translated + rotated) frame, over its sprite.
export const renderBeatShield = (ctx: CanvasRenderingContext2D, a: Asteroid) => {
  const s = beatOffset(a.beatShieldClock);
  const tilt = a.squareTilt();
  const isShield = isShieldTier(a.kind);
  ctx.save();
  ctx.rotate(tilt);
  if (isShield) {
    renderPieces(ctx, a, s);
    blit(ctx, frontSprite(a.kind, a.radius));
    paintShieldLight(ctx, a.radius, a.hue, rotateLight(WORLD_LIGHT, -(a.rotation + tilt)), rimLightness(a.kind));
    renderFieldWave(ctx, a, s);
    renderShedRing(ctx, a, s);
  } else {
    renderRelic(ctx, a, s, rotateLight(WORLD_LIGHT, -tilt), a.rotation + tilt);
  }
  renderDeflect(ctx, a, isShield);
  ctx.restore();
};
