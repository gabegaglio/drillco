// `show` commands, rendered in real IOS formats from config state + the simulation.
// The ones the exam asks you to INTERPRET (ip route, spanning-tree, ip ospf neighbor,
// interfaces, etherchannel summary, cdp neighbors, access-lists) follow IOS closely.

import { c } from './dsl';
import type { Ctx, DeviceState, IfaceState, Spec } from './types';
import { runningConfig, runningConfigIface, vlanPortList, configLines } from './device';
import {
  normalizeIface,
  shortIf,
  ifaceCompare,
  maskBits,
  bitsMask,
  netOf,
  ipInt,
  v6Expand,
  v6Compress,
  v6Net,
  eui64Words,
  linkLocalFor,
  ifaceMac,
  expandVlanList,
} from './net';
import {
  discoveryNeighbors,
  channelBundled,
  stpView,
  bridgePriority,
  deviceMacStr,
  ospfNeighbors,
  ospfRid,
  ospfIfaceArea,
  ospfIfCost,
  ospfPassive,
  ospfSegmentRoles,
  ospfHello,
  ospfDead,
  routesFor,
  lookupRoute,
  ifStatus,
  isL3,
  isL2Port,
  isPhysical,
  isPo,
  isSubif,
  isLogical,
  opTrunk,
  trunkAllows,
  physUp,
  linkParams,
  duplexMismatch,
  peerOf,
  macTable,
  sameSubnet,
  type Route,
  type World,
} from './topology';

const W = (ctx: Ctx): World => ({ devices: ctx.devices, links: ctx.links });
const pad = (s: string, n: number) => (s.length >= n ? s + ' ' : s.padEnd(n));
const rpad = (s: string, n: number) => s.padStart(n);
const sortedIfs = (d: DeviceState) => Object.values(d.interfaces).sort((a, b) => ifaceCompare(a.name, b.name));
const BOTH: ('user' | 'priv')[] = ['user', 'priv'];
const PRIV: ('priv')[] = ['priv'];

function findIf(ctx: Ctx, raw: string): IfaceState | undefined {
  const n = normalizeIface(raw.replace(/\s+/g, ''));
  return n ? ctx.dev.interfaces[n] : undefined;
}
const NO_IF = ["% Invalid input detected at '^' marker."];

// ---------- addresses ----------

/** IPv6 addresses of an interface as IOS lists them (link-local first, EUI-64 expanded). */
function v6Addrs(d: DeviceState, i: IfaceState): { ll?: string; global: { addr: string; len: number; tag?: string }[] } {
  const mac = ifaceMac(d.id, i.name);
  const global: { addr: string; len: number; tag?: string }[] = [];
  for (const raw of i.ipv6) {
    const [a, tag] = raw.split(' ');
    const [addr, len] = a.split('/');
    if (tag === 'eui-64') {
      const net = v6Net(addr, 64);
      if (net) global.push({ addr: v6Compress([...net.slice(0, 4), ...eui64Words(mac)]), len: +len, tag: 'EUI' });
    } else {
      const w = v6Expand(addr);
      if (w) global.push({ addr: v6Compress(w), len: +len, tag: tag === 'anycast' ? 'ANY' : undefined });
    }
  }
  const enabled = global.length > 0 || i.ipv6Enable || i.ipv6Autoconfig || !!i.ipv6LinkLocal;
  return { ll: enabled ? (i.ipv6LinkLocal ?? linkLocalFor(mac)) : undefined, global };
}

const statusWord = (s: string) => (s === 'err-disabled' ? 'down' : s);

// ---------- the routing table ----------

const ROUTE_CODES = [
  'Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP',
  '       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area ',
  '       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2',
  '       E1 - OSPF external type 1, E2 - OSPF external type 2',
  '       i - IS-IS, su - IS-IS summary, L1 - IS-IS level-1, L2 - IS-IS level-2',
  '       ia - IS-IS inter area, * - candidate default, U - per-user static route',
  '       o - ODR, P - periodic downloaded static route, H - NHRP, l - LISP',
  '       + - replicated route, % - next hop override',
];

function routeLine(r: Route, indent: number, sameNetAsPrev = false, noLen = false): string {
  const isDefault = r.net === '0.0.0.0' && r.mask === '0.0.0.0';
  let code = r.type === 'OE2' ? 'O' : r.type;
  if (isDefault) code += '*';
  if (r.type === 'OE2') code += 'E2';
  const pfx = noLen ? r.net : `${r.net}/${maskBits(r.mask)}`;
  const lead = sameNetAsPrev ? ' '.repeat(indent) + ' '.repeat(pfx.length) : pad(code, indent) + pfx;
  if (r.type === 'C' || r.type === 'L') return `${lead} is directly connected, ${r.iface}`;
  if (r.type === 'S' && !r.via) return `${lead} is directly connected, ${r.iface}`;
  const metric = `[${r.ad}/${r.metric}]`;
  const age = r.type === 'O' || r.type === 'OE2' ? ', 00:01:12' : '';
  const ifPart = r.type === 'S' && r.iface && r.via ? (r.viaIfExplicit ? `, ${r.iface}` : '') : r.type === 'O' || r.type === 'OE2' ? `, ${r.iface}` : '';
  if (sameNetAsPrev) return `${lead} ${metric} via ${r.via}${age}${ifPart}`;
  return `${lead} ${metric} via ${r.via}${age}${ifPart}`;
}

