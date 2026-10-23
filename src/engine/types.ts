// Core types for the IOS CLI drill engine.
// The engine models CONFIG STATE plus a light behavioral simulation derived from it
// (Boson-style grading: objectives check the resulting state, never the keystrokes).

export type Mode =
  | 'user'
  | 'priv'
  | 'config'
  | 'config-if'
  | 'config-subif'
  | 'config-vlan'
  | 'config-line'
  | 'config-router'
  | 'config-std-nacl'
  | 'config-ext-nacl'
  | 'config-dhcp'
  | 'config-arp-nacl'
  | 'pc'; // simple lab host — ping/ipconfig only

export interface IfaceState {
  name: string; // canonical, e.g. GigabitEthernet0/0 or GigabitEthernet0/0.10
  shutdown: boolean;
  /** cabled to equipment outside the lab that is up (so the port can come up/up) */
  stub?: boolean;
  description?: string;
  ip?: { addr: string; mask: string };
  dhcp?: boolean;
  ipv6: string[]; // raw entries, e.g. "2001:db8::1/64" or "2001:db8:0:1::/64 eui-64"
  ipv6Autoconfig?: boolean;
  ipv6Enable?: boolean;
  ipv6LinkLocal?: string; // manually set link-local
  /** switch physical port converted to a routed port with `no switchport` */
  routed?: boolean;
  /** router subinterface: encapsulation dot1Q <vlan> [native] */
  encap?: { vlan: number; native?: boolean };
  speed?: string; // '10' | '100' | '1000' (absent = auto)
  duplex?: 'full' | 'half'; // absent = auto
  errdisabled?: string; // cause, e.g. 'bpduguard'
  swMode?: 'access' | 'trunk' | 'dynamic auto' | 'dynamic desirable';
  accessVlan: number;
  voiceVlan?: number;
  trunkEncap?: 'dot1q' | 'isl' | 'negotiate';
  trunkNative: number;
  trunkAllowed?: string; // canonical list, absent = all (1-4094)
  channelGroup?: { id: number; cgMode: string };
  channelProtocol?: string;
  portfast?: boolean;
  portfastTrunk?: boolean;
  portfastDisable?: boolean;
  bpduguard?: boolean;
  bpduguardDisable?: boolean;
  bpdufilter?: boolean;
  rootguard?: boolean;
  loopguard?: boolean;
  stpCost?: number;
  stpPortPri?: number;
  linkType?: string;
  portSec?: {
    enabled: boolean;
    maximum?: number;
    violation?: 'shutdown' | 'restrict' | 'protect';
    sticky?: boolean;
    staticMacs?: string[];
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
  lldpTx?: boolean; // default true
  lldpRx?: boolean; // default true
  nonegotiate?: boolean;
  standby?: {
    version?: number;
    groups: Record<number, { ip?: string; priority?: number; preempt?: boolean }>;
  };
  tunnelSource?: string; // GRE: source interface name
  tunnelDest?: string; // GRE: destination ip
  poePolice?: 'err-disable' | 'log';
  portSecAging?: { time?: number; type?: 'absolute' | 'inactivity'; static?: boolean };
  /** accepted-but-not-simulated interface commands, kept verbatim for show run / no */
  extra?: string[];
}

export interface AclEntry {
  seq?: number;
  action: 'permit' | 'deny' | 'remark';
  raw: string; // canonical text, e.g. "permit tcp any host 10.0.0.5 eq 443"
  hits?: number;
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
  execTimeout?: string;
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
  staticRoutes: { net: string; mask: string; via: string; iface?: string; ad?: number }[];
  ipv6Routes: { prefix: string; via: string; iface?: string; ad?: number }[];
  ipv6UnicastRouting: boolean;
  /** routers: always true. Multilayer switches: `ip routing` turns it on. */
  ipRouting: boolean;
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
  users: Record<string, { secret?: string; password?: string; privilege?: number }>;
  enableSecret?: string;
  enablePassword?: string;
  svcPwdEnc: boolean;
  banner?: string;
  lines: { console: LineState; vty: LineState[] };
  snooping: { enabled: boolean; vlans: number[]; option82: boolean };
  dai: {
    vlans: number[];
    validate: string[]; // 'dst-mac' | 'ip' | 'src-mac'
    filters: { acl: string; vlan: number }[];
  };
  arpAcls: Record<string, { ip: string; mac: string }[]>;
  cdpRun: boolean;
  lldpRun: boolean;
  /** STP bridge priority per VLAN (base value, multiple of 4096; sys-id-ext is added on top) */
  stpPri: Record<number, number>;
  stpMode?: string; // 'pvst' (default) | 'rapid-pvst' | 'mst'
  portfastDefault?: boolean;
  bpduguardDefault?: boolean;
  bpdufilterDefault?: boolean;
  loopguardDefault?: boolean;
  defaultGateway?: string;
  saved?: boolean;
  /** JSON snapshot of the startup-config (null = erased / never saved) */
  startup?: string | null;
  /** dynamic NAT translations created by pings through this router */
  natXlate?: { proto: string; ig: string; il: string; ol: string; og: string }[];
  /** ARP cache: next-hop / neighbor IP → MAC */
  arp: Record<string, string>;
  // --- services ---
  dhcpServer: {
    excluded: { low: string; high: string }[];
    pools: Record<string, DhcpPool>;
    /** leases handed out (by the DHCP simulation) */
    bindings?: { ip: string; mac: string; client: string }[];
  };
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
    consoleOff?: boolean;
  };
  /** log buffer — what `show logging` prints */
  logBuf: string[];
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
  /** accepted-but-not-simulated global commands, kept verbatim for show run / no */
  extra: string[];
}

