import { c } from './dsl';
import type { Spec } from './types';
import { runningConfig } from './device';
import { normalizeIface } from './net';
import {
  discoveryNeighbors,
  channelBundled,
  stpRootFor,
  stpPriority,
  deviceMacStr,
  ospfNeighbors,
  routesFor,
  type World,
} from './topology';

const shortIf = (n: string) =>
  n
    .replace('FastEthernet', 'Fa')
    .replace('GigabitEthernet', 'Gig')
    .replace('Port-channel', 'Po')
    .replace('Ethernet', 'Eth');

// All `show` output is rendered from config state. Anything needing live
// network behavior (neighbors, OSPF adjacencies) prints an honest stub —
// this app drills configuration, not simulation.

const pad = (s: string, n: number) => (s.length >= n ? s + ' ' : s.padEnd(n));

export const SHOW_SPECS: Spec[] = [
  c(['priv'], 'show running-config', (ctx) => runningConfig(ctx.dev)),
  c(['priv'], 'show startup-config', (ctx) =>
    ctx.dev.saved ? runningConfig(ctx.dev) : ['startup-config is not present'],
  ),

  c(['priv'], 'show ip interface brief', (ctx) => {
    const L = [
      'Interface              IP-Address      OK? Method Status                Protocol',
    ];
    for (const i of Object.values(ctx.dev.interfaces).sort((a, b) => a.name.localeCompare(b.name))) {
      const ip = i.dhcp ? 'DHCP' : i.ip?.addr ?? 'unassigned';
      const status = i.shutdown ? 'administratively down' : 'up';
      const proto = i.shutdown ? 'down' : 'up';
      L.push(pad(i.name, 23) + pad(ip, 16) + 'YES ' + pad(i.dhcp ? 'DHCP' : 'manual', 7) + pad(status, 22) + proto);
    }
    return L;
  }),

  c(['priv'], 'show ipv6 interface brief', (ctx) => {
    const L: string[] = [];
    for (const i of Object.values(ctx.dev.interfaces).sort((a, b) => a.name.localeCompare(b.name))) {
      L.push(`${i.name} [${i.shutdown ? 'administratively down/down' : 'up/up'}]`);
      if (!i.ipv6.length && !i.ipv6Autoconfig) L.push('    unassigned');
      for (const a6 of i.ipv6) L.push(`    ${a6}`);
      if (i.ipv6Autoconfig) L.push('    (autoconfig)');
    }
    return L;
  }),

  c(['priv'], 'show vlan [brief]', (ctx) => {
    const L = [
      'VLAN Name                             Status    Ports',
      '---- -------------------------------- --------- -------------------------------',
    ];
    for (const v of Object.values(ctx.dev.vlans).sort((a, b) => a.id - b.id)) {
      const ports = Object.values(ctx.dev.interfaces)
        .filter((i) => i.swMode === 'access' && i.accessVlan === v.id)
        .map((i) => i.name.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi'))
        .join(', ');
      L.push(pad(String(v.id), 5) + pad(v.name, 33) + pad('active', 10) + ports);
    }
    return L;
  }),

  c(['priv'], 'show interfaces trunk', (ctx) => {
    const trunks = Object.values(ctx.dev.interfaces).filter((i) => i.swMode === 'trunk');
    if (!trunks.length) return ['(no operational trunk ports)'];
    const L = ['Port        Mode             Encapsulation  Status        Native vlan'];
    for (const t of trunks) {
      const short = t.name.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi').replace('Port-channel', 'Po');
      L.push(pad(short, 12) + pad('on', 17) + pad('802.1q', 15) + pad('trunking', 14) + t.trunkNative);
    }
    L.push('', 'Port        Vlans allowed on trunk');
    for (const t of trunks) {
      const short = t.name.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi').replace('Port-channel', 'Po');
      L.push(pad(short, 12) + (t.trunkAllowed ?? '1-4094'));
    }
    return L;
  }),

  c(['priv'], 'show access-lists', (ctx) => {
    const L: string[] = [];
    for (const acl of Object.values(ctx.dev.acls)) {
      L.push(`${acl.type === 'standard' ? 'Standard' : 'Extended'} IP access list ${acl.id}`);
      acl.entries.forEach((e, i) => L.push(`    ${(i + 1) * 10} ${e.raw}`));
    }
    return L.length ? L : ['(no access lists configured)'];
  }),

  c(['priv'], 'show ip route', (ctx) => {
    const world: World = { devices: ctx.devices, links: ctx.links };
    const routes = routesFor(world, ctx.dev);
    const def = routes.find((r) => r.net === '0.0.0.0' && r.mask === '0.0.0.0');
    const L = [
      'Codes: L - local, C - connected, S - static, O - OSPF, * - candidate default',
      '',
      'Gateway of last resort is ' + (def?.via ?? 'not set'),
      '',
    ];
    for (const r of routes) {
      const star = r.net === '0.0.0.0' && r.mask === '0.0.0.0' ? '*' : ' ';
      const code = r.type === 'GW' ? 'S' : r.type;
      if (r.type === 'C') {
        L.push(`C${star}       ${r.net} ${r.mask} is directly connected, ${r.iface}`);
      } else {
        L.push(`${code}${star}       ${r.net} ${r.mask} [${r.ad}/0] via ${r.via}${r.iface ? `, ${r.iface}` : ''}`);
      }
    }
    return L;
  }),

  c(['priv'], 'show ip nat translations', (ctx) => {
    const L = ['Pro  Inside global      Inside local       Outside local      Outside global'];
    for (const s of ctx.dev.nat.statics) {
      L.push(`---  ${pad(s.global, 19)}${pad(s.local, 19)}---                ---`);
    }
    if (ctx.dev.nat.dynamic.length) L.push('(dynamic translations appear when traffic flows — not simulated)');
    return L;
  }),

  c(['priv'], 'show ntp status', (ctx) => {
    if (ctx.dev.ntp.master) {
      return [`Clock is synchronized, stratum ${ctx.dev.ntp.master}, reference is .LOCL.`];
    }
    if (ctx.dev.ntp.servers.length) {
      return [`Clock is synchronized (drill), polling server ${ctx.dev.ntp.servers[0].ip}`];
    }
    return ['%NTP is not enabled.'];
  }),
  c(['priv'], 'show ntp associations', (ctx) => {
    const L = ['  address         ref clock       st   when   poll reach  delay  offset   disp'];
    for (const s of ctx.dev.ntp.servers) {
      L.push(`*~${pad(s.ip, 16)}.GPS.            1     32     64   377  1.02   0.50    1.2${s.prefer ? '  (prefer)' : ''}`);
    }
    return L.length > 1 ? L : ['(no NTP associations configured)'];
  }),

  c(['priv'], 'show etherchannel summary', (ctx) => {
    const world: World = { devices: ctx.devices, links: ctx.links };
    const groups = new Map<number, { mode: string; ports: string[] }>();
    for (const i of Object.values(ctx.dev.interfaces)) {
      if (i.channelGroup && !i.name.startsWith('Port-channel')) {
        const g = groups.get(i.channelGroup.id) ?? { mode: i.channelGroup.cgMode, ports: [] };
        g.ports.push(`${shortIf(i.name)}(${channelBundled(world, ctx.dev.id, i.channelGroup.id) ? 'P' : 'I'})`);
        groups.set(i.channelGroup.id, g);
      }
    }
    if (!groups.size) return ['(no EtherChannels configured)'];
    const L = [
      'Flags:  P - bundled in port-channel   I - stand-alone   S - Layer2   U - in use   D - down',
      '',
      'Group  Port-channel  Protocol    Ports',
      '------+-------------+-----------+---------------------------',
    ];
    for (const [id, g] of groups) {
      const bundled = channelBundled(world, ctx.dev.id, id);
      const proto = g.mode === 'active' || g.mode === 'passive' ? 'LACP' : g.mode === 'on' ? '-' : 'PAgP';
      L.push(pad(String(id), 7) + pad(`Po${id}(S${bundled ? 'U' : 'D'})`, 14) + pad(proto, 12) + g.ports.join(' '));
    }
    return L;
  }),

  c(['priv'], 'show spanning-tree', (ctx) => {
    if (ctx.dev.kind !== 'switch') return ['% This command is only meaningful on a switch'];
    const world: World = { devices: ctx.devices, links: ctx.links };
    const vlans = Object.values(ctx.dev.vlans).sort((a, b) => a.id - b.id);
    const L: string[] = [];
    for (const v of vlans) {
      const root = stpRootFor(world, v.id);
      const isRoot = root?.id === ctx.dev.id;
      L.push(
        `VLAN${String(v.id).padStart(4, '0')}`,
        '  Spanning tree enabled protocol rstp',
        `  Root ID    Priority    ${root ? stpPriority(root, v.id) : '-'}`,
        `             Address     ${root ? deviceMacStr(root.id) : '-'}`,
        isRoot ? '             This bridge is the root' : `             Root bridge is ${root?.name ?? '-'}`,
        `  Bridge ID  Priority    ${stpPriority(ctx.dev, v.id)}  (priority ${stpPriority(ctx.dev, v.id) - v.id} sys-id-ext ${v.id})`,
        `             Address     ${deviceMacStr(ctx.dev.id)}`,
        '',
      );
    }
    return L;
  }),

  c(['priv'], 'show port-security', (ctx) => {
    const L = ['Secure Port  MaxSecureAddr  CurrentAddr  SecurityViolation  Security Action'];
    for (const i of Object.values(ctx.dev.interfaces)) {
      if (i.portSec?.enabled) {
        const short = i.name.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi');
        L.push(
          pad(short, 13) + pad(String(i.portSec.maximum ?? 1), 15) + pad('0', 13) + pad('0', 19) + (i.portSec.violation ?? 'Shutdown'),
        );
      }
    }
    return L.length > 1 ? L : ['(port security not enabled on any interface)'];
  }),

  c(['priv'], 'show ip dhcp snooping', (ctx) => {
    const L = [`Switch DHCP snooping is ${ctx.dev.snooping.enabled ? 'enabled' : 'disabled'}`];
    L.push(
      'DHCP snooping is configured on following VLANs:',
      ctx.dev.snooping.vlans.length ? ctx.dev.snooping.vlans.join(',') : 'none',
    );
    const trusted = Object.values(ctx.dev.interfaces).filter((i) => i.snoopTrust);
    if (trusted.length) {
      L.push('', 'Interface                  Trusted');
      for (const t of trusted) L.push(pad(t.name, 27) + 'yes');
    }
    return L;
  }),

  c(['priv'], 'show cdp neighbors [detail]', (ctx) => {
    if (!ctx.dev.cdpRun) return ['% CDP is not enabled'];
    const nbrs = discoveryNeighbors({ devices: ctx.devices, links: ctx.links }, ctx.dev.id, 'cdp');
    const L = [
      'Capability Codes: R - Router, S - Switch, H - Host, I - IGMP',
      '',
      'Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID',
    ];
    for (const n of nbrs) {
      const cap = n.peerDev.kind === 'router' ? 'R' : 'S I';
      L.push(pad(n.peerDev.name, 17) + pad(shortIf(n.localIf), 18) + pad('155', 11) + pad(cap, 12) + pad('drill', 10) + shortIf(n.peerIf));
    }
    L.push('', `Total cdp entries displayed : ${nbrs.length}`);
    return L;
  }),
  c(['priv'], 'show lldp neighbors', (ctx) => {
    if (!ctx.dev.lldpRun) return ['% LLDP is not enabled'];
    const nbrs = discoveryNeighbors({ devices: ctx.devices, links: ctx.links }, ctx.dev.id, 'lldp');
    const L = [
      'Capability codes: (R) Router, (B) Bridge, (S) Station',
      '',
      'Device ID           Local Intf     Hold-time  Capability      Port ID',
    ];
    for (const n of nbrs) {
      const cap = n.peerDev.kind === 'router' ? 'R' : 'B';
      L.push(pad(n.peerDev.name, 20) + pad(shortIf(n.localIf), 15) + pad('120', 11) + pad(cap, 16) + shortIf(n.peerIf));
    }
    L.push('', `Total entries displayed: ${nbrs.length}`);
    return L;
  }),

  c(['priv'], 'show ip ospf neighbor', (ctx) => {
    const nbrs = ospfNeighbors({ devices: ctx.devices, links: ctx.links }, ctx.dev.id);
    if (!nbrs.length) return ['(no OSPF neighbors)'];
    const L = ['Neighbor ID     Pri   State           Dead Time   Address         Interface'];
    for (const n of nbrs) {
      const rid = n.peer.ospf?.routerId ?? n.peerIp;
      L.push(pad(rid, 16) + pad('1', 6) + pad('FULL/  -', 16) + pad('00:00:35', 12) + pad(n.peerIp, 16) + n.localIf);
    }
    return L;
  }),
  c(['priv'], 'show ip protocols', (ctx) => {
    if (!ctx.dev.ospf) return ['(no routing protocol configured)'];
    const o = ctx.dev.ospf;
    const L = [`Routing Protocol is "ospf ${o.pid}"`];
    if (o.routerId) L.push(`  Router ID ${o.routerId}`);
    L.push('  Routing for Networks:');
    for (const n of o.networks) L.push(`    ${n.ip} ${n.wc} area ${n.area}`);
    if (o.passive.length) {
      L.push('  Passive Interface(s):');
      for (const p of o.passive) L.push(`    ${p}`);
    }
    return L;
  }),

  c(['priv'], 'show ip ssh', (ctx) => [
    `SSH ${ctx.dev.sshVersion ? 'Enabled' : 'Disabled'} - version ${ctx.dev.sshVersion ?? 1.99}`,
    `Authentication timeout: 120 secs; Authentication retries: 3`,
    ctx.dev.rsaKeyBits ? `RSA key pair: ${ctx.dev.rsaKeyBits} bits` : 'No RSA keys generated',
  ]),

  c(['priv'], 'show vtp status', (ctx) => [
    `VTP Version capable             : 1 to 3`,
    `VTP version running             : ${ctx.dev.vtp.version ?? 1}`,
    `VTP Domain Name                 : ${ctx.dev.vtp.domain ?? ''}`,
    `VTP Operating Mode              : ${ctx.dev.vtp.mode.charAt(0).toUpperCase() + ctx.dev.vtp.mode.slice(1)}`,
    `Configuration Revision          : 0`,
  ]),
  c(['priv'], 'show version', (ctx) => [
    'Cisco IOS Software (CLI Drill Edition), K9 crypto support',
    `System image file is "flash:${ctx.dev.flash.running}"`,
    `${ctx.dev.name} — ${ctx.dev.kind}`,
  ]),

  c(['priv'], 'show standby [brief]', (ctx) => {
    const L = ['                     P indicates configured to preempt.', 'Interface   Grp  Pri P State   Active          Standby         Virtual IP'];
    let any = false;
    for (const i of Object.values(ctx.dev.interfaces)) {
      if (!i.standby) continue;
      for (const [g, s] of Object.entries(i.standby.groups)) {
        any = true;
        L.push(
          pad(shortIf(i.name), 12) + pad(g, 5) + pad(String(s.priority ?? 100), 4) + pad(s.preempt ? 'P' : ' ', 2) + pad('Active', 8) + pad('local', 16) + pad('unknown', 16) + (s.ip ?? 'unassigned'),
        );
      }
    }
    return any ? L : ['(no HSRP groups configured)'];
  }),

  c(['priv'], 'show ip dhcp binding', (ctx) => {
    if (!Object.keys(ctx.dev.dhcpServer.pools).length) return ['(no DHCP pools configured)'];
    return [
      'Bindings from all pools not associated with VRF:',
      'IP address      Client-ID/MAC         Lease expiration        Type',
      '(no active leases — clients are not simulated; pool config is graded from the running-config)',
    ];
  }),

  c(['priv'], 'show hosts', (ctx) => {
    const L = [`Default domain is ${ctx.dev.domainName ?? 'not set'}`, `Name/address lookup uses ${ctx.dev.dns.lookup ? 'domain service' : 'static mappings only'}`, `Name servers are ${ctx.dev.dns.nameServer ?? '255.255.255.255'}`, '', 'Host                      Flags      Age  Type   Address(es)'];
    for (const [h, ip] of Object.entries(ctx.dev.dns.hosts)) L.push(pad(h, 26) + pad('(perm, OK)', 11) + pad('0', 5) + pad('IP', 7) + ip);
    return L;
  }),

  c(['priv'], 'show logging', (ctx) => {
    const s = ctx.dev.syslog;
    return [
      `Syslog logging: enabled${s.sequence ? ' (sequence numbers on)' : ''}${s.timestamps ? ` (timestamps: ${s.timestamps})` : ''}`,
      `    Console logging: ${s.console ? `level ${s.console}` : 'level debugging'}`,
      `    Monitor logging: ${s.monitor ? `level ${s.monitor}` : 'level debugging'}`,
      `    Buffer logging:  ${s.buffered ? `level ${s.buffered}` : 'disabled'}`,
      `    Trap logging:    ${s.trap ? `level ${s.trap}` : 'level informational'}`,
      ...s.hosts.map((h) => `        Logging to ${h}`),
      '',
      'Log Buffer (drill): events are not generated in this app — grading reads the config.',
    ];
  }),

  c(['priv'], 'show ip dhcp snooping binding', (ctx) => [
    ctx.dev.snooping.enabled ? 'MacAddress          IpAddress        Lease(sec)  Type           VLAN  Interface' : '% DHCP snooping is not enabled',
    '(no bindings — DHCP leases are not simulated)',
  ]),

  c(['priv'], 'show ip arp inspection', (ctx) => {
    const L = [
      `Source Mac Validation      : ${ctx.dev.dai.validate.includes('src-mac') ? 'Enabled' : 'Disabled'}`,
      `Destination Mac Validation : ${ctx.dev.dai.validate.includes('dst-mac') ? 'Enabled' : 'Disabled'}`,
      `IP Address Validation      : ${ctx.dev.dai.validate.includes('ip') ? 'Enabled' : 'Disabled'}`,
      '',
      ' Vlan     Configuration    Operation   ACL Match',
      ' ----     -------------    ---------   ---------',
    ];
    for (const v of ctx.dev.dai.vlans) {
      const filt = ctx.dev.dai.filters.find((f) => f.vlan === v);
      L.push(` ${pad(String(v), 8)} ${pad('Enabled', 16)} ${pad('Active', 11)} ${filt?.acl ?? ''}`);
    }
    return L;
  }),

  c(['priv'], 'show errdisable recovery', (ctx) => {
    const L = ['ErrDisable Reason            Timer Status', '-----------------            --------------'];
    for (const cause of ['bpduguard', 'psecure-violation', 'dhcp-rate-limit', 'arp-inspection']) {
      L.push(pad(cause, 29) + (ctx.dev.errdisable.causes.includes(cause) ? 'Enabled' : 'Disabled'));
    }
    L.push('', `Timer interval: ${ctx.dev.errdisable.interval ?? 300} seconds`);
    return L;
  }),

  c(['priv'], 'show power inline police <if|IFACE|Interface to inspect, e.g. f0/1|ipOrIface>', (ctx, a) => {
    const canon = normalizeIface(a.if);
    const n = canon ? ctx.dev.interfaces[canon] : undefined;
    if (!n) return ['% Invalid interface'];
    return [
      'Available:370.0(w)  Used:15.4(w)  Remaining:354.6(w)',
      '',
      'Interface  Admin  Oper       Admin      Oper       Cutoff  Oper',
      '           State  State      Police     Police     Power   Power',
      pad(shortIf(n.name), 11) + pad('auto', 7) + pad('on', 11) + pad(n.poePolice ?? 'none', 11) + pad(n.poePolice ? 'ok' : 'n/a', 11) + pad('15.4', 8) + '13.9',
    ];
  }),

  c(['priv'], 'show ip nat statistics', (ctx) => {
    const inside = Object.values(ctx.dev.interfaces).filter((i) => i.natInside).map((i) => i.name);
    const outside = Object.values(ctx.dev.interfaces).filter((i) => i.natOutside).map((i) => i.name);
    return [
      `Total active translations: ${ctx.dev.nat.statics.length} (${ctx.dev.nat.statics.length} static, 0 dynamic; 0 extended)`,
      `Outside interfaces:`,
      `  ${outside.join(', ') || '(none)'}`,
      `Inside interfaces:`,
      `  ${inside.join(', ') || '(none)'}`,
      `Dynamic mappings: ${ctx.dev.nat.dynamic.length}`,
    ];
  }),

  c(['priv'], 'show ip ospf interface [brief]', (ctx) => {
    if (!ctx.dev.ospf) return ['(OSPF is not configured)'];
    const L = ['Interface    PID   Area            IP Address/Mask    Cost  State Nbrs F/C'];
    for (const i of Object.values(ctx.dev.interfaces)) {
      if (!i.ip || i.shutdown) continue;
      const cost = i.ospfCost ?? Math.max(1, Math.round(((ctx.dev.ospfRefBw ?? 100) * 1000) / (i.bandwidth ?? 1000000)));
      L.push(pad(shortIf(i.name), 13) + pad(String(ctx.dev.ospf.pid), 6) + pad('0', 16) + pad(i.ip.addr, 19) + pad(String(cost), 6) + pad(i.ospfNetType === 'point-to-point' ? 'P2P' : 'DR', 6) + '0/0');
    }
    return L;
  }),

  c(['priv'], 'show interfaces <if|IFACE|Interface name, e.g. f0/1|ipOrIface> switchport', (ctx, a) => {
    const canon = normalizeIface(a.if);
    const i = canon ? ctx.dev.interfaces[canon] : undefined;
    if (!i) return ['% Invalid interface'];
    return [
      `Name: ${shortIf(i.name)}`,
      `Switchport: Enabled`,
      `Administrative Mode: ${i.swMode ?? 'dynamic auto'}`,
      `Operational Mode: ${i.swMode === 'trunk' ? 'trunk' : 'static access'}`,
      `Negotiation of Trunking: ${i.nonegotiate ? 'Off' : 'On'}`,
      `Access Mode VLAN: ${i.accessVlan}`,
      `Trunking Native Mode VLAN: ${i.trunkNative}`,
      `Voice VLAN: ${i.voiceVlan ?? 'none'}`,
    ];
  }),

  c(['priv'], 'show clock', (ctx) => [
    `*12:00:00.000 ${ctx.dev.clockTimezone ? ctx.dev.clockTimezone.split(' ')[0] : 'UTC'} Wed Jul 15 2026`,
  ]),
  c(['priv'], 'show history', (ctx) => ctx.ses.history.slice(-10)),
];
