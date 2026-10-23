import type { DeviceState, IfaceState, LineState, Session } from './types';
import { ifaceCompare, maskBits, type5, type7, compressVlanList, expandVlanList } from './net';

export function makeIface(name: string, kind: 'router' | 'switch' | 'pc'): IfaceState {
  return {
    name,
    shutdown: kind === 'router', // router ports are admin-down by default
    ipv6: [],
    accessVlan: 1,
    trunkNative: 1,
    helpers: [],
    cdpEnabled: true,
  };
}

const vtyDefault = (): LineState => ({ login: true });

export function makeDevice(
  id: string,
  kind: 'router' | 'switch' | 'pc',
  ifaceNames: string[],
): DeviceState {
  const interfaces: Record<string, IfaceState> = {};
  for (const n of ifaceNames) interfaces[n] = makeIface(n, kind);
  if (kind === 'switch') {
    interfaces['Vlan1'] = { ...makeIface('Vlan1', 'switch'), shutdown: true };
  }
  return {
    id,
    name: id,
    kind,
    interfaces,
    vlans: { 1: { id: 1, name: 'default' } },
    acls: {},
    staticRoutes: [],
    ipv6Routes: [],
    ipv6UnicastRouting: false,
    ipRouting: kind === 'router',
    nat: { pools: {}, statics: [], dynamic: [] },
    ntp: { servers: [] },
    users: {},
    svcPwdEnc: false,
    lines: { console: {}, vty: Array.from({ length: 16 }, vtyDefault) },
    snooping: { enabled: false, vlans: [], option82: true },
    dai: { vlans: [], validate: [], filters: [] },
    arpAcls: {},
    cdpRun: true,
    lldpRun: false,
    stpPri: {},
    arp: {},
    dhcpServer: { excluded: [], pools: {} },
    dns: { server: false, hosts: {}, lookup: true },
    snmp: { communities: [], hosts: [], traps: [] },
    syslog: { hosts: [], sequence: false },
    logBuf: [],
    vtp: { mode: 'server' },
    flash: {
      files: [kind === 'switch' ? 'c3560-ipservicesk9-mz.150-2.SE4.bin' : 'c2900-universalk9-mz.SPA.157-3.M.bin'],
      running: kind === 'switch' ? 'c3560-ipservicesk9-mz.150-2.SE4.bin' : 'c2900-universalk9-mz.SPA.157-3.M.bin',
    },
    errdisable: { causes: [] },
    extra: [],
  };
}

/** Fill fields added after a device was serialized (sandbox localStorage from older builds). */
export function normalizeDevice(d: DeviceState): DeviceState {
  const fresh = makeDevice(d.id, d.kind, []);
  for (const [k, v] of Object.entries(fresh)) {
    if ((d as unknown as Record<string, unknown>)[k] === undefined) (d as unknown as Record<string, unknown>)[k] = v;
  }
  const lines = d.lines as unknown as { console: LineState; vty: LineState | LineState[] };
  if (!Array.isArray(lines.vty)) {
    const old = lines.vty as LineState;
    lines.vty = Array.from({ length: 16 }, () => ({ ...vtyDefault(), ...old }));
  }
  const legacyRoot = (d as unknown as { stpRoot?: Record<number, string> }).stpRoot;
  if (legacyRoot) {
    for (const [v, role] of Object.entries(legacyRoot)) d.stpPri[+v] = role === 'primary' ? 24576 : 28672;
    delete (d as unknown as { stpRoot?: unknown }).stpRoot;
  }
  for (const i of Object.values(d.interfaces)) {
    i.ipv6 ??= [];
    i.helpers ??= [];
  }
  return d;
}

export function makeSession(kind?: 'router' | 'switch' | 'pc'): Session {
  return { mode: kind === 'pc' ? 'pc' : 'user', ifaces: [], buffer: [], history: [] };
}

