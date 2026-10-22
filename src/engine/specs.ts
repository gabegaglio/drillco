import { c, kw, p } from './dsl';
import type { Ctx, Spec } from './types';
import type { IfaceState, Mode } from './types';
import { normalizeIface, parseRange, expandVlanList, V } from './net';
import { makeIface, pcNic } from './device';
import { simulatePing } from './topology';

const CONFIG_MODES: Mode[] = [
  'config',
  'config-if',
  'config-vlan',
  'config-line',
  'config-router',
  'config-std-nacl',
  'config-ext-nacl',
  'config-dhcp',
  'config-arp-nacl',
];

function eachIf(ctx: Ctx, fn: (i: IfaceState) => void): string[] | void {
  if (!ctx.ses.ifaces.length) return ['% No interface selected.'];
  for (const n of ctx.ses.ifaces) {
    const i = ctx.dev.interfaces[n];
    if (i) fn(i);
  }
}

const PORT_NAMES: Record<string, string> = {
  www: '80', http: '80', https: '443', telnet: '23', ftp: '21', 'ftp-data': '20',
  ssh: '22', domain: '53', smtp: '25', pop3: '110', ntp: '123', snmp: '161',
  tftp: '69', bootps: '67', bootpc: '68',
};
const canonPort = (s: string) => PORT_NAMES[s.toLowerCase()] ?? s;

export const SPECS: Spec[] = [];
const add = (...s: Spec[]) => SPECS.push(...s);

// ---------- Mode navigation ----------
add(
  // real IOS also accepts `enable` from privileged EXEC as a no-op
  c(['user', 'priv'], 'enable', (ctx) => {
    ctx.ses.mode = 'priv';
  }),
  c(['priv'], 'disable', (ctx) => {
    ctx.ses.mode = 'user';
  }),
  c(['priv'], 'configure terminal', (ctx) => {
    ctx.ses.mode = 'config';
    return ['Enter configuration commands, one per line.  End with CNTL/Z.'];
  }),
  c(['user', 'priv'], 'exit', () => ['(session stays open in this drill)']),
  c(['config'], 'exit', (ctx) => {
    ctx.ses.mode = 'priv';
  }),
  c(
    ['config-if', 'config-vlan', 'config-line', 'config-router', 'config-std-nacl', 'config-ext-nacl', 'config-dhcp', 'config-arp-nacl'],
    'exit',
    (ctx) => {
      ctx.ses.mode = 'config';
      ctx.ses.ifaces = [];
    },
  ),
  c(CONFIG_MODES, 'end', (ctx) => {
    ctx.ses.mode = 'priv';
    ctx.ses.ifaces = [];
  }),
  c(['priv'], 'copy running-config startup-config', (ctx) => {
    ctx.dev.saved = true;
    return ['Destination filename [startup-config]? ', 'Building configuration...', '[OK]'];
  }),
  c(['priv'], 'write memory', (ctx) => {
    ctx.dev.saved = true;
    return ['Building configuration...', '[OK]'];
  }),
);

// ---------- Global basics ----------
add(
  c(['config'], 'hostname <name|WORD|New hostname for the device>', (ctx, a) => {
    ctx.dev.name = a.name;
  }),
  c(['config'], 'interface <if...|IFACE|Interface name, e.g. g0/0 or gigabitEthernet 0/0>', (ctx, a) => {
    const joined = a.if.replace(/\s+/g, '');
    const n = normalizeIface(joined);
    if (!n) return ["% Invalid interface. Try e.g. 'g0/0'."];
    if (!ctx.dev.interfaces[n]) {
      if (n.startsWith('Port-channel') || n.startsWith('Vlan') || n.startsWith('Loopback') || n.startsWith('Tunnel')) {
        ctx.dev.interfaces[n] = makeIface(n, ctx.dev.kind);
        if (ctx.dev.kind === 'switch') ctx.dev.interfaces[n].shutdown = false;
      } else {
        return [`% Interface ${n} does not exist on this device.`];
      }
    }
    ctx.ses.ifaces = [n];
    ctx.ses.ifRange = false;
    ctx.ses.mode = 'config-if';
  }),
  c(['config'], 'interface range <range...|IFACE - IFACE|Interface range, e.g. f0/1 - 3>', (ctx, a) => {
    const list = parseRange(a.range);
    if (!list) return ['% Bad interface range.'];
    for (const n of list) {
      if (!ctx.dev.interfaces[n]) return [`% Interface ${n} does not exist on this device.`];
    }
    ctx.ses.ifaces = list;
    ctx.ses.ifRange = true;
    ctx.ses.mode = 'config-if';
  }),
  c(['config'], 'vlan <id|1-4094|VLAN number to create/edit|num>', (ctx, a) => {
    const id = +a.id;
    if (id < 1 || id > 4094) return ['% Bad VLAN number.'];
    if (!ctx.dev.vlans[id]) ctx.dev.vlans[id] = { id, name: `VLAN${String(id).padStart(4, '0')}` };
    ctx.ses.vlanId = id;
    ctx.ses.mode = 'config-vlan';
  }),
  c(['config-vlan'], 'name <name...|WORD|Name for this VLAN>', (ctx, a) => {
    if (ctx.ses.vlanId) ctx.dev.vlans[ctx.ses.vlanId].name = a.name;
  }),
  c(['config'], 'ip default-gateway <gw|A.B.C.D|Default gateway address|ip>', (ctx, a) => {
    ctx.dev.defaultGateway = a.gw;
  }),
);

// ---------- Interface: IPv4 / basics ----------
add(
  c(['config-if'], 'ip address <ip|A.B.C.D|Interface IP address|ip> <mask|A.B.C.D|Subnet mask|ip>', (ctx, a) =>
    eachIf(ctx, (i) => {
      i.ip = { addr: a.ip, mask: a.mask };
      i.dhcp = false;
    }),
  ),
  c(['config-if'], 'ip address dhcp', (ctx) =>
    eachIf(ctx, (i) => {
      i.dhcp = true;
      i.ip = undefined;
    }),
  ),
  c(['config-if'], 'no ip address', (ctx) =>
    eachIf(ctx, (i) => {
      i.ip = undefined;
      i.dhcp = false;
    }),
  ),
  c(['config-if'], 'shutdown', (ctx) => eachIf(ctx, (i) => (i.shutdown = true))),
  c(['config-if'], 'no shutdown', (ctx) => eachIf(ctx, (i) => (i.shutdown = false))),
  c(['config-if'], 'description <text...|LINE|Description for this interface>', (ctx, a) =>
    eachIf(ctx, (i) => (i.description = a.text)),
  ),
  c(['config-if'], 'ip helper-address <ip|A.B.C.D|DHCP server to relay broadcasts to|ip>', (ctx, a) =>
    eachIf(ctx, (i) => {
      if (!i.helpers.includes(a.ip)) i.helpers.push(a.ip);
    }),
  ),
);

// ---------- IPv6 ----------
add(
  c(['config'], 'ipv6 unicast-routing', (ctx) => {
    ctx.dev.ipv6UnicastRouting = true;
  }),
  c(['config-if'], 'ipv6 address <addr|X:X:X:X::X/LEN|IPv6 address with prefix length|v6>', (ctx, a) =>
    eachIf(ctx, (i) => {
      if (!i.ipv6.includes(a.addr)) i.ipv6.push(a.addr);
    }),
  ),
  c(['config-if'], 'ipv6 address <pfx|X:X:X:X::/LEN|IPv6 prefix|v6> eui-64', (ctx, a) =>
    eachIf(ctx, (i) => {
      const raw = `${a.pfx} eui-64`;
      if (!i.ipv6.includes(raw)) i.ipv6.push(raw);
    }),
  ),
  c(['config-if'], 'ipv6 address autoconfig', (ctx) =>
    eachIf(ctx, (i) => (i.ipv6Autoconfig = true)),
  ),
  c(
    ['config'],
    'ipv6 route <pfx|X:X:X:X::/LEN|Destination prefix|v6> <via|X:X:X:X::X or IFACE|Next hop or exit interface> [ad|1-255|Administrative distance|num]',
    (ctx, a) => {
      ctx.dev.ipv6Routes.push({ prefix: a.pfx, via: a.via, ad: a.ad ? +a.ad : undefined });
    },
  ),
);

