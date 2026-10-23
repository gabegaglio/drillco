// Which commands the CCNA 200-301 v1.1 exam expects you to configure/verify,
// plus the context rules that decide where a command exists at all.
//
// The engine accepts far more IOS than the exam needs (so the CLI behaves like a real
// device), but labs only GRADE exam commands, `?` help marks them with ★, and the
// command reference can filter to them.

import type { Ctx, Spec } from './types';
import { isL3Iface, isLogical, isPo, isSubif } from './topology';

/** Keyword paths (params as *) whose prefix marks a command as exam material. */
const EXAM_STEMS = [
  // navigation / config management (1.x, everywhere)
  'enable', 'disable', 'configure terminal', 'exit', 'end', 'do',
  'copy running-config startup-config', 'write', 'erase startup-config', 'write erase', 'reload',
  'show running-config', 'show startup-config', 'show version', 'show history', 'show clock',
  'hostname', 'interface', 'description', 'shutdown',
  // 1.4 interface & cable issues
  'speed', 'duplex', 'show interfaces', 'show ip interface', 'show interfaces status',
  // 1.6 / 1.8 / 1.10 addressing
  'ip address', 'ipv6 unicast-routing', 'ipv6 address', 'ipv6 enable', 'show ipv6 interface',
  'ping', 'traceroute', 'tracert', 'ipconfig', 'show arp', 'show ip arp', 'arp -a',
  // 2.1 / 2.2 VLANs, trunks, inter-VLAN routing
  'vlan', 'name', 'show vlan', 'switchport', 'show interfaces trunk', 'show interfaces * switchport',
  'encapsulation dot1q', 'ip routing', 'ip default-gateway', 'show mac address-table',
  // 2.3 CDP / LLDP
  'cdp run', 'cdp enable', 'lldp run', 'lldp transmit', 'lldp receive', 'show cdp', 'show lldp',
  // 2.4 EtherChannel
  'channel-group', 'channel-protocol', 'show etherchannel', 'port-channel load-balance',
  // 2.5 Rapid PVST+
  'spanning-tree', 'show spanning-tree',
  // 2.8 / 4.8 / 5.3 device access
  'ip domain-name', 'ip domain name', 'crypto key generate rsa', 'ip ssh version', 'show ip ssh', 'show ssh',
  'username', 'line', 'login', 'password', 'transport input', 'enable secret', 'enable password',
  'service password-encryption', 'exec-timeout', 'ssh', 'telnet',
  // 3.x routing
  'ip route', 'ipv6 route', 'show ip route', 'show ipv6 route', 'router ospf', 'network', 'router-id',
  'passive-interface', 'default-information originate', 'ip ospf', 'auto-cost reference-bandwidth',
  'bandwidth', 'show ip ospf', 'show ip protocols', 'clear ip ospf process',
  // 4.1 NAT, 4.2 NTP, 4.6 DHCP client/relay
  'ip nat', 'show ip nat', 'clear ip nat translation', 'ntp server', 'ntp master', 'ntp update-calendar', 'show ntp',
  'clock timezone', 'clock set', 'clock update-calendar', 'show calendar',
  'ip helper-address', 'ipconfig /release', 'ipconfig /renew',
  // 5.6 ACLs, 5.7 L2 security
  'access-list', 'ip access-list', 'permit', 'deny', 'remark', 'ip access-group', 'access-class',
  'show access-lists', 'show ip access-lists',
  'ip dhcp snooping', 'ip arp inspection', 'show ip dhcp snooping', 'show ip arp inspection',
  'show port-security', 'errdisable recovery',
];

/** The keyword path of a spec, params as "*", leading "no" removed. */
export function specPath(s: Spec): string {
  const words = s.toks.map((t) => (t.kind === 'kw' ? t.word : '*'));
  if (words[0] === 'no' || words[0] === 'default') words.shift();
  return words.join(' ');
}

export function isExamPath(path: string): boolean {
  return EXAM_STEMS.some((stem) => path === stem || path.startsWith(stem + ' '));
}

// ---------- context rules (where a command exists) ----------

