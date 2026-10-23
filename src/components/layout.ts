import type { DeviceState } from '../engine/types';

export type Pos = Record<string, { x: number; y: number }>;
export type Tool = 'move' | 'cable';

export const W = 1000;
const PAD = 70;
const ROW = 150;

/** Tiered auto-layout: routers on top, switches in the middle, hosts at the bottom. */
export function autoLayout(devices: Record<string, DeviceState>, keep: Pos = {}, width = W): { pos: Pos; height: number } {
  const tiers: DeviceState['kind'][] = ['router', 'switch', 'pc'];
  const rows = tiers.map((k) => Object.values(devices).filter((d) => d.kind === k)).filter((r) => r.length);
  const pos: Pos = {};
  rows.forEach((row, ri) => {
    row.forEach((d, i) => {
      pos[d.id] = keep[d.id] ?? { x: PAD + ((width - 2 * PAD) * (i + 0.5)) / row.length, y: 60 + ri * ROW };
    });
  });
  const maxY = Math.max(60, ...Object.values(pos).map((p) => p.y));
  return { pos, height: maxY + 70 };
}


/** Diagram width for a lab: tighter when few devices share a row, so nodes stay readable. */
export function labWidth(devices: Record<string, DeviceState>): number {
  const kinds: DeviceState['kind'][] = ['router', 'switch', 'pc'];
  const widest = Math.max(1, ...kinds.map((k) => Object.values(devices).filter((d) => d.kind === k).length));
  return Math.min(W, Math.max(420, 190 * widest + 140));
}