export function prompt(dev: DeviceState, ses: Session): string {
  if (ses.pending) return ses.pending.prompt;
  const suffix: Record<Session['mode'], string> = {
    user: '>',
    priv: '#',
    config: '(config)#',
    'config-if': '(config-if)#',
    'config-subif': '(config-subif)#',
    'config-vlan': '(config-vlan)#',
    'config-line': '(config-line)#',
    'config-router': '(config-router)#',
    'config-std-nacl': '(config-std-nacl)#',
    'config-ext-nacl': '(config-ext-nacl)#',
    'config-dhcp': '(dhcp-config)#',
    'config-arp-nacl': '(config-arp-nacl)#',
    pc: '>',
  };
  if (ses.mode === 'config-if' && ses.ifRange) return dev.name + '(config-if-range)#';
  if (ses.mode === 'pc') return 'C:\\>';
  return dev.name + suffix[ses.mode];
}

/** Convenience for scenarios: a lab PC with one GigabitEthernet0/0 interface. */
export function makePc(id: string, ip: string, mask: string, gateway?: string): DeviceState {
  const pc = makeDevice(id, 'pc', ['GigabitEthernet0/0']);
  pc.interfaces['GigabitEthernet0/0'].ip = { addr: ip, mask };
  pc.interfaces['GigabitEthernet0/0'].shutdown = false;
  pc.defaultGateway = gateway;
  return pc;
}

/** A PC's single NIC (PCs have exactly one interface). */
export function pcNic(pc: DeviceState) {
  return Object.values(pc.interfaces)[0];
}

// ---------- startup-config ----------

const VOLATILE = ['startup', 'saved', 'arp', 'logBuf', 'flash', 'id', 'kind', 'natXlate'] as const;

export function snapshotConfig(dev: DeviceState): string {
  const copy: Record<string, unknown> = { ...dev };
  for (const k of VOLATILE) delete copy[k];
  return JSON.stringify(copy);
}

/** reload: running-config ← startup-config (or factory defaults if none). */
export function restoreStartup(dev: DeviceState): void {
  const physical = Object.keys(dev.interfaces).filter((n) => !/^(Vlan|Loopback|Tunnel|Port-channel)/.test(n) && !n.includes('.'));
  const keep = { id: dev.id, kind: dev.kind, flash: dev.flash, startup: dev.startup, logBuf: dev.logBuf };
  let base: DeviceState;
  if (dev.startup) {
    base = { ...makeDevice(dev.id, dev.kind, physical), ...JSON.parse(dev.startup) };
  } else {
    base = makeDevice(dev.id, dev.kind, physical);
    base.name = dev.kind === 'switch' ? 'Switch' : 'Router';
  }
  for (const k of Object.keys(dev)) delete (dev as unknown as Record<string, unknown>)[k];
  Object.assign(dev, base, keep, { arp: {}, saved: dev.startup ? true : false });
}

/** Has the running-config drifted from startup? (reload asks "Save? [yes/no]") */
export function configModified(dev: DeviceState): boolean {
  return dev.startup !== undefined && dev.startup !== null ? snapshotConfig(dev) !== dev.startup : true;
}

// ---------- running-config ----------

function pw(dev: DeviceState, plain: string): string {
  return dev.svcPwdEnc ? `7 ${type7(plain)}` : plain;
}

function lineBody(dev: DeviceState, l: LineState): string[] {
  const L: string[] = [];
  if (l.execTimeout) L.push(` exec-timeout ${l.execTimeout}`);
  if (l.password) L.push(` password ${pw(dev, l.password)}`);
  if (l.synchronous) L.push(' logging synchronous');
  if (l.loginLocal) L.push(' login local');
  else if (l.login) L.push(' login');
  if (l.accessClass) L.push(` access-class ${l.accessClass} in`);
  if (l.transport) L.push(` transport input ${l.transport}`);
  return L;
}

/** IOS prints `line vty 0 4` and `line vty 5 15` (merging runs of identically-configured lines). */
function vtyBlocks(dev: DeviceState): string[] {
  const L: string[] = [];
  for (const [lo, hi] of [
    [0, 4],
    [5, 15],
  ]) {
    let start = lo;
    for (let n = lo; n <= hi; n++) {
      const body = JSON.stringify(lineBody(dev, dev.lines.vty[n]));
      const nextBody = n < hi ? JSON.stringify(lineBody(dev, dev.lines.vty[n + 1])) : null;
      if (body !== nextBody) {
        L.push(start === n ? `line vty ${n}` : `line vty ${start} ${n}`, ...lineBody(dev, dev.lines.vty[n]));
        start = n + 1;
      }
    }
  }
  return L;
}

