// Sensitivity finder: an A/B "eye test" for your aim.
//
// It starts with a wide range around your current cm/360, plays the slowest
// and fastest end against each other (flicks + strafe tracking), keeps the
// half of the range the winner is in, and repeats. Each round halves the range
// (in log space, so 20→40 cm is treated like 40→80 cm). If the two scores are
// within a few percent, you choose the one that felt better.

export const FINDER_FLICK = 12; // seconds of flicking per test
export const FINDER_TRACK = 8; // seconds of tracking per test
export const RANGE = 1.6; // first round tests current/1.6 and current*1.6
const CLOSE_CALL = 0.025;

/** Positive when A beat B. Each part is a relative difference in -1..1. */
export function compareTests(A, B, flickWeight) {
  const rel = (a, b) => (a + b > 0 ? (a - b) / (a + b) : 0);
  return flickWeight * rel(A.flickScore, B.flickScore) + (1 - flickWeight) * rel(A.trackScore, B.trackScore);
}

/**
 * runner:   the drill Runner
 * rpc:      cm/360 -> radians per mouse count
 * pick:     async (A, B, round, rounds) => A | B | null, asked on close calls
 * Resolves to { cm, log } or null if the player quit.
 */
export async function findSensitivity({ runner, rpc, startCm, rounds, flickWeight, pick }) {
  let lo = startCm / RANGE;
  let hi = startCm * RANGE;
  const log = [];

  for (let r = 1; r <= rounds; r++) {
    // Alternate which end goes first so fatigue/warm-up doesn't favour one side.
    const order = r % 2 ? [lo, hi] : [hi, lo];
    const tests = [];
    for (let k = 0; k < 2; k++) {
      const name = k ? 'B' : 'A';
      const cm = order[k];
      const base = { radPerCount: rpc(cm), label: `Sens ${name}` };
      const flick = await runner.play({
        ...base,
        id: 'wide',
        duration: FINDER_FLICK,
        sub: `Sens test · round ${r} of ${rounds} · flicks`,
        hint: 'Flick to each target and click.',
      });
      if (!flick) return null;
      const track = await runner.play({
        ...base,
        id: 'strafe',
        duration: FINDER_TRACK,
        countdown: 2,
        sub: `Sens test · round ${r} of ${rounds} · tracking`,
        hint: 'Keep your crosshair on the strafing target.',
      });
      if (!track) return null;
      tests.push({ name, cm, flick, track, flickScore: flick.kps * flick.acc, trackScore: track.onTarget });
    }

    const [A, B] = tests;
    const margin = compareTests(A, B, flickWeight);
    let winner;
    let decidedBy = 'score';
    if (Math.abs(margin) < CLOSE_CALL) {
      winner = await pick(A, B, r, rounds);
      if (!winner) return null;
      decidedBy = 'feel';
    } else {
      winner = margin > 0 ? A : B;
    }

    const mid = Math.sqrt(lo * hi);
    if (winner.cm < mid) hi = mid;
    else lo = mid;
    log.push({ round: r, A, B, winner: winner.name, decidedBy, margin });
  }

  return { cm: Math.sqrt(lo * hi), log };
}
