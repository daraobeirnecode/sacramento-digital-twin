import { CatmullRomCurve3, type PerspectiveCamera, Vector3 } from 'three';

/** One value, seconds in [0, DURATION], drives the camera, the clock and every vehicle. */
export const DURATION = 20;
export const WINDOW_START = 17 * 3600;
export const WINDOW_LENGTH = 15 * 60;

export const serviceTime = (t: number) => WINDOW_START + (t / DURATION) * WINDOW_LENGTH;

export function clockText(t: number): string {
  const s = Math.floor(serviceTime(t) + 1e-6);
  const h = Math.floor(s / 3600);
  return `${((h + 11) % 12) + 1}:${String(Math.floor(s / 60) % 60).padStart(2, '0')} PM PST`;
}

/** The film's 311 wave: columns rise outwards from Tower Bridge, stand for a moment and sink again. Distances in metres. */
export const CALLS_FROM = 8.5;
export const callsWave = (t: number) => ({ x: -1613, z: 68, front: Math.max(0, t - CALLS_FROM) * 1100, tail: Math.max(0, t - 14) * 1100 });
/** How visible the 311 caption is. */
export const callsCaption = (t: number) => Math.min(1, Math.max(0, Math.min(t - CALLS_FROM, 17 - t)));

/** Scene axes: x east, y up, z south. */
const at = (east: number, north: number, up: number) => new Vector3(east, up, -north);

const eye = new CatmullRomCurve3([
  at(-1985, 95, 88),
  at(-1830, -270, 128),
  at(-1500, -560, 200),
  at(-1130, -840, 262),
  at(-830, -1150, 300),
], false, 'centripetal');
const look = new CatmullRomCurve3([
  at(-1480, -150, 62),
  at(-1060, -90, 95),
  at(-620, -215, 105),
  at(-335, -390, 118),
  at(-230, -330, 130),
], false, 'centripetal');

/** Gentle start and stop, constant speed between. */
function ease(u: number): number {
  const a = 0.14;
  const v = 1 / (1 - a);
  if (u < a) return (v * u * u) / (2 * a);
  if (u > 1 - a) return 1 - (v * (1 - u) * (1 - u)) / (2 * a);
  return v * (u - a / 2);
}

const target = new Vector3();
export function placeCamera(camera: PerspectiveCamera, t: number): Vector3 {
  const u = ease(Math.min(1, Math.max(0, t / DURATION)));
  eye.getPoint(u, camera.position);
  look.getPoint(u, target);
  camera.lookAt(target);
  return target;
}
