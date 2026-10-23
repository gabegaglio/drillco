// Real IOS keywords that the drill does NOT simulate ("phantoms").
// They exist so abbreviation behaves like a real 2900 router / 3560 switch:
// `con` is ambiguous (configure / connect), `cl` is ambiguous (clear / clock),
// `ip ro` is ambiguous (route / routing) — and `?` shows the device's real breadth.
// Typing a phantom in full prints a "not simulated" notice instead of a fake result.
//
// Key: "<mode group>|<keyword path so far>"

const EXEC_COMMON = [
  'access-enable', 'access-profile', 'cd', 'clear', 'connect', 'crypto', 'dir', 'disconnect', 'help',
  'lock', 'login', 'logout', 'mrinfo', 'mstat', 'mtrace', 'name-connection', 'pad', 'ping', 'ppp',
  'resume', 'rlogin', 'set', 'show', 'slip', 'ssh', 'systat', 'telnet', 'terminal', 'traceroute',
  'tunnel', 'udptn', 'where', 'x28', 'x3',
];

const PRIV_EXTRA = [
  'archive', 'auto', 'calendar', 'cd', 'clock', 'configure', 'copy', 'debug', 'delete', 'dir', 'disable',
  'erase', 'event', 'format', 'fsck', 'license', 'mkdir', 'monitor', 'more', 'no', 'pwd', 'reload',
  'rename', 'rmdir', 'send', 'setup', 'squeeze', 'test', 'undebug', 'upgrade', 'verify', 'write',
];

const SHOW = [
  'aaa', 'access-lists', 'adjacency', 'alias', 'archive', 'arp', 'auto', 'boot', 'buffers', 'calendar',
  'cdp', 'cef', 'class-map', 'clock', 'configuration', 'controllers', 'crypto', 'debugging', 'dhcp',
  'diag', 'dot1x', 'environment', 'errdisable', 'etherchannel', 'event', 'file', 'flash', 'history',
  'hosts', 'interfaces', 'inventory', 'ip', 'ipv6', 'key', 'license', 'line', 'lldp', 'logging', 'mac',
  'memory', 'monitor', 'ntp', 'parser', 'platform', 'policy-map', 'port-security', 'power', 'privilege',
  'processes', 'protocols', 'queue', 'queueing', 'redundancy', 'running-config', 'sessions', 'snmp',
  'spanning-tree', 'ssh', 'standby', 'startup-config', 'storm-control', 'tcp', 'tech-support', 'terminal',
  'track', 'udld', 'users', 'version', 'vlan', 'vtp',
];

const SHOW_IP = [
  'access-lists', 'accounting', 'admission', 'aliases', 'arp', 'bgp', 'cache', 'cef', 'dhcp', 'eigrp',
  'flow', 'http', 'igmp', 'inspect', 'interface', 'local', 'masks', 'mroute', 'multicast', 'nat', 'nbar',
  'ospf', 'pim', 'policy', 'prefix-list', 'protocols', 'redirects', 'rip', 'route', 'rpf', 'sla', 'sockets',
  'ssh', 'tcp', 'traffic', 'vrf',
];

const CONFIG = [
  'aaa', 'access-list', 'alias', 'archive', 'arp', 'banner', 'boot', 'bridge', 'buffers', 'call-home',
  'cdp', 'class-map', 'clock', 'config-register', 'control-plane', 'crypto', 'default', 'dial-peer',
  'do', 'dot1x', 'enable', 'end', 'errdisable', 'event', 'exit', 'file', 'flow', 'hostname',
  'interface', 'ip', 'ipv6', 'key', 'kron', 'license', 'line', 'lldp', 'logging', 'login', 'mac',
  'mac-address-table', 'map-class', 'memory', 'menu', 'mls', 'monitor', 'no', 'ntp', 'object-group',
  'parser', 'password', 'policy-map', 'port-channel', 'privilege', 'radius', 'radius-server', 'rmon',
  'route-map', 'router', 'scheduler', 'service', 'snmp', 'snmp-server', 'spanning-tree', 'tacacs-server',
  'track', 'udld', 'username', 'vlan', 'vtp',
];