// ---------- Static routes ----------
add(
  c(
    ['config'],
    'ip route <net|A.B.C.D|Destination network|ip> <mask|A.B.C.D|Destination mask|ip> <via|A.B.C.D or IFACE|Next-hop address or exit interface|ipOrIface> [ad|1-255|Administrative distance (floating static)|num]',
    (ctx, a) => {
      const via = V.ip(a.via) ? a.via : normalizeIface(a.via) ?? a.via;
      ctx.dev.staticRoutes.push({ net: a.net, mask: a.mask, via, ad: a.ad ? +a.ad : undefined });
    },
  ),
);

// ---------- Switchport ----------
add(
  c(['config-if'], 'switchport mode access', (ctx) =>
    eachIf(ctx, (i) => (i.swMode = 'access')),
  ),
  c(['config-if'], 'switchport mode trunk', (ctx) => {
    if (ctx.dev.kind === 'switch') {
      for (const n of ctx.ses.ifaces) {
        const i = ctx.dev.interfaces[n];
        if (i && !i.trunkEncap && !n.startsWith('Port-channel')) {
          return [
            '% Command rejected: An interface whose trunk encapsulation is "Auto" can not be configured to "trunk" mode.',
          ];
        }
      }
    }
    return eachIf(ctx, (i) => (i.swMode = 'trunk'));
  }),
  c(['config-if'], 'switchport mode dynamic auto', (ctx) =>
    eachIf(ctx, (i) => (i.swMode = 'dynamic auto')),
  ),
  c(['config-if'], 'switchport mode dynamic desirable', (ctx) =>
    eachIf(ctx, (i) => (i.swMode = 'dynamic desirable')),
  ),
  c(['config-if'], 'switchport access vlan <id|1-4094|VLAN for this access port|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.accessVlan = +a.id)),
  ),
  c(['config-if'], 'switchport voice vlan <id|1-4094|Voice VLAN for an attached IP phone|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.voiceVlan = +a.id)),
  ),
  c(['config-if'], 'switchport trunk encapsulation dot1q', (ctx) =>
    eachIf(ctx, (i) => (i.trunkEncap = 'dot1q')),
  ),
  c(['config-if'], 'switchport trunk native vlan <id|1-4094|Untagged VLAN on this trunk|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.trunkNative = +a.id)),
  ),
  c(['config-if'], 'switchport trunk allowed vlan <list|VLAN list|VLANs allowed, e.g. 10,20,30|vlist>', (ctx, a) =>
    eachIf(ctx, (i) => (i.trunkAllowed = a.list)),
  ),
  c(['config-if'], 'switchport trunk allowed vlan add <list|VLAN list|VLANs to add to the allowed list|vlist>', (ctx, a) =>
    eachIf(ctx, (i) => {
      const cur = i.trunkAllowed ? expandVlanList(i.trunkAllowed) : [];
      const merged = [...new Set([...cur, ...expandVlanList(a.list)])].sort((x, y) => x - y);
      i.trunkAllowed = merged.join(',');
    }),
  ),
);

// ---------- EtherChannel ----------
for (const m of ['active', 'passive', 'desirable', 'auto', 'on']) {
  add(
    c(['config-if'], `channel-group <n|1-48|Channel group number|num> mode ${m}`, (ctx, a) => {
      const id = +a.n;
      const po = `Port-channel${id}`;
      if (!ctx.dev.interfaces[po]) {
        ctx.dev.interfaces[po] = makeIface(po, ctx.dev.kind);
        ctx.dev.interfaces[po].shutdown = false;
      }
      const out = eachIf(ctx, (i) => (i.channelGroup = { id, cgMode: m }));
      return out ?? [`Creating a port-channel interface Port-channel ${id}`];
    }),
  );
}

// ---------- Spanning tree ----------
add(
  c(['config-if'], 'spanning-tree portfast', (ctx) => {
    const out = eachIf(ctx, (i) => (i.portfast = true));
    return (
      out ?? [
        '%Warning: portfast should only be enabled on ports connected to a single',
        ' host. Connecting hubs, concentrators, switches, bridges, etc... to this',
        ' interface  when portfast is enabled, can cause temporary bridging loops.',
      ]
    );
  }),
  c(['config-if'], 'spanning-tree bpduguard enable', (ctx) =>
    eachIf(ctx, (i) => (i.bpduguard = true)),
  ),
  c(['config-if'], 'spanning-tree bpdufilter enable', (ctx) =>
    eachIf(ctx, (i) => (i.bpdufilter = true)),
  ),
  c(['config-if'], 'spanning-tree guard root', (ctx) =>
    eachIf(ctx, (i) => (i.rootguard = true)),
  ),
  c(['config'], 'spanning-tree portfast default', (ctx) => {
    ctx.dev.portfastDefault = true;
  }),
  c(['config'], 'spanning-tree portfast bpduguard default', (ctx) => {
    ctx.dev.bpduguardDefault = true;
  }),
  c(['config'], 'spanning-tree portfast bpdufilter default', (ctx) => {
    ctx.dev.bpdufilterDefault = true;
  }),
  c(['config'], 'spanning-tree vlan <id|1-4094|VLAN|num> root primary', (ctx, a) => {
    ctx.dev.stpRoot[+a.id] = 'primary';
  }),
  c(['config'], 'spanning-tree vlan <id|1-4094|VLAN|num> root secondary', (ctx, a) => {
    ctx.dev.stpRoot[+a.id] = 'secondary';
  }),
);

// ---------- Port security ----------
function needAccess(ctx: Ctx): string[] | null {
  for (const n of ctx.ses.ifaces) {
    const i = ctx.dev.interfaces[n];
    if (i && i.swMode !== 'access') {
      return [`% Command rejected: ${n} is not an access port. (switchport mode access first)`];
    }
  }
  return null;
}
add(
  c(['config-if'], 'switchport port-security', (ctx) => {
    const err = needAccess(ctx);
    if (err) return err;
    return eachIf(ctx, (i) => (i.portSec = { ...(i.portSec ?? { enabled: false }), enabled: true }));
  }),
  c(['config-if'], 'switchport port-security maximum <n|1-1024|Max secure MAC addresses|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.portSec = { ...(i.portSec ?? { enabled: false }), maximum: +a.n })),
  ),
  c(['config-if'], 'switchport port-security mac-address sticky', (ctx) =>
    eachIf(ctx, (i) => (i.portSec = { ...(i.portSec ?? { enabled: false }), sticky: true })),
  ),
);
for (const v of ['shutdown', 'restrict', 'protect'] as const) {
  add(
    c(['config-if'], `switchport port-security violation ${v}`, (ctx) =>
      eachIf(ctx, (i) => (i.portSec = { ...(i.portSec ?? { enabled: false }), violation: v })),
    ),
  );
}

// ---------- DHCP snooping / DAI ----------
add(
  c(['config'], 'ip dhcp snooping', (ctx) => {
    ctx.dev.snooping.enabled = true;
  }),
  c(['config'], 'ip dhcp snooping vlan <list|VLAN list|VLANs to enable snooping on|vlist>', (ctx, a) => {
    ctx.dev.snooping.vlans = [...new Set([...ctx.dev.snooping.vlans, ...expandVlanList(a.list)])].sort(
      (x, y) => x - y,
    );
  }),
  c(['config-if'], 'ip dhcp snooping trust', (ctx) =>
    eachIf(ctx, (i) => (i.snoopTrust = true)),
  ),
  c(['config'], 'ip arp inspection vlan <list|VLAN list|VLANs to enable DAI on|vlist>', (ctx, a) => {
    ctx.dev.dai.vlans = [...new Set([...ctx.dev.dai.vlans, ...expandVlanList(a.list)])].sort(
      (x, y) => x - y,
    );
  }),
  c(['config-if'], 'ip arp inspection trust', (ctx) =>
    eachIf(ctx, (i) => (i.daiTrust = true)),
  ),
);

