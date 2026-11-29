import type { Game } from "../Game";
import type { Bullet } from "../Bullet";
import { formatKey, getBindings, isDown, type ControlAction } from "./controlBindings";
import { popupMissHint } from "./popups";
import { isVeteranPilot } from "./veteran";

// Pilots who aren't veterans yet and fire MISSES_BEFORE_HINT times in a row
//   without touching anything get one flashing tip, picked by the controls they
//   haven't used during that streak — the tool they're not reaching for is the
//   likeliest fix. Each tip shows at most once a run; the streak then restarts,
//   so another run of misses can surface the next one.
const MISSES_BEFORE_HINT = 4;

// One fire press: every shell it launched shares this, and the press resolves as a
//   miss once all of them have expired without touching a target.
export type ShotVolley = { live: number; touched: boolean };

type MissHint = { id: string; unused: ControlAction[]; text: () => string };

// In priority order; a tip applies when none of its controls were used in the streak.
const MISS_HINTS: MissHint[] = [
  { id: "side", unused: ["sidePort", "sideStarboard"], text: () => "Use side thrusters to control your aim" },
  { id: "turn", unused: ["rotateLeft", "rotateRight"], text: () => "Turn to line up your shot" },
  {
    id: "precise",
    unused: ["precisionTurn"],
    text: () => `Hold ${formatKey(getBindings().precisionTurn[0] ?? "control").toUpperCase()} to turn precisely`,
  },
  { id: "thrust", unused: ["thrust", "reverse"], text: () => "Thrust in closer — far shots are harder to land" },
];
const WATCHED_ACTIONS: ControlAction[] = [...new Set(MISS_HINTS.flatMap((h) => h.unused))];

export const startVolley = (bullets: Bullet[]) => {
  const volley: ShotVolley = { live: bullets.length, touched: false };
  for (const b of bullets) b.volley = volley;
};

export const markBulletTouched = (b: Bullet) => {
  if (b.volley) b.volley.touched = true;
};

// Per frame, before dead shells are pruned: records the controls in use and
//   resolves every press whose last shell just expired.
export const tickMissHints = (game: Game) => {
  for (const action of WATCHED_ACTIONS) if (isDown(game.input, action)) game.missStreakControls.add(action);
  for (const b of game.bullets) {
    if (b.life > 0 || !b.volley) continue;
    const volley = b.volley;
    b.volley = null;
    volley.live -= 1;
    if (volley.live === 0) resolveVolley(game, volley.touched);
  }
};

const resolveVolley = (game: Game, touched: boolean) => {
  if (touched) {
    resetMissStreak(game);
    return;
  }
  game.missStreak += 1;
  if (game.missStreak < MISSES_BEFORE_HINT) return;
  const hint = isVeteranPilot() || game.replayPlayer ? undefined : MISS_HINTS.find((h) =>
    !game.missHintsShown.has(h.id) && h.unused.every((a) => !game.missStreakControls.has(a)));
  resetMissStreak(game);
  if (!hint) return;
  game.missHintsShown.add(hint.id);
  game.popups.push(popupMissHint(game.ship, hint.text()));
};

const resetMissStreak = (game: Game) => {
  game.missStreak = 0;
  game.missStreakControls.clear();
};

export const resetMissHints = (game: Game) => {
  resetMissStreak(game);
  game.missHintsShown.clear();
};
