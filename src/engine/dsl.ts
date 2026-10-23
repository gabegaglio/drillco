import type { Ctx, Mode, Spec, Tok } from './types';
import { V } from './net';

// Help text shown for keywords when the user presses `?`.
// Deliberately a bit more descriptive than real IOS.
export const KW_HELP: Record<string, string> = {
  disable: 'Return to user EXEC mode',
  configure: 'Enter configuration mode',
  exit: 'Leave the current mode (one level up)',
  end: 'Return directly to privileged EXEC mode from any config mode',
  do: 'Run an EXEC-level command (like show) from within config mode',
  show: 'Display device information and configuration',
  copy: 'Copy configuration files',
  write: 'Save the running configuration to NVRAM',
  hostname: "Set the device's name (changes the prompt)",
  interface: 'Select an interface (or range) to configure',
  range: 'Select multiple interfaces at once, e.g. f0/1 - 3',
  no: 'Negate or remove a command / restore its default',
  shutdown: 'Administratively disable the interface',
  description: 'Add a text description to the interface',
  ipv6: 'IPv6 settings',
  address: 'Set an address',
  dhcp: 'Obtain the address via DHCP (device becomes a DHCP client)',
  'eui-64': 'Build the interface ID from the MAC address (modified EUI-64)',
  autoconfig: 'Use SLAAC — learn the prefix from router advertisements',
  'unicast-routing': 'Enable IPv6 routing on this device (required to route IPv6)',
  vlan: 'VLAN configuration / VLAN number',
  name: 'Assign a name',
  access: 'Port belongs to one VLAN (end-host port)',
  dynamic: 'Negotiate trunking with DTP',
  auto: 'Passive DTP — trunks only if the other side initiates',
  desirable: 'Active DTP — actively tries to form a trunk / PAgP active',
  voice: 'Voice VLAN for an attached IP phone',
  dot1q: 'IEEE 802.1Q tagging',
  native: 'VLAN that is sent untagged on the trunk',
  allowed: 'Restrict which VLANs the trunk carries',
  add: 'Add VLANs to the current allowed list',
  'channel-group': 'Add this interface to an EtherChannel bundle',
  active: 'LACP — actively negotiate the channel',
  passive: 'LACP — wait for the other side to negotiate',
  on: 'Static EtherChannel, no negotiation protocol',
  'port-channel': 'The logical EtherChannel interface',
  'spanning-tree': 'Spanning Tree Protocol settings',
  portfast: 'Skip listening/learning — port goes straight to forwarding (end hosts only)',
  bpduguard: 'Err-disable the port if a BPDU is received (protects PortFast ports)',
  bpdufilter: 'Stop sending/processing BPDUs on the port',
  guard: 'STP guard features',
  root: 'Root guard — block superior BPDUs / root bridge selection',
  primary: 'Make this switch the root bridge (priority lowered below current root)',
  secondary: 'Make this switch the backup root bridge',
  default: 'Apply to all interfaces / restore default behavior',
  router: 'Enable a routing process',
  ospf: 'Open Shortest Path First',
  network: 'Define which interfaces run the protocol (matched by wildcard)',
  area: 'OSPF area for the matched interfaces',
  'router-id': 'Manually set the 32-bit router ID (looks like an IPv4 address)',
  'passive-interface': 'Stop sending hellos on an interface (still advertises its prefix)',
  'default-information': 'Default route advertisement',
  originate: 'Advertise this router\'s default route into OSPF',
  'access-list': 'Numbered access control list',
  'access-group': 'Apply an ACL to this interface',
  in: 'Filter packets arriving on the interface',
  out: 'Filter packets leaving the interface',
  standard: 'Match on source address only (numbers 1-99)',
  extended: 'Match protocol, source, destination, and ports (numbers 100-199)',
  permit: 'Allow matching traffic',
  deny: 'Drop matching traffic',
  host: 'A single host address (wildcard 0.0.0.0)',
  any: 'Match any address',
  eq: 'Match a specific port number',
  tcp: 'Transmission Control Protocol',
  udp: 'User Datagram Protocol',
  icmp: 'Internet Control Message Protocol',
  nat: 'Network Address Translation',
  inside: 'Interface faces the inside (private) network / translate inside addresses',
  outside: 'Interface faces the outside (public) network',
  source: 'Translate the source address',
  static: 'One-to-one permanent mapping',
  list: 'ACL that defines which sources get translated',
  pool: 'Pool of public addresses to translate to',
  netmask: 'Network mask for the pool',
  overload: 'PAT — many inside hosts share addresses using ports',
  ntp: 'Network Time Protocol',
  server: 'Sync this device\'s clock to an NTP server (client mode)',
  prefer: 'Prefer this server over others',
  master: 'Act as an authoritative NTP server',
  'helper-address': 'Relay DHCP broadcasts as unicast to this server',
  'domain-name': 'Set the domain name (required to generate RSA keys)',
  crypto: 'Cryptographic settings',
  key: 'Key management',
  generate: 'Create new keys',
  rsa: 'RSA key pair (needed for SSH)',
  'general-keys': 'One general-purpose RSA key pair',
  modulus: 'Key size in bits (use 1024 or larger for SSH v2)',
  username: 'Create a local user account',
  secret: 'Store the password as an MD5 hash (preferred over password)',
  password: 'Set a password (stored in plaintext unless encryption is on)',
  service: 'System services',
  'password-encryption': 'Encrypt all plaintext passwords in the config (type 7)',
  line: 'Configure terminal lines',
  console: 'The physical console port',
  vty: 'Virtual terminal lines (Telnet/SSH sessions)',
  login: 'Require a password at login (uses the line password)',
  local: 'Authenticate against the local username database',
  transport: 'Protocols allowed on this line',
  input: 'Incoming connections',
  ssh: 'Secure Shell',
  telnet: 'Telnet (unencrypted)',
  all: 'Allow all protocols',
  'port-security': 'Limit which/how many MAC addresses may use this port',
  maximum: 'Maximum number of secure MAC addresses',
  violation: 'Action taken when the limit is exceeded',
  protect: 'Drop violating frames silently',
  restrict: 'Drop violating frames and log/increment counters',
  'mac-address': 'Secure MAC address settings',
  sticky: 'Learn MACs dynamically and save them to the running config',
  snooping: 'DHCP snooping — filter rogue DHCP servers',
  trust: 'Mark this port as trusted (server/uplink side)',
  inspection: 'Dynamic ARP Inspection — validate ARP against the snooping binding table',
  cdp: 'Cisco Discovery Protocol',
  lldp: 'Link Layer Discovery Protocol (open standard)',
  run: 'Enable the protocol globally',
  'startup-config': 'The saved configuration in NVRAM',
  memory: 'Save to NVRAM',
  brief: 'Summary output',
  interfaces: 'Interface information',
  neighbors: 'Discovered neighbor devices',
  detail: 'Detailed output',
  translations: 'Active NAT translations',
  associations: 'NTP peer/server associations',
  status: 'Current status',
  etherchannel: 'EtherChannel information',
  summary: 'One-line-per-channel summary',
  'default-gateway': 'Gateway for a Layer 2 switch (no ip routing)',
  'exec-timeout': 'Idle timeout for this line (minutes seconds)',
  ping: 'Send ICMP echo requests to test reachability',
  ipconfig: "Show this PC's IP address, mask, and gateway",
  logout: 'Exit from the EXEC (ends the console session)',
  routing: 'Enable IP routing (turns a multilayer switch into a router)',
  encapsulation: 'Set the encapsulation (802.1Q tag) for this subinterface',
  speed: 'Configure the port speed (auto-negotiates when not set)',
  duplex: 'Configure duplex (full/half; auto-negotiates when not set)',
  full: 'Full duplex',
  half: 'Half duplex',
  remove: 'Remove VLANs from the current allowed list',
  except: 'Allow all VLANs except the listed ones',
  none: 'No VLANs / no protocol',
  priority: 'Priority value',
  'link-type': 'Specify the link type for spanning tree',
  loopguard: 'Loop guard — block a port that stops receiving BPDUs',
  loop: 'Loop guard on this port',
  mode: 'Set the operating mode',
  'rapid-pvst': 'Rapid PVST+ (802.1w per VLAN)',
  pvst: 'PVST+ (802.1D per VLAN, the default)',
  mst: 'Multiple Spanning Tree (802.1s)',
  'channel-protocol': 'Set the EtherChannel negotiation protocol for this port',
  lacp: 'IEEE 802.3ad Link Aggregation Control Protocol',
  pagp: "Cisco's Port Aggregation Protocol",
  transmit: 'Send LLDP advertisements out of this port',
  receive: 'Accept LLDP advertisements on this port',
  remark: 'Add a comment line to the ACL',
  resequence: 'Renumber the entries of an ACL',
  banner: 'Define a login banner',
  motd: 'Message-of-the-day banner (shown before login)',
  erase: 'Erase a filesystem / the startup-config',
  reload: 'Restart the device (running-config is replaced by startup-config)',
  traceroute: 'Trace the route hop-by-hop to a destination',
  'link-local': 'Use this as the interface link-local address',
  anycast: 'Configure as an anycast address',
  enable: 'Enable privileged mode / enable this feature',
  terminal: 'Configure from the terminal (this session) / terminal settings',
  length: 'Lines per screen (0 = no paging)',
  'mac-address-table': 'MAC address table',
  'address-table': 'MAC address table',
  mac: 'MAC address information',
  arp: 'ARP table / ARP settings',
  route: 'IP routing table / configure a static route',
  'running-config': 'The active configuration in RAM',
  version: 'System hardware and software status / protocol version',
  trunk: 'Trunk ports / carry multiple VLANs (802.1Q)',
  switchport: 'Layer 2 switchport settings (no switchport = routed port)',
  'ip': 'IPv4 settings',
};