// ---------- CDP / LLDP ----------
add(
  c(['config'], 'cdp run', (ctx) => {
    ctx.dev.cdpRun = true;
  }),
  c(['config'], 'no cdp run', (ctx) => {
    ctx.dev.cdpRun = false;
  }),
  c(['config-if'], 'cdp enable', (ctx) => eachIf(ctx, (i) => (i.cdpEnabled = true))),
  c(['config-if'], 'no cdp enable', (ctx) => eachIf(ctx, (i) => (i.cdpEnabled = false))),
  c(['config'], 'lldp run', (ctx) => {
    ctx.dev.lldpRun = true;
  }),
  c(['config'], 'no lldp run', (ctx) => {
    ctx.dev.lldpRun = false;
  }),
);

// ---------- Routing protocols (OSPF / RIP / EIGRP share config-router mode) ----------
add(
  c(['config'], 'router ospf <pid|1-65535|Process ID (locally significant)|num>', (ctx, a) => {
    const pid = +a.pid;
    if (!ctx.dev.ospf || ctx.dev.ospf.pid !== pid) {
      ctx.dev.ospf = { pid, networks: [], passive: [], noPassive: [] };
    }
    ctx.ses.routerProto = 'ospf';
    ctx.ses.mode = 'config-router';
  }),
  c(['config'], 'router rip', (ctx) => {
    ctx.dev.rip ??= { autoSummary: true, networks: [], passive: [] };
    ctx.ses.routerProto = 'rip';
    ctx.ses.mode = 'config-router';
  }),
  c(['config'], 'router eigrp <asn|1-65535|Autonomous system number|num>', (ctx, a) => {
    const asn = +a.asn;
    if (!ctx.dev.eigrp || ctx.dev.eigrp.asn !== asn) {
      ctx.dev.eigrp = { asn, autoSummary: true, networks: [], passive: [] };
    }
    ctx.ses.routerProto = 'eigrp';
    ctx.ses.mode = 'config-router';
  }),
  // network — three shapes, dispatched by the active protocol
  c(['config-router'], 'network <net|A.B.C.D|Classful network (RIP/EIGRP)|ip>', (ctx, a) => {
    if (ctx.ses.routerProto === 'rip') ctx.dev.rip?.networks.push(a.net);
    else if (ctx.ses.routerProto === 'eigrp') ctx.dev.eigrp?.networks.push({ net: a.net });
    else return ['% Incomplete command. (OSPF needs: network <net> <wildcard> area <id>)'];
  }),
  c(['config-router'], 'network <net|A.B.C.D|Network address|ip> <wc|A.B.C.D|Wildcard mask (inverse mask)|ip>', (ctx, a) => {
    if (ctx.ses.routerProto === 'eigrp') ctx.dev.eigrp?.networks.push({ net: a.net, wc: a.wc });
    else if (ctx.ses.routerProto === 'ospf') return ['% Incomplete command. (missing: area <id>)'];
    else return ['% Invalid input — RIP takes a classful network with no wildcard.'];
  }),
  c(
    ['config-router'],
    'network <ip|A.B.C.D|Network address|ip> <wc|A.B.C.D|Wildcard mask (inverse mask)|ip> area <area|0-4294967295|Area ID>',
    (ctx, a) => {
      if (ctx.ses.routerProto !== 'ospf') return ['% Invalid input — "area" is OSPF-only.'];
      ctx.dev.ospf?.networks.push({ ip: a.ip, wc: a.wc, area: a.area });
    },
  ),
  c(['config-router'], 'router-id <id|A.B.C.D|Router ID in dotted decimal|ip>', (ctx, a) => {
    if (ctx.ses.routerProto !== 'ospf' || !ctx.dev.ospf) return ['% Invalid input for this protocol.'];
    ctx.dev.ospf.routerId = a.id;
    return ['Reload or use "clear ip ospf process" command, for this to take effect'];
  }),
  c(['config-router'], 'eigrp router-id <id|A.B.C.D|EIGRP router ID|ip>', (ctx, a) => {
    if (ctx.dev.eigrp) ctx.dev.eigrp.routerId = a.id;
  }),
  c(['config-router'], 'version <v|1-2|RIP version|num>', (ctx, a) => {
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.version = +a.v;
  }),
  c(['config-router'], 'no auto-summary', (ctx) => {
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.autoSummary = false;
    if (ctx.ses.routerProto === 'eigrp' && ctx.dev.eigrp) ctx.dev.eigrp.autoSummary = false;
  }),
  c(['config-router'], 'maximum-paths <n|1-32|Max equal-cost paths for ECMP|num>', (ctx, a) => {
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.maximumPaths = +a.n;
  }),
  c(['config-router'], 'distance <ad|1-255|Administrative distance|num>', (ctx, a) => {
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.distance = +a.ad;
  }),
  c(['config-router'], 'passive-interface default', (ctx) => {
    if (ctx.ses.routerProto === 'ospf' && ctx.dev.ospf) ctx.dev.ospf.passiveDefault = true;
  }),
  c(['config-router'], 'passive-interface <if...|IFACE|Interface to stop sending hellos/updates on>', (ctx, a) => {
    const n = normalizeIface(a.if.replace(/\s+/g, ''));
    if (!n) return ['% Invalid interface.'];
    const p = ctx.ses.routerProto;
    if (p === 'ospf' && ctx.dev.ospf && !ctx.dev.ospf.passive.includes(n)) ctx.dev.ospf.passive.push(n);
    if (p === 'rip' && ctx.dev.rip && !ctx.dev.rip.passive.includes(n)) ctx.dev.rip.passive.push(n);
    if (p === 'eigrp' && ctx.dev.eigrp && !ctx.dev.eigrp.passive.includes(n)) ctx.dev.eigrp.passive.push(n);
  }),
  c(['config-router'], 'no passive-interface <if...|IFACE|Interface to re-enable hellos on>', (ctx, a) => {
    const n = normalizeIface(a.if.replace(/\s+/g, ''));
    if (!n) return ['% Invalid interface.'];
    if (ctx.ses.routerProto === 'ospf' && ctx.dev.ospf) {
      ctx.dev.ospf.passive = ctx.dev.ospf.passive.filter((x) => x !== n);
      if (!ctx.dev.ospf.noPassive.includes(n)) ctx.dev.ospf.noPassive.push(n);
    }
  }),
  c(['config-router'], 'default-information originate', (ctx) => {
    if (ctx.ses.routerProto === 'ospf' && ctx.dev.ospf) ctx.dev.ospf.defaultInfo = true;
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.defaultInfo = true;
  }),
  c(['config-router'], 'auto-cost reference-bandwidth <mbps|1-4294967|Reference bandwidth in Mbps|num>', (ctx, a) => {
    if (ctx.ses.routerProto === 'ospf') ctx.dev.ospfRefBw = +a.mbps;
    return ['% OSPF: Reference bandwidth is changed.', '        Please ensure reference bandwidth is consistent across all routers.'];
  }),
  c(['config-router'], 'shutdown', (ctx) => {
    if (ctx.ses.routerProto === 'ospf' && ctx.dev.ospf) {
      ctx.dev.ospf.networks = [];
      return ['(OSPF process shut down — network statements cleared in this drill)'];
    }
  }),
  c(['config-if'], 'ip ospf <pid|1-65535|Process ID|num> area <area|0-4294967295|Area ID>', (ctx, a) =>
    eachIf(ctx, (i) => (i.ospf = { pid: +a.pid, area: a.area })),
  ),
  c(['config-if'], 'ip ospf cost <cost|1-65535|Manual OSPF interface cost|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.ospfCost = +a.cost)),
  ),
  c(['config-if'], 'ip ospf priority <pri|0-255|DR/BDR election priority (0 = never DR)|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.ospfPriority = +a.pri)),
  ),
  c(['config-if'], 'ip ospf hello-interval <s|1-65535|Hello interval seconds (must match neighbor)|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.ospfHello = +a.s)),
  ),
  c(['config-if'], 'ip ospf dead-interval <s|1-65535|Dead interval seconds (must match neighbor)|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.ospfDead = +a.s)),
  ),
  c(['config-if'], 'ip ospf authentication-key <pw|WORD|Simple OSPF authentication key>', (ctx, a) =>
    eachIf(ctx, (i) => (i.ospfAuthKey = a.pw)),
  ),
  c(['config-if'], 'ip ospf authentication', (ctx) => eachIf(ctx, (i) => (i.ospfAuth = true))),
  c(['config-if'], 'bandwidth <kbps|1-10000000|Bandwidth value for metric calc (does not change speed)|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.bandwidth = +a.kbps)),
  ),
  c(['priv'], 'clear ip ospf process', () => ['Reset ALL OSPF processes? [no]: yes']),
);
for (const t of ['point-to-point', 'broadcast']) {
  add(
    c(['config-if'], `ip ospf network ${t}`, (ctx) => eachIf(ctx, (i) => (i.ospfNetType = t))),
  );
}