function ifaceBlock(dev: DeviceState, i: IfaceState): string[] {
  const L = [`interface ${i.name}`];
  const sw = dev.kind === 'switch';
  const l2 = sw && !i.routed && !/^(Vlan|Loopback|Tunnel)/.test(i.name);
  if (i.description) L.push(` description ${i.description}`);
  if (i.encap) L.push(` encapsulation dot1Q ${i.encap.vlan}${i.encap.native ? ' native' : ''}`);
  if (sw && i.routed) L.push(' no switchport');
  if (l2) {
    if (i.trunkEncap) L.push(` switchport trunk encapsulation ${i.trunkEncap}`);
    if (i.trunkNative !== 1) L.push(` switchport trunk native vlan ${i.trunkNative}`);
    if (i.trunkAllowed !== undefined) L.push(` switchport trunk allowed vlan ${i.trunkAllowed}`);
    if (i.accessVlan !== 1) L.push(` switchport access vlan ${i.accessVlan}`);
    if (i.swMode) L.push(` switchport mode ${i.swMode}`);
    if (i.voiceVlan) L.push(` switchport voice vlan ${i.voiceVlan}`);
    if (i.nonegotiate) L.push(' switchport nonegotiate');
    if (i.portSec?.maximum) L.push(` switchport port-security maximum ${i.portSec.maximum}`);
    if (i.portSec?.enabled) L.push(' switchport port-security');
    if (i.portSec?.violation && i.portSec.violation !== 'shutdown') L.push(` switchport port-security violation ${i.portSec.violation}`);
    if (i.portSec?.sticky) L.push(' switchport port-security mac-address sticky');
    for (const m of i.portSec?.staticMacs ?? []) L.push(` switchport port-security mac-address ${m}`);
    if (i.portSecAging?.time) L.push(` switchport port-security aging time ${i.portSecAging.time}`);
    if (i.portSecAging?.type) L.push(` switchport port-security aging type ${i.portSecAging.type}`);
    if (i.portSecAging?.static) L.push(' switchport port-security aging static');
  }
  const l3able = !l2;
  if (l3able) {
    if (i.dhcp) L.push(' ip address dhcp');
    else if (i.ip) L.push(` ip address ${i.ip.addr} ${i.ip.mask}`);
    else if (dev.kind === 'router' || /^(Vlan|Loopback)/.test(i.name) || i.routed) L.push(' no ip address');
    for (const h of i.helpers) L.push(` ip helper-address ${h}`);
    if (i.aclIn) L.push(` ip access-group ${i.aclIn} in`);
    if (i.aclOut) L.push(` ip access-group ${i.aclOut} out`);
    if (i.natInside) L.push(' ip nat inside');
    if (i.natOutside) L.push(' ip nat outside');
    if (i.ospfNetType) L.push(` ip ospf network ${i.ospfNetType}`);
    if (i.ospfHello) L.push(` ip ospf hello-interval ${i.ospfHello}`);
    if (i.ospfDead) L.push(` ip ospf dead-interval ${i.ospfDead}`);
    if (i.ospfAuth) L.push(' ip ospf authentication');
    if (i.ospfAuthKey) L.push(` ip ospf authentication-key ${pw(dev, i.ospfAuthKey)}`);
    if (i.ospfPriority !== undefined) L.push(` ip ospf priority ${i.ospfPriority}`);
    if (i.ospfCost) L.push(` ip ospf cost ${i.ospfCost}`);
    if (i.ospf) L.push(` ip ospf ${i.ospf.pid} area ${i.ospf.area}`);
    if (i.ipv6LinkLocal) L.push(` ipv6 address ${i.ipv6LinkLocal} link-local`);
    for (const a of i.ipv6) L.push(` ipv6 address ${a.toUpperCase().replace(' EUI-64', ' eui-64').replace(' ANYCAST', ' anycast')}`);
    if (i.ipv6Autoconfig) L.push(' ipv6 address autoconfig');
    if (i.ipv6Enable) L.push(' ipv6 enable');
    if (i.standby) {
      if (i.standby.version === 2) L.push(' standby version 2');
      for (const [g, s] of Object.entries(i.standby.groups)) {
        if (s.ip) L.push(` standby ${g} ip ${s.ip}`);
        if (s.priority !== undefined) L.push(` standby ${g} priority ${s.priority}`);
        if (s.preempt) L.push(` standby ${g} preempt`);
      }
    }
  }
  if (i.bandwidth) L.push(` bandwidth ${i.bandwidth}`);
  if (i.tunnelSource) L.push(` tunnel source ${i.tunnelSource}`);
  if (i.tunnelDest) L.push(` tunnel destination ${i.tunnelDest}`);
  if (i.speed) L.push(` speed ${i.speed}`);
  if (i.duplex) L.push(` duplex ${i.duplex}`);
  if (dev.kind === 'router' && !/^(Loopback|Tunnel|Vlan)/.test(i.name) && !i.name.includes('.')) {
    if (!i.duplex) L.push(' duplex auto');
    if (!i.speed) L.push(' speed auto');
  }
  if (i.channelProtocol) L.push(` channel-protocol ${i.channelProtocol}`);
  if (i.channelGroup) L.push(` channel-group ${i.channelGroup.id} mode ${i.channelGroup.cgMode}`);
  if (l2 || i.routed) {
    if (i.portfast) L.push(' spanning-tree portfast');
    if (i.portfastTrunk) L.push(' spanning-tree portfast trunk');
    if (i.portfastDisable) L.push(' spanning-tree portfast disable');
    if (i.bpduguard) L.push(' spanning-tree bpduguard enable');
    if (i.bpduguardDisable) L.push(' spanning-tree bpduguard disable');
    if (i.bpdufilter) L.push(' spanning-tree bpdufilter enable');
    if (i.rootguard) L.push(' spanning-tree guard root');
    if (i.loopguard) L.push(' spanning-tree guard loop');
    if (i.stpCost) L.push(` spanning-tree cost ${i.stpCost}`);
    if (i.stpPortPri) L.push(` spanning-tree port-priority ${i.stpPortPri}`);
    if (i.linkType) L.push(` spanning-tree link-type ${i.linkType}`);
  }
  if (i.poePolice) L.push(` power inline police${i.poePolice === 'log' ? ' action log' : ''}`);
  if (i.snoopTrust) L.push(' ip dhcp snooping trust');
  if (i.snoopRate) L.push(` ip dhcp snooping limit rate ${i.snoopRate}`);
  if (i.daiTrust) L.push(' ip arp inspection trust');
  if (i.daiRate) L.push(` ip arp inspection limit rate ${i.daiRate.pps}${i.daiRate.burst ? ` burst interval ${i.daiRate.burst}` : ''}`);
  if (!i.cdpEnabled) L.push(' no cdp enable');
  if (i.lldpTx === false) L.push(' no lldp transmit');
  if (i.lldpRx === false) L.push(' no lldp receive');
  for (const x of i.extra ?? []) L.push(` ${x}`);
  if (i.shutdown) L.push(' shutdown');
  return L;
}

