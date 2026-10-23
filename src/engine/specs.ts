import { c, kw, p } from './dsl';
import type { Acl, AclEntry, Ctx, DeviceState, IfaceState, LineState, Mode, Spec } from './types';
import {
  normalizeIface,
  parseRange,
  expandVlanList,
  compressVlanList,
  V,
  maskContiguous,
  maskBits,
  netOf,
  broadcastOf,
  hex8,
  ipInt,
  intIp,
  v6Expand,
  v6Normalize,
  ifaceMac,
} from './net';
import { makeIface, pcNic } from './device';
import {
  simulatePing,
  isSubif,
  parentOf,
  isPhysical,
  isPo,
  isLogical,
  sameSubnet,
  stpRootFor,
  dhcpRequest,
  type World,
} from './topology';
import { startEnable, logout, startReload, saveConfig } from './session';

export const CONFIG_MODES: Mode[] = [
  'config',
  'config-if',
  'config-subif',
  'config-vlan',
  'config-line',
  'config-router',
  'config-std-nacl',
  'config-ext-nacl',
  'config-dhcp',
  'config-arp-nacl',
];
const SUBMODES = CONFIG_MODES.filter((m) => m !== 'config');
const IF: Mode[] = ['config-if'];

const world = (ctx: Ctx): World => ({ devices: ctx.devices, links: ctx.links });

function eachIf(ctx: Ctx, fn: (i: IfaceState) => string[] | void): string[] | void {
  if (!ctx.ses.ifaces.length) return ['% No interface selected.'];
  for (const n of ctx.ses.ifaces) {
    const i = ctx.dev.interfaces[n];
    if (!i) continue;
    const err = fn(i);
    if (err?.length) return err;
  }
}

function eachLine(ctx: Ctx, fn: (l: LineState) => void): void {
  const sel = ctx.ses.line;
  if (!sel) return;
  if (sel.kind === 'console') fn(ctx.dev.lines.console);
  else for (let n = sel.a; n <= sel.b; n++) fn(ctx.dev.lines.vty[n]);
}

/** Store an accepted-but-unsimulated command verbatim (replacing an earlier one with the same key words). */
function setExtra(list: string[], line: string, keyWords: number) {
  const key = line.split(/\s+/).slice(0, keyWords).join(' ');
  const k = list.findIndex((x) => x.split(/\s+/).slice(0, keyWords).join(' ') === key);
  if (k >= 0) list[k] = line;
  else list.push(line);
}
function delExtra(list: string[], prefix: string) {
  for (let k = list.length - 1; k >= 0; k--) if (list[k] === prefix || list[k].startsWith(prefix + ' ')) list.splice(k, 1);
}

const PORT_NAMES: Record<string, string> = {
  www: '80', http: '80', https: '443', telnet: '23', ftp: '21', 'ftp-data': '20',
  ssh: '22', domain: '53', smtp: '25', pop3: '110', ntp: '123', snmp: '161',
  tftp: '69', bootps: '67', bootpc: '68',
};
const canonPort = (s: string) => PORT_NAMES[s.toLowerCase()] ?? s;

export const SPECS: Spec[] = [];
const add = (...s: Spec[]) => SPECS.push(...s);

// ================= Mode navigation & config management =================
add(
  c(['user', 'priv'], 'enable', (ctx) => startEnable(ctx)),
  c(['priv'], 'disable', (ctx) => {
    ctx.ses.mode = 'user';
  }),
  c(['priv'], 'configure terminal', (ctx) => {
    ctx.ses.mode = 'config';
    return ['Enter configuration commands, one per line.  End with CNTL/Z.'];
  }),
  c(['user', 'priv'], 'exit', (ctx) => logout(ctx)),
  c(['user', 'priv'], 'logout', (ctx) => logout(ctx)),
  c(['config'], 'exit', (ctx) => {
    ctx.ses.mode = 'priv';
  }),
  c(SUBMODES, 'exit', (ctx) => {
    ctx.ses.mode = 'config';
    ctx.ses.ifaces = [];
    ctx.ses.ifRange = false;
    ctx.ses.line = undefined;
  }),
  c(CONFIG_MODES, 'end', (ctx) => {
    ctx.ses.mode = 'priv';
    ctx.ses.ifaces = [];
    ctx.ses.ifRange = false;
  }),
  c(['priv'], 'copy running-config startup-config', (ctx) => {
    ctx.ses.pending = { kind: 'filename', prompt: 'Destination filename [startup-config]? ' };
  }),
  c(['priv'], 'write [memory]', (ctx) => {
    saveConfig(ctx.dev);
    return ['Building configuration...', '[OK]'];
  }),
  c(['priv'], 'write erase', (ctx) => {
    ctx.ses.pending = {
      kind: 'confirm',
      prompt: 'Erasing the nvram filesystem will remove all configuration files! Continue? [confirm]',
      action: 'erase-start',
    };
  }),
  c(['priv'], 'erase startup-config', (ctx) => {
    ctx.ses.pending = {
      kind: 'confirm',
      prompt: 'Erasing the nvram filesystem will remove all configuration files! Continue? [confirm]',
      action: 'erase-start',
    };
  }),
  c(['priv'], 'reload', (ctx) => startReload(ctx)),
  c(['user', 'priv'], 'terminal length <n|0-512|Lines per screen (0 = no paging)|num>', () => {}),
  c(['priv'], 'terminal monitor', (ctx) => {
    ctx.dev.termMonitor = true;
  }),
  c(['priv'], 'terminal no monitor', (ctx) => {
    ctx.dev.termMonitor = false;
  }),
);

// `clear` / `cls`: drill-environment convenience — wipes the terminal scrollback.
// (Real IOS `clear` resets counters/tables; `?` help says so.)
for (const w of ['clear', 'cls']) {
  add({
    modes: [...CONFIG_MODES, 'user', 'priv', 'pc'],
    toks: [{ kind: 'kw', word: w, help: 'Clear this terminal screen (drill app only — real IOS "clear" resets counters)' }],
    apply: (ctx) => {
      ctx.ses.buffer.length = 0;
    },
    exam: false,
  });
}

// ================= Global basics =================
const VIRTUAL = /^(Port-channel|Vlan|Loopback|Tunnel)/;

function enterInterface(ctx: Ctx, n: string): string[] | void {
  const d = ctx.dev;
  if (!d.interfaces[n]) {
    if (isSubif(n)) {
      const parent = d.interfaces[parentOf(n)];
      if (!parent || d.kind !== 'router') return ['% Invalid interface type and number — subinterfaces need a router port, e.g. g0/0.10'];
      d.interfaces[n] = { ...makeIface(n, 'router'), shutdown: false };
    } else if (VIRTUAL.test(n)) {
      if (n.startsWith('Vlan') && d.kind !== 'switch') return [`% ${n}: SVIs exist on switches — on a router use subinterfaces (g0/0.10)`];
      d.interfaces[n] = { ...makeIface(n, d.kind), shutdown: n.startsWith('Vlan') ? false : false };
    } else {
      return [`% Invalid interface: ${n} does not exist on this ${d.kind}.`];
    }
  }
  ctx.ses.ifaces = [n];
  ctx.ses.ifRange = false;
  ctx.ses.mode = isSubif(n) ? 'config-subif' : 'config-if';
}

add(
  c(['config'], 'hostname <name|WORD|New hostname for the device>', (ctx, a) => {
    if (!/^[A-Za-z]/.test(a.name)) return ['% Hostname contains one or more illegal characters.'];
    ctx.dev.name = a.name;
  }),
  c(['config'], 'no hostname', (ctx) => {
    ctx.dev.name = ctx.dev.kind === 'switch' ? 'Switch' : 'Router';
  }),
  c(['config'], 'banner motd <text...|LINE|c banner-text c, where c is a delimiting character>', (ctx, a) => {
    const t = a.text.trim();
    const delim = t[0];
    const end = t.indexOf(delim, 1);
    if (end < 0) return ['% Banner must start and end with the same delimiter, e.g. banner motd #Authorized access only#'];
    ctx.dev.banner = t.slice(1, end);
  }),
  c(['config'], 'no banner motd', (ctx) => {
    ctx.dev.banner = undefined;
  }),
  c(['config'], 'interface <if...|IFACE|Interface, e.g. g0/0, g0/0.10, vlan 10, loopback 0>', (ctx, a) => {
    if (/^range\b/i.test(a.if)) return ['% Incomplete command.'];
    const n = normalizeIface(a.if.replace(/\s+/g, ''));
    if (!n) return ["% Invalid input detected — try e.g. 'interface g0/0'."];
    return enterInterface(ctx, n);
  }),
  c(['config'], 'interface range <range...|IFACE - IFACE|Interface range, e.g. f0/1 - 3, g0/1>', (ctx, a) => {
    const list = parseRange(a.range);
    if (!list) return ['% Invalid interface range — use e.g. f0/1 - 3'];
    for (const n of list) {
      if (!ctx.dev.interfaces[n]) return [`% Interface ${n} does not exist on this device.`];
    }
    ctx.ses.ifaces = list;
    ctx.ses.ifRange = true;
    ctx.ses.mode = 'config-if';
  }),
  c(['config'], 'no interface <if...|IFACE|Logical interface to delete (loopback, vlan, port-channel, subinterface)>', (ctx, a) => {
    const n = normalizeIface(a.if.replace(/\s+/g, ''));
    if (!n || !ctx.dev.interfaces[n]) return ['% Invalid interface.'];
    if (!VIRTUAL.test(n) && !isSubif(n)) return ['% Physical interfaces cannot be removed (use "default interface" to reset one).'];
    if (n === 'Vlan1') return ['% Interface Vlan1 cannot be removed.'];
    delete ctx.dev.interfaces[n];
    if (isPo(n)) {
      for (const i of Object.values(ctx.dev.interfaces)) if (i.channelGroup?.id === +n.slice(12)) i.channelGroup = undefined;
    }
  }),
  c(['config'], 'default interface <if...|IFACE|Interface to reset to factory defaults>', (ctx, a) => {
    const n = normalizeIface(a.if.replace(/\s+/g, ''));
    const i = n ? ctx.dev.interfaces[n] : undefined;
    if (!n || !i) return ['% Invalid interface.'];
    const fresh = makeIface(n, ctx.dev.kind);
    if (isSubif(n) || n.startsWith('Loopback')) fresh.shutdown = false;
    ctx.dev.interfaces[n] = { ...fresh, stub: i.stub };
    return [`Interface ${n} set to default configuration`];
  }),
  c(['config'], 'vlan <list|1-4094|VLAN ID(s) to create/edit, e.g. 10 or 10,20,30|vlist>', (ctx, a) => {
    const ids = expandVlanList(a.list);
    for (const id of ids) {
      if (!ctx.dev.vlans[id]) ctx.dev.vlans[id] = { id, name: `VLAN${String(id).padStart(4, '0')}` };
    }
    ctx.ses.vlanId = ids.length === 1 ? ids[0] : undefined;
    ctx.ses.mode = 'config-vlan';
  }),
  c(['config'], 'no vlan <list|1-4094|VLAN ID(s) to delete|vlist>', (ctx, a) => {
    for (const id of expandVlanList(a.list)) {
      if (id === 1 || (id >= 1002 && id <= 1005)) return [`Default VLAN ${id} may not be deleted.`];
      delete ctx.dev.vlans[id];
    }
  }),
  c(['config-vlan'], 'name <name|WORD|ASCII name for the VLAN (no spaces)>', (ctx, a) => {
    const id = ctx.ses.vlanId;
    if (id === undefined) return ['% Applying a name to multiple VLANs is not permitted'];
    if (id === 1 || (id >= 1002 && id <= 1005)) return [`Default VLAN ${id} may not have its name changed.`];
    ctx.dev.vlans[id].name = a.name;
  }),
  c(['config-vlan'], 'no name', (ctx) => {
    const id = ctx.ses.vlanId;
    if (id && ctx.dev.vlans[id] && id !== 1) ctx.dev.vlans[id].name = `VLAN${String(id).padStart(4, '0')}`;
  }),
  c(['config'], 'ip default-gateway <gw|A.B.C.D|Default gateway (used when IP routing is off)|ip>', (ctx, a) => {
    ctx.dev.defaultGateway = a.gw;
  }),
  c(['config'], 'no ip default-gateway', (ctx) => {
    ctx.dev.defaultGateway = undefined;
  }),
  c(['config'], 'ip routing', (ctx) => {
    ctx.dev.ipRouting = true;
  }),
  c(['config'], 'no ip routing', (ctx) => {
    ctx.dev.ipRouting = false;
  }),
);

// ================= Interface: IPv4 & basics =================
function checkIp(ctx: Ctx, i: IfaceState, addr: string, mask: string): string | null {
  if (!maskContiguous(mask) || mask === '0.0.0.0') return `Bad mask 0x${hex8(ipInt(mask))} for address ${addr}`;
  const bits = maskBits(mask);
  if (bits === 32 && !i.name.startsWith('Loopback')) return `Bad mask /32 for address ${addr}`;
  if (bits <= 30 && (addr === netOf(addr, mask) || addr === broadcastOf(addr, mask))) return `Bad mask /${bits} for address ${addr}`;
  for (const o of Object.values(ctx.dev.interfaces)) {
    if (o.name === i.name || !o.ip) continue;
    const shorter = maskBits(o.ip.mask) < bits ? o.ip.mask : mask;
    if (sameSubnet(addr, o.ip.addr, shorter)) return `% ${netOf(addr, mask)} overlaps with ${o.name}`;
  }
  return null;
}