// ---------- ACLs ----------
type SrcForm = 'any' | 'host' | 'wc';
const SRC_FORMS: SrcForm[] = ['any', 'host', 'wc'];

function srcToks(prefix: string, form: SrcForm) {
  switch (form) {
    case 'any':
      return [kw('any')];
    case 'host':
      return [kw('host'), p(`${prefix}ip`, 'A.B.C.D', `${prefix === 's' ? 'Source' : 'Destination'} host address`, 'ip')];
    case 'wc':
      return [
        p(`${prefix}ip`, 'A.B.C.D', `${prefix === 's' ? 'Source' : 'Destination'} network address`, 'ip'),
        p(`${prefix}wc`, 'A.B.C.D', 'Wildcard mask (inverse mask)', 'ip'),
      ];
  }
}
function renderAddr(prefix: string, form: SrcForm, a: Record<string, string>): string {
  if (form === 'any') return 'any';
  if (form === 'host') return `host ${a[`${prefix}ip`]}`;
  if (a[`${prefix}wc`] === '0.0.0.0') return `host ${a[`${prefix}ip`]}`;
  return `${a[`${prefix}ip`]} ${a[`${prefix}wc`]}`;
}

function ensureAcl(ctx: Ctx, id: string, type: 'standard' | 'extended', named: boolean) {
  if (!ctx.dev.acls[id]) ctx.dev.acls[id] = { id, type, named, entries: [] };
  return ctx.dev.acls[id];
}

for (const action of ['permit', 'deny'] as const) {
  // Standard numbered: access-list <1-99> permit|deny <src>
  for (const form of SRC_FORMS) {
    add({
      modes: ['config'],
      toks: [
        kw('access-list'),
        p('num', '1-99', 'Standard ACL number', (s) => V.num(s) && +s >= 1 && +s <= 99),
        kw(action),
        ...srcToks('s', form),
      ],
      apply: (ctx, a) => {
        const acl = ensureAcl(ctx, a.num, 'standard', false);
        acl.entries.push({ action, raw: `${action} ${renderAddr('s', form, a)}` });
      },
    });
    // Standard named entry (inside ip access-list standard mode)
    add({
      modes: ['config-std-nacl'],
      toks: [kw(action), ...srcToks('s', form)],
      apply: (ctx, a) => {
        const acl = ctx.ses.acl ? ctx.dev.acls[ctx.ses.acl] : undefined;
        acl?.entries.push({ action, raw: `${action} ${renderAddr('s', form, a)}` });
      },
    });
  }
  // Extended: protocol + src + dst [+ eq port]
  for (const proto of ['ip', 'tcp', 'udp', 'icmp']) {
    for (const sf of SRC_FORMS) {
      for (const df of SRC_FORMS) {
        const tailToks =
          proto === 'tcp' || proto === 'udp'
            ? [kw('eq', { optional: true }), p('port', '0-65535 or name', 'Destination port (e.g. 80, 443, www)', 'word', { optional: true })]
            : [];
        const build = (a: Record<string, string>, acl: ReturnType<typeof ensureAcl>) => {
          let raw = `${action} ${proto} ${renderAddr('s', sf, a)} ${renderAddr('d', df, a)}`;
          if (a.port) raw += ` eq ${canonPort(a.port)}`;
          acl.entries.push({ action, raw });
        };
        add({
          modes: ['config'],
          toks: [
            kw('access-list'),
            p('num', '100-199', 'Extended ACL number', (s) => V.num(s) && +s >= 100 && +s <= 199),
            kw(action),
            kw(proto),
            ...srcToks('s', sf),
            ...srcToks('d', df),
            ...tailToks,
          ],
          apply: (ctx, a) => build(a, ensureAcl(ctx, a.num, 'extended', false)),
        });
        add({
          modes: ['config-ext-nacl'],
          toks: [kw(action), kw(proto), ...srcToks('s', sf), ...srcToks('d', df), ...tailToks],
          apply: (ctx, a) => {
            const acl = ctx.ses.acl ? ctx.dev.acls[ctx.ses.acl] : undefined;
            if (acl) build(a, acl);
          },
        });
      }
    }
  }
}

add(
  c(['config'], 'ip access-list standard <name|WORD or number|Name of the standard ACL>', (ctx, a) => {
    ensureAcl(ctx, a.name, 'standard', true);
    ctx.ses.acl = a.name;
    ctx.ses.mode = 'config-std-nacl';
  }),
  c(['config'], 'ip access-list extended <name|WORD or number|Name of the extended ACL>', (ctx, a) => {
    ensureAcl(ctx, a.name, 'extended', true);
    ctx.ses.acl = a.name;
    ctx.ses.mode = 'config-ext-nacl';
  }),
  c(['config-if'], 'ip access-group <acl|WORD or number|ACL to apply> in', (ctx, a) =>
    eachIf(ctx, (i) => (i.aclIn = a.acl)),
  ),
  c(['config-if'], 'ip access-group <acl|WORD or number|ACL to apply> out', (ctx, a) =>
    eachIf(ctx, (i) => (i.aclOut = a.acl)),
  ),
);

// ---------- NAT ----------
add(
  c(['config-if'], 'ip nat inside', (ctx) => eachIf(ctx, (i) => (i.natInside = true))),
  c(['config-if'], 'ip nat outside', (ctx) => eachIf(ctx, (i) => (i.natOutside = true))),
  c(
    ['config'],
    'ip nat inside source static <local|A.B.C.D|Inside local address (the real/private IP)|ip> <global|A.B.C.D|Inside global address (the public IP)|ip>',
    (ctx, a) => {
      ctx.dev.nat.statics.push({ local: a.local, global: a.global });
    },
  ),
  c(
    ['config'],
    'ip nat pool <name|WORD|Pool name> <start|A.B.C.D|First address in pool|ip> <end|A.B.C.D|Last address in pool|ip> netmask <mask|A.B.C.D|Network mask|ip>',
    (ctx, a) => {
      ctx.dev.nat.pools[a.name] = { start: a.start, end: a.end, mask: a.mask };
    },
  ),
  c(
    ['config'],
    'ip nat inside source list <acl|WORD or number|ACL defining inside addresses> pool <pool|WORD|Pool of global addresses> [overload]',
    (ctx, a) => {
      ctx.dev.nat.dynamic.push({ acl: a.acl, pool: a.pool, overload: '_kwoverload' in a });
    },
  ),
  c(
    ['config'],
    'ip nat inside source list <acl|WORD or number|ACL defining inside addresses> interface <if...|IFACE|Interface whose address is shared (PAT)>',
    (ctx, a) => {
      // "overload" is typically typed at the end; accept it as part of the rest and strip
      const parts = a.if.trim().split(/\s+/);
      let overload = false;
      if (parts.length && 'overload'.startsWith(parts[parts.length - 1].toLowerCase())) {
        overload = true;
        parts.pop();
      }
      const n = normalizeIface(parts.join(''));
      if (!n) return ['% Invalid interface.'];
      ctx.dev.nat.dynamic.push({ acl: a.acl, iface: n, overload });
    },
  ),
);

