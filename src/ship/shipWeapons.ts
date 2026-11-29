import type { Ship } from "../Ship";
import { startVolley } from "../game/missHints";
import { Vec, add, mul, fromAngle } from "../vec";
import { Bullet, BOMB_DRAG } from "../Bullet";
import { PowerupKind } from "../Canister";
import { BEAT_GRID } from "../game/rhythmConstants";

// every prong sits 15° from its neighbour. Exported so metalChunk can lay two shards
// on the first-tier prong pair's rays (±one step off the heading) — see Asteroid.split.
export const PRONG_ANGLE_STEP = Math.PI / 12;

// prongCount n yields a straight-ahead shot plus n pairs, pair k at ±k steps:
// count 0 → [0]; 1 → 0,±15; 2 → 0,±15,±30; 3 → 0,±15,±30,±45. The fan closes
// into a full ring at 12 pairs and overlaps beyond that.
//
// INVARIANT: a weapon's fire loop and its reticule must iterate the SAME fan —
// every entry fires a shot AND draws an aim glyph. Don't compute a single aim
// point from ship.heading in a sight; expose a fan-shaped aim helper next to
// the fire code and have both consume it (see laserAimFan in laserShot.ts;
// the bullet path fans inside computeReticulePositions).
export const prongOffsets = (prongCount: number): number[] => {
  const shots = 2 * prongCount + 1;
  return Array.from({ length: shots }, (_, i) => (i - prongCount) * PRONG_ANGLE_STEP);
};

// pierce extends bullet lifetime so the punch-through shot also reaches farther,
// making the powerup feel like a true "penetrating" upgrade and not just multi-hit.
const PIERCE_RANGE_MULT = 2;
// longshot extends bullet range 1.5x so a shot reaches further than the 1-beat reticule.
const LONGSHOT_RANGE_MULT = 1.5;
// combo ≥ 12 (super-boosted) stretches an on-beat shot's life 1.5× — the reward is reach.
const SUPERBOOSTED_RANGE_MULT = 1.5;

// Flight time of a stock shot under the live range upgrades. The bullet, the laser
// (whose beam overshoots this) and the beat reticules all read it, so each upgrade
// stretches every weapon's reach and its sight together.
export const shotLife = (ship: Ship, superBoosted: boolean): number => {
  let life = ship.bulletLife;
  if (ship.pierceActive) life *= PIERCE_RANGE_MULT;
  if (ship.longshotActive) life *= LONGSHOT_RANGE_MULT;
  if (superBoosted) life *= SUPERBOOSTED_RANGE_MULT;
  return life;
};

// Beat slots a shot of this life reaches — one reticule per slot.
export const beatSlotCount = (life: number): number => Math.max(1, Math.floor(life / BEAT_GRID));

// Where every weapon leaves the ship: a touch ahead of the hull along the
// (possibly prong-offset) heading.
export const muzzleOf = (ship: Ship, headingOffset = 0): Vec =>
  add(ship.pos, mul(fromAngle(ship.heading + headingOffset, 1), ship.radius + 4));

// bullet inherits a fraction of ship velocity so muzzle output reads as physical, not portaled.
const BULLET_VEL_INHERIT = 0.4;

// A bomb inherits none of the ship's velocity. Its blast lands where it sits,
// judged against rocks in the world; inherited momentum would move that spot by
// up to ±92px a beat depending on how the ship was flying — as wide as the blast
// — and under the ship-pinned camera would make a mine thrown at full thrust hang
// off the nose. The sight still runs the launch velocity through shotPositionAt,
// inherited part included, so it tracks the shell if this ever changes.
export const shotVelInherit = (ship: Ship): number => (ship.bombActive ? 0 : BULLET_VEL_INHERIT);

// Seconds a shot would need at its launch velocity to cover what it really covers
// in `t`. A stock shot keeps its speed, so that's `t`; a bomb's whole velocity
// (inherited part included) decays under BOMB_DRAG, as in Bullet.update, so it
// approaches 1 / BOMB_DRAG — reached at t = Infinity, where the mine settles.
export const shotFlightTime = (ship: Ship, t: number): number =>
  ship.bombActive ? (1 - Math.exp(-BOMB_DRAG * t)) / BOMB_DRAG : t;

// How far a shot has flown along its heading `t` seconds after leaving the muzzle,
// before inherited ship velocity. Every consumer of "where is the shot after N
// beats" — the beat reticules, the aim circle, the drift-aim distance reference —
// reads this so the sight matches the shell. (Kept apart from shotFlightTime so
// the sim's drift-lock geometry rounds exactly as recorded replays expect.)
export const shotTravel = (ship: Ship, t: number): number =>
  ship.bombActive
    ? (ship.bulletSpeed * (1 - Math.exp(-BOMB_DRAG * t))) / BOMB_DRAG
    : ship.bulletSpeed * t;

// Velocity a shot fired now at `headingOffset` leaves the muzzle with.
const shotLaunchVel = (ship: Ship, headingOffset: number): Vec =>
  add(mul(fromAngle(ship.heading + headingOffset, 1), ship.bulletSpeed), mul(ship.vel, shotVelInherit(ship)));

