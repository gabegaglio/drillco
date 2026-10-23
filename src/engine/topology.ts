// Behavioral simulation derived from config state + topology.
// Everything here is a pure function of (devices, links) — except the ARP cache and
// ACL hit counters, which only the ping command updates — so objective checks and
// `show` commands recompute live: misconfiguring un-checks an objective.

import type { Acl, DeviceState, IfaceState, Link } from './types';
import { expandVlanList, ipInt, maskBits, netOf, ifaceMac, ifaceCompare, classfulBits } from './net';

export { ipInt, maskBits, netOf } from './net';

export interface World {
  devices: Record<string, DeviceState>;
  links: Link[];
}

// ---------- IP helpers ----------

export function sameSubnet(a: string, b: string, mask: string): boolean {
  const m = ipInt(mask);
  return ((ipInt(a) & m) >>> 0) === ((ipInt(b) & m) >>> 0);
}

export function wildcardMatch(ip: string, net: string, wc: string): boolean {
  const keep = ~ipInt(wc) >>> 0;
  return ((ipInt(ip) & keep) >>> 0) === ((ipInt(net) & keep) >>> 0);
}

/** OSPF area IDs: "0" and "0.0.0.0" are the same area. */
export function areaNorm(a: string): string {
  return a.includes('.') ? String(ipInt(a)) : String(+a);
}