// ---------- NTP ----------
add(
  c(['config'], 'ntp server <ip|A.B.C.D|NTP server to sync to|ip> [prefer]', (ctx, a) => {
    ctx.dev.ntp.servers.push({ ip: a.ip, prefer: '_kwprefer' in a });
  }),
  c(['config'], 'ntp master [stratum|1-15|Stratum to advertise (default 8)|num]', (ctx, a) => {
    ctx.dev.ntp.master = a.stratum ? +a.stratum : 8;
  }),
);

// ---------- SSH / users / passwords / lines ----------
add(
  c(['config'], 'ip domain-name <name|WORD|Domain name (needed for RSA keys)>', (ctx, a) => {
    ctx.dev.domainName = a.name;
  }),
  c(['config'], 'ip domain name <name|WORD|Domain name (needed for RSA keys)>', (ctx, a) => {
    ctx.dev.domainName = a.name;
  }),
  c(['config'], 'crypto key generate rsa', (ctx) => {
    if (!ctx.dev.domainName) return ['% Please define a domain-name first.'];
    ctx.dev.rsaKeyBits = 512;
    return [
      `The name for the keys will be: ${ctx.dev.name}.${ctx.dev.domainName}`,
      'How many bits in the modulus [512]: 512',
      '% Generating 512 bit RSA keys, keys will be non-exportable...[OK]',
      '(tip: use "crypto key generate rsa modulus 1024" or larger for SSHv2)',
    ];
  }),
  c(['config'], 'crypto key generate rsa modulus <bits|360-4096|Key size in bits|num>', (ctx, a) => {
    if (!ctx.dev.domainName) return ['% Please define a domain-name first.'];
    ctx.dev.rsaKeyBits = +a.bits;
    return [
      `The name for the keys will be: ${ctx.dev.name}.${ctx.dev.domainName}`,
      `% Generating ${a.bits} bit RSA keys, keys will be non-exportable...[OK]`,
    ];
  }),
  c(['config'], 'crypto key generate rsa general-keys modulus <bits|360-4096|Key size in bits|num>', (ctx, a) => {
    if (!ctx.dev.domainName) return ['% Please define a domain-name first.'];
    ctx.dev.rsaKeyBits = +a.bits;
    return [
      `The name for the keys will be: ${ctx.dev.name}.${ctx.dev.domainName}`,
      `% Generating ${a.bits} bit RSA keys, keys will be non-exportable...[OK]`,
    ];
  }),
  c(['config'], 'ip ssh version <v|1-2|SSH version to allow|num>', (ctx, a) => {
    ctx.dev.sshVersion = +a.v;
  }),
  c(['config'], 'username <user|WORD|Account name> secret <pw|WORD|Password (stored hashed)>', (ctx, a) => {
    ctx.dev.users[a.user] = { secret: a.pw };
  }),
  c(['config'], 'username <user|WORD|Account name> password <pw|WORD|Password (plaintext unless encrypted)>', (ctx, a) => {
    ctx.dev.users[a.user] = { password: a.pw };
  }),
  c(['config'], 'enable secret <pw|WORD|Privileged EXEC secret (hashed)>', (ctx, a) => {
    ctx.dev.enableSecret = a.pw;
  }),
  c(['config'], 'enable password <pw|WORD|Privileged EXEC password (legacy, plaintext)>', (ctx, a) => {
    ctx.dev.enablePassword = a.pw;
  }),
  c(['config'], 'service password-encryption', (ctx) => {
    ctx.dev.svcPwdEnc = true;
  }),
  c(['config'], 'line console <n|0|Console line number|num>', (ctx) => {
    ctx.ses.line = 'console';
    ctx.ses.mode = 'config-line';
  }),
  c(['config'], 'line vty <a|0-15|First line|num> <b|0-15|Last line|num>', (ctx) => {
    ctx.ses.line = 'vty';
    ctx.ses.mode = 'config-line';
  }),
  c(['config-line'], 'password <pw|WORD|Password for this line>', (ctx, a) => {
    if (ctx.ses.line) ctx.dev.lines[ctx.ses.line].password = a.pw;
  }),
  c(['config-line'], 'login', (ctx) => {
    if (ctx.ses.line) {
      ctx.dev.lines[ctx.ses.line].login = true;
      ctx.dev.lines[ctx.ses.line].loginLocal = false;
    }
  }),
  c(['config-line'], 'login local', (ctx) => {
    if (ctx.ses.line) {
      ctx.dev.lines[ctx.ses.line].loginLocal = true;
      ctx.dev.lines[ctx.ses.line].login = false;
    }
  }),
  c(['config-line'], 'exec-timeout <m|0-35791|Minutes|num> [s|0-59|Seconds|num]', () => {}),
);
for (const t of ['ssh', 'telnet', 'all', 'none']) {
  add(
    c(['config-line'], `transport input ${t}`, (ctx) => {
      if (ctx.ses.line) ctx.dev.lines[ctx.ses.line].transport = t;
    }),
  );
}

// ---------- Ping / PC commands / terminal ----------

function pingApply(ctx: Ctx, dst: string): string[] {
  const res = simulatePing({ devices: ctx.devices, links: ctx.links }, ctx.dev.id, dst);
  ctx.events.push({ from: ctx.dev.id, dst, success: res.success });
  if (ctx.dev.kind === 'pc') {
    const L = [`Pinging ${dst} with 32 bytes of data:`, ''];
    for (let k = 0; k < 4; k++) {
      L.push(
        res.code === 'ok'
          ? `Reply from ${dst}: bytes=32 time<1ms TTL=64`
          : res.code === 'denied'
            ? `Reply from gateway: Destination host unreachable.`
            : 'Request timed out.',
      );
    }
    L.push(
      '',
      `Ping statistics for ${dst}:`,
      res.success
        ? '    Packets: Sent = 4, Received = 4, Lost = 0 (0% loss)'
        : '    Packets: Sent = 4, Received = 0, Lost = 4 (100% loss)',
    );
    return L;
  }
  const marks = res.code === 'ok' ? '!!!!!' : res.code === 'denied' ? 'U.U.U' : '.....';
  return [
    'Type escape sequence to abort.',
    `Sending 5, 100-byte ICMP Echos to ${dst}, timeout is 2 seconds:`,
    marks,
    `Success rate is ${res.success ? 100 : 0} percent (${res.success ? 5 : 0}/5)`,
  ];
}

add(
  c(['user', 'priv'], 'ping <ip|A.B.C.D|Target IP address to ping|ip>', (ctx, a) => pingApply(ctx, a.ip)),
  c(['pc'], 'ping <ip|A.B.C.D|Target IP address to ping|ip>', (ctx, a) => pingApply(ctx, a.ip)),
  c(['pc'], 'ipconfig', (ctx) => {
    const e = pcNic(ctx.dev);
    return [
      `Ethernet adapter ${e?.name ?? 'GigabitEthernet0/0'}:`,
      `   IPv4 Address. . . . . . . . . . . : ${e?.ip?.addr ?? 'unassigned'}`,
      `   Subnet Mask . . . . . . . . . . . : ${e?.ip?.mask ?? '-'}`,
      `   Default Gateway . . . . . . . . . : ${ctx.dev.defaultGateway ?? '-'}`,
    ];
  }),
);

// `clear` / `cls`: drill-environment convenience, wipes the terminal scrollback.
// Not a real IOS command (real `clear` resets counters/tables) — help text says so.
const ALL_MODES: Mode[] = [...CONFIG_MODES, 'user', 'priv', 'pc'];
for (const w of ['clear', 'cls']) {
  add({
    modes: ALL_MODES,
    toks: [{ kind: 'kw', word: w, help: 'Clear this terminal screen (drill app only — not a real IOS command)' }],
    apply: (ctx) => {
      ctx.ses.buffer.length = 0;
    },
  });
}

