// Interface-name normalization, range parsing, validators, address math,
// IOS password encodings, and a seeded RNG.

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

/** Normalize "g0/0", "gi 0/1", "g0/0.10", "GigabitEthernet0/0" → canonical, or null. */
export function normalizeIface(input: string): string | null {
  const m = input.trim().toLowerCase().match(/^([a-z-]+)\s*(\d+(?:\/\d+)*(?:\.\d+)?)$/);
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

/** Interface type names, for Tab completion / ? help of interface arguments. */
export const IFACE_TYPE_NAMES = IF_TYPES.map(([, canon]) => canon);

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
  ip: (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split('.').every((o) => +o <= 255),
  num: (s) => /^\d+$/.test(s),
  vlist: (s) => /^\d+([,-]\d+)*$/.test(s),
  word: (s) => /^[^?\s]+$/.test(s),
  v6: (s) => s.includes(':') && /^[0-9A-Fa-f:.]+(\/\d{1,3})?$/.test(s),
  v6pfx: (s) => /^[0-9A-Fa-f:.]+\/\d{1,3}$/.test(s) && s.includes(':'),
  v6addr: (s) => /^[0-9A-Fa-f:.]+$/.test(s) && s.includes(':'),
  ipOrIface: (s) => V.ip(s) || normalizeIface(s) !== null,
  iface: (s) => normalizeIface(s) !== null,
  mac: (s) => /^[0-9a-fA-F]{4}\.[0-9a-fA-F]{4}\.[0-9a-fA-F]{4}$/.test(s),
};

export function expandVlanList(s: string): number[] {
  const out: number[] = [];
  for (const part of s.split(',')) {
    const m = part.match(/^(\d+)-(\d+)$/);
    if (m) {
      for (let i = +m[1]; i <= +m[2]; i++) out.push(i);
    } else if (part !== '') out.push(+part);
  }
  return out;
}

/** [10,11,12,20] → "10-12,20" (IOS compresses runs of 3+ the same way) */
export function compressVlanList(v: number[]): string {
  const s = [...new Set(v)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    if (j - i >= 2) out.push(`${s[i]}-${s[j]}`);
    else for (let k = i; k <= j; k++) out.push(String(s[k]));
    i = j + 1;
  }
  return out.join(',');
}

// ---- IPv4 math ----

export function ipInt(ip: string): number {
  return ip.split('.').reduce((a, o) => ((a << 8) | +o) >>> 0, 0);
}

export function intIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export function maskBits(mask: string): number {
  let n = ipInt(mask);
  let c = 0;
  while (n) {
    c += n & 1;
    n >>>= 1;
  }
  return c;
}

export function bitsMask(bits: number): string {
  return intIp(bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0);
}

/** true when the 1-bits of the mask are contiguous from the left */
export function maskContiguous(mask: string): boolean {
  const n = ipInt(mask);
  const inv = ~n >>> 0;
  return (inv & (inv + 1)) === 0;
}

export function netOf(ip: string, mask: string): string {
  return intIp((ipInt(ip) & ipInt(mask)) >>> 0);
}

export function broadcastOf(ip: string, mask: string): string {
  return intIp(((ipInt(ip) & ipInt(mask)) | (~ipInt(mask) >>> 0)) >>> 0);
}

/** Classful (A/B/C) prefix length of an address. */
export function classfulBits(ip: string): number {
  const o = +ip.split('.')[0];
  return o < 128 ? 8 : o < 192 ? 16 : 24;
}

export const hex8 = (n: number) => (n >>> 0).toString(16).toUpperCase().padStart(8, '0');

// ---- MAC addresses ----

function fnv(s: string): number {
  let h = 2166136261;
  for (const ch of s) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic burned-in MAC per (device, interface) — "0cd1.xxxx.xxxx" style. */
export function ifaceMac(devId: string, ifName: string): string {
  const h = fnv(devId + '|' + ifName.replace(/\.\d+$/, '')).toString(16).padStart(8, '0');
  return `00d0.${h.slice(0, 4)}.${h.slice(4)}`;
}

// ---- IPv6 ----

/** Expand an IPv6 address (no prefix) to 8 hextets, or null. Accepts embedded "::". */
export function v6Expand(addr: string): number[] | null {
  const a = addr.toLowerCase();
  if (!/^[0-9a-f:]+$/.test(a)) return null;
  const parts = a.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (parts.length === 1 && head.length !== 8) return null;
  if (fill < 0) return null;
  const words = [...head, ...Array(parts.length === 2 ? fill : 0).fill('0'), ...tail];
  if (words.length !== 8 || words.some((w) => !/^[0-9a-f]{1,4}$/.test(w))) return null;
  return words.map((w) => parseInt(w, 16));
}

/** RFC 5952-ish compression, uppercased like IOS output. */
export function v6Compress(w: number[]): string {
  let best = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (w[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && w[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) {
      best = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hx = w.map((x) => x.toString(16).toUpperCase());
  if (best < 0) return hx.join(':');
  return `${hx.slice(0, best).join(':')}::${hx.slice(best + bestLen).join(':')}`;
}

export function v6Normalize(addr: string): string | null {
  const w = v6Expand(addr);
  return w ? v6Compress(w) : null;
}

/** Network portion of an IPv6 address for a prefix length. */
export function v6Net(addr: string, len: number): number[] | null {
  const w = v6Expand(addr);
  if (!w) return null;
  return w.map((x, i) => {
    const bitsLeft = len - i * 16;
    if (bitsLeft >= 16) return x;
    if (bitsLeft <= 0) return 0;
    return x & ((0xffff << (16 - bitsLeft)) & 0xffff);
  });
}

/** Modified EUI-64 interface ID from a MAC (flip U/L bit, insert FFFE). */
export function eui64Words(mac: string): number[] {
  const h = mac.replace(/\./g, '');
  const b = [0, 2, 4, 6, 8, 10].map((i) => parseInt(h.slice(i, i + 2), 16));
  b[0] ^= 0x02;
  const bytes = [b[0], b[1], b[2], 0xff, 0xfe, b[3], b[4], b[5]];
  return [0, 2, 4, 6].map((i) => (bytes[i] << 8) | bytes[i + 1]);
}

export function linkLocalFor(mac: string): string {
  return v6Compress([0xfe80, 0, 0, 0, ...eui64Words(mac)]);
}

// ---- IOS password encodings ----

const TYPE7_KEY = 'dsfd;kfoA,.iyewrkldJKDHSUBsgvca69834ncxv9873254k;fg87';

/** Cisco type 7 (Vigenère) — reversible, exactly what `service password-encryption` produces. */
export function type7(plain: string, seed?: number): string {
  const s = seed ?? fnv(plain) % 16;
  let out = String(s).padStart(2, '0');
  for (let i = 0; i < plain.length; i++) {
    out += (plain.charCodeAt(i) ^ TYPE7_KEY.charCodeAt((s + i) % TYPE7_KEY.length))
      .toString(16)
      .toUpperCase()
      .padStart(2, '0');
  }
  return out;
}

/** Stand-in for an MD5-crypt hash ($1$salt$hash) — deterministic per secret, never the plaintext. */
export function type5(plain: string): string {
  const ab = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let h = fnv('salt' + plain);
  const pick = (n: number) => {
    let s = '';
    for (let i = 0; i < n; i++) {
      h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
      s += ab[h % 64];
    }
    return s;
  };
  return `$1$${pick(4)}$${pick(22)}`;
}

// ---- Seeded RNG (mulberry32) ----

export interface Rng {
  int: (lo: number, hi: number) => number; // inclusive
  pick: <T>(arr: readonly T[]) => T;
  shuffle: <T>(arr: readonly T[]) => T[];
  chance: (p: number) => boolean;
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
  const rng: Rng = {
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    shuffle: (arr) => {
      const out = [...arr];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
    chance: (p) => next() < p,
  };
  return rng;
}

// ---- Interface ordering (IOS lists by type, then numerically) ----

const TYPE_ORDER = ['Port-channel', 'Loopback', 'Tunnel', 'Ethernet', 'FastEthernet', 'GigabitEthernet', 'Serial', 'Vlan'];

export function ifaceSortKey(name: string): [number, number[]] {
  const m = name.match(/^([A-Za-z-]+)([\d/.]+)$/);
  if (!m) return [99, []];
  const t = TYPE_ORDER.indexOf(m[1]);
  return [t < 0 ? 98 : t, m[2].split(/[/.]/).map(Number)];
}

export function ifaceCompare(a: string, b: string): number {
  const [ta, na] = ifaceSortKey(a);
  const [tb, nb] = ifaceSortKey(b);
  if (ta !== tb) return ta - tb;
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const x = na[i] ?? -1;
    const y = nb[i] ?? -1;
    if (x !== y) return x - y;
  }
  return 0;
}

/** IOS-style short names: Gi0/1, Fa0/2, Po1, Vl10, Lo0, Tu0, Se0/0/0 */
export function shortIf(n: string): string {
  return n
    .replace('GigabitEthernet', 'Gi')
    .replace('FastEthernet', 'Fa')
    .replace('Port-channel', 'Po')
    .replace('Ethernet', 'Et')
    .replace('Loopback', 'Lo')
    .replace('Tunnel', 'Tu')
    .replace('Serial', 'Se')
    .replace('Vlan', 'Vl');
}