/** Render the running-config from state, in real IOS section order. */
export function configLines(dev: DeviceState): string[] {
  const L: string[] = ['!', `version ${dev.kind === 'switch' ? '15.0' : '15.7'}`];
  if (dev.syslog.timestamps) L.push(`service timestamps log ${dev.syslog.timestamps}`);
  L.push(dev.svcPwdEnc ? 'service password-encryption' : 'no service password-encryption');
  if (dev.syslog.sequence) L.push('service sequence-numbers');
  L.push('!', `hostname ${dev.name}`, '!');
  if (dev.flash.bootSystem) L.push(`boot system flash:${dev.flash.bootSystem}`);
  if (dev.enableSecret) L.push(`enable secret 5 ${type5(dev.enableSecret)}`);
  if (dev.enablePassword) L.push(`enable password ${pw(dev, dev.enablePassword)}`);
  L.push('!');
  for (const x of dev.extra) L.push(x);
  if (dev.kind === 'switch' && dev.ipRouting) L.push('ip routing');
  if (dev.kind === 'router' && !dev.ipRouting) L.push('no ip routing');
  for (const ex of dev.dhcpServer.excluded) L.push(`ip dhcp excluded-address ${ex.low} ${ex.high}`);
  for (const [name, p] of Object.entries(dev.dhcpServer.pools)) {
    L.push('!', `ip dhcp pool ${name}`);
    if (p.network) L.push(` network ${p.network.net} ${p.network.mask}`);
    if (p.defaultRouter) L.push(` default-router ${p.defaultRouter}`);
    if (p.dnsServer) L.push(` dns-server ${p.dnsServer}`);
    if (p.domainName) L.push(` domain-name ${p.domainName}`);
    if (p.lease) L.push(` lease ${p.lease}`);
  }
  if (dev.snooping.enabled) L.push('ip dhcp snooping');
  if (dev.snooping.vlans.length) L.push(`ip dhcp snooping vlan ${compressVlanList(dev.snooping.vlans)}`);
  if (!dev.snooping.option82) L.push('no ip dhcp snooping information option');
  if (dev.dai.vlans.length) L.push(`ip arp inspection vlan ${compressVlanList(dev.dai.vlans)}`);
  if (dev.dai.validate.length) L.push(`ip arp inspection validate ${dev.dai.validate.join(' ')}`);
  for (const f of dev.dai.filters) L.push(`ip arp inspection filter ${f.acl} vlan ${f.vlan}`);
  if (!dev.dns.lookup) L.push('no ip domain-lookup');
  if (dev.domainName) L.push(`ip domain-name ${dev.domainName}`);
  for (const [h, ip] of Object.entries(dev.dns.hosts)) L.push(`ip host ${h} ${ip}`);
  if (dev.dns.nameServer) L.push(`ip name-server ${dev.dns.nameServer}`);
  if (dev.dns.server) L.push('ip dns server');
  if (dev.ipv6UnicastRouting) L.push('ipv6 unicast-routing');
  L.push('!');
  for (const [u, c] of Object.entries(dev.users)) {
    const priv = c.privilege ? ` privilege ${c.privilege}` : '';
    if (c.secret) L.push(`username ${u}${priv} secret 5 ${type5(c.secret)}`);
    else if (c.password) L.push(`username ${u}${priv} password ${pw(dev, c.password)}`);
  }
  if (dev.ftpUser) L.push(`ip ftp username ${dev.ftpUser}`);
  if (dev.ftpPass) L.push(`ip ftp password ${pw(dev, dev.ftpPass)}`);
  if (dev.sshVersion) L.push(`ip ssh version ${dev.sshVersion}`);
  if (!dev.cdpRun) L.push('no cdp run');
  if (dev.lldpRun) L.push('lldp run');
  if (dev.clockTimezone) L.push(`clock timezone ${dev.clockTimezone}`);
  if (dev.kind === 'switch') {
    L.push('!');
    if (dev.vtp.domain) L.push(`vtp domain ${dev.vtp.domain}`);
    if (dev.vtp.mode !== 'server') L.push(`vtp mode ${dev.vtp.mode}`);
    if (dev.vtp.version) L.push(`vtp version ${dev.vtp.version}`);
    L.push(`spanning-tree mode ${dev.stpMode ?? 'pvst'}`);
    if (dev.portfastDefault) L.push('spanning-tree portfast default');
    if (dev.bpduguardDefault) L.push('spanning-tree portfast bpduguard default');
    if (dev.bpdufilterDefault) L.push('spanning-tree portfast bpdufilter default');
    if (dev.loopguardDefault) L.push('spanning-tree loopguard default');
    L.push('spanning-tree extend system-id');
    // `root primary/secondary` are macros — IOS saves the resulting priority
    const byPri = new Map<number, number[]>();
    for (const [v, p] of Object.entries(dev.stpPri)) byPri.set(p, [...(byPri.get(p) ?? []), +v]);
    for (const [p, vs] of byPri) L.push(`spanning-tree vlan ${compressVlanList(vs)} priority ${p}`);
    for (const c of dev.errdisable.causes) L.push(`errdisable recovery cause ${c}`);
    if (dev.errdisable.interval) L.push(`errdisable recovery interval ${dev.errdisable.interval}`);
    // VLANs live in vlan.dat — they only appear in the running-config in VTP transparent mode
    if (dev.vtp.mode === 'transparent') {
      for (const v of Object.values(dev.vlans).sort((a, b) => a.id - b.id)) {
        if (v.id === 1) continue;
        L.push('!', `vlan ${v.id}`);
        if (v.name !== `VLAN${String(v.id).padStart(4, '0')}`) L.push(` name ${v.name}`);
      }
    }
  }
  for (const [name, entries] of Object.entries(dev.arpAcls)) {
    L.push('!', `arp access-list ${name}`);
    for (const e of entries) L.push(` permit ip host ${e.ip} mac host ${e.mac}`);
  }
  for (const i of Object.values(dev.interfaces).sort((a, b) => ifaceCompare(a.name, b.name))) {
    L.push('!', ...ifaceBlock(dev, i));
  }
  if (dev.ospf) {
    L.push('!', `router ospf ${dev.ospf.pid}`);
    if (dev.ospf.routerId) L.push(` router-id ${dev.ospf.routerId}`);
    if (dev.ospfRefBw) L.push(` auto-cost reference-bandwidth ${dev.ospfRefBw}`);
    if (dev.ospf.passiveDefault) L.push(' passive-interface default');
    for (const p of dev.ospf.passive) L.push(` passive-interface ${p}`);
    for (const p of dev.ospf.noPassive) L.push(` no passive-interface ${p}`);
    for (const n of dev.ospf.networks) L.push(` network ${n.ip} ${n.wc} area ${n.area.includes('.') ? String(ipToNum(n.area)) : n.area}`);
    if (dev.ospf.defaultInfo) L.push(' default-information originate');
  }
  if (dev.rip) {
    L.push('!', 'router rip');
    if (dev.rip.version) L.push(` version ${dev.rip.version}`);
    for (const p of dev.rip.passive) L.push(` passive-interface ${p}`);
    for (const n of dev.rip.networks) L.push(` network ${n}`);
    if (dev.rip.defaultInfo) L.push(' default-information originate');
    if (dev.rip.distance) L.push(` distance ${dev.rip.distance}`);
    if (dev.rip.maximumPaths) L.push(` maximum-paths ${dev.rip.maximumPaths}`);
    if (!dev.rip.autoSummary) L.push(' no auto-summary');
  }
  if (dev.eigrp) {
    L.push('!', `router eigrp ${dev.eigrp.asn}`);
    for (const p of dev.eigrp.passive) L.push(` passive-interface ${p}`);
    for (const n of dev.eigrp.networks) L.push(` network ${n.net}${n.wc ? ' ' + n.wc : ''}`);
    if (dev.eigrp.routerId) L.push(` eigrp router-id ${dev.eigrp.routerId}`);
    if (!dev.eigrp.autoSummary) L.push(' no auto-summary');
  }
  L.push('!');
  if (dev.defaultGateway) L.push(`ip default-gateway ${dev.defaultGateway}`);
  for (const [n, p] of Object.entries(dev.nat.pools)) L.push(`ip nat pool ${n} ${p.start} ${p.end} netmask ${p.mask}`);
  for (const d of dev.nat.dynamic) {
    L.push(`ip nat inside source list ${d.acl} ${d.pool ? `pool ${d.pool}` : `interface ${d.iface}`}${d.overload ? ' overload' : ''}`);
  }
  for (const s of dev.nat.statics) L.push(`ip nat inside source static ${s.local} ${s.global}`);
  for (const r of dev.staticRoutes) {
    L.push(`ip route ${r.net} ${r.mask} ${r.iface ? r.iface + ' ' : ''}${r.via}${r.ad ? ' ' + r.ad : ''}`);
  }
  for (const r of dev.ipv6Routes) {
    L.push(`ipv6 route ${r.prefix.toUpperCase()} ${r.iface ? r.iface + ' ' : ''}${/:/.test(r.via) ? r.via.toUpperCase() : r.via}${r.ad ? ' ' + r.ad : ''}`);
  }
  for (const acl of Object.values(dev.acls)) {
    L.push('!');
    if (acl.named) {
      L.push(`ip access-list ${acl.type} ${acl.id}`);
      for (const e of acl.entries) L.push(` ${e.raw}`);
    } else {
      for (const e of acl.entries) L.push(`access-list ${acl.id} ${e.raw}`);
    }
  }
  if (dev.syslog.consoleOff) L.push('no logging console');
  else if (dev.syslog.console) L.push(`logging console ${dev.syslog.console}`);
  if (dev.syslog.monitor) L.push(`logging monitor ${dev.syslog.monitor}`);
  if (dev.syslog.buffered) L.push(`logging buffered ${dev.syslog.buffered}`);
  if (dev.syslog.trap) L.push(`logging trap ${dev.syslog.trap}`);
  for (const h of dev.syslog.hosts) L.push(`logging host ${h}`);
  if (dev.snmp.contact) L.push(`snmp-server contact ${dev.snmp.contact}`);
  if (dev.snmp.location) L.push(`snmp-server location ${dev.snmp.location}`);
  for (const cm of dev.snmp.communities) L.push(`snmp-server community ${cm.str} ${cm.mode.toUpperCase()}`);
  for (const t of dev.snmp.traps) L.push(`snmp-server enable traps ${t}`);
  for (const h of dev.snmp.hosts) L.push(`snmp-server host ${h.ip} version ${h.version} ${h.community}`);
  L.push('!');
  if (dev.banner) L.push(`banner motd ^C${dev.banner}^C`, '!');
  L.push('line con 0', ...lineBody(dev, dev.lines.console));
  if (dev.kind === 'router') L.push('line aux 0');
  L.push(...vtyBlocks(dev), '!');
  for (const s of dev.ntp.servers) L.push(`ntp server ${s.ip}${s.prefer ? ' prefer' : ''}`);
  if (dev.ntp.master) L.push(`ntp master ${dev.ntp.master}`);
  if (dev.ntpUpdateCalendar) L.push('ntp update-calendar');
  L.push('end');
  // collapse runs of "!" like IOS
  return L.filter((l, k) => !(l === '!' && L[k - 1] === '!'));
}