// ---------- HSRP ----------
function stby(ctx: Ctx, fn: (s: NonNullable<IfaceState['standby']>) => void) {
  return eachIf(ctx, (i) => {
    i.standby ??= { groups: {} };
    fn(i.standby);
  });
}
function stbyGroup(ctx: Ctx, g: number, fn: (grp: { ip?: string; priority?: number; preempt?: boolean }) => void) {
  return stby(ctx, (s) => {
    s.groups[g] ??= {};
    fn(s.groups[g]);
  });
}
add(
  c(['config-if'], 'standby version <v|1-2|HSRP version|num>', (ctx, a) =>
    stby(ctx, (s) => (s.version = +a.v)),
  ),
  c(['config-if'], 'standby <g|0-4095|HSRP group number|num> ip <vip|A.B.C.D|Virtual IP shared by the routers|ip>', (ctx, a) =>
    stbyGroup(ctx, +a.g, (grp) => (grp.ip = a.vip)),
  ),
  c(['config-if'], 'standby <g|0-4095|HSRP group number|num> priority <pri|0-255|Higher priority wins the active role|num>', (ctx, a) =>
    stbyGroup(ctx, +a.g, (grp) => (grp.priority = +a.pri)),
  ),
  c(['config-if'], 'standby <g|0-4095|HSRP group number|num> preempt', (ctx, a) =>
    stbyGroup(ctx, +a.g, (grp) => (grp.preempt = true)),
  ),
);

// ---------- DHCP server ----------
add(
  c(['config'], 'ip dhcp excluded-address <low|A.B.C.D|First excluded address|ip> <high|A.B.C.D|Last excluded address|ip>', (ctx, a) => {
    ctx.dev.dhcpServer.excluded.push({ low: a.low, high: a.high });
  }),
  c(['config'], 'ip dhcp pool <name|WORD|Name for the DHCP pool>', (ctx, a) => {
    ctx.dev.dhcpServer.pools[a.name] ??= {};
    ctx.ses.dhcpPool = a.name;
    ctx.ses.mode = 'config-dhcp';
  }),
  c(['config-dhcp'], 'network <net|A.B.C.D|Subnet clients draw addresses from|ip> <mask|A.B.C.D|Subnet mask|ip>', (ctx, a) => {
    const p = ctx.ses.dhcpPool && ctx.dev.dhcpServer.pools[ctx.ses.dhcpPool];
    if (p) p.network = { net: a.net, mask: a.mask };
  }),
  c(['config-dhcp'], 'default-router <ip|A.B.C.D|Default gateway advertised to clients|ip>', (ctx, a) => {
    const p = ctx.ses.dhcpPool && ctx.dev.dhcpServer.pools[ctx.ses.dhcpPool];
    if (p) p.defaultRouter = a.ip;
  }),
  c(['config-dhcp'], 'dns-server <ip|A.B.C.D|DNS server advertised to clients|ip>', (ctx, a) => {
    const p = ctx.ses.dhcpPool && ctx.dev.dhcpServer.pools[ctx.ses.dhcpPool];
    if (p) p.dnsServer = a.ip;
  }),
  c(['config-dhcp'], 'domain-name <name|WORD|Domain name advertised to clients>', (ctx, a) => {
    const p = ctx.ses.dhcpPool && ctx.dev.dhcpServer.pools[ctx.ses.dhcpPool];
    if (p) p.domainName = a.name;
  }),
  c(['config-dhcp'], 'lease <d|0-365|Days|num> [h|0-23|Hours|num] [m|0-59|Minutes|num]', (ctx, a) => {
    const p = ctx.ses.dhcpPool && ctx.dev.dhcpServer.pools[ctx.ses.dhcpPool];
    if (p) p.lease = [a.d, a.h, a.m].filter((x) => x !== undefined).join(' ');
  }),
  c(['config-dhcp'], 'lease infinite', (ctx) => {
    const p = ctx.ses.dhcpPool && ctx.dev.dhcpServer.pools[ctx.ses.dhcpPool];
    if (p) p.lease = 'infinite';
  }),
);

// ---------- DNS ----------
add(
  c(['config'], 'ip dns server', (ctx) => {
    ctx.dev.dns.server = true;
  }),
  c(['config'], 'ip host <name|WORD|Hostname to map> <ip|A.B.C.D|Address for the host|ip>', (ctx, a) => {
    ctx.dev.dns.hosts[a.name] = a.ip;
  }),
  c(['config'], 'ip name-server <ip|A.B.C.D|Upstream DNS server for unknown names|ip>', (ctx, a) => {
    ctx.dev.dns.nameServer = a.ip;
  }),
  c(['config'], 'ip domain lookup', (ctx) => {
    ctx.dev.dns.lookup = true;
  }),
  c(['config'], 'no ip domain lookup', (ctx) => {
    ctx.dev.dns.lookup = false;
  }),
  c(['config'], 'ip domain-lookup', (ctx) => {
    ctx.dev.dns.lookup = true;
  }),
  c(['config'], 'no ip domain-lookup', (ctx) => {
    ctx.dev.dns.lookup = false;
  }),
);

// ---------- SNMP ----------
add(
  c(['config'], 'snmp-server contact <text...|LINE|Contact info for this device>', (ctx, a) => {
    ctx.dev.snmp.contact = a.text;
  }),
  c(['config'], 'snmp-server location <text...|LINE|Physical location of this device>', (ctx, a) => {
    ctx.dev.snmp.location = a.text;
  }),
  c(['config'], 'snmp-server community <str|WORD|Community string (acts as a password)> ro', (ctx, a) => {
    ctx.dev.snmp.communities.push({ str: a.str, mode: 'ro' });
  }),
  c(['config'], 'snmp-server community <str|WORD|Community string (acts as a password)> rw', (ctx, a) => {
    ctx.dev.snmp.communities.push({ str: a.str, mode: 'rw' });
  }),
  c(
    ['config'],
    'snmp-server host <ip|A.B.C.D|NMS to send notifications to|ip> version <v|1, 2c or 3|SNMP version|word> <comm|WORD|Community string>',
    (ctx, a) => {
      ctx.dev.snmp.hosts.push({ ip: a.ip, version: a.v, community: a.comm });
    },
  ),
  c(['config'], 'snmp-server enable traps <what...|LINE|Trap types, e.g. "snmp linkdown linkup" or "config">', (ctx, a) => {
    ctx.dev.snmp.traps.push(a.what);
  }),
);

// ---------- Syslog ----------
const LOG_LEVELS = ['emergencies', 'alerts', 'critical', 'errors', 'warnings', 'notifications', 'informational', 'debugging'];
const logLevel = (s: string) => LOG_LEVELS.find((l) => l.startsWith(s.toLowerCase())) ?? (V.num(s) ? LOG_LEVELS[+s] : undefined);
add(
  c(['config'], 'logging console <level|0-7 or name|Severity level for console messages>', (ctx, a) => {
    const l = logLevel(a.level);
    if (!l) return ['% Invalid logging level.'];
    ctx.dev.syslog.console = l;
  }),
  c(['config'], 'logging monitor <level|0-7 or name|Severity level for VTY (Telnet/SSH) messages>', (ctx, a) => {
    const l = logLevel(a.level);
    if (!l) return ['% Invalid logging level.'];
    ctx.dev.syslog.monitor = l;
  }),
  c(['config'], 'logging buffered <level|0-7 or name|Severity level kept in the RAM buffer>', (ctx, a) => {
    const l = logLevel(a.level);
    if (!l) return ['% Invalid logging level.'];
    ctx.dev.syslog.buffered = l;
  }),
  c(['config'], 'logging trap <level|0-7 or name|Severity level sent to external servers>', (ctx, a) => {
    const l = logLevel(a.level);
    if (!l) return ['% Invalid logging level.'];
    ctx.dev.syslog.trap = l;
  }),
  c(['config'], 'logging <ip|A.B.C.D|External Syslog server|ip>', (ctx, a) => {
    if (!ctx.dev.syslog.hosts.includes(a.ip)) ctx.dev.syslog.hosts.push(a.ip);
  }),
  c(['config'], 'logging host <ip|A.B.C.D|External Syslog server|ip>', (ctx, a) => {
    if (!ctx.dev.syslog.hosts.includes(a.ip)) ctx.dev.syslog.hosts.push(a.ip);
  }),
  c(['config'], 'service timestamps log datetime', (ctx) => {
    ctx.dev.syslog.timestamps = 'datetime';
  }),
  c(['config'], 'service timestamps log uptime', (ctx) => {
    ctx.dev.syslog.timestamps = 'uptime';
  }),
  c(['config'], 'service sequence-numbers', (ctx) => {
    ctx.dev.syslog.sequence = true;
  }),
  c(['config-line'], 'logging synchronous', (ctx) => {
    if (ctx.ses.line) ctx.dev.lines[ctx.ses.line].synchronous = true;
  }),
  c(['priv'], 'terminal monitor', (ctx) => {
    ctx.dev.termMonitor = true;
  }),
);