function renderRoutes(routes: Route[]): string[] {
  const L: string[] = [];
  const sorted = [...routes].sort((a, b) => ipInt(a.net) - ipInt(b.net) || maskBits(a.mask) - maskBits(b.mask));
  // group under classful major networks, like IOS
  const groups = new Map<string, Route[]>();
  for (const r of sorted) {
    const isDefault = r.net === '0.0.0.0' && r.mask === '0.0.0.0';
    const cb = (() => {
      const o = +r.net.split('.')[0];
      return o < 128 ? 8 : o < 192 ? 16 : 24;
    })();
    const key = isDefault || maskBits(r.mask) < cb ? `super|${r.net}/${r.mask}` : `${netOf(r.net, bitsMask(cb))}/${cb}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const [key, rs] of groups) {
    if (key.startsWith('super|')) {
      rs.forEach((r, k) => L.push(routeLine(r, 6, k > 0)));
      continue;
    }
    const [net, cb] = key.split('/');
    const masks = new Set(rs.map((r) => r.mask));
    const subnets = new Set(rs.map((r) => `${r.net}/${r.mask}`)).size;
    const classfulOnly = subnets === 1 && maskBits(rs[0].mask) === +cb;
    if (classfulOnly) {
      rs.forEach((r, k) => L.push(routeLine(r, 6, k > 0)));
      continue;
    }
    if (masks.size === 1) L.push(`      ${net}/${maskBits(rs[0].mask)} is subnetted, ${subnets} subnets`);
    else L.push(`      ${net}/${cb} is variably subnetted, ${subnets} subnets, ${masks.size} masks`);
    let prev = '';
    for (const r of rs) {
      const k = `${r.net}/${r.mask}`;
      L.push(routeLine(r, 9, k === prev, masks.size === 1));
      prev = k;
    }
  }
  return L;
}

function showIpRoute(ctx: Ctx, filter?: (r: Route) => boolean): string[] {
  const d = ctx.dev;
  if (!isL3(d)) {
    return [
      `Default gateway is ${d.defaultGateway ?? 'not set'}`,
      '',
      'Host               Gateway           Last Use    Total Uses  Interface',
      'ICMP redirect cache is empty',
    ];
  }
  const all = routesFor(W(ctx), d).map((r) => ({ ...r, viaIfExplicit: !!d.staticRoutes.find((s) => s.net === r.net && s.mask === r.mask && s.iface) }));
  const def = all.find((r) => r.net === '0.0.0.0' && r.mask === '0.0.0.0');
  const L = [...ROUTE_CODES, ''];
  L.push(def ? `Gateway of last resort is ${def.via ?? '0.0.0.0'} to network 0.0.0.0` : 'Gateway of last resort is not set', '');
  L.push(...renderRoutes(filter ? all.filter(filter) : all));
  return L;
}


// ---------- show interfaces ----------

function hwLine(d: DeviceState, i: IfaceState): string {
  const mac = ifaceMac(d.id, i.name);
  if (i.name.startsWith('Loopback')) return '  Hardware is Loopback';
  if (i.name.startsWith('Tunnel')) return '  Hardware is Tunnel';
  if (i.name.startsWith('Vlan')) return `  Hardware is EtherSVI, address is ${mac} (bia ${mac})`;
  if (isPo(i.name)) return `  Hardware is EtherChannel, address is ${mac} (bia ${mac})`;
  const hw = i.name.startsWith('FastEthernet') ? 'Fast Ethernet' : d.kind === 'switch' ? 'Gigabit Ethernet' : 'CN Gigabit Ethernet';
  return `  Hardware is ${hw}, address is ${mac} (bia ${mac})`;
}

function showInterface(ctx: Ctx, i: IfaceState): string[] {
  const w = W(ctx);
  const d = ctx.dev;
  const st = ifStatus(w, d, i);
  const head =
    st.status === 'err-disabled'
      ? `${i.name} is down, line protocol is down (err-disabled)`
      : `${i.name} is ${st.status}, line protocol is ${st.proto}${isL2Port(d, i) && st.status === 'up' ? ' (connected)' : isL2Port(d, i) && isPhysical(i.name) && st.status === 'down' ? ' (notconnect)' : ''}`;
  const L = [head, hwLine(d, i)];
  if (i.description) L.push(`  Description: ${i.description}`);
  if (i.ip) L.push(`  Internet address is ${i.ip.addr}/${maskBits(i.ip.mask)}`);
  const bw = i.bandwidth ?? (i.name.startsWith('Loopback') ? 8000000 : i.name.startsWith('FastEthernet') ? 100000 : isPo(i.name) ? 2000000 : 1000000);
  L.push(`  MTU 1500 bytes, BW ${bw} Kbit/sec, DLY ${i.name.startsWith('FastEthernet') ? 100 : 10} usec, `, '     reliability 255/255, txload 1/255, rxload 1/255');
  if (i.encap) L.push(`  Encapsulation 802.1Q Virtual LAN, Vlan ID  ${i.encap.vlan}.`);
  else L.push('  Encapsulation ARPA, loopback not set');
  if (isPhysical(i.name)) {
    const lp = linkParams(w, d, i);
    const up = physUp(w, d, i);
    const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
    L.push('  Keepalive set (10 sec)');
    L.push(
      up
        ? `  ${cap(lp.duplex)}-duplex, ${lp.speed}Mb/s, media type is 10/100/1000BaseTX`
        : `  ${i.duplex ? cap(i.duplex) + '-duplex' : 'Auto-duplex'}, ${i.speed ? i.speed + 'Mb/s' : 'Auto-speed'}, media type is 10/100/1000BaseTX`,
    );
  }
  L.push('  ARP type: ARPA, ARP Timeout 04:00:00', '  Last input 00:00:01, output 00:00:00, output hang never', '  Last clearing of "show interface" counters never');
  L.push('  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0', '  Queueing strategy: fifo', '  Output queue: 0/40 (size/max)');
  // counters: a duplex mismatch shows its classic symptoms
  const mis = isPhysical(i.name) && duplexMismatch(w, d, i);
  const half = mis && linkParams(w, d, i).duplex === 'half';
  const traffic = st.proto === 'up' ? 1500 + (ctx.events.length * 37) : 0;
  L.push(
    '  5 minute input rate 0 bits/sec, 0 packets/sec',
    '  5 minute output rate 0 bits/sec, 0 packets/sec',
    `     ${traffic} packets input, ${traffic * 92} bytes, 0 no buffer`,
    `     Received ${Math.floor(traffic / 3)} broadcasts (0 IP multicasts)`,
    `     ${mis && !half ? 47 : 0} runts, 0 giants, 0 throttles `,
    `     ${mis && !half ? 112 : 0} input errors, ${mis && !half ? 65 : 0} CRC, 0 frame, 0 overrun, 0 ignored`,
    '     0 watchdog, 0 multicast, 0 pause input',
    `     ${traffic} packets output, ${traffic * 88} bytes, 0 underruns`,
    `     0 output errors, ${half ? 213 : 0} collisions, 1 interface resets`,
    '     0 unknown protocol drops',
    `     0 babbles, ${half ? 58 : 0} late collision, 0 deferred`,
    '     0 lost carrier, 0 no carrier, 0 pause output',
    '     0 output buffer failures, 0 output buffers swapped out',
  );
  return L;
}

// ---------- spanning tree ----------

function showStpVlan(ctx: Ctx, vlan: number): string[] {
  const w = W(ctx);
  const v = stpView(w, ctx.dev.id, vlan);
  if (!v) return [];
  const d = ctx.dev;
  const proto = d.stpMode === 'rapid-pvst' ? 'rstp' : d.stpMode === 'mst' ? 'mstp' : 'ieee';
  const timers = '             Hello Time   2 sec  Max Age 20 sec  Forward Delay 15 sec';
  const L = [`VLAN${String(vlan).padStart(4, '0')}`, `  Spanning tree enabled protocol ${proto}`];
  L.push(`  Root ID    Priority    ${bridgePriority(v.root, vlan)}`, `             Address     ${deviceMacStr(v.root.id)}`);
  if (v.isRoot) L.push('             This bridge is the root');
  else {
    L.push(`             Cost        ${v.rootCost}`);
    const rp = v.ports.find((p) => p.role === 'Root');
    if (rp) L.push(`             Port        ${rp.nbr} (${rp.name})`);
  }
  L.push(timers, '');
  const base = d.stpPri[vlan] ?? 32768;
  L.push(`  Bridge ID  Priority    ${base + vlan}  (priority ${base} sys-id-ext ${vlan})`, `             Address     ${deviceMacStr(d.id)}`, timers, '             Aging Time  300 sec', '');
  L.push('Interface           Role Sts Cost      Prio.Nbr Type', '------------------- ---- --- --------- -------- --------------------------------');
  for (const p of v.ports) {
    const type = `P2p${p.edge ? ' Edge' : ''}${p.note ? ` *${p.note}` : ''}`;
    L.push(pad(shortIf(p.name), 20) + pad(p.role, 5) + pad(p.state, 4) + pad(String(p.cost), 10) + pad(`${p.prio}.${p.nbr}`, 9) + type);
  }
  L.push('');
  return L;
}

function activeVlans(ctx: Ctx): number[] {
  const w = W(ctx);
  return Object.values(ctx.dev.vlans)
    .map((v) => v.id)
    .filter((id) => !(id >= 1002 && id <= 1005))
    .filter((id) => (stpView(w, ctx.dev.id, id)?.ports.length ?? 0) > 0)
    .sort((a, b) => a - b);
}

// ---------- access lists ----------

const PORT_NAME: Record<string, string> = { '80': 'www', '23': 'telnet', '21': 'ftp', '20': 'ftp-data', '53': 'domain', '25': 'smtp', '69': 'tftp', '110': 'pop3', '123': 'ntp', '161': 'snmp', '67': 'bootps', '68': 'bootpc' };

function aceDisplay(type: 'standard' | 'extended', raw: string): string {
  if (type === 'extended') return raw.replace(/ eq (\d+)$/, (_, n) => ` eq ${PORT_NAME[n] ?? n}`);
  const [action, ...rest] = raw.split(' ');
  let addr = rest.join(' ');
  if (rest[0] === 'host') addr = rest[1];
  else if (rest.length === 2) addr = `${rest[0]}, wildcard bits ${rest[1]}`;
  return `${pad(action, 6)} ${addr}`.replace(/^permit  /, 'permit ');
}

function showAcls(ctx: Ctx, only?: string): string[] {
  const L: string[] = [];
  for (const acl of Object.values(ctx.dev.acls)) {
    if (only && acl.id !== only) continue;
    L.push(`${acl.type === 'standard' ? 'Standard' : 'Extended'} IP access list ${acl.id}`);
    for (const e of acl.entries) {
      if (e.action === 'remark') continue;
      L.push(`    ${e.seq ?? ''} ${aceDisplay(acl.type, e.raw)}${e.hits ? ` (${e.hits} match${e.hits > 1 ? 'es' : ''})` : ''}`);
    }
  }
  return L;
}

// ---------- the specs ----------

export const SHOW_SPECS: Spec[] = [
  c(PRIV, 'show running-config', (ctx) => runningConfig(ctx.dev)),
  c(PRIV, 'show running-config interface <if...|IFACE|Interface>', (ctx, a) => {
    const i = findIf(ctx, a.if);
    return i ? runningConfigIface(ctx.dev, i.name) : NO_IF;
  }),
  c(PRIV, 'show startup-config', (ctx) => {
    if (!ctx.dev.startup) return ['startup-config is not present'];
    const snap: DeviceState = { ...ctx.dev, ...JSON.parse(ctx.dev.startup) };
    const body = configLines(snap);
    return ['Using ' + body.reduce((n, l) => n + l.length + 1, 0) + ' out of 262144 bytes', ...body];
  }),

  c(BOTH, 'show version', (ctx) => {
    const d = ctx.dev;
    const img = d.flash.running;
    const ver = img.match(/(\d)(\d)(\d)-(\d+)\.(\w+)/);
    const verStr = d.kind === 'switch' ? '15.0(2)SE4' : ver ? `${ver[1]}.${ver[2]}(${ver[4]})${ver[5]}` : '15.7(3)M';
    const phys = Object.keys(d.interfaces).filter(isPhysical);
    const fa = phys.filter((n) => n.startsWith('Fast')).length;
    const gi = phys.filter((n) => n.startsWith('Gigabit')).length;
    return [
      d.kind === 'switch'
        ? `Cisco IOS Software, C3560 Software (C3560-IPSERVICESK9-M), Version ${verStr}, RELEASE SOFTWARE (fc1)`
        : `Cisco IOS Software, C2900 Software (C2900-UNIVERSALK9-M), Version ${verStr}, RELEASE SOFTWARE (fc1)`,
      'Technical Support: http://www.cisco.com/techsupport',
      'Copyright (c) 1986-2026 by Cisco Systems, Inc.',
      '',
      'ROM: System Bootstrap, Version 15.0(1r)M15, RELEASE SOFTWARE (fc1)',
      '',
      `${d.name} uptime is 1 hour, 12 minutes`,
      'System returned to ROM by power-on',
      `System image file is "flash:${img}"`,
      '',
      d.kind === 'switch'
        ? 'cisco WS-C3560-24PS (PowerPC405) processor (revision P0) with 131072K bytes of memory.'
        : 'Cisco CISCO2911/K9 (revision 1.0) with 491520K/32768K bytes of memory.',
      ...(fa ? [`${fa} FastEthernet interfaces`] : []),
      ...(gi ? [`${gi} Gigabit Ethernet interfaces`] : []),
      '255K bytes of non-volatile configuration memory.',
      '',
      'Configuration register is 0x2102',
    ];
  }),

  c(BOTH, 'show ip interface brief', (ctx) => {
    const w = W(ctx);
    const L = ['Interface              IP-Address      OK? Method Status                Protocol'];
    for (const i of sortedIfs(ctx.dev)) {
      const st = ifStatus(w, ctx.dev, i);
      const ip = i.ip?.addr ?? 'unassigned';
      const method = i.dhcp ? 'DHCP' : i.ip ? 'manual' : 'unset';
      L.push(pad(i.name, 23) + pad(ip, 16) + 'YES ' + pad(method, 7) + pad(statusWord(st.status), 22) + st.proto);
    }
    return L;
  }),

  c(BOTH, 'show ip interface <if...|IFACE|Interface>', (ctx, a) => {
    const i = findIf(ctx, a.if);
    if (!i) return NO_IF;
    const st = ifStatus(W(ctx), ctx.dev, i);
    const L = [`${i.name} is ${statusWord(st.status)}, line protocol is ${st.proto}`];
    if (!i.ip) return [...L, '  Internet protocol processing disabled'];
    L.push(
      `  Internet address is ${i.ip.addr}/${maskBits(i.ip.mask)}`,
      '  Broadcast address is 255.255.255.255',
      `  Address determined by ${i.dhcp ? 'DHCP' : 'non-volatile memory'}`,
      '  MTU is 1500 bytes',
      i.helpers.length ? `  Helper address${i.helpers.length > 1 ? 'es are' : ' is'} ${i.helpers.join(', ')}` : '  Helper address is not set',
      '  Directed broadcast forwarding is disabled',
      `  Outgoing access list is ${i.aclOut ?? 'not set'}`,
      `  Inbound  access list is ${i.aclIn ?? 'not set'}`,
      '  Proxy ARP is enabled',
      '  Security level is default',
      '  Split horizon is enabled',
      '  ICMP redirects are always sent',
      '  ICMP unreachables are always sent',
      '  ICMP mask replies are never sent',
      '  IP fast switching is enabled',
      `  Network address translation is ${i.natInside ? 'enabled, interface in domain inside' : i.natOutside ? 'enabled, interface in domain outside' : 'disabled'}`,
    );
    return L;
  }),

  c(BOTH, 'show interfaces', (ctx) => sortedIfs(ctx.dev).flatMap((i) => showInterface(ctx, i))),
  c(BOTH, 'show interfaces <if...|IFACE|Interface>', (ctx, a) => {
    if (/^(status|trunk|description|switchport)$/i.test(a.if)) return ['% Incomplete command.', ''];
    const words = a.if.trim().split(/\s+/);
    if (words.length > 1 && /^sw/i.test(words[words.length - 1])) return NO_IF;
    const i = findIf(ctx, a.if);
    return i ? showInterface(ctx, i) : NO_IF;
  }),

  c(BOTH, 'show interfaces status', (ctx) => {
    const w = W(ctx);
    const d = ctx.dev;
    const L = ['Port      Name               Status       Vlan       Duplex  Speed Type'];
    for (const i of sortedIfs(d).filter((x) => isPhysical(x.name))) {
      const st = ifStatus(w, d, i);
      const status = i.shutdown ? 'disabled' : i.errdisabled ? 'err-disabled' : st.status === 'up' ? 'connected' : 'notconnect';
      const vlan = i.routed ? 'routed' : opTrunk(w, d, i) ? 'trunk' : String(i.accessVlan);
      const lp = linkParams(w, d, i);
      const up = st.status === 'up';
      const dup = i.duplex ?? (up ? `a-${lp.duplex}` : 'auto');
      const spd = i.speed ?? (up ? `a-${lp.speed}` : 'auto');
      const type = i.name.startsWith('Fast') ? '10/100BaseTX' : '10/100/1000BaseTX';
      L.push(pad(shortIf(i.name), 10) + pad((i.description ?? '').slice(0, 18), 19) + pad(status, 13) + pad(vlan, 11) + rpad(dup, 6) + rpad(spd, 7) + ' ' + type);
    }
    return L;
  }),

  c(BOTH, 'show interfaces description', (ctx) => {
    const w = W(ctx);
    const L = ['Interface                      Status         Protocol Description'];
    for (const i of sortedIfs(ctx.dev)) {
      const st = ifStatus(w, ctx.dev, i);
      L.push(pad(shortIf(i.name), 31) + pad(st.status === 'administratively down' ? 'admin down' : statusWord(st.status), 15) + pad(st.proto, 9) + (i.description ?? ''));
    }
    return L;
  }),

  c(BOTH, 'show interfaces trunk', (ctx) => {
    const w = W(ctx);
    const d = ctx.dev;
    const trunks = sortedIfs(d).filter((i) => isL2Port(d, i) && !(isPhysical(i.name) && i.channelGroup && channelBundled(w, d.id, i.channelGroup.id)) && ifStatus(w, d, i).proto === 'up' && opTrunk(w, d, i));
    if (!trunks.length) return [];
    const allowed = (i: IfaceState) => (i.trunkAllowed === undefined ? '1-4094' : i.trunkAllowed);
    const active = (i: IfaceState) => {
      const ids = Object.keys(d.vlans).map(Number).filter((v) => trunkAllows(i, v)).sort((a, b) => a - b);
      return ids.length ? ids.join(',') : 'none';
    };
    const L = ['', 'Port        Mode             Encapsulation  Status        Native vlan'];
    for (const t of trunks) {
      const mode = t.swMode === 'trunk' ? 'on' : t.swMode === 'dynamic desirable' ? 'desirable' : 'auto';
      L.push(pad(shortIf(t.name), 12) + pad(mode, 17) + pad(t.trunkEncap === 'isl' ? 'isl' : t.swMode === 'trunk' ? '802.1q' : 'n-802.1q', 15) + pad('trunking', 14) + t.trunkNative);
    }
    L.push('', 'Port        Vlans allowed on trunk');
    for (const t of trunks) L.push(pad(shortIf(t.name), 12) + allowed(t));
    L.push('', 'Port        Vlans allowed and active in management domain');
    for (const t of trunks) L.push(pad(shortIf(t.name), 12) + active(t));
    L.push('', 'Port        Vlans in spanning tree forwarding state and not pruned');
    for (const t of trunks) {
      const fwd = Object.keys(d.vlans)
        .map(Number)
        .filter((v) => trunkAllows(t, v) && stpView(w, d.id, v)?.ports.find((p) => p.name === t.name)?.state === 'FWD');
      L.push(pad(shortIf(t.name), 12) + (fwd.length ? fwd.sort((a, b) => a - b).join(',') : 'none'));
    }
    return L;
  }),

  c(BOTH, 'show interfaces <if|IFACE|Interface, e.g. f0/1|iface> switchport', (ctx, a) => {
    const i = findIf(ctx, a.if);
    if (!i || !isL2Port(ctx.dev, i)) return i ? [`Name: ${shortIf(i.name)}`, 'Switchport: Disabled'] : NO_IF;
    const w = W(ctx);
    const trunk = opTrunk(w, ctx.dev, i);
    return [
      `Name: ${shortIf(i.name)}`,
      'Switchport: Enabled',
      `Administrative Mode: ${i.swMode === 'access' ? 'static access' : i.swMode ?? 'dynamic auto'}`,
      `Operational Mode: ${ifStatus(w, ctx.dev, i).proto !== 'up' ? 'down' : trunk ? 'trunk' : 'static access'}`,
      `Administrative Trunking Encapsulation: ${i.trunkEncap ?? 'negotiate'}`,
      `Negotiation of Trunking: ${i.nonegotiate ? 'Off' : 'On'}`,
      `Access Mode VLAN: ${i.accessVlan} (${ctx.dev.vlans[i.accessVlan]?.name ?? 'Inactive'})`,
      `Trunking Native Mode VLAN: ${i.trunkNative} (${ctx.dev.vlans[i.trunkNative]?.name ?? 'Inactive'})`,
      `Voice VLAN: ${i.voiceVlan ?? 'none'}`,
      `Trunking VLANs Enabled: ${i.trunkAllowed === undefined ? 'ALL' : i.trunkAllowed.toUpperCase()}`,
    ];
  }),

  c(BOTH, 'show ipv6 interface brief', (ctx) => {
    const w = W(ctx);
    const L: string[] = [];
    for (const i of sortedIfs(ctx.dev)) {
      const st = ifStatus(w, ctx.dev, i);
      L.push(pad(i.name, 23) + `[${statusWord(st.status)}/${st.proto}]`);
      const v = v6Addrs(ctx.dev, i);
      if (!v.ll) L.push('    unassigned');
      else {
        L.push(`    ${v.ll}`);
        for (const g of v.global) L.push(`    ${g.addr}`);
      }
    }
    return L;
  }),

  c(BOTH, 'show ipv6 interface <if...|IFACE|Interface>', (ctx, a) => {
    const i = findIf(ctx, a.if);
    if (!i) return NO_IF;
    const st = ifStatus(W(ctx), ctx.dev, i);
    const v = v6Addrs(ctx.dev, i);
    const L = [`${i.name} is ${statusWord(st.status)}, line protocol is ${st.proto}`];
    if (!v.ll) return [...L, '  IPv6 is disabled'];
    L.push('  IPv6 is enabled, link-local address is ' + v.ll, '  No Virtual link-local address(es):');
    L.push(v.global.length ? '  Global unicast address(es):' : '  No global unicast address is configured');
    for (const g of v.global) {
      const net = v6Compress(v6Net(g.addr, g.len)!);
      L.push(`    ${g.addr}, subnet is ${net}/${g.len}${g.tag ? ` [${g.tag}]` : ''}`);
    }
    L.push('  Joined group address(es):', '    FF02::1', ...(ctx.dev.ipv6UnicastRouting ? ['    FF02::2'] : []), `    FF02::1:FF${(v.ll ?? '').slice(-7).replace(':', '').padStart(6, '0').slice(-6).replace(/(..)(....)/, '$1:$2')}`);
    return L;
  }),

  c(BOTH, 'show ip route', (ctx) => showIpRoute(ctx)),
  c(BOTH, 'show ip route static', (ctx) => showIpRoute(ctx, (r) => r.type === 'S')),
  c(BOTH, 'show ip route connected', (ctx) => showIpRoute(ctx, (r) => r.type === 'C' || r.type === 'L')),
  c(BOTH, 'show ip route ospf', (ctx) => showIpRoute(ctx, (r) => r.type === 'O' || r.type === 'OE2')),
  c(BOTH, 'show ip route <ip|A.B.C.D|Address to look up (longest match)|ip>', (ctx, a) => {
    const r = lookupRoute(W(ctx), ctx.dev, a.ip);
    if (!r) return ['% Network not in table'];
    const pfx = `${r.net}/${maskBits(r.mask)}`;
    const how = r.type === 'C' ? '"connected"' : r.type === 'L' ? '"connected"' : r.type === 'S' ? '"static"' : `"ospf ${ctx.dev.ospf?.pid ?? 1}"`;
    return [
      `Routing entry for ${pfx}`,
      `  Known via ${how}, distance ${r.ad}, metric ${r.metric}${r.type === 'C' || r.type === 'L' ? ' (connected, via interface)' : ''}`,
      `  Routing Descriptor Blocks:`,
      `  * ${r.via ?? 'directly connected'}${r.via ? `, via ${r.iface}` : `, via ${r.iface}`}`,
      `      Route metric is ${r.metric}, traffic share count is 1`,
    ];
  }),

  c(BOTH, 'show ipv6 route', (ctx) => {
    const d = ctx.dev;
    const w = W(ctx);
    const entries: string[] = [];
    let n = 0;
    for (const i of sortedIfs(d)) {
      if (ifStatus(w, d, i).proto !== 'up') continue;
      for (const g of v6Addrs(d, i).global) {
        if (g.tag === 'ANY') continue;
        entries.push(`C   ${v6Compress(v6Net(g.addr, g.len)!)}/${g.len} [0/0]`, `     via ${i.name}, directly connected`);
        entries.push(`L   ${g.addr}/128 [0/0]`, `     via ${i.name}, receive`);
        n += 2;
      }
    }
    for (const r of d.ipv6Routes) {
      const via = r.iface ? `${r.via.toUpperCase()}, ${r.iface}` : /:/.test(r.via) ? r.via.toUpperCase() : `${r.via}, directly connected`;
      const [pa, pl] = r.prefix.split('/');
      const pfx = `${v6Compress(v6Expand(pa) ?? [0, 0, 0, 0, 0, 0, 0, 0])}/${pl}`;
      entries.push(`S   ${pfx} [${r.ad ?? 1}/0]`, `     via ${via}`);
      n++;
    }
    entries.push('L   FF00::/8 [0/0]', '     via Null0, receive');
    n++;
    return [
      `IPv6 Routing Table - default - ${n} entries`,
      'Codes: C - Connected, L - Local, S - Static, U - Per-user Static route',
      '       B - BGP, R - RIP, H - NHRP, I1 - ISIS L1',
      '       I2 - ISIS L2, IA - ISIS interarea, IS - ISIS summary, D - EIGRP',
      '       EX - EIGRP external, ND - ND Default, NDp - ND Prefix, DCE - Destination',
      '       NDr - Redirect, O - OSPF Intra, OI - OSPF Inter, OE1 - OSPF ext 1',
      '       OE2 - OSPF ext 2, ON1 - OSPF NSSA ext 1, ON2 - OSPF NSSA ext 2',
      ...entries,
    ];
  }),

  c(BOTH, 'show arp', (ctx) => showArp(ctx)),
  c(BOTH, 'show ip arp', (ctx) => showArp(ctx)),

  c(BOTH, 'show mac address-table', (ctx) => {
    const L = ['          Mac Address Table', '-------------------------------------------', '', 'Vlan    Mac Address       Type        Ports', '----    -----------       --------    -----'];
    const rows = macTable(W(ctx), ctx.dev);
    for (const r of rows) L.push(`${rpad(String(r.vlan), 4)}    ${r.mac}    DYNAMIC     ${shortIf(r.port)}`);
    L.push(`Total Mac Addresses for this criterion: ${rows.length}`);
    return L;
  }),

  c(BOTH, 'show vlan [brief]', (ctx) => {
    const w = W(ctx);
    const d = ctx.dev;
    const L = [
      '',
      'VLAN Name                             Status    Ports',
      '---- -------------------------------- --------- -------------------------------',
    ];
    for (const v of Object.values(d.vlans).sort((a, b) => a.id - b.id)) {
      const ports = sortedIfs(d)
        .filter((i) => isPhysical(i.name) && isL2Port(d, i) && !i.channelGroup && !opTrunk(w, d, i) && i.accessVlan === v.id)
        .map((i) => shortIf(i.name));
      const pos = sortedIfs(d)
        .filter((i) => isPo(i.name) && isL2Port(d, i) && !opTrunk(w, d, i) && i.accessVlan === v.id)
        .map((i) => shortIf(i.name));
      const lines = vlanPortList([...ports, ...pos]);
      L.push(pad(String(v.id), 5) + pad(v.name, 33) + pad('active', 10) + (lines[0] ?? ''));
      for (const more of lines.slice(1)) L.push(' '.repeat(48) + more);
    }
    for (const [id, name] of [
      [1002, 'fddi-default'],
      [1003, 'token-ring-default'],
      [1004, 'fddinet-default'],
      [1005, 'trnet-default'],
    ] as const) {
      L.push(pad(String(id), 5) + pad(name, 33) + 'act/unsup ');
    }
    return L;
  }),

  c(BOTH, 'show vtp status', (ctx) => [
    'VTP Version capable             : 1 to 3',
    `VTP version running             : ${ctx.dev.vtp.version ?? 1}`,
    `VTP Domain Name                 : ${ctx.dev.vtp.domain ?? ''}`,
    'VTP Pruning Mode                : Disabled',
    'VTP Traps Generation            : Disabled',
    `Device ID                       : ${deviceMacStr(ctx.dev.id)}`,
    '',
    'Feature VLAN:',
    '--------------',
    `VTP Operating Mode                : ${ctx.dev.vtp.mode.charAt(0).toUpperCase() + ctx.dev.vtp.mode.slice(1)}`,
    'Maximum VLANs supported locally   : 1005',
    `Number of existing VLANs          : ${Object.keys(ctx.dev.vlans).length + 4}`,
    'Configuration Revision            : 0',
  ]),

  c(BOTH, 'show spanning-tree', (ctx) => {
    const vs = activeVlans(ctx);
    if (!vs.length) return ['No spanning tree instance exists.'];
    return vs.flatMap((v) => showStpVlan(ctx, v));
  }),
  c(BOTH, 'show spanning-tree vlan <id|1-4094|VLAN|num>', (ctx, a) => {
    const out = ctx.dev.vlans[+a.id] ? showStpVlan(ctx, +a.id) : [];
    return out.length ? out : [`Spanning tree instance(s) for vlan ${a.id} does not exist.`];
  }),
  c(BOTH, 'show spanning-tree summary', (ctx) => {
    const d = ctx.dev;
    const w = W(ctx);
    const vs = activeVlans(ctx);
    const rootOf = vs.filter((v) => stpView(w, d.id, v)?.isRoot);
    const L = [
      `Switch is in ${d.stpMode ?? 'pvst'} mode`,
      `Root bridge for: ${rootOf.length ? rootOf.map((v) => `VLAN${String(v).padStart(4, '0')}`).join(', ') : 'none'}`,
      'Extended system ID           is enabled',
      `Portfast Default             is ${d.portfastDefault ? 'enabled' : 'disabled'}`,
      `PortFast BPDU Guard Default  is ${d.bpduguardDefault ? 'enabled' : 'disabled'}`,
      `Portfast BPDU Filter Default is ${d.bpdufilterDefault ? 'enabled' : 'disabled'}`,
      `Loopguard Default            is ${d.loopguardDefault ? 'enabled' : 'disabled'}`,
      'EtherChannel misconfig guard is enabled',
      '',
      'Name                   Blocking Listening Learning Forwarding STP Active',
      '---------------------- -------- --------- -------- ---------- ----------',
    ];
    for (const v of vs) {
      const ports = stpView(w, d.id, v)!.ports;
      const blk = ports.filter((p) => p.state !== 'FWD').length;
      const fwd = ports.length - blk;
      L.push(pad(`VLAN${String(v).padStart(4, '0')}`, 23) + rpad(String(blk), 8) + rpad('0', 10) + rpad('0', 9) + rpad(String(fwd), 11) + rpad(String(ports.length), 11));
    }
    return L;
  }),

  c(BOTH, 'show etherchannel summary', (ctx) => {
    const w = W(ctx);
    const d = ctx.dev;
    const groups = new Map<number, IfaceState[]>();
    for (const i of sortedIfs(d)) {
      if (i.channelGroup && isPhysical(i.name)) groups.set(i.channelGroup.id, [...(groups.get(i.channelGroup.id) ?? []), i]);
    }
    const L = [
      'Flags:  D - down        P - bundled in port-channel',
      '        I - stand-alone s - suspended',
      '        H - Hot-standby (LACP only)',
      '        R - Layer3      S - Layer2',
      '        U - in use      f - failed to allocate aggregator',
      '',
      '        M - not in use, minimum links not met',
      '        u - unsuitable for bundling',
      '        w - waiting to be aggregated',
      '        d - default port',
      '',
      '',
      `Number of channel-groups in use: ${groups.size}`,
      `Number of aggregators:           ${groups.size}`,
      '',
      'Group  Port-channel  Protocol    Ports',
      '------+-------------+-----------+-----------------------------------------------',
    ];
    for (const [id, members] of [...groups].sort((a, b) => a[0] - b[0])) {
      const po = d.interfaces[`Port-channel${id}`];
      const bundled = channelBundled(w, d.id, id);
      const layer = po?.routed || d.kind === 'router' ? 'R' : 'S';
      const mode = members[0].channelGroup!.cgMode;
      const proto = mode === 'active' || mode === 'passive' ? 'LACP' : mode === 'on' ? '-' : 'PAgP';
      const flags = members.map((m) => {
        const f = !physUp(w, d, m) ? 'D' : bundled ? 'P' : mode === 'on' ? 's' : 'I';
        return pad(`${shortIf(m.name)}(${f})`, 12);
      });
      L.push(pad(String(id), 7) + pad(`Po${id}(${layer}${bundled ? 'U' : 'D'})`, 14) + pad(rpad(proto, 6), 12) + flags.join(''));
    }
    return L;
  }),
  c(BOTH, 'show etherchannel load-balance', (ctx) => {
    const lb = ctx.dev.extra.find((x) => x.startsWith('port-channel load-balance'))?.split(' ')[2] ?? 'src-mac';
    return ['EtherChannel Load-Balancing Configuration:', `        ${lb}`];
  }),

  c(BOTH, 'show cdp', (ctx) =>
    ctx.dev.cdpRun
      ? ['Global CDP information:', '        Sending CDP packets every 60 seconds', '        Sending a holdtime value of 180 seconds', '        Sending CDPv2 advertisements is  enabled']
      : ['% CDP is not enabled'],
  ),
  c(BOTH, 'show cdp neighbors', (ctx) => {
    if (!ctx.dev.cdpRun) return ['% CDP is not enabled'];
    const nbrs = discoveryNeighbors(W(ctx), ctx.dev.id, 'cdp');
    const cdpIf = (n: string) => n.replace('GigabitEthernet', 'Gig ').replace('FastEthernet', 'Fas ');
    const L = [
      'Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge',
      '                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone, ',
      '                  D - Remote, C - CVTA, M - Two-port Mac Relay ',
      '',
      'Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID',
    ];
    for (const n of nbrs) {
      const cap = n.peerDev.kind === 'router' ? 'R B S I' : n.peerDev.ipRouting ? 'R S I' : 'S I';
      const plat = n.peerDev.kind === 'router' ? 'C2911' : 'WS-C3560-';
      L.push(pad(n.peerDev.name, 17) + pad(cdpIf(n.localIf), 18) + pad('163', 11) + pad(rpad(cap, 10), 12) + pad(plat, 10) + cdpIf(n.peerIf));
    }
    L.push('', `Total cdp entries displayed : ${nbrs.length}`);
    return L;
  }),
  c(BOTH, 'show cdp neighbors detail', (ctx) => {
    if (!ctx.dev.cdpRun) return ['% CDP is not enabled'];
    const w = W(ctx);
    const L: string[] = [];
    for (const n of discoveryNeighbors(w, ctx.dev.id, 'cdp')) {
      const pi = n.peerDev.interfaces[n.peerIf];
      const mgmt = pi?.ip?.addr ?? Object.values(n.peerDev.interfaces).find((i) => i.ip)?.ip?.addr;
      const sw = n.peerDev.kind === 'switch';
      L.push(
        '-------------------------',
        `Device ID: ${n.peerDev.name}`,
        'Entry address(es): ',
        ...(mgmt ? [`  IP address: ${mgmt}`] : []),
        `Platform: cisco ${sw ? 'WS-C3560-24PS' : 'CISCO2911/K9'},  Capabilities: ${sw ? 'Switch IGMP ' : 'Router Source-Route-Bridge Switch IGMP '}`,
        `Interface: ${n.localIf},  Port ID (outgoing port): ${n.peerIf}`,
        'Holdtime : 163 sec',
        '',
        'Version :',
        sw
          ? 'Cisco IOS Software, C3560 Software (C3560-IPSERVICESK9-M), Version 15.0(2)SE4, RELEASE SOFTWARE (fc1)'
          : 'Cisco IOS Software, C2900 Software (C2900-UNIVERSALK9-M), Version 15.7(3)M, RELEASE SOFTWARE (fc1)',
        '',
        'advertisement version: 2',
        ...(sw && pi && isL2Port(n.peerDev, pi) ? [`Native VLAN: ${pi.trunkNative}`] : []),
        `Duplex: ${pi ? linkParams(w, n.peerDev, pi).duplex : 'full'}`,
        '',
      );
    }
    L.push(`Total cdp entries displayed : ${discoveryNeighbors(w, ctx.dev.id, 'cdp').length}`);
    return L;
  }),
  c(BOTH, 'show lldp', (ctx) =>
    ctx.dev.lldpRun
      ? ['Global LLDP Information:', '    Status: ACTIVE', '    LLDP advertisements are sent every 30 seconds', '    LLDP hold time advertised is 120 seconds', '    LLDP interface reinitialisation delay is 2 seconds']
      : ['% LLDP is not enabled'],
  ),
  c(BOTH, 'show lldp neighbors [detail]', (ctx, a) => {
    if (!ctx.dev.lldpRun) return ['% LLDP is not enabled'];
    const nbrs = discoveryNeighbors(W(ctx), ctx.dev.id, 'lldp');
    if ('_kwdetail' in a) {
      return nbrs.flatMap((n) => [
        '------------------------------------------------',
        `Local Intf: ${shortIf(n.localIf)}`,
        `Chassis id: ${deviceMacStr(n.peerDev.id)}`,
        `Port id: ${shortIf(n.peerIf)}`,
        `Port Description: ${n.peerIf}`,
        `System Name: ${n.peerDev.name}`,
        '',
        `System Capabilities: ${n.peerDev.kind === 'router' ? 'B,R' : 'B'}`,
        `Enabled Capabilities: ${n.peerDev.kind === 'router' ? 'R' : 'B'}`,
        'Management Addresses - not advertised',
        '',
      ]).concat([`Total entries displayed: ${nbrs.length}`]);
    }
    const L = [
      'Capability codes:',
      '    (R) Router, (B) Bridge, (T) Telephone, (C) DOCSIS Cable Device',
      '    (W) WLAN Access Point, (P) Repeater, (S) Station, (O) Other',
      '',
      'Device ID           Local Intf     Hold-time  Capability      Port ID',
    ];
    for (const n of nbrs) {
      L.push(pad(n.peerDev.name, 20) + pad(shortIf(n.localIf), 15) + pad('120', 11) + pad(n.peerDev.kind === 'router' ? 'R' : 'B', 16) + shortIf(n.peerIf));
    }
    L.push('', `Total entries displayed: ${nbrs.length}`);
    return L;
  }),

  c(BOTH, 'show ip ospf neighbor', (ctx) => {
    const nbrs = ospfNeighbors(W(ctx), ctx.dev.id);
    const L = ['', 'Neighbor ID     Pri   State           Dead Time   Address         Interface'];
    for (const n of nbrs) {
      L.push(pad(n.peerRid, 16) + pad(rpad(String(n.pri), 3), 6) + pad(n.state, 16) + pad('00:00:3' + (n.pri % 10), 12) + pad(n.peerIp, 16) + n.localIf);
    }
    return L;
  }),
  c(BOTH, 'show ip ospf', (ctx) => {
    const d = ctx.dev;
    if (!d.ospf) return ['%OSPF: No router process is configured'];
    const w = W(ctx);
    const ifs = Object.values(d.interfaces).filter((i) => ospfIfaceArea(w, d, i) !== null);
    const areas = [...new Set(ifs.map((i) => ospfIfaceArea(w, d, i)!))];
    return [
      ` Routing Process "ospf ${d.ospf.pid}" with ID ${ospfRid(w, d) ?? '0.0.0.0'}`,
      ' Start time: 00:00:12.468, Time elapsed: 01:12:31.344',
      ' Supports only single TOS(TOS0) routes',
      ' Supports opaque LSA',
      ' Router is not originating router-LSAs with maximum metric',
      ' Initial SPF schedule delay 5000 msecs',
      ` Number of areas in this router is ${areas.length}. ${areas.length} normal 0 stub 0 nssa`,
      ` Reference bandwidth unit is ${d.ospfRefBw ?? 100} mbps`,
      ...areas.flatMap((a) => [
        `    Area ${a === '0' ? 'BACKBONE(0)' : a}`,
        `        Number of interfaces in this area is ${ifs.filter((i) => ospfIfaceArea(w, d, i) === a).length}`,
        '        Area has no authentication',
      ]),
    ];
  }),
  c(BOTH, 'show ip ospf interface [brief]', (ctx, a) => {
    const d = ctx.dev;
    if (!d.ospf) return ['%OSPF: No router process is configured'];
    const w = W(ctx);
    const ifs = sortedIfs(d).filter((i) => ospfIfaceArea(w, d, i) !== null);
    if ('_kwbrief' in a) {
      const L = ['Interface    PID   Area            IP Address/Mask    Cost  State Nbrs F/C'];
      for (const i of ifs) {
        const nb = ospfNeighbors(w, d.id).filter((n) => n.localIf === i.name);
        const role = ospfPassive(d, i.name) ? (i.ospfNetType === 'point-to-point' ? 'P2P' : 'DR') : ospfSegmentRoles(w, d, i).state;
        const full = nb.filter((n) => n.state.startsWith('FULL')).length;
        L.push(pad(shortIf(i.name), 13) + pad(String(d.ospf.pid), 6) + pad(ospfIfaceArea(w, d, i)!, 16) + pad(`${i.ip!.addr}/${maskBits(i.ip!.mask)}`, 19) + pad(String(ospfIfCost(d, i)), 6) + pad(role, 6) + `${full}/${nb.length}`);
      }
      return L;
    }
    return ifs.flatMap((i) => ospfIfDetail(ctx, i));
  }),
  c(BOTH, 'show ip ospf interface <if...|IFACE|Interface>', (ctx, a) => {
    const i = findIf(ctx, a.if);
    if (!i) return NO_IF;
    if (!ctx.dev.ospf || ospfIfaceArea(W(ctx), ctx.dev, i) === null) return [`${i.name} is ${statusWord(ifStatus(W(ctx), ctx.dev, i).status)}, line protocol is ${ifStatus(W(ctx), ctx.dev, i).proto}`, '  OSPF not enabled on this interface'];
    return ospfIfDetail(ctx, i);
  }),
  c(BOTH, 'show ip ospf database', (ctx) => {
    const d = ctx.dev;
    if (!d.ospf) return ['%OSPF: No router process is configured'];
    const w = W(ctx);
    const rids = new Set<string>([ospfRid(w, d) ?? '0.0.0.0']);
    const queue = [d];
    const seen = new Set([d.id]);
    while (queue.length) {
      const cur = queue.shift()!;
      for (const n of ospfNeighbors(w, cur.id)) {
        rids.add(n.peerRid);
        if (!seen.has(n.peer.id)) {
          seen.add(n.peer.id);
          queue.push(n.peer);
        }
      }
    }
    const L = ['', `            OSPF Router with ID (${ospfRid(w, d)}) (Process ID ${d.ospf.pid})`, '', '                Router Link States (Area 0)', '', 'Link ID         ADV Router      Age         Seq#       Checksum Link count'];
    for (const r of [...rids].sort((x, y) => ipInt(x) - ipInt(y))) L.push(pad(r, 16) + pad(r, 16) + pad('312', 12) + pad('0x80000004', 11) + pad('0x00A1B2', 9) + '2');
    return L;
  }),
  c(BOTH, 'show ip protocols', (ctx) => {
    const d = ctx.dev;
    const w = W(ctx);
    if (!d.ospf && !d.rip && !d.eigrp) return [];
    const L = ['*** IP Routing is NSF aware ***', ''];
    if (d.ospf) {
      const o = d.ospf;
      L.push(
        `Routing Protocol is "ospf ${o.pid}"`,
        '  Outgoing update filter list for all interfaces is not set',
        '  Incoming update filter list for all interfaces is not set',
        `  Router ID ${ospfRid(w, d) ?? '0.0.0.0'}`,
        '  Number of areas in this router is 1. 1 normal 0 stub 0 nssa',
        '  Maximum path: 4',
        '  Routing for Networks:',
        ...o.networks.map((n) => `    ${n.ip} ${n.wc} area ${n.area}`),
      );
      const ifArea = Object.values(d.interfaces).filter((i) => i.ospf);
      if (ifArea.length) L.push('  Routing on Interfaces Configured Explicitly (Area 0):', ...ifArea.map((i) => `    ${i.name}`));
      const passive = Object.keys(d.interfaces).filter((n) => ospfPassive(d, n) && ospfIfaceArea(w, d, d.interfaces[n]) !== null);
      if (passive.length) L.push('  Passive Interface(s):', ...passive.map((p) => `    ${p}`));
      L.push('  Routing Information Sources:', '    Gateway         Distance      Last Update');
      for (const n of ospfNeighbors(w, d.id)) L.push(`    ${pad(n.peerRid, 16)}${rpad('110', 8)}      00:01:12`);
      L.push('  Distance: (default is 110)', '');
    }
    if (d.rip) {
      L.push('Routing Protocol is "rip"', `  Default version control: send version ${d.rip.version ?? 1}, receive ${d.rip.version === 2 ? '2' : 'any version'}`, `  Automatic network summarization is ${d.rip.autoSummary ? 'in effect' : 'not in effect'}`, '  Routing for Networks:', ...d.rip.networks.map((n) => `    ${n}`), `  Distance: (default is ${d.rip.distance ?? 120})`, '');
    }
    if (d.eigrp) {
      L.push(`Routing Protocol is "eigrp ${d.eigrp.asn}"`, `  EIGRP-IPv4 Protocol for AS(${d.eigrp.asn})`, `    Router-ID: ${d.eigrp.routerId ?? ospfRid(w, d) ?? '0.0.0.0'}`, `  Automatic Summarization: ${d.eigrp.autoSummary ? 'enabled' : 'disabled'}`, '  Routing for Networks:', ...d.eigrp.networks.map((n) => `    ${n.net}${n.wc ? ' ' + n.wc : ''}`), '  Distance: internal 90 external 170', '');
    }
    return L;
  }),

  c(BOTH, 'show access-lists [name|WORD or number|ACL to show]', (ctx, a) => showAcls(ctx, a.name)),
  c(BOTH, 'show ip access-lists [name|WORD or number|ACL to show]', (ctx, a) => showAcls(ctx, a.name)),

  c(PRIV, 'show ip nat translations', (ctx) => {
    const L = ['Pro  Inside global         Inside local          Outside local         Outside global'];
    for (const x of ctx.dev.natXlate ?? []) L.push(pad(x.proto, 5) + pad(x.ig, 22) + pad(x.il, 22) + pad(x.ol, 22) + x.og);
    for (const s of ctx.dev.nat.statics) L.push(pad('---', 5) + pad(s.global, 22) + pad(s.local, 22) + pad('---', 22) + '---');
    return L;
  }),
  c(PRIV, 'show ip nat statistics', (ctx) => {
    const inside = Object.values(ctx.dev.interfaces).filter((i) => i.natInside).map((i) => i.name);
    const outside = Object.values(ctx.dev.interfaces).filter((i) => i.natOutside).map((i) => i.name);
    const dyn = (ctx.dev.natXlate ?? []).length;
    const ext = (ctx.dev.natXlate ?? []).filter((x) => x.ig.includes(':')).length;
    return [
      `Total active translations: ${ctx.dev.nat.statics.length + dyn} (${ctx.dev.nat.statics.length} static, ${dyn} dynamic; ${ext} extended)`,
      `Outside interfaces:`,
      `  ${outside.join(', ') || ''}`,
      `Inside interfaces: `,
      `  ${inside.join(', ') || ''}`,
      `Hits: ${dyn * 5}  Misses: 0`,
      'Dynamic mappings:',
      '-- Inside Source',
      ...ctx.dev.nat.dynamic.map(
        (d) => `[Id: 1] access-list ${d.acl} ${d.pool ? `pool ${d.pool}` : `interface ${d.iface}`}${d.overload ? ' overload' : ''} refcount ${dyn}`,
      ),
      ...Object.entries(ctx.dev.nat.pools).map(([n, p]) => ` pool ${n}: netmask ${p.mask}\n\tstart ${p.start} end ${p.end}`),
    ];
  }),

  c(BOTH, 'show ntp status', (ctx) => {
    const n = ctx.dev.ntp;
    if (n.master) return [`Clock is synchronized, stratum ${n.master}, reference is 127.127.1.1`, 'nominal freq is 250.0000 Hz, actual freq is 250.0000 Hz, precision is 2**24'];
    if (n.servers.length) {
      const pref = n.servers.find((s) => s.prefer) ?? n.servers[0];
      return [`Clock is synchronized, stratum 3, reference is ${pref.ip}`, 'nominal freq is 250.0000 Hz, actual freq is 250.0000 Hz, precision is 2**24'];
    }
    return ['%NTP is not enabled.'];
  }),
  c(BOTH, 'show ntp associations', (ctx) => {
    const n = ctx.dev.ntp;
    const L = ['', '  address         ref clock       st   when   poll reach  delay  offset   disp'];
    if (n.master) L.push(` ~127.127.1.1     .LOCL.          ${rpad(String(n.master - 1), 2)}     14     16   377  0.000   0.000  0.240`);
    const pref = n.servers.find((s) => s.prefer) ?? n.servers[0];
    for (const s of n.servers) L.push(`${s === pref ? '*' : '+'}~${pad(s.ip, 16)}.GPS.            1     32     64   377  1.02   0.50    1.20`);
    L.push(' * sys.peer, # selected, + candidate, - outlyer, x falseticker, ~ configured');
    return L;
  }),
  c(BOTH, 'show clock [detail]', (ctx, a) => {
    const now = new Date();
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const tz = ctx.dev.clockTimezone?.split(' ')[0] ?? 'UTC';
    const synced = !!(ctx.dev.ntp.master || ctx.dev.ntp.servers.length);
    const t = `${synced ? '' : '*'}${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, '0')} ${tz} ${days[now.getDay()]} ${mon[now.getMonth()]} ${now.getDate()} ${now.getFullYear()}`;
    return '_kwdetail' in a ? [t, `Time source is ${synced ? 'NTP' : 'hardware calendar'}`] : [t];
  }),
  c(BOTH, 'show history', (ctx) => ctx.ses.history.slice(-10).map((h) => `  ${h}`)),
  c(BOTH, 'show users', () => ['    Line       User       Host(s)              Idle       Location', '*  0 con 0                idle                 00:00:00   ']),

  c(BOTH, 'show port-security', (ctx) => {
    const L = ['Secure Port  MaxSecureAddr  CurrentAddr  SecurityViolation  Security Action', '                (Count)       (Count)          (Count)', '---------------------------------------------------------------------------'];
    for (const i of sortedIfs(ctx.dev)) {
      if (!i.portSec?.enabled) continue;
      const cur = (i.portSec.staticMacs ?? []).length;
      const v = i.portSec.violation ?? 'shutdown';
      L.push(rpad(shortIf(i.name), 11) + rpad(String(i.portSec.maximum ?? 1), 15) + rpad(String(cur), 13) + rpad('0', 19) + rpad(v.charAt(0).toUpperCase() + v.slice(1), 18));
    }
    L.push('---------------------------------------------------------------------------', 'Total Addresses in System (excluding one mac per port)     : 0', 'Max Addresses limit in System (excluding one mac per port) : 4096');
    return L;
  }),
  c(BOTH, 'show port-security interface <if...|IFACE|Interface>', (ctx, a) => {
    const i = findIf(ctx, a.if);
    if (!i) return NO_IF;
    const s = i.portSec;
    const st = ifStatus(W(ctx), ctx.dev, i);
    const v = s?.violation ?? 'shutdown';
    return [
      `Port Security              : ${s?.enabled ? 'Enabled' : 'Disabled'}`,
      `Port Status                : ${!s?.enabled ? 'Secure-down' : i.errdisabled ? 'Secure-shutdown' : st.proto === 'up' ? 'Secure-up' : 'Secure-down'}`,
      `Violation Mode             : ${v.charAt(0).toUpperCase() + v.slice(1)}`,
      `Aging Time                 : ${i.portSecAging?.time ?? 0} mins`,
      `Aging Type                 : ${i.portSecAging?.type === 'inactivity' ? 'Inactivity' : 'Absolute'}`,
      `SecureStatic Address Aging : ${i.portSecAging?.static ? 'Enabled' : 'Disabled'}`,
      `Maximum MAC Addresses      : ${s?.maximum ?? 1}`,
      `Total MAC Addresses        : ${(s?.staticMacs ?? []).length}`,
      `Configured MAC Addresses   : ${(s?.staticMacs ?? []).length}`,
      `Sticky MAC Addresses       : 0`,
      'Last Source Address:Vlan   : 0000.0000.0000:0',
      'Security Violation Count   : 0',
    ];
  }),

  c(BOTH, 'show ip dhcp snooping', (ctx) => {
    const d = ctx.dev;
    const L = [`Switch DHCP snooping is ${d.snooping.enabled ? 'enabled' : 'disabled'}`, 'DHCP snooping is configured on following VLANs:', d.snooping.vlans.length ? d.snooping.vlans.join(',') : 'none'];
    L.push('DHCP snooping is operational on following VLANs:', d.snooping.enabled && d.snooping.vlans.length ? d.snooping.vlans.join(',') : 'none');
    L.push(`Insertion of option 82 is ${d.snooping.option82 ? 'enabled' : 'disabled'}`, '', 'Interface                  Trusted    Allow option    Rate limit (pps)', '-----------------------    -------    ------------    ----------------');
    for (const i of sortedIfs(d)) {
      if (!i.snoopTrust && !i.snoopRate) continue;
      L.push(pad(i.name, 27) + pad(i.snoopTrust ? 'yes' : 'no', 11) + pad(i.snoopTrust ? 'yes' : 'no', 16) + (i.snoopRate ? String(i.snoopRate) : 'unlimited'));
    }
    return L;
  }),
  c(BOTH, 'show ip dhcp snooping binding', (ctx) => [
    'MacAddress          IpAddress        Lease(sec)  Type           VLAN  Interface',
    '------------------  ---------------  ----------  -------------  ----  --------------------',
    'Total number of bindings: 0',
  ]),
  c(BOTH, 'show ip arp inspection', (ctx) => {
    const d = ctx.dev;
    const L = [
      '',
      `Source Mac Validation      : ${d.dai.validate.includes('src-mac') ? 'Enabled' : 'Disabled'}`,
      `Destination Mac Validation : ${d.dai.validate.includes('dst-mac') ? 'Enabled' : 'Disabled'}`,
      `IP Address Validation      : ${d.dai.validate.includes('ip') ? 'Enabled' : 'Disabled'}`,
      '',
      ' Vlan     Configuration    Operation   ACL Match          Static ACL',
      ' ----     -------------    ---------   ---------          ----------',
    ];
    for (const v of d.dai.vlans) {
      const f = d.dai.filters.find((x) => x.vlan === v);
      L.push(` ${pad(String(v), 8)} ${pad('Enabled', 16)} ${pad(d.vlans[v] ? 'Active' : 'Inactive', 11)} ${f?.acl ?? ''}`);
    }
    return L;
  }),
  c(BOTH, 'show errdisable recovery', (ctx) => {
    const L = ['ErrDisable Reason            Timer Status', '-----------------            --------------'];
    for (const cause of ['arp-inspection', 'bpduguard', 'dhcp-rate-limit', 'link-flap', 'psecure-violation']) {
      L.push(pad(cause, 29) + (ctx.dev.errdisable.causes.includes(cause) ? 'Enabled' : 'Disabled'));
    }
    L.push('', `Timer interval: ${ctx.dev.errdisable.interval ?? 300} seconds`, '', 'Interfaces that will be enabled at the next timeout:');
    return L;
  }),

  c(BOTH, 'show ip ssh', (ctx) => {
    const d = ctx.dev;
    if (!d.rsaKeyBits) return ['SSH Disabled - version 1.99', '%Please create RSA keys to enable SSH (and of atleast 768 bits for SSH v2).', 'Authentication timeout: 120 secs; Authentication retries: 3'];
    const v = d.sshVersion === 2 ? (d.rsaKeyBits >= 768 ? '2.0' : '1.99') : d.sshVersion === 1 ? '1.5' : '1.99';
    return [`SSH Enabled - version ${v}`, 'Authentication methods:publickey,keyboard-interactive,password', 'Authentication timeout: 120 secs; Authentication retries: 3', `Minimum expected Diffie Hellman key size : 1024 bits`, `IOS Keys in SECSH format(ssh-rsa, base64 encoded): ${d.name}.${d.domainName} (${d.rsaKeyBits} bits)`];
  }),
  c(BOTH, 'show ssh', () => ['%No SSHv2 server connections running.']),
  c(PRIV, 'show logging', (ctx) => {
    const s = ctx.dev.syslog;
    return [
      `Syslog logging: enabled (0 messages dropped, 0 messages rate-limited, 0 flushes, 0 overruns, xml disabled, filtering disabled)`,
      '',
      `    Console logging: ${s.consoleOff ? 'disabled' : `level ${s.console ?? 'debugging'}, ${ctx.dev.logBuf.length} messages logged, xml disabled,`}`,
      `    Monitor logging: level ${s.monitor ?? 'debugging'}, 0 messages logged, xml disabled,`,
      `    Buffer logging:  level ${s.buffered ?? 'debugging'}, ${ctx.dev.logBuf.length} messages logged, xml disabled,`,
      `    Trap logging: level ${s.trap ?? 'informational'}, ${ctx.dev.logBuf.length} message lines logged`,
      ...s.hosts.map((h) => `        Logging to ${h}  (udp port 514, audit disabled, link up), ${ctx.dev.logBuf.length} message lines logged,`),
      '',
      `Log Buffer (8192 bytes):`,
      ...ctx.dev.logBuf,
    ];
  }),
  c(BOTH, 'show hosts', (ctx) => {
    const L = [
      `Default domain is ${ctx.dev.domainName ?? 'not set'}`,
      `Name/address lookup uses ${ctx.dev.dns.lookup ? 'domain service' : 'static mappings'}`,
      `Name servers are ${ctx.dev.dns.nameServer ?? '255.255.255.255'}`,
      '',
      'Codes: UN - unknown, EX - expired, OK - OK, ?? - revalidate',
      '       temp - temporary, perm - permanent',
      '       NA - Not Applicable None - Not defined',
      '',
      'Host                      Port  Flags      Age Type   Address(es)',
    ];
    for (const [h, ip] of Object.entries(ctx.dev.dns.hosts)) L.push(pad(h, 26) + pad('None', 6) + pad('(perm, OK)', 11) + pad('0', 4) + pad('IP', 7) + ip);
    return L;
  }),
  c(BOTH, 'show standby [brief]', (ctx) => {
    const L = ['                     P indicates configured to preempt.', '                     |', 'Interface   Grp  Pri P State   Active          Standby         Virtual IP'];
    for (const i of sortedIfs(ctx.dev)) {
      if (!i.standby) continue;
      for (const [g, s] of Object.entries(i.standby.groups)) {
        // the peer with the higher priority (then higher IP) is active
        let active = true;
        for (const d of Object.values(ctx.devices)) {
          if (d.id === ctx.dev.id) continue;
          for (const o of Object.values(d.interfaces)) {
            const og = o.standby?.groups[+g];
            if (!og || og.ip !== s.ip || !o.ip || !i.ip) continue;
            const mine = s.priority ?? 100;
            const theirs = og.priority ?? 100;
            if (theirs > mine || (theirs === mine && ipInt(o.ip.addr) > ipInt(i.ip.addr))) active = false;
          }
        }
        L.push(pad(shortIf(i.name), 12) + pad(g, 5) + pad(String(s.priority ?? 100), 4) + pad(s.preempt ? 'P' : ' ', 2) + pad(active ? 'Active' : 'Standby', 8) + pad(active ? 'local' : 'unknown', 16) + pad(active ? 'unknown' : 'local', 16) + (s.ip ?? 'unknown'));
      }
    }
    return L;
  }),
  c(BOTH, 'show ip dhcp binding', (ctx) => {
    const L = ['Bindings from all pools not associated with VRF:', 'IP address          Client-ID/              Lease expiration        Type       State      Interface', '                    Hardware address/', '                    User name'];
    for (const b of ctx.dev.dhcpServer.bindings ?? []) L.push(pad(b.ip, 20) + pad(`01${b.mac.replace(/\./g, '')}`, 24) + pad('Mar 02 2026 12:00 AM', 24) + pad('Automatic', 11) + pad('Active', 11) + 'Unknown');
    return L;
  }),
  c(BOTH, 'show ip dhcp pool', (ctx) => {
    const L: string[] = [];
    for (const [name, p] of Object.entries(ctx.dev.dhcpServer.pools)) {
      const leased = (ctx.dev.dhcpServer.bindings ?? []).filter((b) => p.network && sameSubnet(b.ip, p.network.net, p.network.mask)).length;
      const size = p.network ? 2 ** (32 - maskBits(p.network.mask)) - 2 : 0;
      L.push('', `Pool ${name} :`, ' Utilization mark (high/low)    : 100 / 0', ' Subnet size (first/next)       : 0 / 0 ', ` Total addresses                : ${size}`, ` Leased addresses               : ${leased}`, ' Excluded addresses             : ' + ctx.dev.dhcpServer.excluded.length, ' Pending event                  : none');
      if (p.network) L.push(' 1 subnet is currently in the pool :', ' Current index        IP address range                    Leased/Excluded/Total', ` ${pad(netOf(p.network.net, p.network.mask), 20)} ${p.network.net} - ${p.network.net}  ${leased} / 0 / ${size}`);
    }
    return L;
  }),
  c(PRIV, 'show flash', (ctx) => {
    const L = ['-#- --length-- -----date/time------ path'];
    ctx.dev.flash.files.forEach((f, i) => L.push(`${i + 1}   99887766   Jul 15 2026 00:00:00 ${f}`));
    L.push('', '255012864 bytes available (256487424 bytes used)');
    return L;
  }),
  c(PRIV, 'show file systems', () => [
    'File Systems:',
    '',
    '     Size(b)     Free(b)      Type  Flags  Prefixes',
    '*  256487424   255012864      disk     rw   flash:',
    '      262136      253898     nvram     rw   nvram:',
    '           -           -    opaque     rw   system:',
    '           -           -   network     rw   tftp: ftp: scp:',
  ]),
  c(BOTH, 'show power inline police <if|IFACE|Interface, e.g. f0/1|iface>', (ctx, a) => {
    const n = findIf(ctx, a.if);
    if (!n) return NO_IF;
    return [
      'Available:370.0(w)  Used:15.4(w)  Remaining:354.6(w)',
      '',
      'Interface Admin  Oper       Admin      Oper       Cutoff Oper',
      '          State  State      Police     Police     Power  Power',
      '--------- ------ ---------- ---------- ---------- ------ -----',
      pad(shortIf(n.name), 10) + pad('auto', 7) + pad('on', 11) + pad(n.poePolice ?? 'none', 11) + pad(n.poePolice ? 'ok' : 'n/a', 11) + pad('15.4', 7) + '13.9',
    ];
  }),
];

function showArp(ctx: Ctx): string[] {
  const d = ctx.dev;
  const w = W(ctx);
  const L = ['Protocol  Address          Age (min)  Hardware Addr   Type   Interface'];
  const rows: [string, string, string, string][] = [];
  for (const i of sortedIfs(d)) if (i.ip && ifStatus(w, d, i).proto === 'up') rows.push([i.ip.addr, '-', ifaceMac(d.id, i.name), i.name]);
  for (const [ip, mac] of Object.entries(d.arp)) {
    const out = sortedIfs(d).find((i) => i.ip && sameSubnet(ip, i.ip.addr, i.ip.mask));
    rows.push([ip, '0', mac, out?.name ?? '']);
  }
  rows.sort((a, b) => ipInt(a[0]) - ipInt(b[0]));
  for (const [ip, age, mac, ifn] of rows) L.push(`Internet  ${pad(ip, 17)}${pad(age, 11)}${pad(mac, 16)}ARPA   ${ifn}`);
  return L;
}

function ospfIfDetail(ctx: Ctx, i: IfaceState): string[] {
  const d = ctx.dev;
  const w = W(ctx);
  const st = ifStatus(w, d, i);
  const area = ospfIfaceArea(w, d, i)!;
  const p2p = i.ospfNetType === 'point-to-point';
  const roles = ospfSegmentRoles(w, d, i);
  const nb = ospfNeighbors(w, d.id).filter((n) => n.localIf === i.name);
  const ip = i.ip!;
  const L = [
    `${i.name} is ${statusWord(st.status)}, line protocol is ${st.proto}`,
    `  Internet Address ${ip.addr}/${maskBits(ip.mask)}, Area ${area}, Attached via ${i.ospf ? 'Interface Enable' : 'Network Statement'}`,
    `  Process ID ${d.ospf!.pid}, Router ID ${ospfRid(w, d)}, Network Type ${p2p ? 'POINT_TO_POINT' : i.name.startsWith('Loopback') ? 'LOOPBACK' : 'BROADCAST'}, Cost: ${ospfIfCost(d, i)}`,
  ];
  if (i.name.startsWith('Loopback') && !p2p) return [...L, '  Loopback interface is treated as a stub Host'];
  L.push(`  Transmit Delay is 1 sec, State ${p2p ? 'POINT_TO_POINT' : roles.state === 'DROTH' ? 'DROTHER' : roles.state}, Priority ${i.ospfPriority ?? 1}`);
  if (!p2p) {
    const drIf = (rid?: string) => {
      if (!rid) return '';
      if (rid === ospfRid(w, d)) return ip.addr;
      return nb.find((n) => n.peerRid === rid)?.peerIp ?? '';
    };
    if (roles.dr) L.push(`  Designated Router (ID) ${roles.dr}, Interface address ${drIf(roles.dr)}`);
    else L.push('  No designated router on this network');
    if (roles.bdr) L.push(`  Backup Designated router (ID) ${roles.bdr}, Interface address ${drIf(roles.bdr)}`);
    else L.push('  No backup designated router on this network');
  }
  L.push(`  Timer intervals configured, Hello ${ospfHello(i)}, Dead ${ospfDead(i)}, Wait ${ospfDead(i)}, Retransmit 5`);
  if (ospfPassive(d, i.name)) L.push('    No Hellos (Passive interface)');
  else L.push('    oob-resync timeout 40', '    Hello due in 00:00:0' + (ospfHello(i) % 10));
  const full = nb.filter((n) => n.state.startsWith('FULL')).length;
  L.push(`  Neighbor Count is ${nb.length}, Adjacent neighbor count is ${full} `);
  for (const n of nb.filter((x) => x.state.startsWith('FULL'))) L.push(`    Adjacent with neighbor ${n.peerRid}${n.state.endsWith('/DR') ? '  (Designated Router)' : n.state.endsWith('/BDR') ? '  (Backup Designated Router)' : ''}`);
  return L;
}

export { expandVlanList, isSubif, isLogical, peerOf };