/** Deterministic pseudo-MAC per device id (the STP bridge MAC), comparable for tie-breaks. */
export function deviceMacVal(id: string): number {
  let h = 2166136261;
  for (const ch of id) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function deviceMacStr(id: string): string {
  const hex = deviceMacVal(id).toString(16).padStart(8, '0');
  return `0cd1.${hex.slice(0, 4)}.${hex.slice(4)}`;
}

// ---------- Interface classification ----------

export const isSubif = (n: string) => n.includes('.');
export const parentOf = (n: string) => n.split('.')[0];
export const isSvi = (n: string) => n.startsWith('Vlan');
export const isPo = (n: string) => n.startsWith('Port-channel');
export const isLogical = (n: string) => /^(Vlan|Loopback|Tunnel)/.test(n) || isSubif(n);
export const isPhysical = (n: string) => !isLogical(n) && !isPo(n);

/** Does this device route IP between its interfaces? */
export const isL3 = (d: DeviceState) => d.kind === 'router' || (d.kind === 'switch' && !!d.ipRouting);

/** A switchport (Layer 2) — switch physical port or Port-channel that is not `no switchport`. */
export function isL2Port(dev: DeviceState, i: IfaceState): boolean {
  return dev.kind === 'switch' && !i.routed && !isLogical(i.name);
}

/** Can this interface hold an IP address? (router ports, SVIs, loopbacks, routed switch ports) */
export function isL3Iface(dev: DeviceState, i: IfaceState): boolean {
  if (dev.kind !== 'switch') return true;
  return i.routed || /^(Vlan|Loopback|Tunnel)/.test(i.name);
}

// ---------- Links ----------

function ifaceOf(w: World, end: [string, string]): IfaceState | undefined {
  return w.devices[end[0]]?.interfaces[end[1]];
}

export function linksAt(
  w: World,
  devId: string,
  ifName?: string,
): { link: Link; local: [string, string]; peer: [string, string] }[] {
  const out: { link: Link; local: [string, string]; peer: [string, string] }[] = [];
  for (const l of w.links) {
    if (l.a[0] === devId && (!ifName || l.a[1] === ifName)) out.push({ link: l, local: l.a, peer: l.b });
    else if (l.b[0] === devId && (!ifName || l.b[1] === ifName)) out.push({ link: l, local: l.b, peer: l.a });
  }
  return out;
}

export function peerOf(w: World, devId: string, ifName: string): { dev: DeviceState; iface: IfaceState } | null {
  const l = linksAt(w, devId, ifName)[0];
  if (!l) return null;
  const dev = w.devices[l.peer[0]];
  const iface = dev?.interfaces[l.peer[1]];
  return dev && iface ? { dev, iface } : null;
}

const defaultSpeed = (n: string) => (n.startsWith('FastEthernet') ? 100 : n.startsWith('Ethernet') ? 10 : 1000);

/** Effective speed/duplex after autonegotiation (a hard-coded peer makes the auto side fall back to half). */
export function linkParams(w: World, dev: DeviceState, i: IfaceState): { speed: number; duplex: 'full' | 'half'; auto: boolean } {
  const peer = peerOf(w, dev.id, i.name);
  const mySpeed = i.speed ? +i.speed : undefined;
  const peerSpeed = peer?.iface.speed ? +peer.iface.speed : undefined;
  const speed =
    mySpeed ?? peerSpeed ?? (peer ? Math.min(defaultSpeed(i.name), defaultSpeed(peer.iface.name)) : defaultSpeed(i.name));
  let duplex: 'full' | 'half' = i.duplex ?? 'full';
  if (!i.duplex && peer?.iface.duplex) duplex = 'half'; // peer disabled autoneg → parallel detection → half
  return { speed, duplex, auto: !i.duplex };
}

export function duplexMismatch(w: World, dev: DeviceState, i: IfaceState): boolean {
  const peer = peerOf(w, dev.id, i.name);
  if (!peer || !physUp(w, dev, i)) return false;
  return linkParams(w, dev, i).duplex !== linkParams(w, peer.dev, peer.iface).duplex;
}

/** Layer 1: is this physical port's line up? */
export function physUp(w: World, dev: DeviceState, i: IfaceState): boolean {
  if (i.shutdown || i.errdisabled) return false;
  const peer = peerOf(w, dev.id, i.name);
  if (peer) {
    if (peer.iface.shutdown || peer.iface.errdisabled) return false;
    if (i.speed && peer.iface.speed && i.speed !== peer.iface.speed) return false; // speed mismatch = no link
    return true;
  }
  return !!i.stub;
}

/** Kept for the diagram: a cable is "up" when both ends are physically up. */
export function linkUp(w: World, l: Link): boolean {
  const a = ifaceOf(w, l.a);
  const b = ifaceOf(w, l.b);
  const da = w.devices[l.a[0]];
  return !!a && !!b && !!da && physUp(w, da, a);
}

export interface IfStatus {
  status: 'up' | 'down' | 'administratively down' | 'err-disabled';
  proto: 'up' | 'down';
}

const UP: IfStatus = { status: 'up', proto: 'up' };
const DOWN: IfStatus = { status: 'down', proto: 'down' };

/** Interface status exactly as `show ip interface brief` reports it. */
export function ifStatus(w: World, dev: DeviceState, i: IfaceState): IfStatus {
  if (i.shutdown) return { status: 'administratively down', proto: 'down' };
  if (i.errdisabled) return { status: 'err-disabled', proto: 'down' };
  if (isSubif(i.name)) {
    const p = dev.interfaces[parentOf(i.name)];
    if (!p) return DOWN;
    const ps = ifStatus(w, dev, p);
    return ps.status === 'up' ? { status: 'up', proto: ps.proto } : DOWN;
  }
  if (i.name.startsWith('Loopback')) return UP;
  if (i.name.startsWith('Tunnel')) {
    return { status: 'up', proto: i.tunnelSource && i.tunnelDest ? 'up' : 'down' };
  }
  if (isSvi(i.name)) {
    if (dev.kind !== 'switch') return DOWN;
    const vlan = +i.name.slice(4);
    if (!dev.vlans[vlan]) return DOWN;
    return sviHasActivePort(w, dev, vlan) ? UP : DOWN;
  }
  if (isPo(i.name)) {
    const id = +i.name.slice('Port-channel'.length);
    const members = Object.values(dev.interfaces).filter((m) => m.channelGroup?.id === id && isPhysical(m.name));
    if (!members.length) return DOWN;
    if (members.every((m) => m.stub && !peerOf(w, dev.id, m.name) && !m.shutdown)) return UP;
    return channelBundled(w, dev.id, id) ? UP : DOWN;
  }
  return physUp(w, dev, i) ? UP : DOWN;
}

export function ifUp(w: World, dev: DeviceState, i: IfaceState | undefined): boolean {
  return !!i && ifStatus(w, dev, i).proto === 'up';
}

// ---------- L2: switchport operational mode ----------

/** For a bundled member, the Port-channel carries the L2 config. */
function l2Config(dev: DeviceState, i: IfaceState): IfaceState {
  if (i.channelGroup && isPhysical(i.name)) {
    const po = dev.interfaces[`Port-channel${i.channelGroup.id}`];
    if (po) return po;
  }
  return i;
}

/** DTP outcome: does this switchport operate as a trunk? */
export function opTrunk(w: World, dev: DeviceState, i: IfaceState): boolean {
  const cfg = l2Config(dev, i);
  if (cfg.swMode === 'trunk') return true;
  if (cfg.swMode === 'access') return false;
  // dynamic auto (3560 default) / dynamic desirable: negotiate with the peer
  const physical = isPo(i.name)
    ? Object.values(dev.interfaces).find((m) => m.channelGroup?.id === +i.name.slice(12) && isPhysical(m.name))
    : i;
  if (!physical) return false;
  const peer = peerOf(w, dev.id, physical.name);
  if (!peer || peer.dev.kind !== 'switch' || !isL2Port(peer.dev, peer.iface)) return false;
  const pc = l2Config(peer.dev, peer.iface);
  if (pc.nonegotiate || cfg.nonegotiate) return false;
  const me = cfg.swMode ?? 'dynamic auto';
  const them = pc.swMode ?? 'dynamic auto';
  if (them === 'access') return false;
  if (me === 'dynamic desirable') return them === 'trunk' || them === 'dynamic desirable' || them === 'dynamic auto';
  return them === 'trunk' || them === 'dynamic desirable';
}

export function trunkAllows(i: IfaceState, vlan: number): boolean {
  if (i.trunkAllowed === undefined) return true;
  if (i.trunkAllowed === 'none') return false;
  return expandVlanList(i.trunkAllowed).includes(vlan);
}

/** Does this L2 port carry the VLAN (and is it up)? */
export function portCarries(w: World, dev: DeviceState, i: IfaceState, vlan: number): boolean {
  if (!isL2Port(dev, i)) return false;
  const cfg = l2Config(dev, i);
  if (opTrunk(w, dev, i)) return trunkAllows(cfg, vlan) && !!dev.vlans[vlan];
  return cfg.accessVlan === vlan || cfg.voiceVlan === vlan;
}

function sviHasActivePort(w: World, dev: DeviceState, vlan: number): boolean {
  return Object.values(dev.interfaces).some(
    (p) => isPhysical(p.name) && isL2Port(dev, p) && physUp(w, dev, p) && portCarries(w, dev, p, vlan),
  );
}

// ---------- L2 segments ----------

export interface Endpoint {
  devId: string;
  ifName: string; // router/PC interface or subinterface, routed port, or switch SVI (VlanN)
}

/** Physical ports a Port-channel rides on (first up member is enough for flooding). */
function egressPhys(w: World, dev: DeviceState, i: IfaceState): IfaceState[] {
  if (isPo(i.name)) {
    const id = +i.name.slice(12);
    const up = Object.values(dev.interfaces).filter(
      (m) => m.channelGroup?.id === id && isPhysical(m.name) && physUp(w, dev, m),
    );
    return up.slice(0, 1);
  }
  if (isSubif(i.name)) {
    const p = dev.interfaces[parentOf(i.name)];
    return p ? [p] : [];
  }
  return [i];
}

/**
 * All L3 endpoints reachable at Layer 2 from an L3 interface (router port/subinterface,
 * PC NIC, routed switch port, or switch SVI), flooding through switches VLAN-aware.
 */
export function l2Endpoints(w: World, devId: string, ifName: string): Endpoint[] {
  const results = new Map<string, Endpoint>();
  const visited = new Set<string>();
  const srcDev = w.devices[devId];
  const src = srcDev?.interfaces[ifName];
  if (!srcDev || !src || src.shutdown) return [];
  const queue: { end: [string, string]; tag: number | null }[] = [];

  const flood = (dev: DeviceState, vlan: number, except: Set<string>) => {
    for (const p of Object.values(dev.interfaces)) {
      if (except.has(p.name) || !isL2Port(dev, p)) continue;
      if (isPhysical(p.name) && p.channelGroup && channelBundled(w, dev.id, p.channelGroup.id)) continue; // via Po
      if (!portCarries(w, dev, p, vlan)) continue;
      const cfg = l2Config(dev, p);
      const trunk = opTrunk(w, dev, p);
      const outTag = trunk ? (vlan === cfg.trunkNative ? null : vlan) : null;
      for (const ph of egressPhys(w, dev, p)) {
        if (!physUp(w, dev, ph)) continue;
        for (const { peer } of linksAt(w, dev.id, ph.name)) queue.push({ end: peer, tag: outTag });
      }
    }
  };

  if (srcDev.kind === 'switch' && isSvi(ifName)) {
    flood(srcDev, +ifName.slice(4), new Set());
  } else {
    const tag = src.encap && !src.encap.native ? src.encap.vlan : null;
    for (const ph of egressPhys(w, srcDev, src)) {
      if (!physUp(w, srcDev, ph)) continue;
      for (const { peer } of linksAt(w, devId, ph.name)) queue.push({ end: peer, tag });
    }
  }

  while (queue.length) {
    const { end, tag } = queue.shift()!;
    const key = `${end[0]}|${end[1]}|${tag}`;
    if (visited.has(key)) continue;
    visited.add(key);
    const dev = w.devices[end[0]];
    let inIf = dev?.interfaces[end[1]];
    if (!dev || !inIf || inIf.shutdown || inIf.errdisabled) continue;

    if (isL2Port(dev, inIf)) {
      // a bundled member hands the frame to its Port-channel
      if (inIf.channelGroup && isPhysical(inIf.name)) {
        if (!channelBundled(w, dev.id, inIf.channelGroup.id)) {
          // unbundled member still forwards as an individual port (suspended in reality) — drop
          continue;
        }
        inIf = dev.interfaces[`Port-channel${inIf.channelGroup.id}`] ?? inIf;
      }
      const cfg = l2Config(dev, inIf);
      let vlan: number;
      if (opTrunk(w, dev, inIf)) {
        if (tag === null) vlan = cfg.trunkNative;
        else if (trunkAllows(cfg, tag)) vlan = tag;
        else continue;
      } else {
        if (tag !== null && tag !== cfg.voiceVlan) continue; // access port drops tagged frames
        vlan = tag ?? cfg.accessVlan;
      }
      if (!dev.vlans[vlan]) continue; // VLAN not created on this switch → frames dropped
      const svi = dev.interfaces[`Vlan${vlan}`];
      if (svi && !svi.shutdown && svi.ip) results.set(`${dev.id}|${svi.name}`, { devId: dev.id, ifName: svi.name });
      const except = new Set([inIf.name]);
      if (isPo(inIf.name)) {
        for (const m of Object.values(dev.interfaces)) if (m.channelGroup?.id === +inIf.name.slice(12)) except.add(m.name);
      }
      flood(dev, vlan, except);
      continue;
    }

    // L3 interface: a router/PC/routed switch port (or a Port-channel member of an L3 bundle)
    let l3If = inIf;
    if (inIf.channelGroup && isPhysical(inIf.name)) {
      const po = dev.interfaces[`Port-channel${inIf.channelGroup.id}`];
      if (po && channelBundled(w, dev.id, inIf.channelGroup.id)) l3If = po;
    }
    if (tag === null) {
      if (l3If.ip || dev.kind === 'pc') results.set(`${dev.id}|${l3If.name}`, { devId: dev.id, ifName: l3If.name });
      const nat = Object.values(dev.interfaces).find(
        (s) => isSubif(s.name) && parentOf(s.name) === l3If.name && s.encap?.native && !s.shutdown,
      );
      if (nat) results.set(`${dev.id}|${nat.name}`, { devId: dev.id, ifName: nat.name });
    } else {
      const sub = Object.values(dev.interfaces).find(
        (s) => isSubif(s.name) && parentOf(s.name) === l3If.name && s.encap?.vlan === tag && !s.shutdown,
      );
      if (sub) results.set(`${dev.id}|${sub.name}`, { devId: dev.id, ifName: sub.name });
    }
  }
  return [...results.values()].filter((e) => !(e.devId === devId && e.ifName === ifName));
}

/** MAC addresses a switch would have learned on each of its ports (dynamic entries). */
export function macTable(w: World, sw: DeviceState): { vlan: number; mac: string; port: string }[] {
  const out: { vlan: number; mac: string; port: string }[] = [];
  const seen = new Set<string>();
  // every L3 endpoint in the world: which of this switch's ports does its frame arrive on?
  for (const d of Object.values(w.devices)) {
    if (d.id === sw.id) continue;
    for (const i of Object.values(d.interfaces)) {
      if (!i.ip && d.kind !== 'pc') continue;
      if (isL2Port(d, i) || !ifUp(w, d, i)) continue;
      const eps = l2Endpoints(w, d.id, i.name);
      if (!eps.length) continue;
      // trace which port of `sw` faces this endpoint: the first hop toward it
      for (const p of Object.values(sw.interfaces)) {
        if (!isL2Port(sw, p) || !isPhysical(p.name) || !physUp(w, sw, p)) continue;
        const pe = peerOf(w, sw.id, p.name);
        if (!pe) continue;
        const reach = pe.dev.id === d.id || reachesWithout(w, pe.dev.id, d.id, sw.id);
        if (!reach) continue;
        const vlan = opTrunk(w, sw, p) ? l2Config(sw, p).trunkNative : l2Config(sw, p).accessVlan;
        const mac = ifaceMac(d.id, i.name);
        const key = `${mac}|${p.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ vlan: i.encap && !i.encap.native ? i.encap.vlan : vlan, mac, port: p.name });
      }
    }
  }
  return out.sort((a, b) => a.vlan - b.vlan || a.mac.localeCompare(b.mac));
}

/** Is device `to` reachable from `from` over cables without passing through `avoid`? */
function reachesWithout(w: World, from: string, to: string, avoid: string): boolean {
  const seen = new Set([from, avoid]);
  const q = [from];
  while (q.length) {
    const cur = q.shift()!;
    if (cur === to) return true;
    const d = w.devices[cur];
    if (!d || d.kind !== 'switch') continue; // only switches pass frames along
    for (const { local, peer } of linksAt(w, cur)) {
      const li = d.interfaces[local[1]];
      if (!li || !physUp(w, d, li) || seen.has(peer[0])) continue;
      seen.add(peer[0]);
      q.push(peer[0]);
    }
  }
  return false;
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
  for (const { local, peer } of linksAt(w, devId)) {
    const li = dev.interfaces[local[1]];
    if (!li || !physUp(w, dev, li)) continue;
    const peerDev = w.devices[peer[0]];
    if (!peerDev || peerDev.kind === 'pc') continue;
    const pi = peerDev.interfaces[peer[1]];
    const peerOn = proto === 'cdp' ? peerDev.cdpRun : peerDev.lldpRun;
    if (!peerOn || !pi) continue;
    if (proto === 'cdp' && (!li.cdpEnabled || !pi.cdpEnabled)) continue;
    // LLDP: we hear them if they transmit and we receive
    if (proto === 'lldp' && (pi.lldpTx === false || li.lldpRx === false)) continue;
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
  const members = Object.values(dev.interfaces).filter((i) => i.channelGroup?.id === group && isPhysical(i.name));
  if (!members.length) return false;
  let peerDev: string | null = null;
  let peerGroup: number | null = null;
  let any = false;
  for (const m of members) {
    if (m.shutdown) continue;
    const ends = linksAt(w, devId, m.name);
    if (!ends.length) continue;
    const [pd, pif] = ends[0].peer;
    const pdev = w.devices[pd];
    const peerIface = pdev?.interfaces[pif];
    const pcg = peerIface?.channelGroup;
    if (!pcg || !peerIface || peerIface.shutdown) return false;
    if (peerDev === null) {
      peerDev = pd;
      peerGroup = pcg.id;
    } else if (peerDev !== pd || peerGroup !== pcg.id) return false;
    if (!cgCompatible(m.channelGroup!.cgMode, pcg.cgMode)) return false;
    // L2 vs L3 bundles must agree on both ends
    if (!!m.routed !== !!peerIface.routed && dev.kind === 'switch' && pdev.kind === 'switch') return false;
    any = true;
  }
  return any;
}

// ---------- STP ----------

export function bridgePriority(dev: DeviceState, vlan: number): number {
  return (dev.stpPri?.[vlan] ?? 32768) + vlan;
}

/** Elected root bridge for a VLAN among the switches that have it. */
export function stpRootFor(w: World, vlan: number): DeviceState | null {
  const switches = Object.values(w.devices).filter((d) => d.kind === 'switch' && d.vlans[vlan]);
  if (!switches.length) return null;
  return switches.reduce((best, d) => {
    const bp = bridgePriority(best, vlan);
    const dp = bridgePriority(d, vlan);
    if (dp < bp) return d;
    if (dp === bp && deviceMacVal(d.id) < deviceMacVal(best.id)) return d;
    return best;
  });
}

export function stpPortCost(i: IfaceState): number {
  if (i.stpCost) return i.stpCost;
  if (isPo(i.name)) return 3;
  return i.name.startsWith('FastEthernet') ? 19 : i.name.startsWith('Ethernet') ? 100 : 4;
}

/** IOS port number used in "Prio.Nbr" (Fa0/1 = 1 … then the gig uplinks; Po = 64+id). */
export function stpPortNum(dev: DeviceState, name: string): number {
  if (isPo(name)) return 64 + +name.slice(12);
  const phys = Object.keys(dev.interfaces).filter(isPhysical).sort(ifaceCompare);
  return phys.indexOf(name) + 1;
}

export interface StpPort {
  name: string;
  role: 'Root' | 'Desg' | 'Altn';
  state: 'FWD' | 'BLK' | 'BKN*';
  cost: number;
  prio: number;
  nbr: number;
  edge: boolean;
  note?: string; // e.g. ROOT_Inc
}

export interface StpView {
  vlan: number;
  root: DeviceState;
  isRoot: boolean;
  rootCost: number;
  rootPort?: string;
  ports: StpPort[];
}

/** Per-VLAN spanning-tree outcome for one switch: root election, root path cost, port roles. */
export function stpView(w: World, devId: string, vlan: number): StpView | null {
  const dev = w.devices[devId];
  if (!dev || dev.kind !== 'switch' || !dev.vlans[vlan]) return null;
  const root = stpRootFor(w, vlan)!;
  const switches = Object.values(w.devices).filter((d) => d.kind === 'switch' && d.vlans[vlan]);

  // active STP ports per switch (Port-channel replaces bundled members)
  const portsOf = (s: DeviceState) =>
    Object.values(s.interfaces).filter((p) => {
      if (!isL2Port(s, p) || !portCarries(w, s, p, vlan)) return false;
      if (isPhysical(p.name) && p.channelGroup && channelBundled(w, s.id, p.channelGroup.id)) return false;
      if (isPo(p.name)) return ifStatus(w, s, p).proto === 'up';
      return physUp(w, s, p);
    });
  // the switch port on the far side of a port, if it is a switch running STP for this VLAN
  const farSide = (s: DeviceState, p: IfaceState): { sw: DeviceState; port: IfaceState } | null => {
    const ph = egressPhys(w, s, p)[0];
    if (!ph) return null;
    const pe = peerOf(w, s.id, ph.name);
    if (!pe || pe.dev.kind !== 'switch' || !pe.dev.vlans[vlan]) return null;
    let port = pe.iface;
    if (port.channelGroup && isPhysical(port.name) && channelBundled(w, pe.dev.id, port.channelGroup.id)) {
      port = pe.dev.interfaces[`Port-channel${port.channelGroup.id}`] ?? port;
    }
    if (!isL2Port(pe.dev, port) || !portCarries(w, pe.dev, port, vlan)) return null;
    if (port.bpdufilter) return null; // BPDU filter: the switches never hear each other
    return { sw: pe.dev, port };
  };

  // root path costs (Dijkstra)
  const cost = new Map<string, number>([[root.id, 0]]);
  const done = new Set<string>();
  while (true) {
    let cur: DeviceState | null = null;
    for (const s of switches) {
      if (done.has(s.id) || !cost.has(s.id)) continue;
      if (!cur || cost.get(s.id)! < cost.get(cur.id)!) cur = s;
    }
    if (!cur) break;
    done.add(cur.id);
    for (const s of switches) {
      if (done.has(s.id)) continue;
      for (const p of portsOf(s)) {
        const f = farSide(s, p);
        if (f?.sw.id === cur.id) {
          const c = cost.get(cur.id)! + stpPortCost(p);
          if (!cost.has(s.id) || c < cost.get(s.id)!) cost.set(s.id, c);
        }
      }
    }
  }

  const bid = (s: DeviceState) => bridgePriority(s, vlan) * 2 ** 32 + deviceMacVal(s.id);
  const pid = (s: DeviceState, p: IfaceState) => (p.stpPortPri ?? 128) * 1000 + stpPortNum(s, p.name);
  const myCost = cost.get(dev.id) ?? Infinity;

  // root port: lowest (cost via port, neighbor BID, neighbor port id, own port id)
  let rootPort: IfaceState | undefined;
  if (root.id !== dev.id) {
    let best: [number, number, number, number] | null = null;
    for (const p of portsOf(dev)) {
      const f = farSide(dev, p);
      if (!f || !cost.has(f.sw.id)) continue;
      const key: [number, number, number, number] = [cost.get(f.sw.id)! + stpPortCost(p), bid(f.sw), pid(f.sw, f.port), pid(dev, p)];
      if (!best || compareTuple(key, best) < 0) {
        best = key;
        rootPort = p;
      }
    }
  }

  const ports: StpPort[] = [];
  for (const p of portsOf(dev).sort((a, b) => ifaceCompare(a.name, b.name))) {
    const f = farSide(dev, p);
    const edge = !!(p.portfast || (dev.portfastDefault && !opTrunk(w, dev, p))) && !p.portfastDisable;
    let role: StpPort['role'] = 'Desg';
    if (p === rootPort) role = 'Root';
    else if (f && cost.has(f.sw.id)) {
      // designated on this segment = side with the better (root cost, BID, port id)
      const mine: [number, number, number] = [myCost, bid(dev), pid(dev, p)];
      const theirs: [number, number, number] = [cost.get(f.sw.id)!, bid(f.sw), pid(f.sw, f.port)];
      if (compareTuple(theirs, mine) < 0) role = 'Altn';
    }
    let state: StpPort['state'] = role === 'Altn' ? 'BLK' : 'FWD';
    let note: string | undefined;
    if (role === 'Root' && p.rootguard) {
      state = 'BKN*';
      note = 'ROOT_Inc';
    }
    ports.push({ name: p.name, role, state, cost: stpPortCost(p), prio: p.stpPortPri ?? 128, nbr: stpPortNum(dev, p.name), edge, note });
  }
  return {
    vlan,
    root,
    isRoot: root.id === dev.id,
    rootCost: Number.isFinite(myCost) ? myCost : 0,
    rootPort: rootPort?.name,
    ports,
  };
}

function compareTuple(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

// ---------- OSPF ----------

/** Effective router ID: configured, else highest up loopback, else highest up interface IP. */
export function ospfRid(w: World, dev: DeviceState): string | undefined {
  if (dev.ospf?.routerId) return dev.ospf.routerId;
  const up = Object.values(dev.interfaces).filter((i) => i.ip && ifUp(w, dev, i));
  const lo = up.filter((i) => i.name.startsWith('Loopback'));
  const pool = lo.length ? lo : up;
  if (!pool.length) return undefined;
  return pool.map((i) => i.ip!.addr).sort((a, b) => ipInt(b) - ipInt(a))[0];
}

export function ospfIfaceArea(w: World, dev: DeviceState, i: IfaceState): string | null {
  if (!isL3(dev) || !dev.ospf || !i.ip || !ifUp(w, dev, i)) return null;
  if (!isL3Iface(dev, i)) return null;
  if (i.ospf) return i.ospf.pid === dev.ospf.pid ? areaNorm(i.ospf.area) : null;
  for (const n of dev.ospf.networks) {
    if (wildcardMatch(i.ip.addr, n.ip, n.wc)) return areaNorm(n.area);
  }
  return null;
}

export function ospfPassive(dev: DeviceState, ifName: string): boolean {
  if (!dev.ospf) return true;
  if (dev.ospf.passiveDefault) return !dev.ospf.noPassive.includes(ifName);
  return dev.ospf.passive.includes(ifName);
}

export function ospfIfCost(dev: DeviceState, i: IfaceState): number {
  if (i.ospfCost) return i.ospfCost;
  const bw =
    i.bandwidth ??
    (i.name.startsWith('Loopback')
      ? 8000000
      : isPo(i.name)
        ? 2000000
        : i.speed
          ? +i.speed * 1000
          : i.name.startsWith('FastEthernet')
            ? 100000
            : i.name.startsWith('Ethernet')
              ? 10000
              : 1000000);
  return Math.max(1, Math.floor(((dev.ospfRefBw ?? 100) * 1000) / bw));
}

export const ospfHello = (i: IfaceState) => i.ospfHello ?? (i.ospfNetType === 'point-to-point' || !i.ospfNetType ? 10 : 10);
export const ospfDead = (i: IfaceState) => i.ospfDead ?? ospfHello(i) * 4;

export interface OspfNeighbor {
  localIf: string;
  peer: DeviceState;
  peerIf: string;
  peerIp: string;
  peerRid: string;
  area: string;
  state: string; // "FULL/DR", "FULL/  -", "2WAY/DROTHER", ...
  pri: number;
}

/** Why two OSPF speakers on a segment don't become neighbors (null = they do). */
export function ospfMismatch(w: World, a: DeviceState, ai: IfaceState, b: DeviceState, bi: IfaceState): string | null {
  const aa = ospfIfaceArea(w, a, ai);
  const ba = ospfIfaceArea(w, b, bi);
  if (aa === null || ba === null) return 'not enabled';
  if (ospfPassive(a, ai.name) || ospfPassive(b, bi.name)) return 'passive';
  if (aa !== ba) return 'area mismatch';
  if (!sameSubnet(ai.ip!.addr, bi.ip!.addr, ai.ip!.mask) || ai.ip!.mask !== bi.ip!.mask) return 'subnet mismatch';
  if (ospfHello(ai) !== ospfHello(bi) || ospfDead(ai) !== ospfDead(bi)) return 'hello/dead mismatch';
  if (!!ai.ospfAuth !== !!bi.ospfAuth || (ai.ospfAuth && ai.ospfAuthKey !== bi.ospfAuthKey)) return 'authentication mismatch';
  const ra = ospfRid(w, a);
  const rb = ospfRid(w, b);
  if (!ra || !rb || ra === rb) return 'duplicate router-id';
  return null;
}

/** DR/BDR on a broadcast segment: highest priority, then highest RID (priority 0 never). */
function drBdr(w: World, members: { dev: DeviceState; iface: IfaceState }[]): { dr?: string; bdr?: string } {
  const eligible = members
    .filter((m) => (m.iface.ospfPriority ?? 1) > 0)
    .map((m) => ({ id: m.dev.id, pri: m.iface.ospfPriority ?? 1, rid: ipInt(ospfRid(w, m.dev) ?? '0.0.0.0') }))
    .sort((x, y) => y.pri - x.pri || y.rid - x.rid);
  return { dr: eligible[0]?.id, bdr: eligible[1]?.id };
}

export function ospfNeighbors(w: World, devId: string): OspfNeighbor[] {
  const dev = w.devices[devId];
  const out: OspfNeighbor[] = [];
  if (!dev || !isL3(dev) || !dev.ospf) return out;
  for (const i of Object.values(dev.interfaces)) {
    const area = ospfIfaceArea(w, dev, i);
    if (area === null || ospfPassive(dev, i.name)) continue;
    const peers: { dev: DeviceState; iface: IfaceState }[] = [];
    for (const ep of l2Endpoints(w, devId, i.name)) {
      const pd = w.devices[ep.devId];
      const pi = pd?.interfaces[ep.ifName];
      if (!pd || !pi?.ip || !isL3(pd)) continue;
      if (ospfMismatch(w, dev, i, pd, pi) !== null) continue;
      peers.push({ dev: pd, iface: pi });
    }
    const p2p = i.ospfNetType === 'point-to-point';
    const { dr, bdr } = drBdr(w, [{ dev, iface: i }, ...peers]);
    for (const p of peers) {
      const pRole = p.dev.id === dr ? 'DR' : p.dev.id === bdr ? 'BDR' : 'DROTHER';
      const meRole = dev.id === dr ? 'DR' : dev.id === bdr ? 'BDR' : 'DROTHER';
      const full = p2p || pRole !== 'DROTHER' || meRole !== 'DROTHER';
      out.push({
        localIf: i.name,
        peer: p.dev,
        peerIf: p.iface.name,
        peerIp: p.iface.ip!.addr,
        peerRid: ospfRid(w, p.dev) ?? p.iface.ip!.addr,
        area,
        state: p2p ? 'FULL/  -' : `${full ? 'FULL' : '2WAY'}/${pRole}`,
        pri: p.iface.ospfPriority ?? 1,
      });
    }
  }
  return out;
}

/** DR / BDR router IDs for one of this router's OSPF interfaces (for show ip ospf interface). */
export function ospfSegmentRoles(w: World, dev: DeviceState, i: IfaceState): { dr?: string; bdr?: string; state: string } {
  if (i.ospfNetType === 'point-to-point') return { state: 'P2P' };
  const members = [{ dev, iface: i }];
  for (const n of ospfNeighbors(w, dev.id).filter((n) => n.localIf === i.name)) {
    members.push({ dev: n.peer, iface: n.peer.interfaces[n.peerIf] });
  }
  const { dr, bdr } = drBdr(w, members);
  const state = dev.id === dr ? 'DR' : dev.id === bdr ? 'BDR' : 'DROTH';
  const ridOf = (id?: string) => (id ? ospfRid(w, w.devices[id]) : undefined);
  return { dr: ridOf(dr), bdr: ridOf(bdr), state };
}

interface OspfAdv {
  net: string;
  mask: string;
  metric: number;
  via: string;
  iface: string;
  e2?: boolean;
}

/** OSPF-learned routes with SPF-equivalent metrics (sum of outgoing interface costs). */
export function ospfRoutes(w: World, devId: string): Route[] {
  const routers = Object.values(w.devices).filter((d) => isL3(d) && d.ospf);
  const known = new Map<string, Map<string, OspfAdv>>();
  for (const r of routers) {
    const m = new Map<string, OspfAdv>();
    for (const i of Object.values(r.interfaces)) {
      if (ospfIfaceArea(w, r, i) === null || !i.ip) continue;
      // loopbacks are advertised as /32 host routes (unless ip ospf network point-to-point)
      const lo = i.name.startsWith('Loopback') && i.ospfNetType !== 'point-to-point';
      const mask = lo ? '255.255.255.255' : i.ip.mask;
      const net = netOf(i.ip.addr, mask);
      m.set(`${net}/${mask}`, { net, mask, metric: ospfIfCost(r, i), via: '', iface: '' });
    }
    if (r.ospf?.defaultInfo && r.staticRoutes.some((s) => s.net === '0.0.0.0' && s.mask === '0.0.0.0')) {
      m.set('0.0.0.0/0.0.0.0', { net: '0.0.0.0', mask: '0.0.0.0', metric: 1, via: '', iface: '', e2: true });
    }
    known.set(r.id, m);
  }
  const nbrs = new Map(routers.map((r) => [r.id, ospfNeighbors(w, r.id)]));
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    for (const r of routers) {
      const mine = known.get(r.id)!;
      for (const nb of nbrs.get(r.id) ?? []) {
        const theirs = known.get(nb.peer.id);
        if (!theirs) continue;
        const linkCost = ospfIfCost(r, r.interfaces[nb.localIf]);
        for (const [k, adv] of theirs) {
          const metric = adv.e2 ? adv.metric : adv.metric + linkCost;
          const cur = mine.get(k);
          if (cur && !cur.via) continue; // locally connected/originated
          if (!cur || metric < cur.metric) {
            mine.set(k, { net: adv.net, mask: adv.mask, metric, via: nb.peerIp, iface: nb.localIf, e2: adv.e2 });
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }
  const out: Route[] = [];
  for (const r of known.get(devId)?.values() ?? []) {
    if (!r.via) continue;
    out.push({ net: r.net, mask: r.mask, via: r.via, iface: r.iface, type: r.e2 ? 'OE2' : 'O', ad: 110, metric: r.metric });
  }
  return out;
}

// ---------- Routing / forwarding ----------

export interface Route {
  net: string;
  mask: string;
  via?: string; // next-hop ip
  iface: string; // egress interface
  type: 'C' | 'L' | 'S' | 'O' | 'OE2' | 'GW';
  ad: number;
  metric: number;
  /** static route configured with both an exit interface and a next hop */
  viaIfExplicit?: boolean;
}

/** The routing table (RIB): connected + local, statics, OSPF — best AD per prefix wins. */
export function routesFor(w: World, dev: DeviceState): Route[] {
  const all: Route[] = [];
  const l3 = isL3(dev);
  for (const i of Object.values(dev.interfaces)) {
    if (!i.ip || !ifUp(w, dev, i)) continue;
    if (dev.kind === 'switch' && !l3 && !isSvi(i.name)) continue;
    if (!isL3Iface(dev, i)) continue;
    all.push({ net: netOf(i.ip.addr, i.ip.mask), mask: i.ip.mask, iface: i.name, type: 'C', ad: 0, metric: 0 });
    if (l3 && i.ip.mask !== '255.255.255.255') all.push({ net: i.ip.addr, mask: '255.255.255.255', iface: i.name, type: 'L', ad: 0, metric: 0 });
  }
  if (l3) {
    const dyn = ospfRoutes(w, dev.id);
    const base = [...all, ...dyn];
    for (const s of dev.staticRoutes) {
      let iface = s.iface ?? '';
      let via: string | undefined = s.iface ? (/^\d/.test(s.via) ? s.via : undefined) : s.via;
      if (!s.iface && !/^\d/.test(s.via)) {
        iface = s.via; // exit-interface only
        via = undefined;
      }
      if (iface) {
        if (!ifUp(w, dev, dev.interfaces[iface])) continue;
      } else if (via) {
        // recursive next-hop resolution (not through the route itself)
        const hit = base
          .filter((r) => r.type !== 'L' && sameSubnet(via!, r.net, r.mask))
          .sort((a, b) => maskBits(b.mask) - maskBits(a.mask))[0];
        if (!hit) continue;
        iface = hit.iface;
      }
      all.push({ net: s.net, mask: s.mask, via, iface, type: 'S', ad: s.ad ?? 1, metric: 0 });
    }
    all.push(...dyn);
  }
  if (!l3 && dev.defaultGateway) {
    const c = all.find((r) => r.type === 'C' && sameSubnet(dev.defaultGateway!, r.net, r.mask));
    if (c) all.push({ net: '0.0.0.0', mask: '0.0.0.0', via: dev.defaultGateway, iface: c.iface, type: 'GW', ad: 1, metric: 0 });
  }
  // RIB: per prefix, keep only the lowest administrative distance
  const best = new Map<string, number>();
  for (const r of all) {
    const k = `${r.net}/${r.mask}`;
    best.set(k, Math.min(best.get(k) ?? Infinity, r.ad));
  }
  return all.filter((r) => r.ad === best.get(`${r.net}/${r.mask}`));
}

export function lookupRoute(w: World, dev: DeviceState, dst: string): Route | null {
  const candidates = routesFor(w, dev).filter((r) => sameSubnet(dst, r.net, r.mask));
  if (!candidates.length) return null;
  candidates.sort((a, b) => maskBits(b.mask) - maskBits(a.mask) || a.ad - b.ad || (a.type === 'L' ? 1 : 0) - (b.type === 'L' ? 1 : 0));
  return candidates[0];
}

/** Classful network of an address (for routing-table headings). */
export function classfulNet(ip: string): { net: string; bits: number } {
  const bits = classfulBits(ip);
  return { net: netOf(ip, intIpMask(bits)), bits };
}

function intIpMask(bits: number): string {
  const n = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function ownsIp(w: World, dev: DeviceState, ip: string): boolean {
  return Object.values(dev.interfaces).some((i) => i.ip?.addr === ip && ifUp(w, dev, i));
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

export function aclPermits(
  acl: Acl | undefined,
  pkt: { src: string; dst: string; proto: 'icmp' | 'ip' },
  count = false,
): boolean {
  if (!acl) return true; // referenced but never defined — IOS permits everything
  for (const e of acl.entries) {
    if (e.action === 'remark') continue;
    const toks = e.raw.split(/\s+/);
    const action = toks[0] as 'permit' | 'deny';
    let pos = 1;
    let hit = false;
    if (acl.type === 'extended') {
      const proto = toks[pos++];
      if (proto === 'tcp' || proto === 'udp') continue; // never matches an icmp probe
      const s = parseAddr(toks, pos);
      const d = parseAddr(toks, s.next);
      hit = addrMatch(s.addr, pkt.src) && addrMatch(d.addr, pkt.dst);
    } else {
      hit = addrMatch(parseAddr(toks, pos).addr, pkt.src);
    }
    if (hit) {
      if (count) e.hits = (e.hits ?? 0) + 1;
      return action === 'permit';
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
    if (!acl || !aclPermits(acl, { src, dst: '0.0.0.0', proto: 'ip' })) continue;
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
  code: 'ok' | 'timeout' | 'denied' | 'unreachable';
  /** the source had to ARP for its first hop → the first echo is lost (".!!!!") */
  arpMiss?: boolean;
  /** hops the forward path traversed (router/L3 ingress addresses), for traceroute */
  hops?: string[];
  /** the source's egress interface (proves which route a ping actually used) */
  firstIf?: string;
}

interface WalkResult {
  delivered: boolean;
  denied?: boolean;
  deniedBy?: string; // router name that sent the U
  destDev?: DeviceState;
  finalSrc: string;
  nat?: NatRec;
  hops: string[];
  firstHop?: { dev: DeviceState; ip: string; mac: string; iface: string };
}

function forwardWalk(
  w: World,
  fromDev: DeviceState,
  dst: string,
  src0: string | null,
  opts: { useAcl: boolean; useNat: boolean; natRec?: NatRec; count: boolean; learnArp: boolean },
): WalkResult {
  let cur = fromDev;
  let src = src0 ?? '';
  let ingress: IfaceState | null = null;
  const nat: NatRec | undefined = opts.natRec;
  let natApplied: NatRec | undefined;
  const hops: string[] = [];
  let firstHop: WalkResult['firstHop'];

  for (let hop = 0; hop < 16; hop++) {
    if (ownsIp(w, cur, dst)) return { delivered: true, destDev: cur, finalSrc: src, nat: natApplied, hops, firstHop };
    if (nat && cur.id === nat.devId && dst === nat.globalIp) {
      return { delivered: true, destDev: cur, finalSrc: src, nat: natApplied, hops, firstHop };
    }
    if (hop > 0 && !isL3(cur)) return { delivered: false, finalSrc: src, hops, firstHop }; // hosts don't forward

    const r = lookupRoute(w, cur, dst);
    if (!r) return { delivered: false, finalSrc: src, hops, firstHop, denied: false };
    const egress = cur.interfaces[r.iface];
    if (!ifUp(w, cur, egress)) return { delivered: false, finalSrc: src, hops, firstHop };
    if (!src) src = egress.ip?.addr ?? '';

    if (opts.useAcl && egress.aclOut && !aclPermits(cur.acls[egress.aclOut], { src, dst, proto: 'icmp' }, opts.count)) {
      return { delivered: false, denied: true, deniedBy: cur.name, finalSrc: src, hops, firstHop };
    }
    if (opts.useNat && !natApplied && isL3(cur) && egress.natOutside && ingress?.natInside) {
      const t = applyNat(cur, src);
      if (t) {
        natApplied = t;
        src = t.globalIp;
      }
    }

    const nextIp = r.type === 'C' || (r.type === 'S' && !r.via) ? dst : (r.via ?? dst);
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
    // proxy ARP: a static route out an interface (no next hop) ARPs for the final destination;
    // a router on the segment that can reach it answers with its own MAC (IOS default)
    if (!target && nextIp === dst) {
      for (const ep of eps) {
        const d = w.devices[ep.devId];
        const i = d?.interfaces[ep.ifName];
        if (!d || !i?.ip || !isL3(d) || d.kind === 'pc') continue;
        const rr = lookupRoute(w, d, dst);
        if (rr && rr.iface !== i.name) {
          target = { dev: d, iface: i };
          break;
        }
      }
    }
    if (!target && nat && dst === nat.globalIp) {
      for (const ep of eps) {
        if (ep.devId === nat.devId) {
          const d = w.devices[ep.devId];
          target = { dev: d, iface: d.interfaces[ep.ifName] };
          break;
        }
      }
    }
    if (!target) return { delivered: false, finalSrc: src, hops, firstHop };
    const mac = ifaceMac(target.dev.id, target.iface.name);
    if (hop === 0) firstHop = { dev: cur, ip: nextIp, mac, iface: egress.name };
    if (opts.learnArp) {
      cur.arp[nextIp] = mac;
      if (src && egress.ip && sameSubnet(src, egress.ip.addr, egress.ip.mask)) {
        target.dev.arp[src] = ifaceMac(cur.id, egress.name);
      }
    }
    if (opts.useAcl && target.iface.aclIn && !aclPermits(target.dev.acls[target.iface.aclIn], { src, dst, proto: 'icmp' }, opts.count)) {
      return { delivered: false, denied: true, deniedBy: target.dev.name, finalSrc: src, hops, firstHop };
    }
    hops.push(target.iface.ip?.addr ?? nextIp);
    ingress = target.iface;
    cur = target.dev;
  }
  return { delivered: false, finalSrc: src, hops, firstHop };
}

/**
 * Walk an echo request to dst and the reply back. `live` = a real ping the user ran:
 * ACL counters tick and ARP caches learn (so the NEXT ping has no ARP miss).
 */
export function simulatePing(w: World, fromId: string, dst: string, live = false): PingResult {
  const fromDev = w.devices[fromId];
  if (!fromDev) return { success: false, code: 'timeout' };
  const src0 =
    fromDev.kind === 'pc' ? Object.values(fromDev.interfaces).find((i) => i.ip)?.ip?.addr ?? null : null;

  if (!lookupRoute(w, fromDev, dst) && !ownsIp(w, fromDev, dst)) {
    return { success: false, code: fromDev.kind === 'pc' ? 'timeout' : 'unreachable' };
  }
  const fwd = forwardWalk(w, fromDev, dst, src0, { useAcl: true, useNat: true, count: live, learnArp: false });
  const arpMiss = !!fwd.firstHop && fromDev.arp[fwd.firstHop.ip] === undefined;
  if (live) forwardWalk(w, fromDev, dst, src0, { useAcl: false, useNat: false, count: false, learnArp: true });
  if (fwd.denied) return { success: false, code: 'denied', arpMiss, hops: fwd.hops };
  if (!fwd.delivered || !fwd.destDev) return { success: false, code: 'timeout', arpMiss, hops: fwd.hops };
  if (!fwd.finalSrc) return { success: false, code: 'timeout', hops: fwd.hops };

  // reply path: destination must be able to route back to the (possibly translated) source
  const back = forwardWalk(w, fwd.destDev, fwd.finalSrc, null, {
    useAcl: true,
    useNat: false,
    natRec: fwd.nat,
    count: live,
    learnArp: live,
  });
  if (back.denied) return { success: false, code: 'denied', arpMiss, hops: fwd.hops };
  if (!back.delivered) return { success: false, code: 'timeout', arpMiss, hops: fwd.hops };
  if (live && fwd.nat) {
    const r = w.devices[fwd.nat.devId];
    const x = (r.natXlate ??= []);
    const isStatic = r.nat.statics.some((st) => st.local === fwd.nat!.insideIp);
    const pat = !isStatic && r.nat.dynamic.some((d) => d.overload);
    const id = 1 + x.length;
    const rec = {
      proto: 'icmp',
      ig: pat ? `${fwd.nat.globalIp}:${id}` : fwd.nat.globalIp,
      il: pat ? `${fwd.nat.insideIp}:${id}` : fwd.nat.insideIp,
      ol: `${dst}${pat ? `:${id}` : ''}`,
      og: `${dst}${pat ? `:${id}` : ''}`,
    };
    if (!x.some((y) => y.il.split(':')[0] === rec.il.split(':')[0] && y.ol.split(':')[0] === dst)) x.push(rec);
  }
  return { success: true, code: 'ok', arpMiss, hops: fwd.hops, firstIf: fwd.firstHop?.iface };
}

// ---------- DHCP (client ← server, directly or through an ip helper-address relay) ----------

export interface Lease {
  ip: string;
  mask: string;
  gw?: string;
  dns?: string;
  server: string;
}

function inPool(ip: string, net: { net: string; mask: string }): boolean {
  return sameSubnet(ip, net.net, net.mask);
}

function leaseFrom(server: DeviceState, giaddr: string, client: string, mac: string): Lease | null {
  for (const p of Object.values(server.dhcpServer.pools)) {
    if (!p.network || !inPool(giaddr, p.network)) continue;
    const b = (server.dhcpServer.bindings ??= []);
    const mine = b.find((x) => x.client === client);
    if (mine && inPool(mine.ip, p.network)) return { ip: mine.ip, mask: p.network.mask, gw: p.defaultRouter, dns: p.dnsServer, server: server.id };
    const base = ipInt(p.network.net);
    const size = 2 ** (32 - maskBits(p.network.mask));
    const taken = new Set([...b.map((x) => x.ip), ...(p.defaultRouter ? [p.defaultRouter] : [])]);
    for (const d of Object.values(server.interfaces)) if (d.ip) taken.add(d.ip.addr);
    for (let k = 1; k < size - 1; k++) {
      const cand = intIpStr(base + k);
      if (taken.has(cand)) continue;
      const n = ipInt(cand);
      if (server.dhcpServer.excluded.some((e) => n >= ipInt(e.low) && n <= ipInt(e.high))) continue;
      if (cand === giaddr) continue;
      b.push({ ip: cand, mac, client });
      return { ip: cand, mask: p.network.mask, gw: p.defaultRouter, dns: p.dnsServer, server: server.id };
    }
  }
  return null;
}

function intIpStr(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** DORA in one step: find a server on the segment, or a relay that forwards to one. */
export function dhcpRequest(w: World, dev: DeviceState, i: IfaceState): Lease | null {
  const client = `${dev.id}|${i.name}`;
  const mac = ifaceMac(dev.id, i.name);
  for (const ep of l2Endpoints(w, dev.id, i.name)) {
    const sd = w.devices[ep.devId];
    const si = sd?.interfaces[ep.ifName];
    if (!sd || !si?.ip) continue;
    // a server right on this segment
    const direct = leaseFrom(sd, si.ip.addr, client, mac);
    if (direct) return direct;
    // a relay: forward to each helper, giaddr = the relay interface address
    for (const h of si.helpers) {
      const server = Object.values(w.devices).find((d) => Object.values(d.interfaces).some((x) => x.ip?.addr === h && ifUp(w, d, x)));
      if (!server) continue;
      if (!lookupRoute(w, sd, h)) continue;
      const relayed = leaseFrom(server, si.ip.addr, client, mac);
      if (relayed) return relayed;
    }
  }
  return null;
}