// ---------- VTP / DTP extras ----------
for (const m of ['server', 'client', 'transparent']) {
  add(
    c(['config'], `vtp mode ${m}`, (ctx) => {
      ctx.dev.vtp.mode = m;
      return [`Setting device to VTP ${m.toUpperCase()} mode.`];
    }),
  );
}
add(
  c(['config'], 'vtp domain <name|WORD|VTP domain name>', (ctx, a) => {
    ctx.dev.vtp.domain = a.name;
    return [`Changing VTP domain name to ${a.name}`];
  }),
  c(['config'], 'vtp version <v|1-3|VTP version|num>', (ctx, a) => {
    ctx.dev.vtp.version = +a.v;
  }),
  c(['config-if'], 'switchport nonegotiate', (ctx) => eachIf(ctx, (i) => (i.nonegotiate = true))),
);
for (const m of ['rapid-pvst', 'pvst', 'mst']) {
  add(
    c(['config'], `spanning-tree mode ${m}`, (ctx) => {
      ctx.dev.stpMode = m;
    }),
  );
}

// ---------- GRE tunnels ----------
add(
  c(['config-if'], 'tunnel source <if...|IFACE|Interface whose IP becomes the outer source>', (ctx, a) => {
    const n = normalizeIface(a.if.replace(/\s+/g, ''));
    if (!n) return ['% Invalid interface.'];
    return eachIf(ctx, (i) => (i.tunnelSource = n));
  }),
  c(['config-if'], 'tunnel destination <ip|A.B.C.D|Remote router tunnel source IP|ip>', (ctx, a) =>
    eachIf(ctx, (i) => (i.tunnelDest = a.ip)),
  ),
);

// ---------- File management / IOS upgrade ----------
add(
  c(['priv'], 'show flash', (ctx) => {
    const L = ['-#- --length-- -----date/time------ path'];
    ctx.dev.flash.files.forEach((f, i) => L.push(`${i + 1}   99887766   Jul 15 2026 00:00:00 ${f}`));
    L.push('', '255012864 bytes available');
    return L;
  }),
  c(['priv'], 'show file systems', () => [
    'File Systems:',
    '     Size(b)     Free(b)      Type  Flags  Prefixes',
    '*  256487424   255012864      disk     rw   flash:',
    '      262136      253898     nvram     rw   nvram:',
    '           -           -    opaque     rw   system:',
    '           -           -   network     rw   tftp: ftp:',
  ]),
  c(['priv'], 'copy tftp: flash:', (ctx) => {
    const file = `c2900-universalk9-mz.SPA.158-3.M2.bin`;
    if (!ctx.dev.flash.files.includes(file)) ctx.dev.flash.files.push(file);
    return [
      'Address or name of remote host []? 10.99.99.100',
      `Source filename []? ${file}`,
      `Destination filename [${file}]?`,
      'Accessing tftp://10.99.99.100/... Loading !!!!!!!!!!!!!!!!!!',
      `[OK - 99887766 bytes]`,
    ];
  }),
  c(['priv'], 'copy ftp: flash:', (ctx) => {
    if (!ctx.dev.ftpUser || !ctx.dev.ftpPass) {
      return ['%Error opening ftp://... (Incorrect Login/Password) — set ip ftp username/password first'];
    }
    const file = `c2900-universalk9-mz.SPA.158-3.M2.bin`;
    if (!ctx.dev.flash.files.includes(file)) ctx.dev.flash.files.push(file);
    return ['Accessing ftp://10.99.99.100/... Loading !!!!!!!!!!!!!!!!!!', `[OK - 99887766 bytes]`];
  }),
  c(['config'], 'ip ftp username <name|WORD|Username for FTP transfers>', (ctx, a) => {
    ctx.dev.ftpUser = a.name;
  }),
  c(['config'], 'ip ftp password <pw|WORD|Password for FTP transfers>', (ctx, a) => {
    ctx.dev.ftpPass = a.pw;
  }),
  c(['config'], 'boot system <file...|flash:FILENAME|IOS image to boot (e.g. flash:c2900-...bin)>', (ctx, a) => {
    ctx.dev.flash.bootSystem = a.file.replace(/^flash:/, '');
  }),
  c(['priv'], 'delete <file...|flash:FILENAME|File to delete from flash>', (ctx, a) => {
    const f = a.file.replace(/^flash:/, '');
    if (!ctx.dev.flash.files.includes(f)) return [`%Error deleting flash:${f} (No such file)`];
    ctx.dev.flash.files = ctx.dev.flash.files.filter((x) => x !== f);
    return [`Delete filename [${f}]?`, `Delete flash:${f}? [confirm]`];
  }),
  c(['priv'], 'reload', (ctx) => {
    if (ctx.dev.flash.bootSystem && ctx.dev.flash.files.includes(ctx.dev.flash.bootSystem)) {
      ctx.dev.flash.running = ctx.dev.flash.bootSystem;
    } else if (ctx.dev.flash.files.length) {
      ctx.dev.flash.running = ctx.dev.flash.files[0];
    }
    return ['Proceed with reload? [confirm]', '', '(device restarts — running image is now ' + ctx.dev.flash.running + ')'];
  }),
);

// ---------- NAT extras ----------
add(
  c(
    ['config'],
    'ip nat pool <name|WORD|Pool name> <start|A.B.C.D|First address|ip> <end|A.B.C.D|Last address|ip> prefix-length <len|1-32|Prefix length|num>',
    (ctx, a) => {
      const bits = +a.len;
      const maskInt = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      const mask = [maskInt >>> 24, (maskInt >>> 16) & 255, (maskInt >>> 8) & 255, maskInt & 255].join('.');
      ctx.dev.nat.pools[a.name] = { start: a.start, end: a.end, mask };
    },
  ),
  c(['priv'], 'clear ip nat translation *', () => ['(dynamic translations cleared)']),
);

// ---------- Port security aging / errdisable ----------
add(
  c(['config-if'], 'switchport port-security aging time <min|1-1440|Aging time in minutes|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.portSecAging = { ...i.portSecAging, time: +a.min })),
  ),
  c(['config-if'], 'switchport port-security aging type absolute', (ctx) =>
    eachIf(ctx, (i) => (i.portSecAging = { ...i.portSecAging, type: 'absolute' })),
  ),
  c(['config-if'], 'switchport port-security aging type inactivity', (ctx) =>
    eachIf(ctx, (i) => (i.portSecAging = { ...i.portSecAging, type: 'inactivity' })),
  ),
  c(['config-if'], 'switchport port-security aging static', (ctx) =>
    eachIf(ctx, (i) => (i.portSecAging = { ...i.portSecAging, static: true })),
  ),
  c(['config'], 'errdisable recovery cause <cause|WORD|Err-disable cause to auto-recover, e.g. psecure-violation, bpduguard, dhcp-rate-limit, arp-inspection>', (ctx, a) => {
    if (!ctx.dev.errdisable.causes.includes(a.cause)) ctx.dev.errdisable.causes.push(a.cause);
  }),
  c(['config'], 'errdisable recovery interval <s|30-86400|Recovery timer seconds|num>', (ctx, a) => {
    ctx.dev.errdisable.interval = +a.s;
  }),
);

