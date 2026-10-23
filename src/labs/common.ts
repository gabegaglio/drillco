// Shared building blocks for lab generators: devices, cabling, addressing, name pools,
// and state-based grading helpers (grade what the network DOES, never the keystrokes).

import type { DeviceState, IfaceState, Link, Objective, ScenarioInstance, SimInfo } from '../engine/types';
import { makeDevice, makePc, snapshotConfig, configModified } from '../engine/device';
import { type Rng, ipInt, intIp, bitsMask, netOf, v6Expand, v6Compress, maskBits } from '../engine/net';
import { ospfIfaceArea, ospfNeighbors, routesFor, opTrunk, channelBundled, stpRootFor, ifStatus, type World } from '../engine/topology';

export type Devs = Record<string, DeviceState>;

export const R_IFS = ['GigabitEthernet0/0', 'GigabitEthernet0/1', 'GigabitEthernet0/2'];
export const SW_FA = Array.from({ length: 12 }, (_, k) => `FastEthernet0/${k + 1}`);
export const SW_IFS = [...SW_FA, 'GigabitEthernet0/1', 'GigabitEthernet0/2'];
export const PC_IF = 'GigabitEthernet0/0';

export const router = (id: string) => makeDevice(id, 'router', R_IFS);
export const mlswitch = (id: string) => makeDevice(id, 'switch', SW_IFS);
export { makePc };

/** IOS short form used in hints: GigabitEthernet0/1 → g0/1, FastEthernet0/3 → f0/3 */
export const sh = (n: string) =>
  n.replace('GigabitEthernet', 'g').replace('FastEthernet', 'f').replace('Port-channel', 'port-channel ').replace('Loopback', 'loopback ').replace('Vlan', 'vlan ');
/** Display form used in task text: G0/1, F0/3 */
export const disp = (n: string) => n.replace('GigabitEthernet', 'G').replace('FastEthernet', 'F').replace('Port-channel', 'Po').replace('Loopback', 'Lo').replace('Vlan', 'VLAN ');

export const wire = (ad: string, ai: string, bd: string, bi: string): Link => ({ a: [ad, ai], b: [bd, bi] });

/** Mark ports as cabled to live equipment outside the lab so they come up/up. */
export function stub(dev: DeviceState, ...ifs: string[]) {
  for (const n of ifs) dev.interfaces[n].stub = true;
}

export function setIp(dev: DeviceState, ifName: string, addr: string, mask: string, up = true) {
  const i = dev.interfaces[ifName] ?? (dev.interfaces[ifName] = { ...makeDevice('x', dev.kind, [ifName]).interfaces[ifName] });
  i.ip = { addr, mask };
  if (up) i.shutdown = false;
}

export function accessPort(dev: DeviceState, ifName: string, vlan: number) {
  const i = dev.interfaces[ifName];
  i.swMode = 'access';
  i.accessVlan = vlan;
}

export function trunkPort(dev: DeviceState, ifName: string, opts: { native?: number; allowed?: string } = {}) {
  const i = dev.interfaces[ifName];
  i.trunkEncap = 'dot1q';
  i.swMode = 'trunk';
  if (opts.native) i.trunkNative = opts.native;
  if (opts.allowed !== undefined) i.trunkAllowed = opts.allowed;
}

export function addVlan(dev: DeviceState, id: number, name?: string) {
  dev.vlans[id] = { id, name: name ?? `VLAN${String(id).padStart(4, '0')}` };
}

/** Build the instance; every network device's current config becomes its startup-config. */
export function lab(i: Omit<ScenarioInstance, 'links'> & { links?: Link[] }): ScenarioInstance {
  for (const d of i.devices) {
    if (d.kind !== 'pc') d.startup = snapshotConfig(d);
  }
  return { ...i, links: i.links ?? [] };
}

export function obj(text: string, hint: string[], check: Objective['check'], nudge?: string): Objective {
  return { text, hint, check, nudge };
}

// ---------- name / value pools ----------

