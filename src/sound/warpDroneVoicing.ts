import type { HaloMusicVariation } from "../Sound";
import type { FullHaloSong } from "../game/haloFullMusicConfig";

// The Warp Cannon's held-charge drone (Sound.startWarpCharge) is voiced from
// whatever music is playing, so the charge sits inside the track's harmony
// instead of laying the same C-major triad over all of them. Every track is a
// C-pedal loop, but each leans on its own colour over that C — the minor
// third, the flat seventh, the flat second — and the drone takes its notes
// from that colour.
//
// Each palette is the track's strongest pitch classes (semitones over C, as
// measured off its stems' chroma), plus the pedal the drone growls on
// (semitones from C3). "none" is the bare bass field, which is C major.
type DronePalette = { pedal: number; pcs: readonly number[] };

const BASS_FIELD: DronePalette = { pedal: 0, pcs: [0, 2, 7, 11] };

const PALETTES: Partial<Record<HaloMusicVariation | FullHaloSong, DronePalette>> = {
  "cinematic-el": { pedal: 0, pcs: [0, 2, 4, 9] },
  "musicbox-sb": { pedal: 0, pcs: [0, 2, 4, 7] },
  "synthwave-el": { pedal: 0, pcs: [0, 2, 7, 9] },
  "vaporwave-el": { pedal: 0, pcs: [0, 2, 4, 7] },
  "outerwilds-el": { pedal: 0, pcs: [0, 7, 9, 10] },
  "cathedral-hymn-el": { pedal: -3, pcs: [0, 4, 9, 11] },
  "lost-transmission-el": { pedal: -5, pcs: [2, 7, 9, 11] },
  "underwater-requiem-el": { pedal: 0, pcs: [0, 3, 5, 10] },
  "spectral-toll-sb": { pedal: -5, pcs: [3, 5, 7, 9] },
  "vigil-sb": { pedal: 0, pcs: [0, 1, 7, 10] },
  "knell-sb": { pedal: 0, pcs: [0, 1, 7, 8] },
  mothlight: { pedal: 0, pcs: [0, 2, 4, 7] },
};

const C2 = 65.41;
const hzOf = (semisFromC2: number): number => C2 * 2 ** (semisFromC2 / 12);

// The palette's notes from G2 up, ascending, as semitones from C2.
const ladderOf = (pcs: readonly number[]): number[] => {
  const out: number[] = [];
  for (let s = 7; s < 60; s++) if (pcs.includes(s % 12)) out.push(s);
  return out;
};

// What the drone plays at one charge tier: a pedal under everything, a held
// dyad that climbs a rung of the palette each tier, and a slow figure that
// walks over the top of it one note per beat — low, high, higher, high —
// so each tier is a new, tenser register of the same harmony.
export type DroneVoicing = { pedalHz: number; hold: [number, number]; walk: number[] };

export const warpDroneVoicing = (track: HaloMusicVariation | FullHaloSong, tier: number): DroneVoicing => {
  const palette = PALETTES[track] ?? BASS_FIELD;
  const ladder = ladderOf(palette.pcs);
  const at = (i: number) => hzOf(ladder[Math.min(ladder.length - 1, i)]);
  const base = 2 + 2 * tier;
  return {
    // An octave over C2: the sub below it is the bomb's and the bass field's.
    pedalHz: hzOf(12 + palette.pedal),
    hold: [at(base), at(base + 2)],
    walk: [at(base + 4), at(base + 5), at(base + 6), at(base + 5)],
  };
};
