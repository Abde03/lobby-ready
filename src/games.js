// Sensitivity math shared by every game.
//
// "yaw" is how many degrees a game turns the camera for one mouse count at
// sensitivity 1.0. Two setups feel identical when they turn the same number of
// degrees per centimetre of mouse movement, so everything is compared in
// cm/360: how far you move the mouse to spin a full circle.

export const GAMES = [
  { id: 'valorant', short: 'VAL', name: 'Valorant', yaw: 0.07, fov: 103, decimals: 3, style: 'tactical', sens: 0.4 },
  {
    id: 'cs2', short: 'CS2', name: 'Counter-Strike 2', yaw: 0.022, fov: 106.26, decimals: 3, style: 'tactical', sens: 1.25,
    command: (s) => `sensitivity ${s}`,
  },
  { id: 'apex', short: 'APEX', name: 'Apex Legends', yaw: 0.022, fov: 106.26, decimals: 2, style: 'tracking', sens: 1.6 },
  { id: 'ow2', short: 'OW2', name: 'Overwatch 2', yaw: 0.0066, fov: 103, decimals: 2, style: 'tracking', sens: 5 },
  { id: 'custom', short: 'OTHER', name: 'Other game', yaw: 0.022, fov: 103, decimals: 3, style: 'tactical', sens: 1, custom: true },
];

export const gameById = (id) => GAMES.find((g) => g.id === id) || GAMES[0];

export const yawOf = (profile) => {
  const g = gameById(profile.game);
  return g.custom ? profile.customYaw : g.yaw;
};

/** Centimetres of mouse movement for a full 360° turn. */
export function cm360(sens, dpi, yaw) {
  if (!(sens > 0 && dpi > 0 && yaw > 0)) return NaN;
  return (360 / (sens * yaw) / dpi) * 2.54;
}

/** In-game sensitivity that gives `cm` cm/360 at `dpi` in a game with this yaw. */
export function sensFor(cm, dpi, yaw) {
  if (!(cm > 0 && dpi > 0 && yaw > 0)) return NaN;
  return (360 * 2.54) / (cm * dpi * yaw);
}

/** Camera rotation (radians) per mouse count for a given cm/360. */
export function radPerCount(cm, dpi) {
  return (2 * Math.PI) / ((cm / 2.54) * dpi);
}

/** Vertical FOV (degrees) from a horizontal FOV measured on a 16:9 screen. */
export function verticalFov(h169) {
  const h = (h169 * Math.PI) / 180;
  return (2 * Math.atan(Math.tan(h / 2) / (16 / 9)) * 180) / Math.PI;
}

export const roundTo = (v, decimals) => Number(v.toFixed(decimals));

export const fmtSens = (v, decimals) => (Number.isFinite(v) ? v.toFixed(decimals) : '—');