function ipToNum(a: string): number {
  return a.split('.').reduce((x, o) => x * 256 + +o, 0);
}

export function runningConfig(dev: DeviceState): string[] {
  const body = configLines(dev);
  const bytes = body.reduce((n, l) => n + l.length + 1, 0);
  return ['Building configuration...', '', `Current configuration : ${bytes} bytes`, ...body];
}

/** `show running-config interface X` */
export function runningConfigIface(dev: DeviceState, name: string): string[] {
  const i = dev.interfaces[name];
  if (!i) return [];
  const body = ['!', ...ifaceBlock(dev, i), 'end'];
  const bytes = body.reduce((n, l) => n + l.length + 1, 0);
  return ['Building configuration...', '', `Current configuration : ${bytes} bytes`, ...body];
}

/** VLAN ports for show vlan brief (access/dynamic-not-trunking L2 ports, in IOS short form). */
export function vlanPortList(names: string[]): string[] {
  // wrap like IOS: ~4 ports per line in a 31-char column
  const out: string[] = [];
  let cur = '';
  for (const n of names) {
    const piece = cur ? `${cur}, ${n}` : n;
    if (piece.length > 31 && cur) {
      out.push(cur);
      cur = n;
    } else cur = piece;
  }
  if (cur) out.push(cur);
  return out;
}

export { maskBits, expandVlanList };