add(
  c(IF, 'ip address <ip|A.B.C.D|IP address|ip> <mask|A.B.C.D|Subnet mask|ip>', (ctx, a) =>
    eachIf(ctx, (i) => {
      const err = checkIp(ctx, i, a.ip, a.mask);
      if (err) return [err];
      i.ip = { addr: a.ip, mask: a.mask };
      i.dhcp = false;
    }),
  ),
  c(IF, 'ip address dhcp', (ctx) =>
    eachIf(ctx, (i) => {
      i.dhcp = true;
      i.ip = undefined;
    }),
  ),
  c(IF, 'no ip address [ip|A.B.C.D|Address to remove|ip] [mask|A.B.C.D|Mask|ip]', (ctx) =>
    eachIf(ctx, (i) => {
      i.ip = undefined;
      i.dhcp = false;
    }),
  ),
  c(IF, 'shutdown', (ctx) =>
    eachIf(ctx, (i) => {
      i.shutdown = true;
      i.errdisabled = undefined; // shut / no shut is how you recover an err-disabled port
    }),
  ),
  c(IF, 'no shutdown', (ctx) => eachIf(ctx, (i) => void (i.shutdown = false))),
  c(IF, 'description <text...|LINE|Up to 240 characters describing this interface>', (ctx, a) =>
    eachIf(ctx, (i) => void (i.description = a.text)),
  ),
  c(IF, 'no description', (ctx) => eachIf(ctx, (i) => void (i.description = undefined))),
  c(IF, 'ip helper-address <ip|A.B.C.D|DHCP server to relay broadcasts to|ip>', (ctx, a) =>
    eachIf(ctx, (i) => {
      if (!i.helpers.includes(a.ip)) i.helpers.push(a.ip);
    }),
  ),
  c(IF, 'no ip helper-address [ip|A.B.C.D|Helper to remove|ip]', (ctx, a) =>
    eachIf(ctx, (i) => void (i.helpers = a.ip ? i.helpers.filter((h) => h !== a.ip) : [])),
  ),
  c(IF, 'bandwidth <kbps|1-10000000|Bandwidth in kbit/s for metric calculation (does not change the speed)|num>', (ctx, a) =>
    eachIf(ctx, (i) => void (i.bandwidth = +a.kbps)),
  ),
  c(IF, 'no bandwidth', (ctx) => eachIf(ctx, (i) => void (i.bandwidth = undefined))),
);
for (const s of ['10', '100', '1000', 'auto']) {
  add(
    c(IF, `speed ${s}`, (ctx) =>
      eachIf(ctx, (i) => {
        if (s === '1000' && i.name.startsWith('FastEthernet')) return ['% Invalid input — FastEthernet ports top out at 100 Mb/s'];
        i.speed = s === 'auto' ? undefined : s;
      }),
    ),
  );
}
for (const d of ['full', 'half', 'auto']) {
  add(c(IF, `duplex ${d}`, (ctx) => eachIf(ctx, (i) => void (i.duplex = d === 'auto' ? undefined : (d as 'full' | 'half')))));
}
add(
  c(IF, 'no speed', (ctx) => eachIf(ctx, (i) => void (i.speed = undefined))),
  c(IF, 'no duplex', (ctx) => eachIf(ctx, (i) => void (i.duplex = undefined))),
);

// ================= Router-on-a-stick =================
add(
  c(['config-subif'], 'encapsulation dot1q <vlan|1-4094|VLAN ID carried by this subinterface|num> [native]', (ctx, a) =>
    eachIf(ctx, (i) => {
      const dup = Object.values(ctx.dev.interfaces).find(
        (o) => o !== i && isSubif(o.name) && parentOf(o.name) === parentOf(i.name) && o.encap?.vlan === +a.vlan,
      );
      if (dup) return [`% Configuration of multiple subinterfaces of the same main interface with the same VID (${a.vlan}) is not permitted. This VID is already configured on ${dup.name}.`];
      i.encap = { vlan: +a.vlan, native: '_kwnative' in a };
    }),
  ),
  c(['config-subif'], 'no encapsulation dot1q', (ctx) => eachIf(ctx, (i) => void (i.encap = undefined))),
);

// ================= IPv6 =================
add(
  c(['config'], 'ipv6 unicast-routing', (ctx) => {
    ctx.dev.ipv6UnicastRouting = true;
  }),
  c(['config'], 'no ipv6 unicast-routing', (ctx) => {
    ctx.dev.ipv6UnicastRouting = false;
  }),
  c(IF, 'ipv6 address <addr|X:X:X:X::X/LEN|IPv6 address and prefix length|v6pfx>', (ctx, a) =>
    eachIf(ctx, (i) => {
      const [addr, len] = a.addr.split('/');
      if (!v6Expand(addr) || +len < 1 || +len > 128) return ['% Invalid IPv6 address'];
      const raw = a.addr.toLowerCase();
      if (!i.ipv6.some((x) => x.toLowerCase() === raw)) i.ipv6.push(raw);
    }),
  ),
  c(IF, 'ipv6 address <pfx|X:X:X:X::/LEN|IPv6 prefix (interface ID built from the MAC)|v6pfx> eui-64', (ctx, a) =>
    eachIf(ctx, (i) => {
      const [addr, len] = a.pfx.split('/');
      if (!v6Expand(addr) || +len > 64) return ['% EUI-64 needs a prefix of /64 or shorter'];
      const raw = `${a.pfx.toLowerCase()} eui-64`;
      if (!i.ipv6.includes(raw)) i.ipv6.push(raw);
    }),
  ),
  c(IF, 'ipv6 address <addr|X:X:X:X::X/LEN|IPv6 anycast address|v6pfx> anycast', (ctx, a) =>
    eachIf(ctx, (i) => {
      const raw = `${a.addr.toLowerCase()} anycast`;
      if (!i.ipv6.includes(raw)) i.ipv6.push(raw);
    }),
  ),
  c(IF, 'ipv6 address <addr|X:X:X:X::X|Link-local address (FE80::/10)|v6addr> link-local', (ctx, a) =>
    eachIf(ctx, (i) => {
      const w = v6Expand(a.addr);
      if (!w || (w[0] & 0xffc0) !== 0xfe80) return ['% Invalid link-local address'];
      i.ipv6LinkLocal = v6Normalize(a.addr)!;
    }),
  ),
  c(IF, 'ipv6 address autoconfig', (ctx) => eachIf(ctx, (i) => void (i.ipv6Autoconfig = true))),
  c(IF, 'ipv6 enable', (ctx) => eachIf(ctx, (i) => void (i.ipv6Enable = true))),
  c(IF, 'no ipv6 enable', (ctx) => eachIf(ctx, (i) => void (i.ipv6Enable = false))),
  c(IF, 'no ipv6 address [addr...|X:X:X:X::X/LEN|Address to remove (all if omitted)]', (ctx, a) =>
    eachIf(ctx, (i) => {
      if (!a.addr) {
        i.ipv6 = [];
        i.ipv6LinkLocal = undefined;
        i.ipv6Autoconfig = false;
        return;
      }
      const t = a.addr.toLowerCase().trim();
      i.ipv6 = i.ipv6.filter((x) => x !== t && x.split(' ')[0] !== t);
      if (t.endsWith('link-local')) i.ipv6LinkLocal = undefined;
      if (t === 'autoconfig') i.ipv6Autoconfig = false;
    }),
  ),
);

function addV6Route(ctx: Ctx, pfx: string, via: string, iface: string | undefined, ad?: string): string[] | void {
  const [addr, len] = pfx.split('/');
  if (!v6Expand(addr) || +len > 128) return ['% Invalid IPv6 prefix'];
  if (/^fe[89ab]/i.test(via) && !iface) return ['% Interface has to be specified for a link-local nexthop'];
  ctx.dev.ipv6Routes = ctx.dev.ipv6Routes.filter((r) => !(r.prefix === pfx.toLowerCase() && r.via.toLowerCase() === via.toLowerCase()));
  ctx.dev.ipv6Routes.push({ prefix: pfx.toLowerCase(), via: V.iface(via) && !via.includes(':') ? normalizeIface(via)! : via.toLowerCase(), iface, ad: ad ? +ad : undefined });
}
add(
  c(
    ['config'],
    'ipv6 route <pfx|X:X:X:X::/LEN|Destination prefix|v6pfx> <via|X:X:X:X::X or IFACE|Next-hop address or exit interface> [ad|1-254|Administrative distance (floating static)|num]',
    (ctx, a) => addV6Route(ctx, a.pfx, a.via, undefined, a.ad),
  ),
  c(
    ['config'],
    'ipv6 route <pfx|X:X:X:X::/LEN|Destination prefix|v6pfx> <if|IFACE|Exit interface|iface> <via|X:X:X:X::X|Next hop (required for link-local)|v6addr> [ad|1-254|Administrative distance|num]',
    (ctx, a) => addV6Route(ctx, a.pfx, a.via, normalizeIface(a.if)!, a.ad),
  ),
  c(['config'], 'no ipv6 route <pfx|X:X:X:X::/LEN|Destination prefix|v6pfx> [rest...|NEXTHOP|Which route (all for the prefix if omitted)]', (ctx, a) => {
    const nh = a.rest?.split(/\s+/).find((x) => x.includes(':'))?.toLowerCase();
    ctx.dev.ipv6Routes = ctx.dev.ipv6Routes.filter((r) => !(r.prefix === a.pfx.toLowerCase() && (!nh || r.via === nh)));
  }),
);

// ================= IPv4 static routes =================
function addRoute(ctx: Ctx, net: string, mask: string, via: string, iface: string | undefined, ad?: string): string[] | void {
  if (!maskContiguous(mask)) return [`%Invalid mask ${mask}`];
  if (netOf(net, mask) !== net) return ['%Inconsistent address and mask'];
  const r = ctx.dev.staticRoutes;
  const k = r.findIndex((x) => x.net === net && x.mask === mask && x.via === via && x.iface === iface);
  const route = { net, mask, via, iface, ad: ad ? +ad : undefined };
  if (k >= 0) r[k] = route;
  else r.push(route);
}
add(
  c(
    ['config'],
    'ip route <net|A.B.C.D|Destination network|ip> <mask|A.B.C.D|Destination mask|ip> <via|A.B.C.D or IFACE|Next-hop address or exit interface|ipOrIface> [ad|1-255|Administrative distance (floating static)|num]',
    (ctx, a) => addRoute(ctx, a.net, a.mask, V.ip(a.via) ? a.via : normalizeIface(a.via)!, undefined, a.ad),
  ),
  c(
    ['config'],
    'ip route <net|A.B.C.D|Destination network|ip> <mask|A.B.C.D|Destination mask|ip> <if|IFACE|Exit interface|iface> <nh|A.B.C.D|Next-hop address|ip> [ad|1-255|Administrative distance|num]',
    (ctx, a) => addRoute(ctx, a.net, a.mask, a.nh, normalizeIface(a.if)!, a.ad),
  ),
  c(['config'], 'no ip route <net|A.B.C.D|Destination network|ip> <mask|A.B.C.D|Destination mask|ip> [rest...|NEXTHOP|Which route (all for the prefix if omitted)]', (ctx, a) => {
    const words = (a.rest ?? '').split(/\s+/).filter(Boolean);
    const nh = words.find((x) => V.ip(x));
    const ifn = words.map((x) => normalizeIface(x)).find(Boolean);
    const before = ctx.dev.staticRoutes.length;
    ctx.dev.staticRoutes = ctx.dev.staticRoutes.filter(
      (r) => !(r.net === a.net && r.mask === a.mask && (!nh || r.via === nh) && (!ifn || r.iface === ifn || r.via === ifn)),
    );
    if (before === ctx.dev.staticRoutes.length) return ['%No matching route to delete'];
  }),
);