// ---------- DHCP snooping / DAI extras ----------
add(
  c(['config-if'], 'ip dhcp snooping limit rate <pps|1-2048|Max DHCP packets per second|num>', (ctx, a) =>
    eachIf(ctx, (i) => (i.snoopRate = +a.pps)),
  ),
  c(['config'], 'no ip dhcp snooping information option', (ctx) => {
    ctx.dev.snooping.option82 = false;
  }),
  c(['config'], 'ip dhcp snooping information option', (ctx) => {
    ctx.dev.snooping.option82 = true;
  }),
  c(['config-if'], 'ip arp inspection limit rate <pps|1-2048|Max ARP packets per second|num> [burst] [interval] [s|1-15|Burst seconds|num]', (ctx, a) =>
    eachIf(ctx, (i) => (i.daiRate = { pps: +a.pps, burst: a.s ? +a.s : undefined })),
  ),
  c(['config'], 'arp access-list <name|WORD|Name for the ARP ACL>', (ctx, a) => {
    ctx.dev.arpAcls[a.name] ??= [];
    ctx.ses.arpAcl = a.name;
    ctx.ses.mode = 'config-arp-nacl';
  }),
  c(
    ['config-arp-nacl'],
    'permit ip host <ip|A.B.C.D|Static host IP|ip> mac host <mac|H.H.H|Host MAC address|word>',
    (ctx, a) => {
      if (ctx.ses.arpAcl) ctx.dev.arpAcls[ctx.ses.arpAcl].push({ ip: a.ip, mac: a.mac });
    },
  ),
  c(['config'], 'ip arp inspection filter <acl|WORD|ARP ACL to apply> vlan <v|1-4094|VLAN|num>', (ctx, a) => {
    ctx.dev.dai.filters.push({ acl: a.acl, vlan: +a.v });
  }),
);
for (const v of ['dst-mac', 'ip', 'src-mac']) {
  add(
    c(['config'], `ip arp inspection validate ${v}`, (ctx) => {
      if (!ctx.dev.dai.validate.includes(v)) ctx.dev.dai.validate.push(v);
    }),
  );
}

// ---------- PoE policing ----------
add(
  c(['config-if'], 'power inline police', (ctx) => eachIf(ctx, (i) => (i.poePolice = 'err-disable'))),
  c(['config-if'], 'power inline police action err-disable', (ctx) =>
    eachIf(ctx, (i) => (i.poePolice = 'err-disable')),
  ),
  c(['config-if'], 'power inline police action log', (ctx) => eachIf(ctx, (i) => (i.poePolice = 'log'))),
);

// ---------- Sandbox cabling (drill-app meta-commands) ----------

const VIRTUAL_IF = /^(Vlan|Port-channel|Tunnel|Loopback)/;

add(
  {
    modes: ['user', 'priv', 'pc'],
    toks: [
      { kind: 'kw', word: 'connect', help: 'Cable an interface on THIS device to another device (Sandbox only — not an IOS command)' },
      { kind: 'kw', word: 'available', help: 'List this device\'s physical ports and what they are cabled to' },
    ],
    apply: (ctx) => {
      if (!ctx.sandbox) return ['% connect is only available in Sandbox mode.'];
      const L = [`Ports on ${ctx.dev.name}:`];
      for (const i of Object.values(ctx.dev.interfaces)) {
        if (VIRTUAL_IF.test(i.name)) continue;
        const link = ctx.links.find(
          (l) => (l.a[0] === ctx.dev.id && l.a[1] === i.name) || (l.b[0] === ctx.dev.id && l.b[1] === i.name),
        );
        if (link) {
          const [pd, pif] = link.a[0] === ctx.dev.id ? link.b : link.a;
          const peer = ctx.devices[pd];
          L.push(`  ${i.name.padEnd(24)}connected to ${peer?.name ?? pd} ${pif}`);
        } else {
          L.push(`  ${i.name.padEnd(24)}free`);
        }
      }
      return L;
    },
  },
  {
    modes: ['user', 'priv', 'pc'],
    toks: [
      { kind: 'kw', word: 'connect', help: 'Cable an interface on THIS device to another device (Sandbox only — not an IOS command)' },
      { kind: 'param', word: 'lif', placeholder: 'LOCAL-IF', help: 'Interface on this device, e.g. g0/0', validate: V.word },
      { kind: 'param', word: 'peer', placeholder: 'DEVICE', help: 'Name of the device to connect to, e.g. SW1', validate: V.word },
      { kind: 'param', word: 'pif', placeholder: 'THEIR-IF', help: "Interface on the other device, e.g. g0/1", validate: V.word },
    ],
    apply: (ctx, a) => {
      if (!ctx.sandbox) return ['% connect is only available in Sandbox mode.'];
      const lif = normalizeIface(a.lif);
      if (!lif || !ctx.dev.interfaces[lif]) return [`% No such interface here: ${a.lif}`];
      const peer = Object.values(ctx.devices).find((d) => d.id.toLowerCase() === a.peer.toLowerCase() || d.name.toLowerCase() === a.peer.toLowerCase());
      if (!peer) return [`% No such device: ${a.peer}`];
      if (peer.id === ctx.dev.id) return ['% Cannot cable a device to itself.'];
      const pif = normalizeIface(a.pif);
      if (!pif || !peer.interfaces[pif]) return [`% ${peer.name} has no interface ${a.pif}`];
      const used = (dev: string, ifn: string) =>
        ctx.links.some((l) => (l.a[0] === dev && l.a[1] === ifn) || (l.b[0] === dev && l.b[1] === ifn));
      if (used(ctx.dev.id, lif)) return [`% ${lif} is already cabled — "disconnect ${a.lif}" first.`];
      if (used(peer.id, pif)) return [`% ${peer.name} ${pif} is already cabled.`];
      ctx.links.push({ a: [ctx.dev.id, lif], b: [peer.id, pif] });
      ctx.onTopologyChange?.();
      return [`%LINK: ${ctx.dev.name} ${lif} <--> ${peer.name} ${pif} connected`];
    },
  },
  {
    modes: ['user', 'priv', 'pc'],
    toks: [
      { kind: 'kw', word: 'disconnect', help: 'Unplug the cable on an interface of THIS device (Sandbox only — not an IOS command)' },
      { kind: 'param', word: 'lif', placeholder: 'LOCAL-IF', help: 'Interface on this device, e.g. g0/0', validate: V.word },
    ],
    apply: (ctx, a) => {
      if (!ctx.sandbox) return ['% disconnect is only available in Sandbox mode.'];
      const lif = normalizeIface(a.lif);
      if (!lif) return [`% No such interface: ${a.lif}`];
      const idx = ctx.links.findIndex(
        (l) => (l.a[0] === ctx.dev.id && l.a[1] === lif) || (l.b[0] === ctx.dev.id && l.b[1] === lif),
      );
      if (idx === -1) return [`% Nothing is cabled to ${lif}.`];
      ctx.links.splice(idx, 1);
      ctx.onTopologyChange?.();
      return [`%LINK: ${lif} disconnected`];
    },
  },
);

// PC static addressing (Packet-Tracer-style; mainly for sandbox hosts)
add(
  c(['pc'], 'ip address <ip|A.B.C.D|This PC\'s IP address|ip> <mask|A.B.C.D|Subnet mask|ip>', (ctx, a) => {
    const e = pcNic(ctx.dev);
    if (e) {
      e.ip = { addr: a.ip, mask: a.mask };
      e.shutdown = false;
    }
  }),
  c(['pc'], 'gateway <ip|A.B.C.D|Default gateway for this PC|ip>', (ctx, a) => {
    ctx.dev.defaultGateway = a.ip;
  }),
);

// ---------- access-class / clock / NTP extras ----------
add(
  c(['config-line'], 'access-class <acl|WORD or number|ACL restricting who may connect> in', (ctx, a) => {
    if (ctx.ses.line) ctx.dev.lines[ctx.ses.line].accessClass = a.acl;
  }),
  c(['config'], 'clock timezone <tz...|NAME OFFSET|Timezone name and UTC offset, e.g. EST -5>', (ctx, a) => {
    ctx.dev.clockTimezone = a.tz;
  }),
  c(['config'], 'ntp update-calendar', (ctx) => {
    ctx.dev.ntpUpdateCalendar = true;
  }),
  c(['priv'], 'clock set <t...|hh:mm:ss day month year|Manually set the software clock>', () => []),
);
