// Core types for the IOS CLI drill engine.
// The engine models CONFIG STATE, not live network behavior (Boson-style grading:
// objectives check the resulting device state, never the keystroke sequence).

export type Mode =
  | 'user'
  | 'priv'
  | 'config'
  | 'config-if'
  | 'config-vlan'
  | 'config-line'
  | 'config-router'
  | 'config-std-nacl'
  | 'config-ext-nacl'
  | 'config-dhcp'
  | 'config-arp-nacl'
  | 'pc'; // simple lab host — ping/ipconfig only

export interface IfaceState {
  name: string; // canonical, e.g. GigabitEthernet0/0
  shutdown: boolean;
  description?: string;
  ip?: { addr: string; mask: string };
  dhcp?: boolean;
  ipv6: string[]; // raw entries, e.g. "2001:db8::1/64" or "2001:db8:0:1::/64 eui-64"
  ipv6Autoconfig?: boolean;
  swMode?: 'access' | 'trunk' | 'dynamic auto' | 'dynamic desirable';
  accessVlan: number;
  voiceVlan?: number;
  trunkEncap?: 'dot1q';
  trunkNative: number;
  trunkAllowed?: string;
  channelGroup?: { id: number; cgMode: string };
  portfast?: boolean;
  bpduguard?: boolean;
  bpdufilter?: boolean;
  rootguard?: boolean;
  portSec?: {
    enabled: boolean;
    maximum?: number;
    violation?: 'shutdown' | 'restrict' | 'protect';
    sticky?: boolean;
  };
  aclIn?: string;
  aclOut?: string;
  natInside?: boolean;
  natOutside?: boolean;
  helpers: string[];
  ospf?: { pid: number; area: string };
  ospfCost?: number;
  bandwidth?: number; // kbps, for OSPF metric
  ospfPriority?: number;
  ospfNetType?: string;
  ospfHello?: number;
  ospfDead?: number;
  ospfAuthKey?: string;
  ospfAuth?: boolean;
  snoopTrust?: boolean;
  snoopRate?: number; // DHCP snooping rate limit (pps)
  daiTrust?: boolean;
  daiRate?: { pps: number; burst?: number };
  cdpEnabled: boolean;
  nonegotiate?: boolean;
  standby?: {
    version?: number;
    groups: Record<number, { ip?: string; priority?: number; preempt?: boolean }>;
  };
  tunnelSource?: string; // GRE: source interface name
  tunnelDest?: string; // GRE: destination ip
  poePolice?: 'err-disable' | 'log';
  portSecAging?: { time?: number; type?: 'absolute' | 'inactivity'; static?: boolean };
}

export interface AclEntry {
  action: 'permit' | 'deny';
  raw: string; // canonical text, e.g. "permit tcp any host 10.0.0.5 eq 443"
}

export interface Acl {
  id: string; // number or name
  type: 'standard' | 'extended';
  named: boolean;
  entries: AclEntry[];
}

export interface LineState {
  password?: string;
  login?: boolean;
  loginLocal?: boolean;
  transport?: string;
  accessClass?: string;
  synchronous?: boolean;
}

export interface DhcpPool {
  network?: { net: string; mask: string };
  defaultRouter?: string;
  dnsServer?: string;
  domainName?: string;
  lease?: string; // "d h m" or "infinite"
}