// Unit direction a shot fired now at `headingOffset` flies along — bent off the
// heading by inherited ship velocity. Drag only slows a bomb, never turns it.
// Exported so metalChunk can lay its wedges on the true prong rays (Asteroid.split).
export const shotRayDir = (ship: Ship, headingOffset: number): Vec => {
  const v = shotLaunchVel(ship, headingOffset);
  return mul(v, 1 / (Math.hypot(v.x, v.y) || 1));
};

// Where a shot fired now at `headingOffset` will be `t` seconds later — the one
// trajectory both the fired shell and its sight follow.
export const shotPositionAt = (ship: Ship, headingOffset: number, t: number): Vec => {
  const dir = fromAngle(ship.heading + headingOffset, 1);
  const inherited = mul(ship.vel, shotVelInherit(ship) * shotFlightTime(ship, t));
  return add(add(muzzleOf(ship, headingOffset), mul(dir, shotTravel(ship, t))), inherited);
};

// Where a bomb thrown now at `headingOffset` comes to rest, if nothing knocks it
// aside: bulletSpeed / BOMB_DRAG (310px) past the muzzle. The bomb's crosshair sits
// here, since a mine left alone is blown wherever it settled.
export const bombRestPosition = (ship: Ship, headingOffset: number): Vec =>
  shotPositionAt(ship, headingOffset, Infinity);

// Where a mine already in flight will settle, from its live state: drag carries it
// vel / BOMB_DRAG further. Pinned to the world, so the ship flying on after the
// throw doesn't drag the mark with it, and it follows the mine after a bounce.
export const liveBombRestPosition = (b: Bullet): Vec => add(b.pos, mul(b.vel, 1 / BOMB_DRAG));

// Bomb beat slots, for the drift lock: a settling mine is 196px out on the first
// beat and 268px on the second, and has barely moved after that (295, then 310 at
// rest). Only the first is drawn — as the blast preview — and the crosshair marks
// the resting spot (bombRestPosition) instead of any one beat.
export const BOMB_SIGHT_SLOTS = 2;

// A thrown mine still waiting for its detonating press. While one is live the
// fire button is its detonator, not a launcher (shipPhysics.updateFireTrigger),
// so only one volley is ever in play.
export const isLiveBomb = (b: Bullet): boolean => b.bomb && b.life > 0;
export const hasLiveBomb = (bullets: Bullet[]): boolean => bullets.some(isLiveBomb);

// (Re)sets a stock shot's flight time. The farthest reticule sits at
// beatSlotCount(life) beats out; anything past that can't land on a beat, so the
// bullet fades across the leftover tail to expiry.
export const setShotLife = (bullet: Bullet, life: number) => {
  bullet.life = life;
  bullet.maxLife = life;
  bullet.fadeStartLife = Math.max(0, life - beatSlotCount(life) * BEAT_GRID);
};

const launchBullet = (ship: Ship, headingOffset: number, warpCharge: number): Bullet => {
  const bullet = new Bullet(muzzleOf(ship, headingOffset), shotLaunchVel(ship, headingOffset), 0);
  if (ship.bombActive) {
    // A bomb never times out: it rests where drag leaves it until the player's
    // next fire press detonates it (game/bombShot.ts).
    bullet.bomb = true;
    bullet.life = bullet.maxLife = Infinity;
    return bullet;
  }
  bullet.pierce = ship.pierceActive;
  bullet.warp = ship.warpCannonActive;
  bullet.warpCharge = warpCharge;
  setShotLife(bullet, shotLife(ship, false));
  return bullet;
};

// single fire event yields one bullet per prongOffsets entry; prong must share its on-beat flag across all.
// `warpCharge`: the tier a released Warp Cannon charge reached (ignored otherwise).
export const fireBullets = (ship: Ship, bullets: Bullet[], warpCharge = 0) => {
  const volley = prongOffsets(ship.prongCount).map((offset) => launchBullet(ship, offset, warpCharge));
  bullets.push(...volley);
  if (!ship.bombActive) startVolley(volley);
};

// powerup flags are simple bool latches; shield is one-shot, the rest persist for the run.
// Bomb and Warp Cannon both replace the shell, so picking up one swaps out the other.
export const applyPowerup = (ship: Ship, kind: PowerupKind) => {
  if (kind === "prong") ship.prongCount += 1;
  else if (kind === "pierce") ship.pierceActive = true;
  else if (kind === "shield") ship.shieldActive = true;
  else if (kind === "radar") ship.radarActive = true;
  else if (kind === "longshot") ship.longshotActive = true;
  else if (kind === "sideEngines") ship.sideEnginesActive = true;
  else if (kind === "lasershot") ship.lasershotActive = true;
  else if (kind === "bomb") {
    ship.bombActive = true;
    ship.warpCannonActive = false;
  } else if (kind === "warpCannon") {
    ship.warpCannonActive = true;
    ship.bombActive = false;
  }
};