const CONFIG_IP = [
  'access-list', 'admission', 'arp', 'as-path', 'bootp', 'cef', 'classless', 'community-list',
  'default-gateway', 'default-network', 'dhcp', 'dns', 'domain', 'domain-list', 'domain-lookup',
  'domain-name', 'explicit-path', 'finger', 'flow-export', 'ftp', 'host', 'http', 'icmp', 'igmp',
  'inspect', 'ips', 'local', 'multicast-routing', 'name-server', 'nat', 'ospf', 'prefix-list', 'rcmd',
  'route', 'routing', 'scp', 'sla', 'source-route', 'ssh', 'subnet-zero', 'tcp', 'telnet', 'tftp', 'vrf',
];

const IF = [
  'arp', 'auto', 'bandwidth', 'bfd', 'carrier-delay', 'cdp', 'channel-group', 'channel-protocol', 'crypto',
  'default', 'delay', 'description', 'duplex', 'encapsulation', 'exit', 'flowcontrol', 'help', 'hold-queue',
  'ip', 'ipv6', 'keepalive', 'lldp', 'load-interval', 'logging', 'mac-address', 'mdix', 'media-type', 'mls',
  'mtu', 'negotiation', 'no', 'ntp', 'power', 'service-policy', 'shutdown', 'snmp', 'spanning-tree', 'speed',
  'standby', 'storm-control', 'switchport', 'timeout', 'traffic-shape', 'tunnel', 'udld', 'vrrp',
];

const IF_IP = [
  'access-group', 'accounting', 'address', 'admission', 'arp', 'authentication', 'bandwidth-percent',
  'broadcast-address', 'cef', 'dhcp', 'directed-broadcast', 'flow', 'hello-interval', 'helper-address',
  'igmp', 'inspect', 'ips', 'load-sharing', 'mask-reply', 'mtu', 'nat', 'nbar', 'ospf', 'pim', 'policy',
  'proxy-arp', 'redirects', 'rip', 'route-cache', 'split-horizon', 'summary-address', 'tcp',
  'unnumbered', 'unreachables', 'verify', 'virtual-reassembly',
];

const LINE = [
  'absolute-timeout', 'access-class', 'autocommand', 'databits', 'default', 'exec', 'exec-timeout', 'exit',
  'flowcontrol', 'history', 'length', 'location', 'logging', 'login', 'modem', 'motd-banner', 'no',
  'password', 'privilege', 'session-timeout', 'speed', 'stopbits', 'transport', 'width',
];

const ROUTER = [
  'area', 'auto-cost', 'bfd', 'capability', 'compatible', 'default', 'default-information',
  'default-metric', 'distance', 'distribute-list', 'exit', 'ignore', 'log-adjacency-changes',
  'max-metric', 'maximum-paths', 'neighbor', 'network', 'no', 'passive-interface', 'redistribute',
  'router-id', 'shutdown', 'summary-address', 'timers',
];

export const PHANTOMS: Record<string, string[]> = {
  'user|': EXEC_COMMON,
  'priv|': [...EXEC_COMMON, ...PRIV_EXTRA],
  'exec|show': SHOW,
  'exec|show ip': SHOW_IP,
  'config|': CONFIG,
  'config|ip': CONFIG_IP,
  'if|': IF,
  'if|ip': IF_IP,
  'line|': LINE,
  'router|': ROUTER,
};

export function phantomGroup(mode: string): string | null {
  switch (mode) {
    case 'user':
    case 'priv':
      return mode;
    case 'config':
      return 'config';
    case 'config-if':
    case 'config-subif':
      return 'if';
    case 'config-line':
      return 'line';
    case 'config-router':
      return 'router';
    default:
      return null;
  }
}

/** Phantom keywords available at a position, given the mode and the keyword path typed so far. */
export function phantomsAt(mode: string, path: string): string[] {
  const g = phantomGroup(mode);
  if (!g) return [];
  if (path === '') return PHANTOMS[`${g}|`] ?? [];
  if (g === 'user' || g === 'priv') return PHANTOMS[`exec|${path}`] ?? [];
  return PHANTOMS[`${g}|${path}`] ?? [];
}
