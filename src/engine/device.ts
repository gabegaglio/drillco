import type { DeviceState, IfaceState, Session } from './types';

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

export function makeDevice(
  id: string,
  kind: 'router' | 'switch' | 'pc',
  ifaceNames: string[],
): DeviceState {
  const interfaces: Record<string, IfaceState> = {};
  for (const n of ifaceNames) interfaces[n] = makeIface(n, kind);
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
    nat: { pools: {}, statics: [], dynamic: [] },
    ntp: { servers: [] },
    users: {},
    svcPwdEnc: false,
    lines: { console: {}, vty: {} },
    snooping: { enabled: false, vlans: [], option82: true },
    dai: { vlans: [], validate: [], filters: [] },
    arpAcls: {},
    cdpRun: true,
    lldpRun: false,
    stpRoot: {},
    dhcpServer: { excluded: [], pools: {} },
    dns: { server: false, hosts: {}, lookup: true },
    snmp: { communities: [], hosts: [], traps: [] },
    syslog: { hosts: [], sequence: false },
    vtp: { mode: 'server' },
    flash: { files: [`c2900-universalk9-mz.SPA.157-3.M.bin`], running: `c2900-universalk9-mz.SPA.157-3.M.bin` },
    errdisable: { causes: [] },
  };
}

export function makeSession(kind?: 'router' | 'switch' | 'pc'): Session {
  return { mode: kind === 'pc' ? 'pc' : 'user', ifaces: [], buffer: [], history: [] };
}