export const R_NAMES = ['HQ-R1', 'BR1-RTR', 'EDGE-R1', 'CORE-RTR', 'WAN-R1', 'DC-R1', 'CAMPUS-R1', 'SITE2-RTR', 'NYC-R1', 'ATL-RTR'];
export const SW_NAMES = ['ACC-SW1', 'DIST-SW1', 'IDF2-SW', 'FLOOR3-SW', 'CORE-SW1', 'LAB-SW1', 'BLDG-A-SW', 'MDF-SW1'];
export const VLAN_NAMES = ['USERS', 'SALES', 'HR', 'ENG', 'FINANCE', 'STAFF', 'GUEST', 'MGMT', 'PRINTERS', 'CAMERAS', 'LAB', 'SERVERS', 'WIFI', 'ADMIN', 'DEV', 'OPS'];
// Practice passwords are assembled at runtime (no credential-looking literals in the source,
// which secret scanners flag): a word + digits + a symbol, e.g. "Branch47#".
const PW_WORDS = ['Branch', 'Uplink', 'Campus', 'Closet', 'Subnet', 'Trunk', 'Router', 'Switch', 'Packet', 'Octet'];
const PW_SYMS = ['!', '#', '@', '-', '*'];
export function labPassword(r: Rng): string {
  return `${r.pick(PW_WORDS)}${r.int(10, 99)}${r.pick(PW_SYMS)}`;
}
/** n distinct practice passwords */
export function labPasswords(r: Rng, n: number): string[] {
  const out = new Set<string>();
  while (out.size < n) out.add(labPassword(r));
  return [...out];
}
export const USERS = ['admin', 'netops', 'noc', 'gabe', 'tech1', 'ccna'];
export const DOMAINS = ['lab.local', 'corp.example.com', 'branch.net', 'ccna.lab', 'acme.local'];

/** n distinct VLAN IDs in 2–999, biased toward "round" values like real networks. */
export function vlanIds(r: Rng, n: number, avoid: number[] = []): number[] {
  const out = new Set<number>();
  while (out.size < n) {
    const v = r.chance(0.65) ? r.int(1, 99) * 10 : r.int(2, 999);
    if (v > 1 && v < 1002 && !avoid.includes(v)) out.add(v);
  }
  return [...out];
}

export function pickN<T>(r: Rng, arr: readonly T[], n: number): T[] {
  return r.shuffle(arr).slice(0, n);
}

// ---------- addressing ----------

/** A random private network of the given prefix length (aligned). */
export function randNet(r: Rng, bits: number, space: '10' | '172' | '192' = r.pick(['10', '172', '192'] as const)): string {
  let n: number;
  if (space === '10') n = (10 << 24) | (r.int(0, 255) << 16) | (r.int(0, 255) << 8) | r.int(0, 255);
  else if (space === '172') n = (172 << 24) | (r.int(16, 31) << 16) | (r.int(0, 255) << 8) | r.int(0, 255);
  else n = (192 << 24) | (168 << 16) | (r.int(0, 255) << 8) | r.int(0, 255);
  return netOf(intIp(n >>> 0), bitsMask(Math.max(bits, space === '192' ? 16 : bits)));
}

export const hostN = (net: string, k: number) => intIp((ipInt(net) + k) >>> 0);
export const lastHost = (net: string, bits: number) => intIp((ipInt(net) + 2 ** (32 - bits) - 2) >>> 0);
export const bcast = (net: string, bits: number) => intIp((ipInt(net) + 2 ** (32 - bits) - 1) >>> 0);
export const maskOf = (bits: number) => bitsMask(bits);

/** Distinct /bits subnets carved from a random /16-ish block (no overlap). */
export function subnets(r: Rng, bits: number, n: number, space?: '10' | '172' | '192'): string[] {
  const base = randNet(r, 16, space ?? r.pick(['172', '192'] as const));
  const size = 2 ** (32 - bits);
  const slots = r.shuffle(Array.from({ length: Math.min(256, 2 ** (bits - 16)) }, (_, k) => k)).slice(0, n);
  return slots.map((k) => intIp((ipInt(base) + k * size) >>> 0));
}