// ================= Switchport =================
function ensureVlan(ctx: Ctx, id: number, what: 'Access' | 'Voice'): string[] {
  if (ctx.dev.vlans[id]) return [];
  ctx.dev.vlans[id] = { id, name: `VLAN${String(id).padStart(4, '0')}` };
  return [`% ${what} VLAN does not exist. Creating vlan ${id}`];
}
const swModes = ['access', 'trunk', 'dynamic auto', 'dynamic desirable'] as const;
for (const m of swModes) {
  add(
    c(IF, `switchport mode ${m}`, (ctx) => {
      for (const n of ctx.ses.ifaces) {
        const i = ctx.dev.interfaces[n];
        if (m === 'trunk' && i && (!i.trunkEncap || i.trunkEncap === 'negotiate')) {
          return ['Command rejected: An interface whose trunk encapsulation is "Auto" can not be configured to "trunk" mode.'];
        }
        if (m.startsWith('dynamic') && i?.nonegotiate) {
          return ["Command rejected: Conflict between 'nonegotiate' and 'dynamic' status."];
        }
      }
      return eachIf(ctx, (i) => void (i.swMode = m));
    }),
  );
}
add(
  c(IF, 'no switchport mode', (ctx) => eachIf(ctx, (i) => void (i.swMode = undefined))),
  c(IF, 'switchport access vlan <id|1-4094|VLAN for this access port|num>', (ctx, a) => {
    const msg = ensureVlan(ctx, +a.id, 'Access');
    return eachIf(ctx, (i) => void (i.accessVlan = +a.id)) ?? msg;
  }),
  c(IF, 'no switchport access vlan [id|1-4094|VLAN|num]', (ctx) => eachIf(ctx, (i) => void (i.accessVlan = 1))),
  c(IF, 'switchport voice vlan <id|1-4094|Voice VLAN for an attached IP phone|num>', (ctx, a) => {
    const msg = ensureVlan(ctx, +a.id, 'Voice');
    return eachIf(ctx, (i) => void (i.voiceVlan = +a.id)) ?? msg;
  }),
  c(IF, 'no switchport voice vlan', (ctx) => eachIf(ctx, (i) => void (i.voiceVlan = undefined))),
  c(IF, 'switchport trunk native vlan <id|1-4094|Untagged VLAN on this trunk|num>', (ctx, a) =>
    eachIf(ctx, (i) => void (i.trunkNative = +a.id)),
  ),
  c(IF, 'no switchport trunk native vlan', (ctx) => eachIf(ctx, (i) => void (i.trunkNative = 1))),
  c(IF, 'switchport trunk allowed vlan <list|VLAN list|VLANs allowed, e.g. 10,20,30-35|vlist>', (ctx, a) =>
    eachIf(ctx, (i) => void (i.trunkAllowed = compressVlanList(expandVlanList(a.list)))),
  ),
  c(IF, 'switchport trunk allowed vlan add <list|VLAN list|VLANs to add to the allowed list|vlist>', (ctx, a) =>
    eachIf(ctx, (i) => {
      if (i.trunkAllowed === undefined) return; // already "all"
      const cur = i.trunkAllowed === 'none' ? [] : expandVlanList(i.trunkAllowed);
      i.trunkAllowed = compressVlanList([...cur, ...expandVlanList(a.list)]);
    }),
  ),
  c(IF, 'switchport trunk allowed vlan remove <list|VLAN list|VLANs to remove from the allowed list|vlist>', (ctx, a) =>
    eachIf(ctx, (i) => {
      const cur = i.trunkAllowed === undefined ? Array.from({ length: 4094 }, (_, k) => k + 1) : i.trunkAllowed === 'none' ? [] : expandVlanList(i.trunkAllowed);
      const rm = new Set(expandVlanList(a.list));
      const left = cur.filter((v) => !rm.has(v));
      i.trunkAllowed = left.length ? compressVlanList(left) : 'none';
    }),
  ),
  c(IF, 'switchport trunk allowed vlan except <list|VLAN list|Allow all VLANs except these|vlist>', (ctx, a) =>
    eachIf(ctx, (i) => {
      const rm = new Set(expandVlanList(a.list));
      i.trunkAllowed = compressVlanList(Array.from({ length: 4094 }, (_, k) => k + 1).filter((v) => !rm.has(v)));
    }),
  ),
  c(IF, 'switchport trunk allowed vlan all', (ctx) => eachIf(ctx, (i) => void (i.trunkAllowed = undefined))),
  c(IF, 'switchport trunk allowed vlan none', (ctx) => eachIf(ctx, (i) => void (i.trunkAllowed = 'none'))),
  c(IF, 'no switchport trunk allowed vlan', (ctx) => eachIf(ctx, (i) => void (i.trunkAllowed = undefined))),
  c(IF, 'switchport nonegotiate', (ctx) =>
    eachIf(ctx, (i) => {
      if (i.swMode !== 'trunk' && i.swMode !== 'access') return ["Command rejected: Conflict between 'nonegotiate' and 'dynamic' status."];
      i.nonegotiate = true;
    }),
  ),
  c(IF, 'no switchport nonegotiate', (ctx) => eachIf(ctx, (i) => void (i.nonegotiate = false))),
  c(IF, 'switchport', (ctx) =>
    eachIf(ctx, (i) => {
      if (i.routed) {
        i.routed = false;
        i.ip = undefined;
      }
    }),
  ),
  c(IF, 'no switchport', (ctx) =>
    eachIf(ctx, (i) => {
      i.routed = true;
      i.swMode = undefined;
      i.accessVlan = 1;
      i.trunkAllowed = undefined;
      i.portSec = undefined;
    }),
  ),
);
for (const e of ['dot1q', 'isl', 'negotiate'] as const) {
  add(c(IF, `switchport trunk encapsulation ${e}`, (ctx) => eachIf(ctx, (i) => void (i.trunkEncap = e))));
}
add(c(IF, 'no switchport trunk encapsulation', (ctx) => eachIf(ctx, (i) => void (i.trunkEncap = undefined))));

// ================= EtherChannel =================
const protoOf = (m: string) => (m === 'active' || m === 'passive' ? 'lacp' : m === 'on' ? 'none' : 'pagp');
for (const m of ['active', 'passive', 'desirable', 'auto', 'on']) {
  add(
    c(IF, `channel-group <n|1-48|Channel group number|num> mode ${m}`, (ctx, a) => {
      const id = +a.n;
      const po = `Port-channel${id}`;
      for (const n of ctx.ses.ifaces) {
        const i = ctx.dev.interfaces[n];
        const others = Object.values(ctx.dev.interfaces).filter((o) => o.channelGroup?.id === id && o.name !== n);
        const clash = others.find((o) => protoOf(o.channelGroup!.cgMode) !== protoOf(m));
        if (clash || (i?.channelProtocol && i.channelProtocol !== protoOf(m))) {
          return [`Command rejected (Channel protocol mismatch for interface ${n} in group ${id}): the interface can not be added to the channel group`];
        }
      }
      const out: string[] = [];
      if (!ctx.dev.interfaces[po]) {
        ctx.dev.interfaces[po] = { ...makeIface(po, ctx.dev.kind), shutdown: false };
        const first = ctx.dev.interfaces[ctx.ses.ifaces[0]];
        if (first?.routed) ctx.dev.interfaces[po].routed = true;
        // the new Port-channel inherits the first member's L2 settings
        if (first && ctx.dev.kind === 'switch' && !first.routed) {
          Object.assign(ctx.dev.interfaces[po], {
            swMode: first.swMode,
            trunkEncap: first.trunkEncap,
            trunkNative: first.trunkNative,
            trunkAllowed: first.trunkAllowed,
            accessVlan: first.accessVlan,
          });
        }
        out.push(`Creating a port-channel interface Port-channel ${id}`);
      }
      return eachIf(ctx, (i) => void (i.channelGroup = { id, cgMode: m })) ?? out;
    }),
  );
}
add(
  c(IF, 'no channel-group', (ctx) => eachIf(ctx, (i) => void (i.channelGroup = undefined))),
  c(IF, 'channel-protocol lacp', (ctx) => eachIf(ctx, (i) => void (i.channelProtocol = 'lacp'))),
  c(IF, 'channel-protocol pagp', (ctx) => eachIf(ctx, (i) => void (i.channelProtocol = 'pagp'))),
  c(IF, 'no channel-protocol', (ctx) => eachIf(ctx, (i) => void (i.channelProtocol = undefined))),
);
for (const lb of ['src-mac', 'dst-mac', 'src-dst-mac', 'src-ip', 'dst-ip', 'src-dst-ip']) {
  add(c(['config'], `port-channel load-balance ${lb}`, (ctx) => setExtra(ctx.dev.extra, `port-channel load-balance ${lb}`, 2)));
}
add(c(['config'], 'no port-channel load-balance', (ctx) => delExtra(ctx.dev.extra, 'port-channel load-balance')));

// ================= Spanning tree =================
const STP_PRI_HELP = [
  '% Bridge Priority must be in increments of 4096.',
  '% Allowed values are:',
  '  0     4096  8192  12288 16384 20480 24576 28672',
  '  32768 36864 40960 45056 49152 53248 57344 61440',
];
for (const m of ['pvst', 'rapid-pvst', 'mst']) {
  add(c(['config'], `spanning-tree mode ${m}`, (ctx) => void (ctx.dev.stpMode = m === 'pvst' ? undefined : m)));
}
add(
  c(['config'], 'no spanning-tree mode', (ctx) => void (ctx.dev.stpMode = undefined)),
  c(['config'], 'spanning-tree vlan <list|VLAN list|VLAN ID(s)|vlist> root primary', (ctx, a) => {
    for (const v of expandVlanList(a.list)) {
      // the macro: 24576, or 4096 below the current root if that is already ≤ 24576
      const cur = stpRootFor(world(ctx), v);
      let pri = 24576;
      if (cur && cur.id !== ctx.dev.id) {
        const rp = cur.stpPri[v] ?? 32768;
        if (rp <= 24576) pri = rp - 4096;
      }
      if (pri < 0) return [`% Failed to make the bridge root for vlan ${v}`];
      ctx.dev.stpPri[v] = pri;
    }
  }),
  c(['config'], 'spanning-tree vlan <list|VLAN list|VLAN ID(s)|vlist> root secondary', (ctx, a) => {
    for (const v of expandVlanList(a.list)) ctx.dev.stpPri[v] = 28672;
  }),
  c(['config'], 'spanning-tree vlan <list|VLAN list|VLAN ID(s)|vlist> priority <pri|0-61440|Bridge priority in increments of 4096|num>', (ctx, a) => {
    if (+a.pri % 4096 !== 0) return STP_PRI_HELP;
    for (const v of expandVlanList(a.list)) ctx.dev.stpPri[v] = +a.pri;
  }),
  c(['config'], 'no spanning-tree vlan <list|VLAN list|VLAN ID(s)|vlist> [what...|priority or root|Reset priority to default]', (ctx, a) => {
    for (const v of expandVlanList(a.list)) delete ctx.dev.stpPri[v];
  }),
  c(['config'], 'spanning-tree portfast default', (ctx) => void (ctx.dev.portfastDefault = true)),
  c(['config'], 'no spanning-tree portfast default', (ctx) => void (ctx.dev.portfastDefault = false)),
  c(['config'], 'spanning-tree portfast bpduguard default', (ctx) => void (ctx.dev.bpduguardDefault = true)),
  c(['config'], 'no spanning-tree portfast bpduguard default', (ctx) => void (ctx.dev.bpduguardDefault = false)),
  c(['config'], 'spanning-tree portfast bpdufilter default', (ctx) => void (ctx.dev.bpdufilterDefault = true)),
  c(['config'], 'no spanning-tree portfast bpdufilter default', (ctx) => void (ctx.dev.bpdufilterDefault = false)),
  c(['config'], 'spanning-tree loopguard default', (ctx) => void (ctx.dev.loopguardDefault = true)),
  c(['config'], 'no spanning-tree loopguard default', (ctx) => void (ctx.dev.loopguardDefault = false)),
  c(['config'], 'spanning-tree extend system-id', () => {}),
  c(IF, 'spanning-tree portfast', (ctx) => {
    const out = eachIf(ctx, (i) => {
      i.portfast = true;
      i.portfastDisable = false;
    });
    return (
      out ?? [
        '%Warning: portfast should only be enabled on ports connected to a single',
        ' host. Connecting hubs, concentrators, switches, bridges, etc... to this',
        ' interface  when portfast is enabled, can cause temporary bridging loops.',
        ' Use with CAUTION',
        '',
        `%Portfast has been configured on ${ctx.ses.ifaces.join(', ')} but will only`,
        ' have effect when the interface is in a non-trunking mode.',
      ]
    );
  }),
  c(IF, 'spanning-tree portfast trunk', (ctx) => eachIf(ctx, (i) => void (i.portfastTrunk = true))),
  c(IF, 'spanning-tree portfast disable', (ctx) =>
    eachIf(ctx, (i) => {
      i.portfast = false;
      i.portfastDisable = true;
    }),
  ),
  c(IF, 'no spanning-tree portfast', (ctx) =>
    eachIf(ctx, (i) => {
      i.portfast = false;
      i.portfastTrunk = false;
      i.portfastDisable = false;
    }),
  ),
  c(IF, 'spanning-tree bpduguard enable', (ctx) => eachIf(ctx, (i) => void ((i.bpduguard = true), (i.bpduguardDisable = false)))),
  c(IF, 'spanning-tree bpduguard disable', (ctx) => eachIf(ctx, (i) => void ((i.bpduguard = false), (i.bpduguardDisable = true)))),
  c(IF, 'no spanning-tree bpduguard', (ctx) => eachIf(ctx, (i) => void ((i.bpduguard = false), (i.bpduguardDisable = false)))),
  c(IF, 'spanning-tree bpdufilter enable', (ctx) => eachIf(ctx, (i) => void (i.bpdufilter = true))),
  c(IF, 'spanning-tree bpdufilter disable', (ctx) => eachIf(ctx, (i) => void (i.bpdufilter = false))),
  c(IF, 'no spanning-tree bpdufilter', (ctx) => eachIf(ctx, (i) => void (i.bpdufilter = false))),
  c(IF, 'spanning-tree guard root', (ctx) => eachIf(ctx, (i) => void ((i.rootguard = true), (i.loopguard = false)))),
  c(IF, 'spanning-tree guard loop', (ctx) => eachIf(ctx, (i) => void ((i.loopguard = true), (i.rootguard = false)))),
  c(IF, 'spanning-tree guard none', (ctx) => eachIf(ctx, (i) => void ((i.loopguard = false), (i.rootguard = false)))),
  c(IF, 'no spanning-tree guard', (ctx) => eachIf(ctx, (i) => void ((i.loopguard = false), (i.rootguard = false)))),
  c(IF, 'spanning-tree cost <cost|1-200000000|Port path cost|num>', (ctx, a) => eachIf(ctx, (i) => void (i.stpCost = +a.cost))),
  c(IF, 'no spanning-tree cost', (ctx) => eachIf(ctx, (i) => void (i.stpCost = undefined))),
  c(IF, 'spanning-tree port-priority <pri|0-240|Port priority in increments of 16|num>', (ctx, a) =>
    eachIf(ctx, (i) => {
      if (+a.pri % 16) return ['% Port Priority in increments of 16 is required', '% Allowed values are:', '  0   16  32  48  64  80  96  112 128 144 160 176 192 208 224 240'];
      i.stpPortPri = +a.pri;
    }),
  ),
  c(IF, 'no spanning-tree port-priority', (ctx) => eachIf(ctx, (i) => void (i.stpPortPri = undefined))),
  c(IF, 'spanning-tree link-type point-to-point', (ctx) => eachIf(ctx, (i) => void (i.linkType = 'point-to-point'))),
  c(IF, 'spanning-tree link-type shared', (ctx) => eachIf(ctx, (i) => void (i.linkType = 'shared'))),
  c(IF, 'no spanning-tree link-type', (ctx) => eachIf(ctx, (i) => void (i.linkType = undefined))),
);