export function prompt(dev: DeviceState, ses: Session): string {
  const suffix: Record<Session['mode'], string> = {
    user: '>',
    priv: '#',
    config: '(config)#',
    'config-if': '(config-if)#',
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

function pw(dev: DeviceState, plain: string): string {
  return dev.svcPwdEnc ? `7 ${'*'.repeat(plain.length + 4)}` : plain;
}

/** Render a running-config from state — the main feedback surface for the user. */
export function runningConfig(dev: DeviceState): string[] {
  const L: string[] = ['Building configuration...', '', 'Current configuration:', '!'];
  L.push(`hostname ${dev.name}`);
  L.push('!');
  if (dev.svcPwdEnc) L.push('service password-encryption');
  if (dev.enableSecret) L.push(`enable secret 5 ${dev.svcPwdEnc ? '<hidden>' : dev.enableSecret}`);
  if (dev.enablePassword) L.push(`enable password ${pw(dev, dev.enablePassword)}`);
  for (const [u, c] of Object.entries(dev.users)) {
    if (c.secret) L.push(`username ${u} secret 5 ${c.secret}`);
    else if (c.password) L.push(`username ${u} password ${pw(dev, c.password)}`);
  }
  if (dev.domainName) L.push(`ip domain-name ${dev.domainName}`);
  if (dev.sshVersion) L.push(`ip ssh version ${dev.sshVersion}`);
  if (dev.ipv6UnicastRouting) L.push('ipv6 unicast-routing');
  if (!dev.cdpRun) L.push('no cdp run');
  if (dev.lldpRun) L.push('lldp run');
  if (dev.flash.bootSystem) L.push(`boot system flash:${dev.flash.bootSystem}`);
  if (dev.ftpUser) L.push(`ip ftp username ${dev.ftpUser}`);
  if (dev.ftpPass) L.push(`ip ftp password ${pw(dev, dev.ftpPass)}`);
  if (dev.clockTimezone) L.push(`clock timezone ${dev.clockTimezone}`);
  if (dev.vtp.domain) L.push(`vtp domain ${dev.vtp.domain}`);
  if (dev.vtp.mode !== 'server') L.push(`vtp mode ${dev.vtp.mode}`);
  if (dev.vtp.version) L.push(`vtp version ${dev.vtp.version}`);
  if (dev.stpMode) L.push(`spanning-tree mode ${dev.stpMode}`);
  if (dev.snooping.enabled) L.push('ip dhcp snooping');
  if (dev.snooping.vlans.length) L.push(`ip dhcp snooping vlan ${dev.snooping.vlans.join(',')}`);
  if (!dev.snooping.option82) L.push('no ip dhcp snooping information option');
  if (dev.dai.vlans.length) L.push(`ip arp inspection vlan ${dev.dai.vlans.join(',')}`);
  for (const v of dev.dai.validate) L.push(`ip arp inspection validate ${v}`);
  for (const f of dev.dai.filters) L.push(`ip arp inspection filter ${f.acl} vlan ${f.vlan}`);
  for (const [name, entries] of Object.entries(dev.arpAcls)) {
    L.push(`arp access-list ${name}`);
    for (const e of entries) L.push(` permit ip host ${e.ip} mac host ${e.mac}`);
    L.push('!');
  }
  for (const c of dev.errdisable.causes) L.push(`errdisable recovery cause ${c}`);
  if (dev.errdisable.interval) L.push(`errdisable recovery interval ${dev.errdisable.interval}`);
  for (const ex of dev.dhcpServer.excluded) L.push(`ip dhcp excluded-address ${ex.low} ${ex.high}`);
  for (const [name, p] of Object.entries(dev.dhcpServer.pools)) {
    L.push(`ip dhcp pool ${name}`);
    if (p.network) L.push(` network ${p.network.net} ${p.network.mask}`);
    if (p.defaultRouter) L.push(` default-router ${p.defaultRouter}`);
    if (p.dnsServer) L.push(` dns-server ${p.dnsServer}`);
    if (p.domainName) L.push(` domain-name ${p.domainName}`);
    if (p.lease) L.push(` lease ${p.lease}`);
    L.push('!');
  }
  if (dev.dns.server) L.push('ip dns server');
  for (const [h, ip] of Object.entries(dev.dns.hosts)) L.push(`ip host ${h} ${ip}`);
  if (dev.dns.nameServer) L.push(`ip name-server ${dev.dns.nameServer}`);
  if (!dev.dns.lookup) L.push('no ip domain lookup');
  if (dev.snmp.contact) L.push(`snmp-server contact ${dev.snmp.contact}`);
  if (dev.snmp.location) L.push(`snmp-server location ${dev.snmp.location}`);
  for (const cm of dev.snmp.communities) L.push(`snmp-server community ${cm.str} ${cm.mode}`);
  for (const h of dev.snmp.hosts) L.push(`snmp-server host ${h.ip} version ${h.version} ${h.community}`);
  for (const t of dev.snmp.traps) L.push(`snmp-server enable traps ${t}`);
  if (dev.syslog.console) L.push(`logging console ${dev.syslog.console}`);
  if (dev.syslog.monitor) L.push(`logging monitor ${dev.syslog.monitor}`);
  if (dev.syslog.buffered) L.push(`logging buffered ${dev.syslog.buffered}`);
  if (dev.syslog.trap) L.push(`logging trap ${dev.syslog.trap}`);
  for (const h of dev.syslog.hosts) L.push(`logging host ${h}`);
  if (dev.syslog.timestamps) L.push(`service timestamps log ${dev.syslog.timestamps}`);
  if (dev.syslog.sequence) L.push('service sequence-numbers');
  if (dev.portfastDefault) L.push('spanning-tree portfast default');
  if (dev.bpduguardDefault) L.push('spanning-tree portfast bpduguard default');
  if (dev.bpdufilterDefault) L.push('spanning-tree portfast bpdufilter default');
  for (const [v, role] of Object.entries(dev.stpRoot)) {
    L.push(`spanning-tree vlan ${v} root ${role}`);
  }
  L.push('!');
  for (const v of Object.values(dev.vlans).sort((a, b) => a.id - b.id)) {
    if (v.id === 1) continue;
    L.push(`vlan ${v.id}`);
    if (v.name !== `VLAN${String(v.id).padStart(4, '0')}`) L.push(` name ${v.name}`);
    L.push('!');
  }
  for (const i of Object.values(dev.interfaces).sort((a, b) => a.name.localeCompare(b.name))) {
    L.push(`interface ${i.name}`);
    if (i.description) L.push(` description ${i.description}`);
    if (i.swMode === 'trunk') {
      if (i.trunkEncap) L.push(' switchport trunk encapsulation dot1q');
      L.push(' switchport mode trunk');
      if (i.trunkNative !== 1) L.push(` switchport trunk native vlan ${i.trunkNative}`);
      if (i.trunkAllowed) L.push(` switchport trunk allowed vlan ${i.trunkAllowed}`);
    } else if (i.swMode === 'access') {
      L.push(' switchport mode access');
      if (i.accessVlan !== 1) L.push(` switchport access vlan ${i.accessVlan}`);
      if (i.voiceVlan) L.push(` switchport voice vlan ${i.voiceVlan}`);
    }
    if (i.portSec?.enabled) {
      L.push(' switchport port-security');
      if (i.portSec.maximum) L.push(` switchport port-security maximum ${i.portSec.maximum}`);
      if (i.portSec.violation) L.push(` switchport port-security violation ${i.portSec.violation}`);
      if (i.portSec.sticky) L.push(' switchport port-security mac-address sticky');
      if (i.portSecAging?.time) L.push(` switchport port-security aging time ${i.portSecAging.time}`);
      if (i.portSecAging?.type) L.push(` switchport port-security aging type ${i.portSecAging.type}`);
      if (i.portSecAging?.static) L.push(' switchport port-security aging static');
    }
    if (i.nonegotiate) L.push(' switchport nonegotiate');
    if (i.channelGroup) L.push(` channel-group ${i.channelGroup.id} mode ${i.channelGroup.cgMode}`);
    if (i.portfast) L.push(' spanning-tree portfast');
    if (i.bpduguard) L.push(' spanning-tree bpduguard enable');
    if (i.bpdufilter) L.push(' spanning-tree bpdufilter enable');
    if (i.rootguard) L.push(' spanning-tree guard root');
    if (i.dhcp) L.push(' ip address dhcp');
    else if (i.ip) L.push(` ip address ${i.ip.addr} ${i.ip.mask}`);
    for (const a of i.ipv6) L.push(` ipv6 address ${a}`);
    if (i.ipv6Autoconfig) L.push(' ipv6 address autoconfig');
    if (i.aclIn) L.push(` ip access-group ${i.aclIn} in`);
    if (i.aclOut) L.push(` ip access-group ${i.aclOut} out`);
    if (i.natInside) L.push(' ip nat inside');
    if (i.natOutside) L.push(' ip nat outside');
    for (const h of i.helpers) L.push(` ip helper-address ${h}`);
    if (i.ospf) L.push(` ip ospf ${i.ospf.pid} area ${i.ospf.area}`);
    if (i.ospfCost) L.push(` ip ospf cost ${i.ospfCost}`);
    if (i.ospfPriority !== undefined) L.push(` ip ospf priority ${i.ospfPriority}`);
    if (i.ospfNetType) L.push(` ip ospf network ${i.ospfNetType}`);
    if (i.ospfHello) L.push(` ip ospf hello-interval ${i.ospfHello}`);
    if (i.ospfDead) L.push(` ip ospf dead-interval ${i.ospfDead}`);
    if (i.ospfAuthKey) L.push(` ip ospf authentication-key ${pw(dev, i.ospfAuthKey)}`);
    if (i.ospfAuth) L.push(' ip ospf authentication');
    if (i.bandwidth) L.push(` bandwidth ${i.bandwidth}`);
    if (i.tunnelSource) L.push(` tunnel source ${i.tunnelSource}`);
    if (i.tunnelDest) L.push(` tunnel destination ${i.tunnelDest}`);
    if (i.standby) {
      if (i.standby.version === 2) L.push(' standby version 2');
      for (const [g, s] of Object.entries(i.standby.groups)) {
        if (s.ip) L.push(` standby ${g} ip ${s.ip}`);
        if (s.priority !== undefined) L.push(` standby ${g} priority ${s.priority}`);
        if (s.preempt) L.push(` standby ${g} preempt`);
      }
    }
    if (i.poePolice) L.push(` power inline police${i.poePolice === 'log' ? ' action log' : ''}`);
    if (i.snoopTrust) L.push(' ip dhcp snooping trust');
    if (i.snoopRate) L.push(` ip dhcp snooping limit rate ${i.snoopRate}`);
    if (i.daiTrust) L.push(' ip arp inspection trust');
    if (i.daiRate) L.push(` ip arp inspection limit rate ${i.daiRate.pps}${i.daiRate.burst ? ` burst interval ${i.daiRate.burst}` : ''}`);
    if (!i.cdpEnabled) L.push(' no cdp enable');
    if (i.shutdown) L.push(' shutdown');
    else if (dev.kind === 'router') L.push(' no shutdown');
    L.push('!');
  }
  if (dev.ospf) {
    L.push(`router ospf ${dev.ospf.pid}`);
    if (dev.ospf.routerId) L.push(` router-id ${dev.ospf.routerId}`);
    if (dev.ospfRefBw) L.push(` auto-cost reference-bandwidth ${dev.ospfRefBw}`);
    if (dev.ospf.passiveDefault) L.push(' passive-interface default');
    for (const p of dev.ospf.passive) L.push(` passive-interface ${p}`);
    for (const p of dev.ospf.noPassive) L.push(` no passive-interface ${p}`);
    for (const n of dev.ospf.networks) L.push(` network ${n.ip} ${n.wc} area ${n.area}`);
    if (dev.ospf.defaultInfo) L.push(' default-information originate');
    L.push('!');
  }
  if (dev.rip) {
    L.push('router rip');
    if (dev.rip.version) L.push(` version ${dev.rip.version}`);
    if (!dev.rip.autoSummary) L.push(' no auto-summary');
    for (const n of dev.rip.networks) L.push(` network ${n}`);
    for (const p of dev.rip.passive) L.push(` passive-interface ${p}`);
    if (dev.rip.defaultInfo) L.push(' default-information originate');
    if (dev.rip.maximumPaths) L.push(` maximum-paths ${dev.rip.maximumPaths}`);
    if (dev.rip.distance) L.push(` distance ${dev.rip.distance}`);
    L.push('!');
  }
  if (dev.eigrp) {
    L.push(`router eigrp ${dev.eigrp.asn}`);
    if (dev.eigrp.routerId) L.push(` eigrp router-id ${dev.eigrp.routerId}`);
    if (!dev.eigrp.autoSummary) L.push(' no auto-summary');
    for (const n of dev.eigrp.networks) L.push(` network ${n.net}${n.wc ? ' ' + n.wc : ''}`);
    for (const p of dev.eigrp.passive) L.push(` passive-interface ${p}`);
    L.push('!');
  }
  for (const r of dev.staticRoutes) {
    L.push(`ip route ${r.net} ${r.mask} ${r.via}${r.ad ? ' ' + r.ad : ''}`);
  }
  for (const r of dev.ipv6Routes) {
    L.push(`ipv6 route ${r.prefix} ${r.via}${r.ad ? ' ' + r.ad : ''}`);
  }
  if (dev.defaultGateway) L.push(`ip default-gateway ${dev.defaultGateway}`);
  for (const acl of Object.values(dev.acls)) {
    if (acl.named) {
      L.push(`ip access-list ${acl.type} ${acl.id}`);
      for (const e of acl.entries) L.push(` ${e.raw}`);
    } else {
      for (const e of acl.entries) L.push(`access-list ${acl.id} ${e.raw}`);
    }
  }
  for (const [n, p] of Object.entries(dev.nat.pools)) {
    L.push(`ip nat pool ${n} ${p.start} ${p.end} netmask ${p.mask}`);
  }
  for (const s of dev.nat.statics) L.push(`ip nat inside source static ${s.local} ${s.global}`);
  for (const d of dev.nat.dynamic) {
    L.push(
      `ip nat inside source list ${d.acl} ${d.pool ? `pool ${d.pool}` : `interface ${d.iface}`}${d.overload ? ' overload' : ''}`,
    );
  }
  for (const s of dev.ntp.servers) L.push(`ntp server ${s.ip}${s.prefer ? ' prefer' : ''}`);
  if (dev.ntp.master) L.push(`ntp master ${dev.ntp.master}`);
  if (dev.ntpUpdateCalendar) L.push('ntp update-calendar');
  L.push('!');
  const lineBlock = (label: string, l: typeof dev.lines.console) => {
    L.push(label);
    if (l.password) L.push(` password ${pw(dev, l.password)}`);
    if (l.loginLocal) L.push(' login local');
    else if (l.login) L.push(' login');
    if (l.transport) L.push(` transport input ${l.transport}`);
    if (l.accessClass) L.push(` access-class ${l.accessClass} in`);
    if (l.synchronous) L.push(' logging synchronous');
    L.push('!');
  };
  lineBlock('line con 0', dev.lines.console);
  lineBlock('line vty 0 15', dev.lines.vty);
  L.push('end');
  return L;
}