// ---------- grading helpers ----------

export const W = (d: Devs, sim: SimInfo): World => ({ devices: d, links: sim.links });

export const iface = (d: Devs, dev: string, i: string): IfaceState | undefined => d[dev]?.interfaces[i];

export const pinged = (sim: SimInfo, from: string, dst: string, success: boolean, firstIf?: string) =>
  sim.events.some((e) => e.from === from && e.dst === dst && e.success === success && (!firstIf || e.firstIf === firstIf));

export const loggedIn = (sim: SimInfo, dev: string, what: 'console-login' | 'enable') =>
  sim.events.some((e) => e.from === dev && e.dst === what && e.success);

export const ipIs = (i: IfaceState | undefined, addr: string, mask: string) => i?.ip?.addr === addr && i.ip.mask === mask;

export const up = (d: Devs, sim: SimInfo, dev: string, ifn: string) => {
  const i = d[dev]?.interfaces[ifn];
  return !!i && ifStatus(W(d, sim), d[dev], i).proto === 'up';
};

/** OSPF actually runs on this interface in this area (any network statement or `ip ospf … area`). */
export const ospfOn = (d: Devs, sim: SimInfo, dev: string, ifn: string, area = '0') => {
  const i = d[dev]?.interfaces[ifn];
  return !!i && ospfIfaceArea(W(d, sim), d[dev], i) === String(+area);
};

export const ospfFull = (d: Devs, sim: SimInfo, dev: string, peer: string) =>
  ospfNeighbors(W(d, sim), dev).some((n) => n.peer.id === peer && n.state.startsWith('FULL'));

export const hasRoute = (d: Devs, sim: SimInfo, dev: string, net: string, bits: number, type?: string) =>
  routesFor(W(d, sim), d[dev]).some((r) => r.net === net && maskBits(r.mask) === bits && (!type || r.type === type));

export const trunking = (d: Devs, sim: SimInfo, dev: string, ifn: string) => {
  const i = d[dev]?.interfaces[ifn];
  return !!i && opTrunk(W(d, sim), d[dev], i) && ifStatus(W(d, sim), d[dev], i).proto === 'up';
};

export const bundled = (d: Devs, sim: SimInfo, dev: string, g: number) => channelBundled(W(d, sim), dev, g);
export const rootIs = (d: Devs, sim: SimInfo, vlan: number, dev: string) => stpRootFor(W(d, sim), vlan)?.id === dev;
export const saved = (d: Devs, dev: string) => !!d[dev]?.startup && !configModified(d[dev]);

/** IPv6 address configured on the interface (normalized compare, optional eui-64/anycast tag). */
export function v6On(i: IfaceState | undefined, addr: string, tag?: string): boolean {
  if (!i) return false;
  const [a, len] = addr.split('/');
  const want = v6Expand(a);
  return i.ipv6.some((raw) => {
    const [x, t] = raw.split(' ');
    const [xa, xl] = x.split('/');
    const got = v6Expand(xa);
    return !!got && !!want && v6Compress(got) === v6Compress(want) && xl === len && (t ?? undefined) === tag;
  });
}

/** non-remark ACL entries in order, as canonical raw strings */
export const aclRaws = (d: Devs, dev: string, acl: string) => (d[dev]?.acls[acl]?.entries ?? []).filter((e) => e.action !== 'remark').map((e) => e.raw);

export const vtyAll = (dev: DeviceState | undefined, a: number, b: number, pred: (l: DeviceState['lines']['vty'][number]) => boolean) =>
  !!dev && dev.lines.vty.slice(a, b + 1).every(pred);

/** PC config fingerprint (troubleshooting labs: the fix must happen on the network, not the hosts) */
export const pcPrint = (pc: DeviceState) => JSON.stringify([pc.interfaces[PC_IF]?.ip, pc.defaultGateway]);