// ================= Port security =================
function needAccess(ctx: Ctx): string[] | null {
  for (const n of ctx.ses.ifaces) {
    const i = ctx.dev.interfaces[n];
    if (i && i.swMode !== 'access' && i.swMode !== 'trunk') {
      return ['Command rejected: FastEthernet0/1 is a dynamic port.'.replace('FastEthernet0/1', n)];
    }
  }
  return null;
}
const ps = (i: IfaceState) => (i.portSec ??= { enabled: false });
add(
  c(IF, 'switchport port-security', (ctx) => needAccess(ctx) ?? eachIf(ctx, (i) => void (ps(i).enabled = true))),
  c(IF, 'no switchport port-security', (ctx) => eachIf(ctx, (i) => void (ps(i).enabled = false))),
  c(IF, 'switchport port-security maximum <n|1-8192|Max secure MAC addresses|num>', (ctx, a) => eachIf(ctx, (i) => void (ps(i).maximum = +a.n))),
  c(IF, 'no switchport port-security maximum', (ctx) => eachIf(ctx, (i) => void (ps(i).maximum = undefined))),
  c(IF, 'switchport port-security mac-address sticky', (ctx) => eachIf(ctx, (i) => void (ps(i).sticky = true))),
  c(IF, 'no switchport port-security mac-address sticky', (ctx) => eachIf(ctx, (i) => void (ps(i).sticky = false))),
  c(IF, 'switchport port-security mac-address <mac|H.H.H|Static secure MAC address|mac>', (ctx, a) =>
    eachIf(ctx, (i) => {
      const s = ps(i);
      s.staticMacs = [...new Set([...(s.staticMacs ?? []), a.mac.toLowerCase()])];
    }),
  ),
  c(IF, 'no switchport port-security violation', (ctx) => eachIf(ctx, (i) => void (ps(i).violation = undefined))),
);
for (const v of ['shutdown', 'restrict', 'protect'] as const) {
  add(c(IF, `switchport port-security violation ${v}`, (ctx) => eachIf(ctx, (i) => void (ps(i).violation = v))));
}
add(
  c(IF, 'switchport port-security aging time <min|1-1440|Aging time in minutes|num>', (ctx, a) =>
    eachIf(ctx, (i) => void (i.portSecAging = { ...i.portSecAging, time: +a.min })),
  ),
  c(IF, 'switchport port-security aging type absolute', (ctx) => eachIf(ctx, (i) => void (i.portSecAging = { ...i.portSecAging, type: 'absolute' }))),
  c(IF, 'switchport port-security aging type inactivity', (ctx) => eachIf(ctx, (i) => void (i.portSecAging = { ...i.portSecAging, type: 'inactivity' }))),
  c(IF, 'switchport port-security aging static', (ctx) => eachIf(ctx, (i) => void (i.portSecAging = { ...i.portSecAging, static: true }))),
);

// ================= DHCP snooping / DAI =================
const addVlans = (cur: number[], list: string) => [...new Set([...cur, ...expandVlanList(list)])].sort((x, y) => x - y);
const delVlans = (cur: number[], list: string) => cur.filter((v) => !expandVlanList(list).includes(v));
add(
  c(['config'], 'ip dhcp snooping', (ctx) => void (ctx.dev.snooping.enabled = true)),
  c(['config'], 'no ip dhcp snooping', (ctx) => void (ctx.dev.snooping.enabled = false)),
  c(['config'], 'ip dhcp snooping vlan <list|VLAN list|VLANs to enable snooping on|vlist>', (ctx, a) => {
    ctx.dev.snooping.vlans = addVlans(ctx.dev.snooping.vlans, a.list);
  }),
  c(['config'], 'no ip dhcp snooping vlan <list|VLAN list|VLANs|vlist>', (ctx, a) => {
    ctx.dev.snooping.vlans = delVlans(ctx.dev.snooping.vlans, a.list);
  }),
  c(['config'], 'ip dhcp snooping information option', (ctx) => void (ctx.dev.snooping.option82 = true)),
  c(['config'], 'no ip dhcp snooping information option', (ctx) => void (ctx.dev.snooping.option82 = false)),
  c(IF, 'ip dhcp snooping trust', (ctx) => eachIf(ctx, (i) => void (i.snoopTrust = true))),
  c(IF, 'no ip dhcp snooping trust', (ctx) => eachIf(ctx, (i) => void (i.snoopTrust = false))),
  c(IF, 'ip dhcp snooping limit rate <pps|1-2048|Max DHCP packets per second|num>', (ctx, a) => eachIf(ctx, (i) => void (i.snoopRate = +a.pps))),
  c(IF, 'no ip dhcp snooping limit rate', (ctx) => eachIf(ctx, (i) => void (i.snoopRate = undefined))),
  c(['config'], 'ip arp inspection vlan <list|VLAN list|VLANs to enable DAI on|vlist>', (ctx, a) => {
    ctx.dev.dai.vlans = addVlans(ctx.dev.dai.vlans, a.list);
  }),
  c(['config'], 'no ip arp inspection vlan <list|VLAN list|VLANs|vlist>', (ctx, a) => {
    ctx.dev.dai.vlans = delVlans(ctx.dev.dai.vlans, a.list);
  }),
  c(IF, 'ip arp inspection trust', (ctx) => eachIf(ctx, (i) => void (i.daiTrust = true))),
  c(IF, 'no ip arp inspection trust', (ctx) => eachIf(ctx, (i) => void (i.daiTrust = false))),
  c(IF, 'ip arp inspection limit rate <pps|1-2048|Max ARP packets per second|num> [burst] [interval] [s|1-15|Burst seconds|num]', (ctx, a) =>
    eachIf(ctx, (i) => void (i.daiRate = { pps: +a.pps, burst: a.s ? +a.s : undefined })),
  ),
  c(['config'], 'arp access-list <name|WORD|Name for the ARP ACL>', (ctx, a) => {
    ctx.dev.arpAcls[a.name] ??= [];
    ctx.ses.arpAcl = a.name;
    ctx.ses.mode = 'config-arp-nacl';
  }),
  c(['config-arp-nacl'], 'permit ip host <ip|A.B.C.D|Static host IP|ip> mac host <mac|H.H.H|Host MAC address|mac>', (ctx, a) => {
    if (ctx.ses.arpAcl) ctx.dev.arpAcls[ctx.ses.arpAcl].push({ ip: a.ip, mac: a.mac.toLowerCase() });
  }),
  c(['config'], 'ip arp inspection filter <acl|WORD|ARP ACL to apply> vlan <v|1-4094|VLAN|num>', (ctx, a) => {
    ctx.dev.dai.filters.push({ acl: a.acl, vlan: +a.v });
  }),
);
for (const v of ['dst-mac', 'ip', 'src-mac']) {
  add(c(['config'], `ip arp inspection validate ${v}`, (ctx) => void (!ctx.dev.dai.validate.includes(v) && ctx.dev.dai.validate.push(v))));
}
add(
  c(['config'], 'errdisable recovery cause <cause|WORD|Cause to auto-recover, e.g. bpduguard, psecure-violation, arp-inspection>', (ctx, a) => {
    if (!ctx.dev.errdisable.causes.includes(a.cause)) ctx.dev.errdisable.causes.push(a.cause);
  }),
  c(['config'], 'errdisable recovery interval <s|30-86400|Recovery timer seconds|num>', (ctx, a) => void (ctx.dev.errdisable.interval = +a.s)),
);

// ================= CDP / LLDP =================
add(
  c(['config'], 'cdp run', (ctx) => void (ctx.dev.cdpRun = true)),
  c(['config'], 'no cdp run', (ctx) => void (ctx.dev.cdpRun = false)),
  c(IF, 'cdp enable', (ctx) => eachIf(ctx, (i) => void (i.cdpEnabled = true))),
  c(IF, 'no cdp enable', (ctx) => eachIf(ctx, (i) => void (i.cdpEnabled = false))),
  c(['config'], 'lldp run', (ctx) => void (ctx.dev.lldpRun = true)),
  c(['config'], 'no lldp run', (ctx) => void (ctx.dev.lldpRun = false)),
  c(IF, 'lldp transmit', (ctx) => eachIf(ctx, (i) => void (i.lldpTx = true))),
  c(IF, 'no lldp transmit', (ctx) => eachIf(ctx, (i) => void (i.lldpTx = false))),
  c(IF, 'lldp receive', (ctx) => eachIf(ctx, (i) => void (i.lldpRx = true))),
  c(IF, 'no lldp receive', (ctx) => eachIf(ctx, (i) => void (i.lldpRx = false))),
);
for (const [cmd, ph, help] of [
  ['cdp timer', '5-254', 'Seconds between CDP advertisements (default 60)'],
  ['cdp holdtime', '10-255', 'Seconds a neighbor is kept without updates (default 180)'],
  ['lldp timer', '5-65534', 'Seconds between LLDP advertisements (default 30)'],
  ['lldp holdtime', '0-65535', 'Seconds a neighbor is kept (default 120)'],
  ['lldp reinit', '2-5', 'Delay before LLDP initializes on a port (default 2)'],
] as const) {
  add(
    c(['config'], `${cmd} <s|${ph}|${help}|num>`, (ctx, a) => setExtra(ctx.dev.extra, `${cmd} ${a.s}`, 2)),
    c(['config'], `no ${cmd}`, (ctx) => delExtra(ctx.dev.extra, cmd)),
  );
}
add(
  c(['config'], 'cdp advertise-v2', (ctx) => delExtra(ctx.dev.extra, 'no cdp advertise-v2')),
  c(['config'], 'no cdp advertise-v2', (ctx) => setExtra(ctx.dev.extra, 'no cdp advertise-v2', 3)),
);

