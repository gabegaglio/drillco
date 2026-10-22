// Interface-name normalization, range parsing, validators, and a seeded RNG.

const IF_TYPES: [string, string][] = [
  ['gigabitethernet', 'GigabitEthernet'],
  ['fastethernet', 'FastEthernet'],
  ['ethernet', 'Ethernet'],
  ['serial', 'Serial'],
  ['port-channel', 'Port-channel'],
  ['loopback', 'Loopback'],
  ['vlan', 'Vlan'],
  ['tunnel', 'Tunnel'],
];

/** Normalize an interface name like "g0/0", "gi 0/1", "GigabitEthernet0/0" → canonical, or null. */
export function normalizeIface(input: string): string | null {
  const m = input.trim().toLowerCase().match(/^([a-z-]+)\s*([\d/.]+)$/);
  if (!m) return null;
  const [, prefix, num] = m;
  const hits = IF_TYPES.filter(([full]) => full.startsWith(prefix));
  if (hits.length !== 1) {
    // "e" is ambiguous only against ethernet; port-channel needs "po"
    const exact = hits.find(([full]) => full === prefix);
    if (!exact) return null;
    return exact[1] + num;
  }
  return hits[0][1] + num;
}

/** Parse "f0/1 - 3, f0/5" style range → canonical names, or null on any bad segment. */
export function parseRange(input: string): string[] | null {
  const out: string[] = [];
  for (const seg of input.split(',')) {
    const s = seg.trim();
    const m = s.match(/^([a-z-]+\s*\d+\/)(\d+)\s*-\s*(\d+)$/i);
    if (m) {
      const base = m[1].replace(/\s+/g, '');
      const from = parseInt(m[2], 10);
      const to = parseInt(m[3], 10);
      if (to < from) return null;
      for (let i = from; i <= to; i++) {
        const n = normalizeIface(base + i);
        if (!n) return null;
        out.push(n);
      }
    } else {
      const n = normalizeIface(s);
      if (!n) return null;
      out.push(n);
    }
  }
  return out.length ? out : null;
}

export const V: Record<string, (s: string) => boolean> = {
  ip: (s) =>
    /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split('.').every((o) => +o <= 255),
  num: (s) => /^\d+$/.test(s),
  vlist: (s) => /^\d+([,-]\d+)*$/.test(s),
  word: (s) => /^[^?\s]+$/.test(s),
  v6: (s) => s.includes(':') && /^[0-9A-Fa-f:]+(\/\d{1,3})?$/.test(s),
  ipOrIface: (s) => V.ip(s) || normalizeIface(s) !== null,
};

export function expandVlanList(s: string): number[] {
  const out: number[] = [];
  for (const part of s.split(',')) {
    const m = part.match(/^(\d+)-(\d+)$/);
    if (m) {
      for (let i = +m[1]; i <= +m[2]; i++) out.push(i);
    } else out.push(+part);
  }
  return out;
}

// ---- Seeded RNG (mulberry32) ----

export interface Rng {
  int: (lo: number, hi: number) => number; // inclusive
  pick: <T>(arr: T[]) => T;
}

export function makeRng(seed: number): Rng {
  let a = seed >>> 0;
  const next = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
  };
}
