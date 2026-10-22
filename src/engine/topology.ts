// Behavioral simulation derived from config state + topology.
// Everything here is a pure function of (devices, links) so objective checks
// and `show` commands recompute live — misconfiguring un-checks an objective.

import type { Acl, DeviceState, IfaceState, Link } from './types';
import { expandVlanList } from './net';

export interface World {
  devices: Record<string, DeviceState>;
  links: Link[];
}

// ---------- IP math ----------

export function ipInt(ip: string): number {
  return ip.split('.').reduce((a, o) => ((a << 8) | +o) >>> 0, 0);
}

export function sameSubnet(a: string, b: string, mask: string): boolean {
  const m = ipInt(mask);
  return ((ipInt(a) & m) >>> 0) === ((ipInt(b) & m) >>> 0);
}

export function wildcardMatch(ip: string, net: string, wc: string): boolean {
  const keep = ~ipInt(wc) >>> 0;
  return ((ipInt(ip) & keep) >>> 0) === ((ipInt(net) & keep) >>> 0);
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

export function netOf(ip: string, mask: string): string {
  const n = (ipInt(ip) & ipInt(mask)) >>> 0;
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** Deterministic pseudo-MAC per device id, comparable for STP tie-breaks. */
export function deviceMacVal(id: string): number {
  let h = 2166136261;
  for (const ch of id) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function deviceMacStr(id: string): string {
  const v = deviceMacVal(id);
  const hex = v.toString(16).padStart(8, '0');
  return `0cd1.${hex.slice(0, 4)}.${hex.slice(4)}`;
}

// ---------- Links ----------

function ifaceOf(w: World, end: [string, string]): IfaceState | undefined {
  return w.devices[end[0]]?.interfaces[end[1]];
}

export function linkUp(w: World, l: Link): boolean {
  const a = ifaceOf(w, l.a);
  const b = ifaceOf(w, l.b);
  return !!a && !!b && !a.shutdown && !b.shutdown;
}

export function linksAt(w: World, devId: string, ifName?: string): { link: Link; local: [string, string]; peer: [string, string] }[] {
  const out: { link: Link; local: [string, string]; peer: [string, string] }[] = [];
  for (const l of w.links) {
    if (l.a[0] === devId && (!ifName || l.a[1] === ifName)) out.push({ link: l, local: l.a, peer: l.b });
    else if (l.b[0] === devId && (!ifName || l.b[1] === ifName)) out.push({ link: l, local: l.b, peer: l.a });
  }
  return out;
}

// ---------- L2 segments ----------

export interface Endpoint {
  devId: string;
  ifName: string; // router/PC interface, or switch SVI (VlanN)
}

function trunkAllows(i: IfaceState, vlan: number): boolean {
  if (!i.trunkAllowed) return true;
  return expandVlanList(i.trunkAllowed).includes(vlan);
}

/**
 * All L3 endpoints reachable at Layer 2 from a router/PC interface, flooding
 * through switches with VLAN awareness. `tag` on the wire: null = untagged.
 */
export function l2Endpoints(w: World, devId: string, ifName: string): Endpoint[] {
  const results = new Map<string, Endpoint>();
  const visited = new Set<string>();
  const src = w.devices[devId]?.interfaces[ifName];
  if (!src || src.shutdown) return [];

  // frames enter the wire attached to the source interface, untagged
  const queue: { end: [string, string]; tag: number | null }[] = [];
  for (const { link, peer } of linksAt(w, devId, ifName)) {
    if (linkUp(w, link)) queue.push({ end: peer, tag: null });
  }

  while (queue.length) {
    const { end, tag } = queue.shift()!;
    const key = `${end[0]}|${end[1]}|${tag}`;
    if (visited.has(key)) continue;
    visited.add(key);
    const dev = w.devices[end[0]];
    const inIf = dev?.interfaces[end[1]];
    if (!dev || !inIf || inIf.shutdown) continue;

    if (dev.kind !== 'switch') {
      // routers/PCs only speak untagged in this model
      if (tag === null) results.set(`${dev.id}|${inIf.name}`, { devId: dev.id, ifName: inIf.name });
      continue;
    }

    // frame enters a switch port — determine its VLAN
    let vlan: number;
    if (inIf.swMode === 'trunk') {
      if (tag === null) vlan = inIf.trunkNative;
      else if (trunkAllows(inIf, tag)) vlan = tag;
      else continue;
    } else {
      if (tag !== null) continue; // access port drops tagged frames
      vlan = inIf.accessVlan;
    }

    // switch SVI is an endpoint on this VLAN
    const svi = dev.interfaces[`Vlan${vlan}`];
    if (svi && !svi.shutdown && svi.ip) results.set(`${dev.id}|Vlan${vlan}`, { devId: dev.id, ifName: `Vlan${vlan}` });

    // flood out all other ports carrying this VLAN
    for (const i of Object.values(dev.interfaces)) {
      if (i.name === inIf.name || i.shutdown || i.name.startsWith('Vlan')) continue;
      let outTag: number | null | undefined;
      if (i.swMode === 'trunk') {
        if (!trunkAllows(i, vlan)) continue;
        outTag = vlan === i.trunkNative ? null : vlan;
      } else {
        if (i.accessVlan !== vlan) continue;
        outTag = null;
      }
      for (const { link, peer } of linksAt(w, dev.id, i.name)) {
        if (linkUp(w, link)) queue.push({ end: peer, tag: outTag });
      }
    }
  }
  return [...results.values()].filter((e) => !(e.devId === devId && e.ifName === ifName));
}

// ---------- CDP / LLDP ----------

export interface Neighbor {
  localIf: string;
  peerDev: DeviceState;
  peerIf: string;
}

export function discoveryNeighbors(w: World, devId: string, proto: 'cdp' | 'lldp'): Neighbor[] {
  const dev = w.devices[devId];
  const out: Neighbor[] = [];
  if (!dev || dev.kind === 'pc') return out;
  const selfOn = proto === 'cdp' ? dev.cdpRun : dev.lldpRun;
  if (!selfOn) return out;
  for (const { link, local, peer } of linksAt(w, devId)) {
    if (!linkUp(w, link)) continue;
    const peerDev = w.devices[peer[0]];
    if (!peerDev || peerDev.kind === 'pc') continue;
    const peerOn = proto === 'cdp' ? peerDev.cdpRun : peerDev.lldpRun;
    if (!peerOn) continue;
    if (proto === 'cdp') {
      const li = dev.interfaces[local[1]];
      const pi = peerDev.interfaces[peer[1]];
      if (!li?.cdpEnabled || !pi?.cdpEnabled) continue;
    }
    out.push({ localIf: local[1], peerDev, peerIf: peer[1] });
  }
  return out;
}

// ---------- EtherChannel ----------

function cgCompatible(a: string, b: string): boolean {
  if (a === 'on' || b === 'on') return a === 'on' && b === 'on';
  const lacp = (m: string) => m === 'active' || m === 'passive';
  if (lacp(a) && lacp(b)) return a === 'active' || b === 'active';
  const pagp = (m: string) => m === 'desirable' || m === 'auto';
  if (pagp(a) && pagp(b)) return a === 'desirable' || b === 'desirable';
  return false;
}

/** Does the EtherChannel bundle actually form against the peer? */
export function channelBundled(w: World, devId: string, group: number): boolean {
  const dev = w.devices[devId];
  if (!dev) return false;
  const members = Object.values(dev.interfaces).filter((i) => i.channelGroup?.id === group && !i.name.startsWith('Port-channel'));
  if (!members.length) return false;
  let peerDev: string | null = null;
  let peerGroup: number | null = null;
  for (const m of members) {
    const ends = linksAt(w, devId, m.name);
    if (!ends.length || !linkUp(w, ends[0].link)) return false;
    const [pd, pif] = ends[0].peer;
    const peerIface = w.devices[pd]?.interfaces[pif];
    const pcg = peerIface?.channelGroup;
    if (!pcg) return false;
    if (peerDev === null) {
      peerDev = pd;
      peerGroup = pcg.id;
    } else if (peerDev !== pd || peerGroup !== pcg.id) return false;
    if (!cgCompatible(m.channelGroup!.cgMode, pcg.cgMode)) return false;
  }
  return true;
}

// ---------- STP ----------

export function stpPriority(dev: DeviceState, vlan: number): number {
  const role = dev.stpRoot[vlan];
  const base = role === 'primary' ? 24576 : role === 'secondary' ? 28672 : 32768;
  return base + vlan;
}

/** Elected root bridge for a VLAN among all switches in the world. */
export function stpRootFor(w: World, vlan: number): DeviceState | null {
  const switches = Object.values(w.devices).filter((d) => d.kind === 'switch');
  if (!switches.length) return null;
  return switches.reduce((best, d) => {
    const bp = stpPriority(best, vlan);
    const dp = stpPriority(d, vlan);
    if (dp < bp) return d;
    if (dp === bp && deviceMacVal(d.id) < deviceMacVal(best.id)) return d;
    return best;
  });
}

// ---------- OSPF ----------

function ospfIfaceArea(dev: DeviceState, i: IfaceState): string | null {
  if (!i.ip || i.shutdown) return null;
  if (i.ospf) return i.ospf.area;
  if (!dev.ospf) return null;
  for (const n of dev.ospf.networks) {
    if (wildcardMatch(i.ip.addr, n.ip, n.wc)) return n.area;
  }
  return null;
}

function ospfPassive(dev: DeviceState, ifName: string): boolean {
  if (!dev.ospf) return true;
  if (dev.ospf.passiveDefault) return !dev.ospf.noPassive.includes(ifName);
  return dev.ospf.passive.includes(ifName);
}

export interface OspfNeighbor {
  localIf: string;
  peer: DeviceState;
  peerIf: string;
  peerIp: string;
  area: string;
}

export function ospfNeighbors(w: World, devId: string): OspfNeighbor[] {
  const dev = w.devices[devId];
  const out: OspfNeighbor[] = [];
  if (!dev || dev.kind !== 'router') return out;
  for (const i of Object.values(dev.interfaces)) {
    const area = ospfIfaceArea(dev, i);
    if (area === null || ospfPassive(dev, i.name)) continue;
    for (const ep of l2Endpoints(w, devId, i.name)) {
      const pd = w.devices[ep.devId];
      if (!pd || pd.kind !== 'router') continue;
      const pi = pd.interfaces[ep.ifName];
      if (!pi?.ip || !i.ip) continue;
      const pArea = ospfIfaceArea(pd, pi);
      if (pArea === null || pArea !== area || ospfPassive(pd, pi.name)) continue;
      if (!sameSubnet(i.ip.addr, pi.ip.addr, i.ip.mask)) continue;
      out.push({ localIf: i.name, peer: pd, peerIf: pi.name, peerIp: pi.ip.addr, area });
    }
  }
  return out;
}

interface AdvRoute {
  net: string;
  mask: string;
}

function ospfAdvertised(dev: DeviceState): AdvRoute[] {
  const out: AdvRoute[] = [];
  for (const i of Object.values(dev.interfaces)) {
    if (ospfIfaceArea(dev, i) !== null && i.ip) out.push({ net: netOf(i.ip.addr, i.ip.mask), mask: i.ip.mask });
  }
  if (dev.ospf?.defaultInfo) out.push({ net: '0.0.0.0', mask: '0.0.0.0' });
  return out;
}

export interface Route {
  net: string;
  mask: string;
  via?: string; // next-hop ip
  iface: string; // egress interface
  type: 'C' | 'S' | 'O' | 'GW';
  ad: number;
}

/** OSPF-learned routes, flooded distance-vector style to convergence. */
export function ospfRoutes(w: World, devId: string): Route[] {
  const routers = Object.values(w.devices).filter((d) => d.kind === 'router' && d.ospf);
  const known = new Map<string, Map<string, { net: string; mask: string; via: string; iface: string }>>();
  for (const r of routers) {
    const m = new Map<string, { net: string; mask: string; via: string; iface: string }>();
    for (const a of ospfAdvertised(r)) m.set(`${a.net}/${a.mask}`, { ...a, via: '', iface: '' });
    known.set(r.id, m);
  }
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const r of routers) {
      for (const nb of ospfNeighbors(w, r.id)) {
        const mine = known.get(r.id)!;
        const theirs = known.get(nb.peer.id);
        if (!theirs) continue;
        for (const [k, adv] of theirs) {
          if (!mine.has(k)) {
            mine.set(k, { net: adv.net, mask: adv.mask, via: nb.peerIp, iface: nb.localIf });
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }
  const dev = w.devices[devId];
  const out: Route[] = [];
  const mine = known.get(devId);
  if (!dev || !mine) return out;
  const connected = new Set(
    Object.values(dev.interfaces)
      .filter((i) => i.ip && !i.shutdown)
      .map((i) => `${netOf(i.ip!.addr, i.ip!.mask)}/${i.ip!.mask}`),
  );
  for (const [k, r] of mine) {
    if (connected.has(k) || !r.via) continue;
    out.push({ net: r.net, mask: r.mask, via: r.via, iface: r.iface, type: 'O', ad: 110 });
  }
  return out;
}

// ---------- Routing / forwarding ----------

export function routesFor(w: World, dev: DeviceState): Route[] {
  const out: Route[] = [];
  for (const i of Object.values(dev.interfaces)) {
    if (i.ip && !i.shutdown) out.push({ net: netOf(i.ip.addr, i.ip.mask), mask: i.ip.mask, iface: i.name, type: 'C', ad: 0 });
  }
  if (dev.kind === 'router') {
    for (const s of dev.staticRoutes) {
      let iface = '';
      let via: string | undefined;
      if (/^\d/.test(s.via)) {
        via = s.via;
        const c = out.find((r) => r.type === 'C' && sameSubnet(s.via, r.net, r.mask));
        if (c) iface = c.iface;
      } else {
        iface = s.via;
      }
      if (iface) out.push({ net: s.net, mask: s.mask, via, iface, type: 'S', ad: s.ad ?? 1 });
    }
    out.push(...ospfRoutes(w, dev.id));
  }
  if ((dev.kind === 'pc' || dev.kind === 'switch') && dev.defaultGateway) {
    const c = out.find((r) => r.type === 'C' && sameSubnet(dev.defaultGateway!, r.net, r.mask));
    if (c) out.push({ net: '0.0.0.0', mask: '0.0.0.0', via: dev.defaultGateway, iface: c.iface, type: 'GW', ad: 1 });
  }
  return out;
}

export function lookupRoute(w: World, dev: DeviceState, dst: string): Route | null {
  const candidates = routesFor(w, dev).filter((r) => sameSubnet(dst, r.net, r.mask) || (r.net === '0.0.0.0' && r.mask === '0.0.0.0'));
  if (!candidates.length) return null;
  candidates.sort((a, b) => maskBits(b.mask) - maskBits(a.mask) || a.ad - b.ad);
  return candidates[0];
}

function ownsIp(dev: DeviceState, ip: string): boolean {
  return Object.values(dev.interfaces).some((i) => i.ip?.addr === ip && !i.shutdown);
}

// ---------- ACL matching ----------

interface AclAddr {
  kind: 'any' | 'host' | 'net';
  ip?: string;
  wc?: string;
}

function parseAddr(toks: string[], pos: number): { addr: AclAddr; next: number } {
  if (toks[pos] === 'any') return { addr: { kind: 'any' }, next: pos + 1 };
  if (toks[pos] === 'host') return { addr: { kind: 'host', ip: toks[pos + 1] }, next: pos + 2 };
  return { addr: { kind: 'net', ip: toks[pos], wc: toks[pos + 1] }, next: pos + 2 };
}

function addrMatch(a: AclAddr, ip: string): boolean {
  if (a.kind === 'any') return true;
  if (a.kind === 'host') return a.ip === ip;
  return wildcardMatch(ip, a.ip!, a.wc!);
}

export function aclPermits(acl: Acl | undefined, pkt: { src: string; dst: string; proto: 'icmp' | 'ip' }): boolean {
  if (!acl) return true; // referenced but never defined — be lenient
  for (const e of acl.entries) {
    const toks = e.raw.split(/\s+/);
    const action = toks[0] as 'permit' | 'deny';
    let pos = 1;
    if (acl.type === 'extended') {
      const proto = toks[pos++];
      if (proto === 'tcp' || proto === 'udp') continue; // never matches icmp probe
      const s = parseAddr(toks, pos);
      const d = parseAddr(toks, s.next);
      if (addrMatch(s.addr, pkt.src) && addrMatch(d.addr, pkt.dst)) return action === 'permit';
    } else {
      const s = parseAddr(toks, pos);
      if (addrMatch(s.addr, pkt.src)) return action === 'permit';
    }
  }
  return false; // implicit deny
}

// ---------- NAT ----------

interface NatRec {
  devId: string;
  globalIp: string;
  insideIp: string;
}

function applyNat(dev: DeviceState, src: string): NatRec | null {
  for (const s of dev.nat.statics) {
    if (s.local === src) return { devId: dev.id, globalIp: s.global, insideIp: src };
  }
  for (const d of dev.nat.dynamic) {
    const acl = dev.acls[d.acl];
    if (!aclPermits(acl, { src, dst: '0.0.0.0', proto: 'ip' })) continue;
    if (d.pool) {
      const p = dev.nat.pools[d.pool];
      if (p) return { devId: dev.id, globalIp: p.start, insideIp: src };
    } else if (d.iface) {
      const i = dev.interfaces[d.iface];
      if (i?.ip) return { devId: dev.id, globalIp: i.ip.addr, insideIp: src };
    }
  }
  return null;
}

// ---------- Ping ----------

export interface PingResult {
  success: boolean;
  code: 'ok' | 'timeout' | 'denied';
}

interface WalkResult {
  delivered: boolean;
  denied?: boolean;
  destDev?: DeviceState;
  finalSrc: string;
  nat?: NatRec;
}

function forwardWalk(
  w: World,
  fromDev: DeviceState,
  dst: string,
  src0: string | null,
  opts: { useAcl: boolean; useNat: boolean; natRec?: NatRec },
): WalkResult {
  let cur = fromDev;
  let src = src0 ?? '';
  let ingress: IfaceState | null = null;
  const nat: NatRec | undefined = opts.natRec;
  let natApplied: NatRec | undefined;

  for (let hop = 0; hop < 16; hop++) {
    // delivered? (NAT reply: the NAT router "owns" the global address)
    if (ownsIp(cur, dst)) return { delivered: true, destDev: cur, finalSrc: src, nat: natApplied };
    if (nat && cur.id === nat.devId && dst === nat.globalIp) {
      return { delivered: true, destDev: cur, finalSrc: src, nat: natApplied };
    }

    const r = lookupRoute(w, cur, dst);
    if (!r) return { delivered: false, finalSrc: src };
    const egress = cur.interfaces[r.iface];
    if (!egress || egress.shutdown) return { delivered: false, finalSrc: src };
    if (!src) src = egress.ip?.addr ?? '';

    if (opts.useAcl && egress.aclOut && !aclPermits(cur.acls[egress.aclOut], { src, dst, proto: 'icmp' })) {
      return { delivered: false, denied: true, finalSrc: src };
    }
    if (opts.useNat && !natApplied && cur.kind === 'router' && egress.natOutside && ingress?.natInside) {
      const t = applyNat(cur, src);
      if (t) {
        natApplied = t;
        src = t.globalIp;
      }
    }

    const nextIp = r.via ?? dst;
    const eps = l2Endpoints(w, cur.id, egress.name);
    let target: { dev: DeviceState; iface: IfaceState } | null = null;
    for (const ep of eps) {
      const d = w.devices[ep.devId];
      const i = d?.interfaces[ep.ifName];
      if (d && i?.ip?.addr === nextIp) {
        target = { dev: d, iface: i };
        break;
      }
    }
    // next-hop is the destination itself on a connected segment
    if (!target && nat && dst === nat.globalIp) {
      for (const ep of eps) {
        if (ep.devId === nat.devId) {
          const d = w.devices[ep.devId];
          target = { dev: d, iface: d.interfaces[ep.ifName] };
          break;
        }
      }
    }
    if (!target) return { delivered: false, finalSrc: src };
    if (opts.useAcl && target.iface.aclIn && !aclPermits(target.dev.acls[target.iface.aclIn], { src, dst, proto: 'icmp' })) {
      return { delivered: false, denied: true, finalSrc: src };
    }
    ingress = target.iface;
    cur = target.dev;
  }
  return { delivered: false, finalSrc: src };
}

export function simulatePing(w: World, fromId: string, dst: string): PingResult {
  const fromDev = w.devices[fromId];
  if (!fromDev) return { success: false, code: 'timeout' };
  const src0 =
    fromDev.kind === 'pc'
      ? Object.values(fromDev.interfaces).find((i) => i.ip)?.ip?.addr ?? null
      : null;

  const fwd = forwardWalk(w, fromDev, dst, src0, { useAcl: true, useNat: true });
  if (fwd.denied) return { success: false, code: 'denied' };
  if (!fwd.delivered || !fwd.destDev) return { success: false, code: 'timeout' };
  if (!fwd.finalSrc) return { success: false, code: 'timeout' };

  // reply path: destination must be able to route back to the (possibly translated) source
  const back = forwardWalk(w, fwd.destDev, fwd.finalSrc, null, { useAcl: false, useNat: false, natRec: fwd.nat });
  if (!back.delivered) return { success: false, code: 'timeout' };
  return { success: true, code: 'ok' };
}