// ================= OSPF (and legacy RIP / EIGRP) =================
function needRouting(ctx: Ctx): string[] | null {
  return ctx.dev.ipRouting ? null : ['% IP routing not enabled'];
}
add(
  c(['config'], 'router ospf <pid|1-65535|Process ID (locally significant)|num>', (ctx, a) => {
    const e = needRouting(ctx);
    if (e) return e;
    const pid = +a.pid;
    if (ctx.dev.ospf && ctx.dev.ospf.pid !== pid) return [`% This drill runs one OSPF process per device (process ${ctx.dev.ospf.pid} exists — "no router ospf ${ctx.dev.ospf.pid}" first)`];
    ctx.dev.ospf ??= { pid, networks: [], passive: [], noPassive: [] };
    ctx.ses.routerProto = 'ospf';
    ctx.ses.mode = 'config-router';
  }),
  c(['config'], 'no router ospf <pid|1-65535|Process ID|num>', (ctx, a) => {
    if (ctx.dev.ospf?.pid === +a.pid) ctx.dev.ospf = undefined;
  }),
  c(['config'], 'router rip', (ctx) => {
    const e = needRouting(ctx);
    if (e) return e;
    ctx.dev.rip ??= { autoSummary: true, networks: [], passive: [] };
    ctx.ses.routerProto = 'rip';
    ctx.ses.mode = 'config-router';
  }),
  c(['config'], 'no router rip', (ctx) => void (ctx.dev.rip = undefined)),
  c(['config'], 'router eigrp <asn|1-65535|Autonomous system number|num>', (ctx, a) => {
    const e = needRouting(ctx);
    if (e) return e;
    const asn = +a.asn;
    if (!ctx.dev.eigrp || ctx.dev.eigrp.asn !== asn) ctx.dev.eigrp = { asn, autoSummary: true, networks: [], passive: [] };
    ctx.ses.routerProto = 'eigrp';
    ctx.ses.mode = 'config-router';
  }),
  c(['config'], 'no router eigrp <asn|1-65535|AS number|num>', (ctx) => void (ctx.dev.eigrp = undefined)),
  c(['config-router'], 'network <net|A.B.C.D|Classful network (RIP/EIGRP)|ip>', (ctx, a) => {
    if (ctx.ses.routerProto === 'rip') ctx.dev.rip?.networks.push(a.net);
    else if (ctx.ses.routerProto === 'eigrp') ctx.dev.eigrp?.networks.push({ net: a.net });
    else return ['% Incomplete command.', ''];
  }),
  c(['config-router'], 'network <net|A.B.C.D|Network address|ip> <wc|A.B.C.D|Wildcard mask (inverse mask)|ip>', (ctx, a) => {
    if (ctx.ses.routerProto === 'eigrp') ctx.dev.eigrp?.networks.push({ net: a.net, wc: a.wc });
    else if (ctx.ses.routerProto === 'ospf') return ['% Incomplete command.', ''];
    else return ["% Invalid input detected at '^' marker."];
  }),
  c(['config-router'], 'network <ip|A.B.C.D|Network address|ip> <wc|A.B.C.D|Wildcard mask (inverse mask)|ip> area <area|0-4294967295 or A.B.C.D|OSPF area ID>', (ctx, a) => {
    if (ctx.ses.routerProto !== 'ospf' || !ctx.dev.ospf) return ["% Invalid input detected at '^' marker."];
    if (!V.num(a.area) && !V.ip(a.area)) return ["% Invalid input detected at '^' marker."];
    const n = ctx.dev.ospf.networks;
    if (!n.some((x) => x.ip === a.ip && x.wc === a.wc)) n.push({ ip: a.ip, wc: a.wc, area: a.area });
  }),
  c(['config-router'], 'no network <ip|A.B.C.D|Network address|ip> [rest...|WILDCARD area ID|Statement to remove]', (ctx, a) => {
    const wc = a.rest?.split(/\s+/)[0];
    if (ctx.ses.routerProto === 'ospf' && ctx.dev.ospf) ctx.dev.ospf.networks = ctx.dev.ospf.networks.filter((n) => !(n.ip === a.ip && (!wc || n.wc === wc)));
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.networks = ctx.dev.rip.networks.filter((n) => n !== a.ip);
    if (ctx.ses.routerProto === 'eigrp' && ctx.dev.eigrp) ctx.dev.eigrp.networks = ctx.dev.eigrp.networks.filter((n) => n.net !== a.ip);
  }),
  c(['config-router'], 'router-id <id|A.B.C.D|Router ID in dotted decimal|ip>', (ctx, a) => {
    if (ctx.ses.routerProto !== 'ospf' || !ctx.dev.ospf) return ["% Invalid input detected at '^' marker."];
    const had = !!ctx.dev.ospf.routerId || Object.values(ctx.dev.interfaces).some((i) => i.ip);
    ctx.dev.ospf.routerId = a.id;
    // (real IOS only applies a changed RID after "clear ip ospf process" — the drill applies it now)
    return had ? ['% OSPF: Reload or use "clear ip ospf process" command, for this to take effect'] : [];
  }),
  c(['config-router'], 'no router-id', (ctx) => {
    if (ctx.dev.ospf) ctx.dev.ospf.routerId = undefined;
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
  c(['config-router'], 'auto-summary', (ctx) => {
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.autoSummary = true;
    if (ctx.ses.routerProto === 'eigrp' && ctx.dev.eigrp) ctx.dev.eigrp.autoSummary = true;
  }),
  c(['config-router'], 'maximum-paths <n|1-32|Max equal-cost paths for ECMP|num>', (ctx, a) => {
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.maximumPaths = +a.n;
  }),
  c(['config-router'], 'distance <ad|1-255|Administrative distance|num>', (ctx, a) => {
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.distance = +a.ad;
  }),
  c(['config-router'], 'passive-interface default', (ctx) => {
    if (ctx.ses.routerProto === 'ospf' && ctx.dev.ospf) {
      ctx.dev.ospf.passiveDefault = true;
      ctx.dev.ospf.passive = [];
    }
  }),
  c(['config-router'], 'no passive-interface default', (ctx) => {
    if (ctx.dev.ospf) {
      ctx.dev.ospf.passiveDefault = false;
      ctx.dev.ospf.noPassive = [];
    }
  }),
  c(['config-router'], 'passive-interface <if...|IFACE|Interface that should stop sending hellos (prefix still advertised)>', (ctx, a) => {
    const n = normalizeIface(a.if.replace(/\s+/g, ''));
    if (!n || !ctx.dev.interfaces[n]) return ["% Invalid input detected at '^' marker."];
    const p = ctx.ses.routerProto;
    if (p === 'ospf' && ctx.dev.ospf) {
      if (ctx.dev.ospf.passiveDefault) ctx.dev.ospf.noPassive = ctx.dev.ospf.noPassive.filter((x) => x !== n);
      else if (!ctx.dev.ospf.passive.includes(n)) ctx.dev.ospf.passive.push(n);
    }
    if (p === 'rip' && ctx.dev.rip && !ctx.dev.rip.passive.includes(n)) ctx.dev.rip.passive.push(n);
    if (p === 'eigrp' && ctx.dev.eigrp && !ctx.dev.eigrp.passive.includes(n)) ctx.dev.eigrp.passive.push(n);
  }),
  c(['config-router'], 'no passive-interface <if...|IFACE|Interface to send hellos on again>', (ctx, a) => {
    const n = normalizeIface(a.if.replace(/\s+/g, ''));
    if (!n) return ["% Invalid input detected at '^' marker."];
    const o = ctx.dev.ospf;
    if (ctx.ses.routerProto === 'ospf' && o) {
      o.passive = o.passive.filter((x) => x !== n);
      if (o.passiveDefault && !o.noPassive.includes(n)) o.noPassive.push(n);
    }
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.passive = ctx.dev.rip.passive.filter((x) => x !== n);
    if (ctx.ses.routerProto === 'eigrp' && ctx.dev.eigrp) ctx.dev.eigrp.passive = ctx.dev.eigrp.passive.filter((x) => x !== n);
  }),
  c(['config-router'], 'default-information originate', (ctx) => {
    if (ctx.ses.routerProto === 'ospf' && ctx.dev.ospf) ctx.dev.ospf.defaultInfo = true;
    if (ctx.ses.routerProto === 'rip' && ctx.dev.rip) ctx.dev.rip.defaultInfo = true;
  }),
  c(['config-router'], 'no default-information originate', (ctx) => {
    if (ctx.dev.ospf) ctx.dev.ospf.defaultInfo = false;
    if (ctx.dev.rip) ctx.dev.rip.defaultInfo = false;
  }),
  c(['config-router'], 'auto-cost reference-bandwidth <mbps|1-4294967|Reference bandwidth in Mbps (default 100)|num>', (ctx, a) => {
    if (ctx.ses.routerProto === 'ospf') ctx.dev.ospfRefBw = +a.mbps;
    return ['% OSPF: Reference bandwidth is changed.', '        Please ensure reference bandwidth is consistent across all routers.'];
  }),
  c(['config-router'], 'no auto-cost reference-bandwidth', (ctx) => void (ctx.dev.ospfRefBw = undefined)),
  c(['config-router'], 'shutdown', (ctx) => {
    if (ctx.ses.routerProto === 'ospf' && ctx.dev.ospf) return ['% The drill does not simulate a shut-down OSPF process — use "no router ospf" instead.'];
  }),
  c(IF, 'ip ospf <pid|1-65535|Process ID|num> area <area|0-4294967295 or A.B.C.D|Area ID>', (ctx, a) => eachIf(ctx, (i) => void (i.ospf = { pid: +a.pid, area: a.area }))),
  c(IF, 'no ip ospf <pid|1-65535|Process ID|num> area [area|AREA|Area ID]', (ctx) => eachIf(ctx, (i) => void (i.ospf = undefined))),
  c(IF, 'ip ospf cost <cost|1-65535|Manual OSPF interface cost|num>', (ctx, a) => eachIf(ctx, (i) => void (i.ospfCost = +a.cost))),
  c(IF, 'no ip ospf cost', (ctx) => eachIf(ctx, (i) => void (i.ospfCost = undefined))),
  c(IF, 'ip ospf priority <pri|0-255|DR/BDR election priority (0 = never DR/BDR)|num>', (ctx, a) => eachIf(ctx, (i) => void (i.ospfPriority = +a.pri))),
  c(IF, 'no ip ospf priority', (ctx) => eachIf(ctx, (i) => void (i.ospfPriority = undefined))),
  c(IF, 'ip ospf hello-interval <s|1-65535|Hello interval seconds (must match the neighbor)|num>', (ctx, a) => eachIf(ctx, (i) => void (i.ospfHello = +a.s))),
  c(IF, 'no ip ospf hello-interval', (ctx) => eachIf(ctx, (i) => void (i.ospfHello = undefined))),
  c(IF, 'ip ospf dead-interval <s|1-65535|Dead interval seconds (must match the neighbor)|num>', (ctx, a) => eachIf(ctx, (i) => void (i.ospfDead = +a.s))),
  c(IF, 'no ip ospf dead-interval', (ctx) => eachIf(ctx, (i) => void (i.ospfDead = undefined))),
  c(IF, 'ip ospf authentication-key <pw|WORD|Simple-password authentication key>', (ctx, a) => eachIf(ctx, (i) => void (i.ospfAuthKey = a.pw))),
  c(IF, 'ip ospf authentication', (ctx) => eachIf(ctx, (i) => void (i.ospfAuth = true))),
  c(IF, 'no ip ospf authentication', (ctx) => eachIf(ctx, (i) => void (i.ospfAuth = false))),
  c(IF, 'no ip ospf network', (ctx) => eachIf(ctx, (i) => void (i.ospfNetType = undefined))),
  c(['priv'], 'clear ip ospf process', (ctx) => {
    ctx.ses.pending = { kind: 'confirm', prompt: 'Reset ALL OSPF processes? [no]: ', action: 'clear-ospf' };
  }),
);
for (const t of ['point-to-point', 'broadcast']) {
  add(c(IF, `ip ospf network ${t}`, (ctx) => eachIf(ctx, (i) => void (i.ospfNetType = t))));
}

// ================= ACLs =================
type SrcForm = 'any' | 'host' | 'wc';
const SRC_FORMS: SrcForm[] = ['any', 'host', 'wc'];

function srcToks(prefix: string, form: SrcForm) {
  const who = prefix === 's' ? 'Source' : 'Destination';
  switch (form) {
    case 'any':
      return [kw('any')];
    case 'host':
      return [kw('host'), p(`${prefix}ip`, 'A.B.C.D', `${who} host address`, 'ip')];
    case 'wc':
      return [p(`${prefix}ip`, 'A.B.C.D', `${who} address`, 'ip'), p(`${prefix}wc`, 'A.B.C.D', `${who} wildcard bits`, 'ip')];
  }
}
/** IOS canonical form: 0.0.0.0 wildcard → host, 255.255.255.255 → any, host bits zeroed. */
function renderAddr(prefix: string, form: SrcForm, a: Record<string, string>): string {
  if (form === 'any') return 'any';
  if (form === 'host') return `host ${a[`${prefix}ip`]}`;
  const wc = a[`${prefix}wc`];
  if (wc === '0.0.0.0') return `host ${a[`${prefix}ip`]}`;
  if (wc === '255.255.255.255') return 'any';
  const net = intIp((ipInt(a[`${prefix}ip`]) & ~ipInt(wc)) >>> 0);
  return `${net} ${wc}`;
}

function ensureAcl(ctx: Ctx, id: string, type: 'standard' | 'extended', named: boolean): Acl | string[] {
  const cur = ctx.dev.acls[id];
  if (cur && cur.type !== type) return [`% ${id} is an ${cur.type} access list — it can't take ${type} entries`];
  if (!cur) ctx.dev.acls[id] = { id, type, named, entries: [] };
  return ctx.dev.acls[id];
}

function addEntry(ctx: Ctx, acl: Acl | string[], e: Omit<AclEntry, 'seq'>): string[] | void {
  if (Array.isArray(acl)) return acl;
  if (ctx.ses.aclNegate) {
    acl.entries = acl.entries.filter((x) => x.raw !== e.raw);
    return;
  }
  if (e.action !== 'remark' && acl.entries.some((x) => x.raw === e.raw)) return; // duplicate ACEs are ignored
  const seq = ctx.ses.aclSeq ?? (acl.entries.reduce((m, x) => Math.max(m, x.seq ?? 0), 0) + 10);
  if (acl.entries.some((x) => x.seq === seq)) return ['% Duplicate sequence number'];
  acl.entries.push({ ...e, seq });
  acl.entries.sort((x, y) => (x.seq ?? 0) - (y.seq ?? 0));
}

const stdNum = (s: string) => V.num(s) && ((+s >= 1 && +s <= 99) || (+s >= 1300 && +s <= 1999));
const extNum = (s: string) => V.num(s) && ((+s >= 100 && +s <= 199) || (+s >= 2000 && +s <= 2699));

for (const action of ['permit', 'deny'] as const) {
  for (const form of SRC_FORMS) {
    add({
      modes: ['config'],
      toks: [kw('access-list'), p('num', '1-99', 'Standard IP access list (also 1300-1999)', stdNum), kw(action), ...srcToks('s', form)],
      apply: (ctx, a) => addEntry(ctx, ensureAcl(ctx, a.num, 'standard', false), { action, raw: `${action} ${renderAddr('s', form, a)}` }),
    });
    add({
      modes: ['config-std-nacl'],
      toks: [kw(action), ...srcToks('s', form)],
      apply: (ctx, a) => {
        const acl = ctx.ses.acl ? ctx.dev.acls[ctx.ses.acl] : undefined;
        if (acl) return addEntry(ctx, acl, { action, raw: `${action} ${renderAddr('s', form, a)}` });
      },
    });
  }
  for (const proto of ['ip', 'tcp', 'udp', 'icmp']) {
    for (const sf of SRC_FORMS) {
      for (const df of SRC_FORMS) {
        const tails =
          proto === 'tcp' || proto === 'udp'
            ? [[], [kw('eq'), p('port', '0-65535 or name', 'Destination port (e.g. 80, 443, www, domain)', (s) => /^\d+$/.test(s) ? +s <= 65535 : s.toLowerCase() in PORT_NAMES)]]
            : [[]];
        const raw = (a: Record<string, string>) =>
          `${action} ${proto} ${renderAddr('s', sf, a)} ${renderAddr('d', df, a)}${a.port ? ` eq ${canonPort(a.port)}` : ''}`;
        for (const tail of tails) {
          add({
            modes: ['config'],
            toks: [kw('access-list'), p('num', '100-199', 'Extended IP access list (also 2000-2699)', extNum), kw(action), kw(proto), ...srcToks('s', sf), ...srcToks('d', df), ...tail],
            apply: (ctx, a) => addEntry(ctx, ensureAcl(ctx, a.num, 'extended', false), { action, raw: raw(a) }),
          });
          add({
            modes: ['config-ext-nacl'],
            toks: [kw(action), kw(proto), ...srcToks('s', sf), ...srcToks('d', df), ...tail],
            apply: (ctx, a) => {
              const acl = ctx.ses.acl ? ctx.dev.acls[ctx.ses.acl] : undefined;
              if (acl) return addEntry(ctx, acl, { action, raw: raw(a) });
            },
          });
        }
      }
    }
  }
}

add(
  c(['config'], 'access-list <num|1-2699|Access list number|num> remark <text...|LINE|Comment (up to 100 characters)>', (ctx, a) => {
    const type = stdNum(a.num) ? 'standard' : extNum(a.num) ? 'extended' : null;
    if (!type) return ["% Invalid input detected at '^' marker."];
    return addEntry(ctx, ensureAcl(ctx, a.num, type, false), { action: 'remark', raw: `remark ${a.text}` });
  }),
  c(['config-std-nacl', 'config-ext-nacl'], 'remark <text...|LINE|Comment (up to 100 characters)>', (ctx, a) => {
    const acl = ctx.ses.acl ? ctx.dev.acls[ctx.ses.acl] : undefined;
    if (acl) return addEntry(ctx, acl, { action: 'remark', raw: `remark ${a.text}` });
  }),
  c(['config'], 'no access-list <num|1-2699|Access list number|num>', (ctx, a) => {
    delete ctx.dev.acls[a.num];
  }),
  c(['config'], 'ip access-list standard <name|WORD or 1-99|Name or number of the standard ACL>', (ctx, a) => {
    const r = ensureAcl(ctx, a.name, 'standard', !V.num(a.name));
    if (Array.isArray(r)) return r;
    ctx.ses.acl = a.name;
    ctx.ses.mode = 'config-std-nacl';
  }),
  c(['config'], 'ip access-list extended <name|WORD or 100-199|Name or number of the extended ACL>', (ctx, a) => {
    const r = ensureAcl(ctx, a.name, 'extended', !V.num(a.name));
    if (Array.isArray(r)) return r;
    ctx.ses.acl = a.name;
    ctx.ses.mode = 'config-ext-nacl';
  }),
  c(['config'], 'no ip access-list standard <name|WORD|ACL to delete>', (ctx, a) => void delete ctx.dev.acls[a.name]),
  c(['config'], 'no ip access-list extended <name|WORD|ACL to delete>', (ctx, a) => void delete ctx.dev.acls[a.name]),
  c(['config'], 'ip access-list resequence <name|WORD or number|ACL to renumber> <start|1-2147483647|First sequence number|num> <inc|1-2147483647|Increment|num>', (ctx, a) => {
    const acl = ctx.dev.acls[a.name];
    if (!acl) return [`% Access list ${a.name} does not exist`];
    acl.entries.forEach((e, k) => (e.seq = +a.start + k * +a.inc));
  }),
  c(['config-std-nacl', 'config-ext-nacl'], 'no <seq|1-2147483647|Sequence number of the entry to delete|num>', (ctx, a) => {
    const acl = ctx.ses.acl ? ctx.dev.acls[ctx.ses.acl] : undefined;
    if (acl) acl.entries = acl.entries.filter((e) => e.seq !== +a.seq);
  }),
  c(IF, 'ip access-group <acl|WORD or number|ACL to apply> in', (ctx, a) => eachIf(ctx, (i) => void (i.aclIn = a.acl))),
  c(IF, 'ip access-group <acl|WORD or number|ACL to apply> out', (ctx, a) => eachIf(ctx, (i) => void (i.aclOut = a.acl))),
  c(IF, 'no ip access-group <acl|WORD or number|ACL> in', (ctx) => eachIf(ctx, (i) => void (i.aclIn = undefined))),
  c(IF, 'no ip access-group <acl|WORD or number|ACL> out', (ctx) => eachIf(ctx, (i) => void (i.aclOut = undefined))),
);

// ================= NAT =================
add(
  c(IF, 'ip nat inside', (ctx) => eachIf(ctx, (i) => void ((i.natInside = true), (i.natOutside = false)))),
  c(IF, 'ip nat outside', (ctx) => eachIf(ctx, (i) => void ((i.natOutside = true), (i.natInside = false)))),
  c(IF, 'no ip nat inside', (ctx) => eachIf(ctx, (i) => void (i.natInside = false))),
  c(IF, 'no ip nat outside', (ctx) => eachIf(ctx, (i) => void (i.natOutside = false))),
  c(['config'], 'ip nat inside source static <local|A.B.C.D|Inside local address (the real/private IP)|ip> <global|A.B.C.D|Inside global address (the public IP)|ip>', (ctx, a) => {
    if (ctx.dev.nat.statics.some((s) => s.local === a.local)) return [`% ${a.local} already mapped (${a.local} -> ${ctx.dev.nat.statics.find((s) => s.local === a.local)!.global})`];
    ctx.dev.nat.statics.push({ local: a.local, global: a.global });
  }),
  c(['config'], 'no ip nat inside source static <local|A.B.C.D|Inside local|ip> <global|A.B.C.D|Inside global|ip>', (ctx, a) => {
    ctx.dev.nat.statics = ctx.dev.nat.statics.filter((s) => !(s.local === a.local && s.global === a.global));
  }),
  c(['config'], 'ip nat pool <name|WORD|Pool name> <start|A.B.C.D|First address in pool|ip> <end|A.B.C.D|Last address in pool|ip> netmask <mask|A.B.C.D|Network mask|ip>', (ctx, a) => {
    if (ipInt(a.end) < ipInt(a.start)) return ['%End address less than starting address'];
    if (!sameSubnet(a.start, a.end, a.mask)) return ['%Pool start and end addresses must be in the same subnet'];
    ctx.dev.nat.pools[a.name] = { start: a.start, end: a.end, mask: a.mask };
  }),
  c(['config'], 'ip nat pool <name|WORD|Pool name> <start|A.B.C.D|First address|ip> <end|A.B.C.D|Last address|ip> prefix-length <len|1-32|Prefix length|num>', (ctx, a) => {
    const bits = +a.len;
    const mask = intIp(bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0);
    ctx.dev.nat.pools[a.name] = { start: a.start, end: a.end, mask };
  }),
  c(['config'], 'no ip nat pool <name|WORD|Pool name> [rest...|ADDRESSES|ignored]', (ctx, a) => void delete ctx.dev.nat.pools[a.name]),
  c(['config'], 'ip nat inside source list <acl|WORD or number|ACL defining inside addresses> pool <pool|WORD|Pool of global addresses> [overload]', (ctx, a) => {
    ctx.dev.nat.dynamic = ctx.dev.nat.dynamic.filter((d) => d.acl !== a.acl);
    ctx.dev.nat.dynamic.push({ acl: a.acl, pool: a.pool, overload: '_kwoverload' in a });
  }),
  c(['config'], 'ip nat inside source list <acl|WORD or number|ACL defining inside addresses> interface <if|IFACE|Interface whose address is shared (PAT)|iface> [overload]', (ctx, a) => {
    ctx.dev.nat.dynamic = ctx.dev.nat.dynamic.filter((d) => d.acl !== a.acl);
    ctx.dev.nat.dynamic.push({ acl: a.acl, iface: normalizeIface(a.if)!, overload: '_kwoverload' in a });
  }),
  c(['config'], 'no ip nat inside source list <acl|WORD or number|ACL> [rest...|POOL/INTERFACE|ignored]', (ctx, a) => {
    ctx.dev.nat.dynamic = ctx.dev.nat.dynamic.filter((d) => d.acl !== a.acl);
  }),
  c(['priv'], 'clear ip nat translation *', (ctx) => void (ctx.dev.natXlate = [])),
);

// ================= NTP & clock =================
add(
  c(['config'], 'ntp server <ip|A.B.C.D|NTP server to sync to|ip> [prefer]', (ctx, a) => {
    ctx.dev.ntp.servers = ctx.dev.ntp.servers.filter((s) => s.ip !== a.ip);
    ctx.dev.ntp.servers.push({ ip: a.ip, prefer: '_kwprefer' in a });
  }),
  c(['config'], 'no ntp server <ip|A.B.C.D|NTP server|ip>', (ctx, a) => {
    ctx.dev.ntp.servers = ctx.dev.ntp.servers.filter((s) => s.ip !== a.ip);
  }),
  c(['config'], 'ntp master [stratum|1-15|Stratum to advertise (default 8)|num]', (ctx, a) => void (ctx.dev.ntp.master = a.stratum ? +a.stratum : 8)),
  c(['config'], 'no ntp master', (ctx) => void (ctx.dev.ntp.master = undefined)),
  c(['config'], 'ntp update-calendar', (ctx) => void (ctx.dev.ntpUpdateCalendar = true)),
  c(['config'], 'no ntp update-calendar', (ctx) => void (ctx.dev.ntpUpdateCalendar = false)),
  c(['config'], 'clock timezone <tz...|NAME OFFSET|Timezone name and UTC offset, e.g. EST -5>', (ctx, a) => void (ctx.dev.clockTimezone = a.tz)),
  c(['config'], 'no clock timezone', (ctx) => void (ctx.dev.clockTimezone = undefined)),
  c(['priv'], 'clock set <t...|hh:mm:ss day month year|Manually set the software clock>', () => []),
  c(['priv'], 'clock update-calendar', () => []),
  c(['priv'], 'clock read-calendar', () => []),
);
for (const [cmd, rest, keyN] of [
  ['ntp peer', '<ip|A.B.C.D|NTP peer (symmetric active mode)|ip>', 3],
  ['ntp source', '<if|IFACE|Interface whose address sources NTP packets|iface>', 2],
  ['ntp authenticate', '', 2],
  ['ntp authentication-key', '<n|1-4294967295|Key number|num> md5 <key|WORD|Key string>', 3],
  ['ntp trusted-key', '<n|1-4294967295|Key number|num>', 3],
  ['clock summer-time', '<rest...|ZONE recurring ...|Daylight saving time rule>', 2],
] as const) {
  add(
    c(['config'], `${cmd}${rest ? ' ' + rest : ''}`, (ctx, a) => {
      const vals = Object.entries(a).filter(([k]) => !k.startsWith('_kw')).map(([, v]) => v);
      let line = cmd;
      if (cmd === 'ntp authentication-key') line += ` ${a.n} md5 ${a.key}`;
      else if (vals.length) line += ' ' + vals.join(' ');
      setExtra(ctx.dev.extra, line, keyN);
    }),
    c(['config'], `no ${cmd} [rest...|ARGS|Which entry]`, (ctx) => delExtra(ctx.dev.extra, cmd)),
  );
}

// ================= SSH / users / passwords / lines =================
function rsaKeys(ctx: Ctx, bits: number): string[] {
  const d = ctx.dev;
  d.rsaKeyBits = bits;
  const out = [`% Generating ${bits} bit RSA keys, keys will be non-exportable...`, `[OK] (elapsed time was 1 seconds)`];
  return out;
}
function rsaPreflight(ctx: Ctx): string[] | null {
  const d = ctx.dev;
  if (d.name === 'Router' || d.name === 'Switch') return ['% Please define a hostname other than Router.'];
  if (!d.domainName) return ['% Please define a domain-name first.'];
  return null;
}
add(
  c(['config'], 'ip domain-name <name|WORD|Default domain name (needed for RSA keys)>', (ctx, a) => void (ctx.dev.domainName = a.name)),
  c(['config'], 'ip domain name <name|WORD|Default domain name (needed for RSA keys)>', (ctx, a) => void (ctx.dev.domainName = a.name)),
  c(['config'], 'no ip domain-name', (ctx) => void (ctx.dev.domainName = undefined)),
  c(['config'], 'no ip domain name', (ctx) => void (ctx.dev.domainName = undefined)),
  c(['config'], 'crypto key generate rsa', (ctx) => {
    const e = rsaPreflight(ctx);
    if (e) return e;
    ctx.ses.pending = { kind: 'modulus', prompt: 'How many bits in the modulus [512]: ' };
    return [
      `The name for the keys will be: ${ctx.dev.name}.${ctx.dev.domainName}`,
      'Choose the size of the key modulus in the range of 360 to 4096 for your',
      '  General Purpose Keys. Choosing a key modulus greater than 512 may take',
      '  a few minutes.',
      '',
    ];
  }),
  c(['config'], 'crypto key generate rsa [general-keys] modulus <bits|360-4096|Key size in bits (1024+ for SSHv2)|num>', (ctx, a) => {
    const e = rsaPreflight(ctx);
    if (e) return e;
    return [`The name for the keys will be: ${ctx.dev.name}.${ctx.dev.domainName}`, '', ...rsaKeys(ctx, +a.bits)];
  }),
  c(['config'], 'crypto key zeroize rsa', (ctx) => {
    ctx.dev.rsaKeyBits = undefined;
    return ['% All keys will be removed.', '% All router certs issued using these keys will also be removed.'];
  }),
  c(['config'], 'ip ssh version <v|1-2|SSH version to allow|num>', (ctx, a) => {
    if (+a.v === 2 && (ctx.dev.rsaKeyBits ?? 0) < 768) {
      ctx.dev.sshVersion = 2;
      return ['Please create RSA keys (of at least 768 bits size) to enable SSH v2.'];
    }
    ctx.dev.sshVersion = +a.v;
  }),
  c(['config'], 'no ip ssh version', (ctx) => void (ctx.dev.sshVersion = undefined)),
  c(['config'], 'username <user|WORD|Account name> [privilege] [lvl|0-15|Privilege level|num] secret <pw|WORD|Password (stored as a hash)>', (ctx, a) => {
    ctx.dev.users[a.user] = { secret: a.pw, privilege: a.lvl ? +a.lvl : undefined };
  }),
  c(['config'], 'username <user|WORD|Account name> [privilege] [lvl|0-15|Privilege level|num] password <pw|WORD|Password (plaintext unless service password-encryption)>', (ctx, a) => {
    ctx.dev.users[a.user] = { password: a.pw, privilege: a.lvl ? +a.lvl : undefined };
  }),
  c(['config'], 'no username <user|WORD|Account to delete>', (ctx, a) => void delete ctx.dev.users[a.user]),
  c(['config'], 'enable secret <pw|WORD|Privileged EXEC secret (hashed)>', (ctx, a) => {
    if (a.pw === ctx.dev.enablePassword) return ['The enable secret you have chosen is the same as your enable password.', 'This is not recommended.  Re-enter the enable secret.'];
    ctx.dev.enableSecret = a.pw;
  }),
  c(['config'], 'enable password <pw|WORD|Privileged EXEC password (legacy — shown in plaintext)>', (ctx, a) => {
    if (a.pw === ctx.dev.enableSecret) return ['The enable password you have chosen is the same as your enable secret.', 'This is not recommended.  Re-enter the enable password.'];
    ctx.dev.enablePassword = a.pw;
  }),
  c(['config'], 'no enable secret', (ctx) => void (ctx.dev.enableSecret = undefined)),
  c(['config'], 'no enable password', (ctx) => void (ctx.dev.enablePassword = undefined)),
  c(['config'], 'service password-encryption', (ctx) => void (ctx.dev.svcPwdEnc = true)),
  c(['config'], 'no service password-encryption', (ctx) => void (ctx.dev.svcPwdEnc = false)),
  c(['config'], 'line console <n|0|Console line number|num>', (ctx) => {
    ctx.ses.line = { kind: 'console' };
    ctx.ses.mode = 'config-line';
  }),
  c(['config'], 'line vty <a|0-15|First line|num> [b|0-15|Last line|num]', (ctx, a) => {
    const lo = +a.a;
    const hi = a.b !== undefined ? +a.b : lo;
    if (hi < lo) return ['% Invalid line range'];
    ctx.ses.line = { kind: 'vty', a: lo, b: hi };
    ctx.ses.mode = 'config-line';
  }),
  c(['config-line'], 'password <pw|WORD|Line password>', (ctx, a) => eachLine(ctx, (l) => void (l.password = a.pw))),
  c(['config-line'], 'no password', (ctx) => eachLine(ctx, (l) => void (l.password = undefined))),
  c(['config-line'], 'login', (ctx) => {
    let warn = false;
    eachLine(ctx, (l) => {
      l.login = true;
      l.loginLocal = false;
      if (!l.password) warn = true;
    });
    return warn ? ['% Login disabled on line, until \'password\' is set'] : [];
  }),
  c(['config-line'], 'login local', (ctx) => eachLine(ctx, (l) => void ((l.loginLocal = true), (l.login = false)))),
  c(['config-line'], 'no login', (ctx) => eachLine(ctx, (l) => void ((l.login = false), (l.loginLocal = false)))),
  c(['config-line'], 'transport input <protos...|ssh telnet all none|Protocols allowed in, e.g. ssh  or  ssh telnet>', (ctx, a) => {
    const words = a.protos.toLowerCase().split(/\s+/);
    const full = words.map((w) => ['ssh', 'telnet', 'all', 'none'].find((x) => x.startsWith(w)));
    if (full.some((x) => !x)) return ["% Invalid input detected at '^' marker."];
    const set = [...new Set(full as string[])];
    if ((set.includes('all') || set.includes('none')) && set.length > 1) return ["% Invalid input detected at '^' marker."];
    const v = set.includes('telnet') && set.includes('ssh') ? 'telnet ssh' : set[0];
    eachLine(ctx, (l) => void (l.transport = v));
  }),
  c(['config-line'], 'no transport input', (ctx) => eachLine(ctx, (l) => void (l.transport = undefined))),
  c(['config-line'], 'exec-timeout <m|0-35791|Minutes (0 0 = never)|num> [s|0-2147483|Seconds|num]', (ctx, a) => eachLine(ctx, (l) => void (l.execTimeout = `${a.m} ${a.s ?? 0}`))),
  c(['config-line'], 'no exec-timeout', (ctx) => eachLine(ctx, (l) => void (l.execTimeout = undefined))),
  c(['config-line'], 'logging synchronous', (ctx) => eachLine(ctx, (l) => void (l.synchronous = true))),
  c(['config-line'], 'no logging synchronous', (ctx) => eachLine(ctx, (l) => void (l.synchronous = false))),
  c(['config-line'], 'access-class <acl|WORD or number|ACL restricting who may connect> in', (ctx, a) => eachLine(ctx, (l) => void (l.accessClass = a.acl))),
  c(['config-line'], 'no access-class <acl|WORD or number|ACL> in', (ctx) => eachLine(ctx, (l) => void (l.accessClass = undefined))),
);

// ================= Ping / traceroute / PC commands =================
function pingApply(ctx: Ctx, dst: string): string[] {
  const res = simulatePing(world(ctx), ctx.dev.id, dst, true);
  ctx.events.push({ from: ctx.dev.id, dst, success: res.success, firstIf: res.firstIf });
  if (ctx.dev.kind === 'pc') {
    const L = [`Pinging ${dst} with 32 bytes of data:`, ''];
    for (let k = 0; k < 4; k++) {
      if (res.code === 'ok' && !(k === 0 && res.arpMiss)) L.push(`Reply from ${dst}: bytes=32 time<1ms TTL=${dst.startsWith('127') ? 128 : 254}`);
      else if (res.code === 'denied') L.push('Reply from gateway: Destination host unreachable.');
      else L.push('Request timed out.');
    }
    const got = res.code === 'ok' ? (res.arpMiss ? 3 : 4) : 0;
    L.push('', `Ping statistics for ${dst}:`, `    Packets: Sent = 4, Received = ${got}, Lost = ${4 - got} (${(4 - got) * 25}% loss),`);
    return L;
  }
  let marks: string;
  if (res.code === 'ok') marks = res.arpMiss ? '.!!!!' : '!!!!!';
  else if (res.code === 'denied') marks = 'U.U.U';
  else if (res.code === 'unreachable') marks = '.....';
  else marks = '.....';
  const ok = marks.split('').filter((x) => x === '!').length;
  return [
    'Type escape sequence to abort.',
    `Sending 5, 100-byte ICMP Echos to ${dst}, timeout is 2 seconds:`,
    marks,
    `Success rate is ${ok * 20} percent (${ok}/5)${ok ? ', round-trip min/avg/max = 1/1/2 ms' : ''}`,
  ];
}

function traceApply(ctx: Ctx, dst: string, pc: boolean): string[] {
  const res = simulatePing(world(ctx), ctx.dev.id, dst, true);
  const hops = res.hops ?? [];
  const L = pc
    ? ['', `Tracing route to ${dst} over a maximum of 30 hops:`, '']
    : ['Type escape sequence to abort.', `Tracing the route to ${dst}`, 'VRF info: (vrf in name/id, vrf out name/id)'];
  hops.forEach((h, k) => {
    L.push(pc ? `  ${String(k + 1).padStart(2)}   <1 ms    <1 ms    <1 ms    ${h}` : `  ${k + 1} ${h} 0 msec 0 msec 0 msec`);
  });
  if (!res.success) {
    for (let k = hops.length; k < hops.length + 3; k++) L.push(pc ? `  ${String(k + 1).padStart(2)}     *        *        *     Request timed out.` : `  ${k + 1}  *  *  * `);
    if (!pc) L.push('(the trace keeps going until 30 hops — stopped here in the drill)');
  }
  if (pc) L.push('', 'Trace complete.');
  return L;
}

add(
  c(['user', 'priv'], 'ping <ip|A.B.C.D|Destination IP address|ip>', (ctx, a) => pingApply(ctx, a.ip)),
  c(['user', 'priv'], 'traceroute <ip|A.B.C.D|Destination IP address|ip>', (ctx, a) => traceApply(ctx, a.ip, false)),
  c(['pc'], 'ping <ip|A.B.C.D|Destination IP address|ip>', (ctx, a) => pingApply(ctx, a.ip)),
  c(['pc'], 'tracert <ip|A.B.C.D|Destination IP address|ip>', (ctx, a) => traceApply(ctx, a.ip, true)),
  c(['pc'], 'ipconfig', (ctx) => {
    const e = pcNic(ctx.dev);
    return [
      '',
      'FastEthernet0 Connection:(default port)',
      '',
      `   Connection-specific DNS Suffix..: `,
      `   IPv4 Address....................: ${e?.ip?.addr ?? '0.0.0.0'}`,
      `   Subnet Mask.....................: ${e?.ip?.mask ?? '0.0.0.0'}`,
      `   Default Gateway.................: ${ctx.dev.defaultGateway ?? '0.0.0.0'}`,
      '',
    ];
  }),
  c(['pc'], 'ipconfig /all', (ctx) => {
    const e = pcNic(ctx.dev);
    return [
      '',
      'FastEthernet0 Connection:(default port)',
      '',
      `   Physical Address................: ${ifaceMac(ctx.dev.id, e.name).toUpperCase()}`,
      `   DHCP Enabled....................: ${e.dhcp ? 'Yes' : 'No'}`,
      `   IPv4 Address....................: ${e?.ip?.addr ?? '0.0.0.0'}`,
      `   Subnet Mask.....................: ${e?.ip?.mask ?? '0.0.0.0'}`,
      `   Default Gateway.................: ${ctx.dev.defaultGateway ?? '0.0.0.0'}`,
      `   DNS Servers.....................: ${ctx.dev.dns.nameServer ?? '0.0.0.0'}`,
      '',
    ];
  }),
  c(['pc'], 'ipconfig /release', (ctx) => {
    const e = pcNic(ctx.dev);
    e.ip = undefined;
    e.dhcp = true;
    ctx.dev.defaultGateway = undefined;
    return ['', '   IP Address......................: 0.0.0.0', '   Subnet Mask.....................: 0.0.0.0', '   Default Gateway.................: 0.0.0.0'];
  }),
  c(['pc'], 'ipconfig /renew', (ctx) => {
    const e = pcNic(ctx.dev);
    e.dhcp = true;
    const lease = dhcpRequest(world(ctx), ctx.dev, e);
    if (!lease) return ['DHCP request failed. (no DHCP server answered — check the pool, the relay "ip helper-address", and the VLAN)'];
    e.ip = { addr: lease.ip, mask: lease.mask };
    ctx.dev.defaultGateway = lease.gw;
    if (lease.dns) ctx.dev.dns.nameServer = lease.dns;
    return ['', `   IP Address......................: ${lease.ip}`, `   Subnet Mask.....................: ${lease.mask}`, `   Default Gateway.................: ${lease.gw ?? '0.0.0.0'}`, `   DNS Server......................: ${lease.dns ?? '0.0.0.0'}`];
  }),
  c(['pc'], 'arp -a', (ctx) => {
    const ent = Object.entries(ctx.dev.arp);
    if (!ent.length) return ['No ARP Entries Found'];
    return ['  Internet Address      Physical Address      Type', ...ent.map(([ip, mac]) => `  ${ip.padEnd(22)}${mac.padEnd(22)}dynamic`)];
  }),
  c(['pc'], 'ip address <ip|A.B.C.D|This PC\'s IP address|ip> <mask|A.B.C.D|Subnet mask|ip>', (ctx, a) => {
    const e = pcNic(ctx.dev);
    if (e) {
      e.ip = { addr: a.ip, mask: a.mask };
      e.dhcp = false;
      e.shutdown = false;
    }
  }),
  c(['pc'], 'gateway <ip|A.B.C.D|Default gateway for this PC|ip>', (ctx, a) => void (ctx.dev.defaultGateway = a.ip)),
);

// ================= HSRP (describe-level) =================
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
  c(IF, 'standby version <v|1-2|HSRP version|num>', (ctx, a) => stby(ctx, (s) => void (s.version = +a.v))),
  c(IF, 'standby <g|0-4095|HSRP group number|num> ip <vip|A.B.C.D|Virtual IP shared by the routers|ip>', (ctx, a) => stbyGroup(ctx, +a.g, (grp) => void (grp.ip = a.vip))),
  c(IF, 'standby <g|0-4095|HSRP group number|num> priority <pri|0-255|Higher priority wins the active role|num>', (ctx, a) => stbyGroup(ctx, +a.g, (grp) => void (grp.priority = +a.pri))),
  c(IF, 'standby <g|0-4095|HSRP group number|num> preempt', (ctx, a) => stbyGroup(ctx, +a.g, (grp) => void (grp.preempt = true))),
  c(IF, 'no standby <g|0-4095|HSRP group|num> [what...|SETTING|Setting to remove]', (ctx, a) =>
    eachIf(ctx, (i) => {
      if (!i.standby) return;
      if (!a.what) delete i.standby.groups[+a.g];
      else if (/^pri/.test(a.what)) delete i.standby.groups[+a.g]?.priority;
      else if (/^pre/.test(a.what) && i.standby.groups[+a.g]) i.standby.groups[+a.g].preempt = false;
    }),
  ),
);

// ================= DHCP server (describe-level) =================
const pool = (ctx: Ctx) => (ctx.ses.dhcpPool ? ctx.dev.dhcpServer.pools[ctx.ses.dhcpPool] : undefined);
add(
  c(['config'], 'ip dhcp excluded-address <low|A.B.C.D|First excluded address|ip> [high|A.B.C.D|Last excluded address|ip]', (ctx, a) => {
    ctx.dev.dhcpServer.excluded.push({ low: a.low, high: a.high ?? a.low });
  }),
  c(['config'], 'no ip dhcp excluded-address <low|A.B.C.D|First|ip> [high|A.B.C.D|Last|ip]', (ctx, a) => {
    ctx.dev.dhcpServer.excluded = ctx.dev.dhcpServer.excluded.filter((e) => e.low !== a.low);
  }),
  c(['config'], 'ip dhcp pool <name|WORD|Name for the DHCP pool>', (ctx, a) => {
    ctx.dev.dhcpServer.pools[a.name] ??= {};
    ctx.ses.dhcpPool = a.name;
    ctx.ses.mode = 'config-dhcp';
  }),
  c(['config'], 'no ip dhcp pool <name|WORD|Pool to delete>', (ctx, a) => void delete ctx.dev.dhcpServer.pools[a.name]),
  c(['config-dhcp'], 'network <net|A.B.C.D|Subnet clients draw addresses from|ip> <mask|A.B.C.D or /LEN|Subnet mask|ip>', (ctx, a) => {
    const p = pool(ctx);
    if (p) p.network = { net: a.net, mask: a.mask };
  }),
  c(['config-dhcp'], 'default-router <ip|A.B.C.D|Default gateway handed to clients|ip>', (ctx, a) => {
    const p = pool(ctx);
    if (p) p.defaultRouter = a.ip;
  }),
  c(['config-dhcp'], 'dns-server <ip|A.B.C.D|DNS server handed to clients|ip>', (ctx, a) => {
    const p = pool(ctx);
    if (p) p.dnsServer = a.ip;
  }),
  c(['config-dhcp'], 'domain-name <name|WORD|Domain name handed to clients>', (ctx, a) => {
    const p = pool(ctx);
    if (p) p.domainName = a.name;
  }),
  c(['config-dhcp'], 'lease <d|0-365|Days|num> [h|0-23|Hours|num] [m|0-59|Minutes|num]', (ctx, a) => {
    const p = pool(ctx);
    if (p) p.lease = [a.d, a.h, a.m].filter((x) => x !== undefined).join(' ');
  }),
  c(['config-dhcp'], 'lease infinite', (ctx) => {
    const p = pool(ctx);
    if (p) p.lease = 'infinite';
  }),
);

// ================= DNS (describe-level) =================
add(
  c(['config'], 'ip dns server', (ctx) => void (ctx.dev.dns.server = true)),
  c(['config'], 'no ip dns server', (ctx) => void (ctx.dev.dns.server = false)),
  c(['config'], 'ip host <name|WORD|Hostname to map> <ip|A.B.C.D|Address for the host|ip>', (ctx, a) => void (ctx.dev.dns.hosts[a.name] = a.ip)),
  c(['config'], 'no ip host <name|WORD|Hostname> [ip|A.B.C.D|Address|ip]', (ctx, a) => void delete ctx.dev.dns.hosts[a.name]),
  c(['config'], 'ip name-server <ip|A.B.C.D|DNS server for name lookups|ip>', (ctx, a) => void (ctx.dev.dns.nameServer = a.ip)),
  c(['config'], 'no ip name-server [ip|A.B.C.D|Server|ip]', (ctx) => void (ctx.dev.dns.nameServer = undefined)),
  c(['config'], 'ip domain lookup', (ctx) => void (ctx.dev.dns.lookup = true)),
  c(['config'], 'no ip domain lookup', (ctx) => void (ctx.dev.dns.lookup = false)),
  c(['config'], 'ip domain-lookup', (ctx) => void (ctx.dev.dns.lookup = true)),
  c(['config'], 'no ip domain-lookup', (ctx) => void (ctx.dev.dns.lookup = false)),
);

// ================= SNMP (describe-level) =================
add(
  c(['config'], 'snmp-server contact <text...|LINE|Contact info for this device>', (ctx, a) => void (ctx.dev.snmp.contact = a.text)),
  c(['config'], 'snmp-server location <text...|LINE|Physical location of this device>', (ctx, a) => void (ctx.dev.snmp.location = a.text)),
  c(['config'], 'snmp-server community <str|WORD|Community string (acts as a password)> ro', (ctx, a) => void ctx.dev.snmp.communities.push({ str: a.str, mode: 'ro' })),
  c(['config'], 'snmp-server community <str|WORD|Community string (acts as a password)> rw', (ctx, a) => void ctx.dev.snmp.communities.push({ str: a.str, mode: 'rw' })),
  c(['config'], 'no snmp-server community <str|WORD|Community string>', (ctx, a) => {
    ctx.dev.snmp.communities = ctx.dev.snmp.communities.filter((x) => x.str !== a.str);
  }),
  c(['config'], 'snmp-server host <ip|A.B.C.D|NMS to send notifications to|ip> version <v|1, 2c or 3|SNMP version|word> <comm|WORD|Community string>', (ctx, a) => {
    ctx.dev.snmp.hosts.push({ ip: a.ip, version: a.v, community: a.comm });
  }),
  c(['config'], 'snmp-server enable traps <what...|LINE|Trap types, e.g. "snmp linkdown linkup" or "config">', (ctx, a) => void ctx.dev.snmp.traps.push(a.what)),
);

// ================= Syslog (describe-level) =================
const LOG_LEVELS = ['emergencies', 'alerts', 'critical', 'errors', 'warnings', 'notifications', 'informational', 'debugging'];
const logLevel = (s: string) => LOG_LEVELS.find((l) => l.startsWith(s.toLowerCase())) ?? (V.num(s) && +s <= 7 ? LOG_LEVELS[+s] : undefined);
for (const dest of ['console', 'monitor', 'buffered', 'trap'] as const) {
  add(
    c(['config'], `logging ${dest} <level|0-7 or name|Lowest severity to send (0 emergencies … 7 debugging)>`, (ctx, a) => {
      const l = logLevel(a.level);
      if (!l) return ["% Invalid input detected at '^' marker."];
      ctx.dev.syslog[dest] = l;
      if (dest === 'console') ctx.dev.syslog.consoleOff = false;
    }),
  );
}
add(
  c(['config'], 'no logging console', (ctx) => void (ctx.dev.syslog.consoleOff = true)),
  c(['config'], 'logging console', (ctx) => void ((ctx.dev.syslog.consoleOff = false), (ctx.dev.syslog.console = undefined))),
  c(['config'], 'logging <ip|A.B.C.D|Syslog server|ip>', (ctx, a) => void (!ctx.dev.syslog.hosts.includes(a.ip) && ctx.dev.syslog.hosts.push(a.ip))),
  c(['config'], 'logging host <ip|A.B.C.D|Syslog server|ip>', (ctx, a) => void (!ctx.dev.syslog.hosts.includes(a.ip) && ctx.dev.syslog.hosts.push(a.ip))),
  c(['config'], 'no logging host <ip|A.B.C.D|Syslog server|ip>', (ctx, a) => void (ctx.dev.syslog.hosts = ctx.dev.syslog.hosts.filter((h) => h !== a.ip))),
  c(['config'], 'service timestamps log datetime [msec]', (ctx) => void (ctx.dev.syslog.timestamps = 'datetime')),
  c(['config'], 'service timestamps log uptime', (ctx) => void (ctx.dev.syslog.timestamps = 'uptime')),
  c(['config'], 'no service timestamps [rest...|log ...|Which timestamps]', (ctx) => void (ctx.dev.syslog.timestamps = undefined)),
  c(['config'], 'service sequence-numbers', (ctx) => void (ctx.dev.syslog.sequence = true)),
  c(['config'], 'no service sequence-numbers', (ctx) => void (ctx.dev.syslog.sequence = false)),
);

// ================= VTP / DTP (beyond CCNA v1.1) =================
for (const m of ['server', 'client', 'transparent', 'off']) {
  add(
    c(['config'], `vtp mode ${m}`, (ctx) => {
      ctx.dev.vtp.mode = m;
      return [`Setting device to VTP ${m === 'off' ? 'Off' : m.toUpperCase()} mode${m === 'off' ? '' : '.'}`];
    }),
  );
}
add(
  c(['config'], 'vtp domain <name|WORD|VTP domain name>', (ctx, a) => {
    ctx.dev.vtp.domain = a.name;
    return [`Changing VTP domain name from NULL to ${a.name}`];
  }),
  c(['config'], 'vtp version <v|1-3|VTP version|num>', (ctx, a) => void (ctx.dev.vtp.version = +a.v)),
);

// ================= GRE (beyond CCNA v1.1) =================
add(
  c(IF, 'tunnel source <if|IFACE|Interface whose IP becomes the outer source|iface>', (ctx, a) => eachIf(ctx, (i) => void (i.tunnelSource = normalizeIface(a.if)!))),
  c(IF, 'tunnel destination <ip|A.B.C.D|Remote tunnel endpoint|ip>', (ctx, a) => eachIf(ctx, (i) => void (i.tunnelDest = a.ip))),
);

// ================= Files / IOS upgrade (4.9 describe-level) =================
add(
  c(['priv'], 'copy tftp: flash:', (ctx) => {
    const file = 'c2900-universalk9-mz.SPA.158-3.M2.bin';
    if (!ctx.dev.flash.files.includes(file)) ctx.dev.flash.files.push(file);
    return [
      'Address or name of remote host []? 10.99.99.100',
      `Source filename []? ${file}`,
      `Destination filename [${file}]?`,
      'Accessing tftp://10.99.99.100/... Loading !!!!!!!!!!!!!!!!!!',
      '[OK - 99887766 bytes]',
    ];
  }),
  c(['priv'], 'copy ftp: flash:', (ctx) => {
    if (!ctx.dev.ftpUser || !ctx.dev.ftpPass) return ['%Error opening ftp://10.99.99.100/... (Incorrect Login/Password) — set ip ftp username/password first'];
    const file = 'c2900-universalk9-mz.SPA.158-3.M2.bin';
    if (!ctx.dev.flash.files.includes(file)) ctx.dev.flash.files.push(file);
    return ['Accessing ftp://10.99.99.100/... Loading !!!!!!!!!!!!!!!!!!', '[OK - 99887766 bytes]'];
  }),
  c(['config'], 'ip ftp username <name|WORD|Username for FTP transfers>', (ctx, a) => void (ctx.dev.ftpUser = a.name)),
  c(['config'], 'ip ftp password <pw|WORD|Password for FTP transfers>', (ctx, a) => void (ctx.dev.ftpPass = a.pw)),
  c(['config'], 'boot system <file...|flash:FILENAME|IOS image to boot>', (ctx, a) => void (ctx.dev.flash.bootSystem = a.file.replace(/^flash:/, ''))),
  c(['config'], 'no boot system [file...|flash:FILENAME|Entry to remove]', (ctx) => void (ctx.dev.flash.bootSystem = undefined)),
  c(['priv'], 'delete <file...|flash:FILENAME|File to delete from flash>', (ctx, a) => {
    const f = a.file.replace(/^flash:/, '');
    if (!ctx.dev.flash.files.includes(f)) return [`%Error deleting flash:${f} (No such file or directory)`];
    ctx.dev.flash.files = ctx.dev.flash.files.filter((x) => x !== f);
    return [`Delete filename [${f}]?`, `Delete flash:${f}? [confirm]`];
  }),
);

// ================= PoE (1.1.h describe-level) =================
add(
  c(IF, 'power inline police', (ctx) => eachIf(ctx, (i) => void (i.poePolice = 'err-disable'))),
  c(IF, 'power inline police action err-disable', (ctx) => eachIf(ctx, (i) => void (i.poePolice = 'err-disable'))),
  c(IF, 'power inline police action log', (ctx) => eachIf(ctx, (i) => void (i.poePolice = 'log'))),
  c(IF, 'no power inline police', (ctx) => eachIf(ctx, (i) => void (i.poePolice = undefined))),
);

// ================= Sandbox cabling (drill-app meta-commands) =================
const cablePorts = (dev: DeviceState) => Object.values(dev.interfaces).filter((i) => !isLogical(i.name) && !isPo(i.name));
add(
  {
    modes: ['user', 'priv', 'pc'],
    exam: false,
    toks: [
      { kind: 'kw', word: 'connect', help: 'Cable an interface on THIS device to another device (Sandbox only — not an IOS command)' },
      { kind: 'kw', word: 'available', help: "List this device's physical ports and what they are cabled to" },
    ],
    apply: (ctx) => {
      if (!ctx.sandbox) return ['% connect is only available in Sandbox mode.'];
      const L = [`Ports on ${ctx.dev.name}:`];
      for (const i of cablePorts(ctx.dev)) {
        const link = ctx.links.find((l) => (l.a[0] === ctx.dev.id && l.a[1] === i.name) || (l.b[0] === ctx.dev.id && l.b[1] === i.name));
        if (link) {
          const [pd, pif] = link.a[0] === ctx.dev.id ? link.b : link.a;
          L.push(`  ${i.name.padEnd(24)}connected to ${ctx.devices[pd]?.name ?? pd} ${pif}`);
        } else L.push(`  ${i.name.padEnd(24)}free`);
      }
      return L;
    },
  },
  {
    modes: ['user', 'priv', 'pc'],
    exam: false,
    toks: [
      { kind: 'kw', word: 'connect', help: 'Cable an interface on THIS device to another device (Sandbox only — not an IOS command)' },
      { kind: 'param', word: 'lif', placeholder: 'LOCAL-IF', help: 'Interface on this device, e.g. g0/0', validate: V.word },
      { kind: 'param', word: 'peer', placeholder: 'DEVICE', help: 'Name of the device to connect to, e.g. SW1', validate: V.word },
      { kind: 'param', word: 'pif', placeholder: 'THEIR-IF', help: 'Interface on the other device, e.g. g0/1', validate: V.word },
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
      const used = (dev: string, ifn: string) => ctx.links.some((l) => (l.a[0] === dev && l.a[1] === ifn) || (l.b[0] === dev && l.b[1] === ifn));
      if (used(ctx.dev.id, lif)) return [`% ${lif} is already cabled — "disconnect ${a.lif}" first.`];
      if (used(peer.id, pif)) return [`% ${peer.name} ${pif} is already cabled.`];
      ctx.links.push({ a: [ctx.dev.id, lif], b: [peer.id, pif] });
      ctx.onTopologyChange?.();
      return [`(cable) ${ctx.dev.name} ${lif} <--> ${peer.name} ${pif}`];
    },
  },
  {
    modes: ['user', 'priv', 'pc'],
    exam: false,
    toks: [
      { kind: 'kw', word: 'disconnect', help: 'Unplug the cable on an interface of THIS device (Sandbox only — not an IOS command)' },
      { kind: 'param', word: 'lif', placeholder: 'LOCAL-IF', help: 'Interface on this device, e.g. g0/0', validate: V.word },
    ],
    apply: (ctx, a) => {
      if (!ctx.sandbox) return ['% disconnect is only available in Sandbox mode.'];
      const lif = normalizeIface(a.lif);
      if (!lif) return [`% No such interface: ${a.lif}`];
      const idx = ctx.links.findIndex((l) => (l.a[0] === ctx.dev.id && l.a[1] === lif) || (l.b[0] === ctx.dev.id && l.b[1] === lif));
      if (idx === -1) return [`% Nothing is cabled to ${lif}.`];
      ctx.links.splice(idx, 1);
      ctx.onTopologyChange?.();
      return [`(cable) ${lif} unplugged`];
    },
  },
);

export { isPhysical };