const sel = (ctx: Ctx) => ctx.ses.ifaces.map((n) => ctx.dev.interfaces[n]).filter(Boolean);
const isSwitch = (ctx: Ctx) => ctx.dev.kind === 'switch';
/** every selected interface is a switch L2 port (physical or Port-channel, not routed) */
const l2Port = (ctx: Ctx) => isSwitch(ctx) && sel(ctx).every((i) => !i.routed && !isLogical(i.name));
/** every selected interface can hold an IP (router port, SVI, loopback, routed switch port) */
const l3If = (ctx: Ctx) => sel(ctx).every((i) => isL3Iface(ctx.dev, i));
const physical = (ctx: Ctx) => sel(ctx).every((i) => !isLogical(i.name) && !isPo(i.name));
const switchPhysOrPo = (ctx: Ctx) => isSwitch(ctx) && sel(ctx).every((i) => !isLogical(i.name));

type Rule = [modes: string[], prefix: string, avail: (ctx: Ctx) => boolean];

const RULES: Rule[] = [
  [['config-if'], 'switchport', switchPhysOrPo], // bare `switchport` / `no switchport`
  [['config-if'], 'switchport *', l2Port], // replaced below for keyword children
  [['config-if'], 'spanning-tree', (ctx) => isSwitch(ctx) && sel(ctx).every((i) => !isLogical(i.name))],
  [['config-if'], 'channel-group', physical],
  [['config-if'], 'channel-protocol', physical],
  [['config-if'], 'speed', physical],
  [['config-if'], 'duplex', physical],
  [['config-if'], 'lldp', physical],
  [['config-if'], 'ip address', l3If],
  [['config-if'], 'ip helper-address', l3If],
  [['config-if'], 'ip access-group', l3If],
  [['config-if'], 'ip nat', l3If],
  [['config-if'], 'ip ospf', l3If],
  [['config-if'], 'ipv6', l3If],
  [['config-if'], 'standby', l3If],
  [['config-if'], 'tunnel', (ctx) => sel(ctx).every((i) => i.name.startsWith('Tunnel'))],
  [['config-if'], 'power', isSwitch],
  [['config-if'], 'ip dhcp snooping', isSwitch],
  [['config-if'], 'ip arp inspection', isSwitch],
  [['config-if'], 'encapsulation', (ctx) => sel(ctx).every((i) => isSubif(i.name))],
  [['config'], 'vlan', isSwitch],
  [['config'], 'vtp', isSwitch],
  [['config'], 'spanning-tree', isSwitch],
  [['config'], 'ip dhcp snooping', isSwitch],
  [['config'], 'ip arp inspection', isSwitch],
  [['config'], 'errdisable', isSwitch],
  [['config'], 'port-channel load-balance', isSwitch],
  [['priv', 'user'], 'show vlan', isSwitch],
  [['priv', 'user'], 'show spanning-tree', isSwitch],
  [['priv', 'user'], 'show interfaces trunk', isSwitch],
  [['priv', 'user'], 'show interfaces status', isSwitch],
  [['priv', 'user'], 'show interfaces * switchport', isSwitch],
  [['priv', 'user'], 'show vtp', isSwitch],
  [['priv', 'user'], 'show port-security', isSwitch],
  [['priv', 'user'], 'show mac address-table', isSwitch],
  [['priv', 'user'], 'show ip dhcp snooping', isSwitch],
  [['priv', 'user'], 'show ip arp inspection', isSwitch],
  [['priv', 'user'], 'show errdisable', isSwitch],
  [['priv', 'user'], 'show power', isSwitch],
];

/** Tag exam membership and attach context gates. Called once at load. */
export function decorateSpecs(specs: Spec[]): void {
  for (const s of specs) {
    const path = specPath(s);
    s.exam ??= isExamPath(path);
    if (s.avail) continue;
    const gates: ((ctx: Ctx) => boolean)[] = [];
    for (const [modes, prefix, fn] of RULES) {
      if (!s.modes.some((m) => modes.includes(m) || (m === 'config-subif' && modes.includes('config-if')))) continue;
      if (prefix === 'switchport' ? path === 'switchport' : path === prefix || path.startsWith(prefix + ' ') || (prefix.endsWith(' *') && path.startsWith(prefix.slice(0, -1)))) {
        gates.push(fn);
      }
    }
    if (gates.length) s.avail = (ctx) => gates.every((g) => g(ctx));
  }
}