/** An interactive prompt the device is waiting on (Password:, [confirm], ...). */
export interface Pending {
  kind: 'enable' | 'login-user' | 'login-pass' | 'press-return' | 'confirm' | 'filename' | 'modulus';
  prompt: string;
  mask?: boolean;
  tries?: number;
  user?: string;
  action?: string; // what to do on confirm: 'reload' | 'copy-run-start' | 'erase-start' | 'reload-save'
}

export interface Session {
  mode: Mode;
  ifaces: string[]; // current interface selection (range supported)
  ifRange?: boolean; // entered via `interface range` → prompt shows (config-if-range)#
  vlanId?: number;
  line?: { kind: 'console' } | { kind: 'vty'; a: number; b: number };
  acl?: string;
  dhcpPool?: string;
  arpAcl?: string;
  routerProto?: 'ospf' | 'rip' | 'eigrp';
  pending?: Pending;
  /** set by the parser for "15 permit ..." / "no permit ..." inside named-ACL mode */
  aclSeq?: number;
  aclNegate?: boolean;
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
  dst: string; // an IP — or 'console-login' / 'enable' for login checks
  success: boolean;
  /** egress interface on the source device (which route the ping took) */
  firstIf?: string;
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
  /** every device's console session, so link/adjacency logs reach the other consoles */
  sessions?: Record<string, Session>;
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
  /** context gate — e.g. switchport commands only exist on switch L2 ports */
  avail?: (ctx: Ctx) => boolean;
  /** true when the command is on the CCNA 200-301 v1.1 exam (computed from exam.ts) */
  exam?: boolean;
}

// ---- Scenario types ----

export interface Objective {
  text: string;
  hint: string[]; // command lines to reveal
  /** level-1 hint: a nudge in words (no commands) */
  nudge?: string;
  /** device whose console the hint commands run on (default: the "R1:"-style prefix, else the first device) */
  dev?: string;
  check: (devices: Record<string, DeviceState>, sim: SimInfo) => boolean;
}

export type LabTier = 'exam' | 'describe' | 'beyond';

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
  /** exam = a "configure and verify" exam topic; describe = on the exam as a describe/explain
   *  topic (configuring it is bonus practice); beyond = not on CCNA 200-301 v1.1 */
  tier: LabTier;
  /** troubleshooting lab: starts broken, goal is an outcome */
  troubleshoot?: boolean;
  /** vault note path (relative to the vault root) for the "Read the note" link */
  note?: string;
  generate: (seed: number) => ScenarioInstance;
}