export function kw(word: string, opts?: { optional?: boolean }): Tok {
  return { kind: 'kw', word, help: KW_HELP[word] ?? '', optional: opts?.optional };
}

export function p(
  name: string,
  placeholder: string,
  help: string,
  validator?: keyof typeof V | ((s: string) => boolean),
  opts?: { optional?: boolean },
): Tok {
  let validate =
    typeof validator === 'function' ? validator : validator ? V[validator] : V.word;
  // numeric params enforce the range in their placeholder, like IOS: <1-4094>
  const range = placeholder.match(/^(\d+)-(\d+)$/) ?? placeholder.match(/^(\d+)()$/);
  if (validator === 'num' && range) {
    const lo = +range[1];
    const hi = range[2] === '' ? lo : +range[2];
    validate = (s) => V.num(s) && +s >= lo && +s <= hi;
  }
  if (validator === 'vlist') validate = (s) => V.vlist(s) && s.split(/[,-]/).every((x) => +x >= 1 && +x <= 4094);
  return { kind: 'param', word: name, placeholder, help, validate, optional: opts?.optional };
}

export function rest(name: string, placeholder: string, help: string): Tok {
  return { kind: 'rest', word: name, placeholder, help };
}

/**
 * Compact spec builder. Pattern tokens:
 *   keyword            plain keyword
 *   [keyword]          optional keyword
 *   <name|PH|help|v>   parameter (validator key from V, default word)
 *   [name|PH|help|v]   optional parameter
 *   <name...|PH|help>  rest-of-line parameter
 */
export function c(
  modes: Mode[],
  pattern: string,
  apply: Spec['apply'],
): Spec {
  const toks: Tok[] = [];
  const re = /<[^>]+>|\[[^\]]+\]|\S+/g;
  for (const m of pattern.match(re) ?? []) {
    if (m.startsWith('<') || m.startsWith('[')) {
      const optional = m.startsWith('[');
      const body = m.slice(1, -1);
      if (!body.includes('|')) {
        toks.push(kw(body, { optional }));
      } else {
        const [name, ph, help, v] = body.split('|');
        if (name.endsWith('...')) toks.push(rest(name.slice(0, -3), ph, help));
        else toks.push(p(name, ph, help, v as keyof typeof V | undefined, { optional }));
      }
    } else {
      toks.push(kw(m));
    }
  }
  return { modes, toks, apply };
}

export type { Ctx, Spec, Tok };