export interface DeviceState {
  id: string; // stable id for grading; hostname may change
  name: string; // current hostname (prompt)
  kind: 'router' | 'switch' | 'pc';
  interfaces: Record<string, IfaceState>;
  vlans: Record<number, { id: number; name: string }>;
  acls: Record<string, Acl>;
  staticRoutes: { net: string; mask: string; via: string; ad?: number }[];
  ipv6Routes: { prefix: string; via: string; ad?: number }[];
  ipv6UnicastRouting: boolean;
  ospf?: {
    pid: number;
    routerId?: string;
    networks: { ip: string; wc: string; area: string }[];
    passive: string[];
    passiveDefault?: boolean;
    noPassive: string[];
    defaultInfo?: boolean;
  };
  nat: {
    pools: Record<string, { start: string; end: string; mask: string }>;
    statics: { local: string; global: string }[];
    dynamic: { acl: string; pool?: string; iface?: string; overload: boolean }[];
  };
  ntp: { servers: { ip: string; prefer?: boolean }[]; master?: number };
  domainName?: string;
  rsaKeyBits?: number;
  sshVersion?: number;
  users: Record<string, { secret?: string; password?: string }>;
  enableSecret?: string;
  enablePassword?: string;
  svcPwdEnc: boolean;
  lines: { console: LineState; vty: LineState };
  snooping: { enabled: boolean; vlans: number[]; option82: boolean };
  dai: {
    vlans: number[];
    validate: string[]; // 'dst-mac' | 'ip' | 'src-mac'
    filters: { acl: string; vlan: number }[];
  };
  arpAcls: Record<string, { ip: string; mac: string }[]>;
  cdpRun: boolean;
  lldpRun: boolean;
  stpRoot: Record<number, 'primary' | 'secondary'>;
  stpMode?: string; // e.g. 'rapid-pvst'
  portfastDefault?: boolean;
  bpduguardDefault?: boolean;
  bpdufilterDefault?: boolean;
  defaultGateway?: string;
  saved?: boolean;
  // --- services ---
  dhcpServer: { excluded: { low: string; high: string }[]; pools: Record<string, DhcpPool> };
  dns: { server: boolean; hosts: Record<string, string>; nameServer?: string; lookup: boolean };
  snmp: {
    contact?: string;
    location?: string;
    communities: { str: string; mode: 'ro' | 'rw' }[];
    hosts: { ip: string; version: string; community: string }[];
    traps: string[];
  };
  syslog: {
    console?: string;
    monitor?: string;
    buffered?: string;
    trap?: string;
    hosts: string[];
    timestamps?: string; // 'datetime' | 'uptime'
    sequence: boolean;
  };
  termMonitor?: boolean;
  vtp: { mode: string; domain?: string; version?: number };
  rip?: {
    version?: number;
    autoSummary: boolean;
    networks: string[];
    passive: string[];
    defaultInfo?: boolean;
    maximumPaths?: number;
    distance?: number;
  };
  eigrp?: {
    asn: number;
    routerId?: string;
    autoSummary: boolean;
    networks: { net: string; wc?: string }[];
    passive: string[];
  };
  ospfRefBw?: number; // auto-cost reference-bandwidth (Mbps)
  flash: { files: string[]; bootSystem?: string; running: string };
  ftpUser?: string;
  ftpPass?: string;
  errdisable: { causes: string[]; interval?: number };
  clockTimezone?: string;
  ntpUpdateCalendar?: boolean;
}

export interface Session {
  mode: Mode;
  ifaces: string[]; // current interface selection (range supported)
  ifRange?: boolean; // entered via `interface range` → prompt shows (config-if-range)#
  vlanId?: number;
  line?: 'console' | 'vty';
  acl?: string;
  dhcpPool?: string;
  arpAcl?: string;
  routerProto?: 'ospf' | 'rip' | 'eigrp';
  buffer: string[];
  history: string[];
}

// One endpoint of a cable: [deviceId, canonicalIfaceName]
export type LinkEnd = [string, string];

export interface Link {
  a: LinkEnd;
  b: LinkEnd;
}

export interface PingEvent {
  from: string; // device id
  dst: string;
  success: boolean;
}

/** Simulation context handed to objective checks alongside the device map. */
export interface SimInfo {
  events: PingEvent[];
  links: Link[];
}

export interface Ctx {
  dev: DeviceState;
  ses: Session;
  devices: Record<string, DeviceState>;
  links: Link[];
  events: PingEvent[];
  sandbox?: boolean; // enables connect/disconnect meta-commands
  onTopologyChange?: () => void;
}

export type TokKind = 'kw' | 'param' | 'rest';

export interface Tok {
  kind: TokKind;
  word: string; // keyword text, or param name
  placeholder?: string; // e.g. A.B.C.D
  help: string;
  optional?: boolean;
  validate?: (s: string) => boolean;
}

export interface Spec {
  modes: Mode[];
  toks: Tok[];
  apply: (ctx: Ctx, args: Record<string, string>) => string[] | void;
}

// ---- Scenario types ----

export interface Objective {
  text: string;
  hint: string[]; // command lines to reveal
  check: (devices: Record<string, DeviceState>, sim: SimInfo) => boolean;
}

export interface ScenarioInstance {
  defId: string;
  title: string;
  topic: string; // exam topic, e.g. "5.6"
  description: string[];
  devices: DeviceState[];
  links: Link[];
  objectives: Objective[];
  seed: number;
}

export interface ScenarioDef {
  id: string;
  topic: string;
  title: string;
  /** true = a "configure and verify" exam topic (vault EXAM-CONFIG-VS-DESCRIBE 🔧 list);
   *  absent = extra practice beyond what the exam has you configure */
  exam?: boolean;
  generate: (seed: number) => ScenarioInstance;
}
