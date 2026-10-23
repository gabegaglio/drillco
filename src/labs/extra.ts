// Describe-level labs (on the exam as "explain/describe" topics — configuring them is
// bonus understanding) and Beyond-CCNA labs (not on 200-301 v1.1, kept for practice).

import type { ScenarioDef } from '../engine/types';
import { makeRng } from '../engine/net';
import {
  R_IFS, SW_FA, router, mlswitch, makePc, wire, stub, setIp, accessPort, addVlan, lab, obj, sh, disp,
  vlanIds, pickN, randNet, subnets, hostN, PC_IF, iface, pinged, PASSWORDS,
} from './common';

export const DESCRIBE_LABS: ScenarioDef[] = [
  // ---------------- 3.5 FHRP (HSRP) ----------------
  {
    id: 'hsrp',
    tier: 'describe',
    topic: '3.5',
    title: 'First-hop redundancy (HSRP)',
    note: 'study/ccna/day-29-first-hop-redun/first-hop-redundancy-protocols',
    generate(seed) {
      const r = makeRng(seed);
      const net = randNet(r, 24, '10');
      const g = r.pick([1, 5, 10, 20, 50]);
      const vip = hostN(net, r.pick([1, 254]));
      const myPri = r.pick([105, 110, 150, 200]);
      const peerPri = r.pick([90, 95, 100]);
      const R1 = router('R1');
      const R2 = router('R2');
      setIp(R1, 'GigabitEthernet0/0', hostN(net, 2), '255.255.255.0');
      setIp(R2, 'GigabitEthernet0/0', hostN(net, 3), '255.255.255.0');
      R2.interfaces['GigabitEthernet0/0'].standby = { version: 2, groups: { [g]: { ip: vip, priority: peerPri, preempt: true } } };
      const SWL = mlswitch('SWL');
      return lab({
        defId: 'hsrp', topic: '3.5', title: 'First-hop redundancy (HSRP)', seed,
        description: [
          `R1 and R2 share LAN ${net}/24; hosts use the virtual gateway ${vip}.`,
          `R2 is in HSRPv2 group ${g} with priority ${peerPri}. R1 must be the ACTIVE router and take the role back after a reboot.`,
          'Exam scope: know what HSRP/VRRP/GLBP do, the virtual IP/MAC, active/standby and preemption.',
        ],
        devices: [R1, R2, SWL],
        links: [wire('R1', 'GigabitEthernet0/0', 'SWL', 'GigabitEthernet0/1'), wire('R2', 'GigabitEthernet0/0', 'SWL', 'GigabitEthernet0/2')],
        objectives: [
          obj('R1: HSRP version 2 on G0/0', ['enable', 'configure terminal', 'interface g0/0', 'standby version 2'], (d) => iface(d, 'R1', 'GigabitEthernet0/0')?.standby?.version === 2, 'Both routers in a group must run the same HSRP version.'),
          obj(`R1: group ${g}, virtual IP ${vip}`, [`standby ${g} ip ${vip}`], (d) => iface(d, 'R1', 'GigabitEthernet0/0')?.standby?.groups[g]?.ip === vip),
          obj(`R1: win the active role (priority above R2's ${peerPri}) and preempt`, [`standby ${g} priority ${myPri}`, `standby ${g} preempt`], (d) => (iface(d, 'R1', 'GigabitEthernet0/0')?.standby?.groups[g]?.priority ?? 100) > peerPri && !!iface(d, 'R1', 'GigabitEthernet0/0')?.standby?.groups[g]?.preempt, 'Default priority is 100; highest wins. Without preempt a router never takes the role back.'),
          obj('R1: verify — "show standby brief" shows R1 Active', ['do show standby brief'], (d) => (iface(d, 'R1', 'GigabitEthernet0/0')?.standby?.groups[g]?.priority ?? 100) > peerPri),
        ],
      });
    },
  },

  // ---------------- 4.3 DHCP server ----------------
  {
    id: 'dhcp-server',
    tier: 'describe',
    topic: '4.3',
    title: 'IOS DHCP server',
    note: 'study/ccna/day-39-dhcp/dhcp',
    generate(seed) {
      const r = makeRng(seed);
      const [net] = subnets(r, 24, 1);
      const gw = hostN(net, 1);
      const excl = r.pick([10, 20, 50]);
      const pool = r.pick(['LAN-POOL', 'OFFICE', 'FLOOR1', 'USERS']);
      const domain = r.pick(['lab.local', 'corp.example.com']);
      const days = r.pick([1, 3, 7, 14]);
      const R1 = router('R1');
      setIp(R1, 'GigabitEthernet0/0', gw, '255.255.255.0');
      const PC1 = makePc('PC1', '0.0.0.0', '0.0.0.0');
      PC1.interfaces[PC_IF].ip = undefined;
      PC1.interfaces[PC_IF].dhcp = true;
      return lab({
        defId: 'dhcp-server', topic: '4.3', title: 'IOS DHCP server', seed,
        description: [`R1 serves DHCP for ${net}/24 (its G0/0 is ${gw}).`, `Keep ${hostN(net, 1)}–${hostN(net, excl)} for infrastructure.`, 'Exam scope (4.3): explain the role of DHCP — DORA, pools, exclusions, relays.'],
        devices: [R1, PC1],
        links: [wire('PC1', PC_IF, 'R1', 'GigabitEthernet0/0')],
        objectives: [
          obj(`R1: exclude ${hostN(net, 1)} – ${hostN(net, excl)}`, ['enable', 'configure terminal', `ip dhcp excluded-address ${hostN(net, 1)} ${hostN(net, excl)}`], (d) => d.R1.dhcpServer.excluded.some((e) => e.low === hostN(net, 1) && e.high === hostN(net, excl))),
          obj(`R1: pool ${pool} for ${net}/24 with gateway ${gw}, DNS 8.8.8.8, domain ${domain}, ${days}-day lease`, [`ip dhcp pool ${pool}`, `network ${net} 255.255.255.0`, `default-router ${gw}`, 'dns-server 8.8.8.8', `domain-name ${domain}`, `lease ${days}`], (d) => {
            const p = d.R1.dhcpServer.pools[pool];
            return p?.network?.net === net && p.defaultRouter === gw && p.dnsServer === '8.8.8.8' && p.domainName === domain && p.lease === String(days);
          }),
          obj('PC1: get an address ("ipconfig /renew") — it must be outside the excluded range', ['ipconfig /renew'], (d) => {
            const ip = d.PC1.interfaces[PC_IF].ip?.addr;
            return !!ip && +ip.split('.')[3] > excl;
          }),
        ],
      });
    },
  },

  // ---------------- 4.3 DNS ----------------
  {
    id: 'dns',
    tier: 'describe',
    topic: '4.3',
    title: 'DNS on IOS (resolver & server)',
    note: 'study/ccna/day-38-dns/domain-name-server',
    generate(seed) {
      const r = makeRng(seed);
      const web = hostN(randNet(r, 24, '10'), r.int(2, 100));
      const files = hostN(randNet(r, 24, '10'), r.int(2, 100));
      const up = r.pick(['8.8.8.8', '1.1.1.1', '9.9.9.9']);
      const R1 = router('R1');
      return lab({
        defId: 'dns', topic: '4.3', title: 'DNS on IOS (resolver & server)', seed,
        description: ['R1 answers DNS for the LAN.', `Static entries: web → ${web}, files → ${files}; everything else goes to ${up}.`, 'Exam scope (4.3): explain the role of DNS — records, resolution, the "Translating…" delay.'],
        devices: [R1],
        objectives: [
          obj('Enable the DNS server function', ['enable', 'configure terminal', 'ip dns server'], (d) => d.R1.dns.server),
          obj(`Map "web" to ${web} and "files" to ${files}`, [`ip host web ${web}`, `ip host files ${files}`], (d) => d.R1.dns.hosts.web === web && d.R1.dns.hosts.files === files),
          obj(`Forward unknown names to ${up}`, [`ip name-server ${up}`], (d) => d.R1.dns.nameServer === up),
        ],
      });
    },
  },

  // ---------------- 4.4 SNMP ----------------
  {
    id: 'snmp',
    tier: 'describe',
    topic: '4.4',
    title: 'SNMPv2c monitoring',
    note: 'study/ccna/day-40-snmp/simple-network-management-prot',
    generate(seed) {
      const r = makeRng(seed);
      const nms = hostN(randNet(r, 24, '10'), r.int(2, 100));
      const [ro, rw] = pickN(r, ['public-ro', 'monitor1', 'readonly7', 'NOC-view', 'secret-rw', 'manage1', 'control7'], 2);
      const SW1 = mlswitch('SW1');
      return lab({
        defId: 'snmp', topic: '4.4', title: 'SNMPv2c monitoring', seed,
        description: [`The NMS at ${nms} monitors this switch over SNMPv2c.`, 'Exam scope (4.4): explain SNMP — manager/agent, MIB/OID, Get/Set/Trap/Inform, community strings vs v3.'],
        devices: [SW1],
        objectives: [
          obj('Document the device: contact NOC, location HQ-CLOSET-2', ['enable', 'configure terminal', 'snmp-server contact NOC', 'snmp-server location HQ-CLOSET-2'], (d) => d.SW1.snmp.contact === 'NOC' && d.SW1.snmp.location === 'HQ-CLOSET-2'),
          obj(`Read-only community ${ro}, read-write community ${rw}`, [`snmp-server community ${ro} ro`, `snmp-server community ${rw} rw`], (d) => d.SW1.snmp.communities.some((c) => c.str === ro && c.mode === 'ro') && d.SW1.snmp.communities.some((c) => c.str === rw && c.mode === 'rw')),
          obj(`Send traps to ${nms} (v2c, community ${ro}) for interface up/down`, [`snmp-server host ${nms} version 2c ${ro}`, 'snmp-server enable traps snmp linkdown linkup'], (d) => d.SW1.snmp.hosts.some((h) => h.ip === nms && h.version === '2c') && d.SW1.snmp.traps.some((t) => t.includes('linkdown'))),
        ],
      });
    },
  },

  // ---------------- 4.5 Syslog ----------------
  {
    id: 'syslog',
    tier: 'describe',
    topic: '4.5',
    title: 'Syslog: severities, destinations, timestamps',
    note: 'study/ccna/day-41-syslog/syslog',
    generate(seed) {
      const r = makeRng(seed);
      const srv = hostN(randNet(r, 24, '10'), r.int(2, 100));
      const lv = r.pick([['warnings', 4], ['notifications', 5], ['informational', 6]] as const);
      const R1 = router('R1');
      stub(R1, 'GigabitEthernet0/0');
      return lab({
        defId: 'syslog', topic: '4.5', title: 'Syslog: severities, destinations, timestamps', seed,
        description: [
          'Set up logging on R1, then trigger a message to see the format.',
          'Severity: 0 emergencies, 1 alerts, 2 critical, 3 errors, 4 warnings, 5 notifications, 6 informational, 7 debugging ("Every Awesome Cisco Engineer Will Need Ice-cream Daily").',
        ],
        devices: [R1],
        objectives: [
          obj('Keep everything (level 7) in the RAM buffer', ['enable', 'configure terminal', 'logging buffered debugging'], (d) => d.R1.syslog.buffered === 'debugging'),
          obj(`Send level ${lv[1]} (${lv[0]}) and more severe to the Syslog server ${srv}`, [`logging host ${srv}`, `logging trap ${lv[0]}`], (d) => d.R1.syslog.hosts.includes(srv) && d.R1.syslog.trap === lv[0], '"logging trap N" sends severity N and everything MORE severe (lower number).'),
          obj('Timestamp messages with date/time and number them', ['service timestamps log datetime msec', 'service sequence-numbers'], (d) => d.R1.syslog.timestamps === 'datetime' && d.R1.syslog.sequence),
          obj('Console: stop log messages from breaking up what you type', ['line console 0', 'logging synchronous'], (d) => !!d.R1.lines.console.synchronous),
          obj('Trigger a %LINK message (bring G0/0 up) and read it in "show logging"', ['interface g0/0', 'no shutdown', 'do show logging'], (d) => d.R1.logBuf.some((l) => l.includes('%LINK'))),
        ],
      });
    },
  },

  // ---------------- 4.9 TFTP/FTP: IOS upgrade ----------------
  {
    id: 'ios-upgrade',
    tier: 'describe',
    topic: '4.9',
    title: 'TFTP/FTP: IOS upgrade & reload',
    generate(seed) {
      const newImage = 'c2900-universalk9-mz.SPA.158-3.M2.bin';
      const R1 = router('R1');
      return lab({
        defId: 'ios-upgrade', topic: '4.9', title: 'TFTP/FTP: IOS upgrade & reload', seed,
        description: [`A new IOS image (${newImage}) is on the TFTP server.`, 'Pull it into flash, point the boot system at it, save, reload, and confirm.', 'Note what reload does to UNSAVED configuration.'],
        devices: [R1],
        objectives: [
          obj('Copy the new image from TFTP into flash', ['enable', 'copy tftp: flash:', 'show flash'], (d) => d.R1.flash.files.includes(newImage)),
          obj('Boot the new image next time', ['configure terminal', `boot system flash:${newImage}`], (d) => d.R1.flash.bootSystem === newImage),
          obj('Reload (saving the config when asked) — "show version" must report the new image', ['end', 'reload', 'yes', '<Enter>', '<Enter>', 'enable', 'show version'], (d) => d.R1.flash.running === newImage, 'reload replaces the running-config with the startup-config. IOS asks to save if they differ.'),
        ],
      });
    },
  },

  // ---------------- 1.1.h PoE ----------------
  {
    id: 'poe',
    tier: 'describe',
    topic: '1.1',
    title: 'PoE power policing',
    generate(seed) {
      const r = makeRng(seed);
      const [ap, cam] = pickN(r, SW_FA, 2);
      const SW1 = mlswitch('SW1');
      return lab({
        defId: 'poe', topic: '1.1', title: 'PoE power policing', seed,
        description: [`The AP on ${disp(ap)} is critical: log if it overdraws, keep it up. The camera on ${disp(cam)} is untrusted: err-disable it if it overdraws.`, 'Exam scope (1.1.h): what PoE is and what devices use it.'],
        devices: [SW1],
        objectives: [
          obj(`${disp(ap)}: police power, action log`, ['enable', 'configure terminal', `interface ${sh(ap)}`, 'power inline police action log'], (d) => iface(d, 'SW1', ap)?.poePolice === 'log'),
          obj(`${disp(cam)}: police power with the default err-disable action`, [`interface ${sh(cam)}`, 'power inline police'], (d) => iface(d, 'SW1', cam)?.poePolice === 'err-disable'),
        ],
      });
    },
  },
];

export const BEYOND_LABS: ScenarioDef[] = [
  {
    id: 'rip',
    tier: 'beyond',
    topic: '3.x',
    title: 'RIPv2 (not on v1.1)',
    note: 'study/ccna/day-25-rip-eigrp/RIP-EIGRP',
    generate(seed) {
      const r = makeRng(seed);
      const o = r.int(1, 100);
      const R1 = router('R1');
      setIp(R1, 'GigabitEthernet0/0', `10.${o}.0.1`, '255.255.255.0');
      setIp(R1, 'GigabitEthernet0/1', `172.16.${o}.1`, '255.255.255.0');
      stub(R1, 'GigabitEthernet0/0', 'GigabitEthernet0/1');
      return lab({
        defId: 'rip', topic: '3.x', title: 'RIPv2 (not on v1.1)', seed,
        description: ['RIPv2, classless: version 2, no auto-summary. Network statements are classful (10.0.0.0, 172.16.0.0).', 'G0/1 has only hosts; advertise the default route.'],
        devices: [R1],
        objectives: [
          obj('RIP version 2, no auto-summary', ['enable', 'configure terminal', 'router rip', 'version 2', 'no auto-summary'], (d) => d.R1.rip?.version === 2 && d.R1.rip.autoSummary === false),
          obj('Advertise 10.0.0.0 and 172.16.0.0', ['network 10.0.0.0', 'network 172.16.0.0'], (d) => !!d.R1.rip?.networks.includes('10.0.0.0') && !!d.R1.rip.networks.includes('172.16.0.0')),
          obj('G0/1 passive; originate a default route', ['passive-interface g0/1', 'default-information originate'], (d) => !!d.R1.rip?.passive.includes('GigabitEthernet0/1') && !!d.R1.rip.defaultInfo),
        ],
      });
    },
  },
  {
    id: 'eigrp',
    tier: 'beyond',
    topic: '3.x',
    title: 'EIGRP basics (not on v1.1)',
    note: 'study/ccna/day-25-rip-eigrp/RIP-EIGRP',
    generate(seed) {
      const r = makeRng(seed);
      const asn = r.pick([1, 10, 100, 200]);
      const o = r.int(1, 100);
      const R1 = router('R1');
      setIp(R1, 'GigabitEthernet0/0', `10.${o}.0.1`, '255.255.255.0');
      setIp(R1, 'GigabitEthernet0/1', `10.${o}.1.1`, '255.255.255.0');
      return lab({
        defId: 'eigrp', topic: '3.x', title: 'EIGRP basics (not on v1.1)', seed,
        description: [`EIGRP AS ${asn}, router-id ${o}.${o}.${o}.${o}, no auto-summary; activate both /24s precisely with wildcards.`],
        devices: [R1],
        objectives: [
          obj(`AS ${asn}, router-id ${o}.${o}.${o}.${o}, no auto-summary`, ['enable', 'configure terminal', `router eigrp ${asn}`, `eigrp router-id ${o}.${o}.${o}.${o}`, 'no auto-summary'], (d) => d.R1.eigrp?.asn === asn && d.R1.eigrp.routerId === `${o}.${o}.${o}.${o}` && !d.R1.eigrp.autoSummary),
          obj(`Activate 10.${o}.0.0/24 and 10.${o}.1.0/24 with wildcard masks`, [`network 10.${o}.0.0 0.0.0.255`, `network 10.${o}.1.0 0.0.0.255`], (d) => !!d.R1.eigrp?.networks.some((n) => n.net === `10.${o}.0.0` && n.wc === '0.0.0.255') && !!d.R1.eigrp?.networks.some((n) => n.net === `10.${o}.1.0` && n.wc === '0.0.0.255')),
        ],
      });
    },
  },
  {
    id: 'vtp-dtp',
    tier: 'beyond',
    topic: '2.x',
    title: 'VTP & DTP hardening (not on v1.1)',
    note: 'study/ccna/day-19-dtp-vtp/dtp-vtp',
    generate(seed) {
      const r = makeRng(seed);
      const domain = r.pick(['CORP', 'CAMPUS', 'BRANCH7']);
      const SW1 = mlswitch('SW1');
      stub(SW1, 'GigabitEthernet0/1');
      return lab({
        defId: 'vtp-dtp', topic: '2.x', title: 'VTP & DTP hardening (not on v1.1)', seed,
        description: [`Join VTP domain ${domain} but never sync VLANs; trunk G0/1 statically with DTP off.`],
        devices: [SW1],
        objectives: [
          obj(`VTP domain ${domain}, transparent mode`, ['enable', 'configure terminal', `vtp domain ${domain}`, 'vtp mode transparent'], (d) => d.SW1.vtp.domain === domain && d.SW1.vtp.mode === 'transparent'),
          obj('G0/1: static 802.1Q trunk, DTP disabled', ['interface g0/1', 'switchport trunk encapsulation dot1q', 'switchport mode trunk', 'switchport nonegotiate'], (d) => iface(d, 'SW1', 'GigabitEthernet0/1')?.swMode === 'trunk' && !!iface(d, 'SW1', 'GigabitEthernet0/1')?.nonegotiate),
        ],
      });
    },
  },
  {
    id: 'gre-tunnel',
    tier: 'beyond',
    topic: '5.5',
    title: 'GRE tunnel (not on v1.1)',
    generate(seed) {
      const r = makeRng(seed);
      const t = r.pick([0, 1, 5]);
      const R1 = router('R1');
      const R2 = router('R2');
      setIp(R1, 'GigabitEthernet0/0', '203.0.113.1', '255.255.255.252');
      setIp(R2, 'GigabitEthernet0/0', '203.0.113.2', '255.255.255.252');
      const tun = `Tunnel${t}`;
      R2.interfaces[tun] = { ...router('x').interfaces['GigabitEthernet0/0'], name: tun, shutdown: false, ip: { addr: '10.99.99.2', mask: '255.255.255.252' }, tunnelSource: 'GigabitEthernet0/0', tunnelDest: '203.0.113.1' };
      return lab({
        defId: 'gre-tunnel', topic: '5.5', title: 'GRE tunnel (not on v1.1)', seed,
        description: [`R2 has its side of GRE tunnel ${t} (10.99.99.2/30 → 203.0.113.1). Build R1's side and ping across.`, 'Exam scope (5.5) is site-to-site and remote-access IPsec VPN concepts — GRE config is beyond it.'],
        devices: [R1, R2],
        links: [wire('R1', 'GigabitEthernet0/0', 'R2', 'GigabitEthernet0/0')],
        objectives: [
          obj(`Tunnel${t}: 10.99.99.1/30, source G0/0, destination 203.0.113.2`, ['enable', 'configure terminal', `interface tunnel ${t}`, 'ip address 10.99.99.1 255.255.255.252', 'tunnel source g0/0', 'tunnel destination 203.0.113.2'], (d) => iface(d, 'R1', tun)?.ip?.addr === '10.99.99.1' && iface(d, 'R1', tun)?.tunnelSource === 'GigabitEthernet0/0' && iface(d, 'R1', tun)?.tunnelDest === '203.0.113.2'),
        ],
      });
    },
  },
  {
    id: 'l2-adv',
    tier: 'beyond',
    topic: '5.7',
    title: 'Snooping rate-limit, DAI validation & ARP ACLs (deeper than the exam)',
    generate(seed) {
      const r = makeRng(seed);
      const [v] = vlanIds(r, 1);
      const rate = r.pick([10, 15, 20]);
      const port = r.pick(SW_FA);
      const srvIp = `192.168.${r.int(1, 250)}.100`;
      const srvMac = '000a.000b.000c';
      const SW1 = mlswitch('SW1');
      addVlan(SW1, v);
      SW1.snooping = { enabled: true, vlans: [v], option82: true };
      SW1.dai.vlans = [v];
      accessPort(SW1, port, v);
      return lab({
        defId: 'l2-adv', topic: '5.7', title: 'Snooping rate-limit, DAI validation & ARP ACLs (deeper than the exam)', seed,
        description: [`DHCP snooping and DAI already run on VLAN ${v}. Harden them.`, `${srvIp} (${srvMac}) has a static IP — DAI needs an ARP ACL for it.`],
        devices: [SW1],
        objectives: [
          obj(`${disp(port)}: rate-limit DHCP to ${rate} pps; disable Option 82 insertion`, ['enable', 'configure terminal', `interface ${sh(port)}`, `ip dhcp snooping limit rate ${rate}`, 'exit', 'no ip dhcp snooping information option'], (d) => iface(d, 'SW1', port)?.snoopRate === rate && !d.SW1.snooping.option82),
          obj('All three DAI validation checks', ['ip arp inspection validate dst-mac', 'ip arp inspection validate ip', 'ip arp inspection validate src-mac'], (d) => ['dst-mac', 'ip', 'src-mac'].every((x) => d.SW1.dai.validate.includes(x))),
          obj(`ARP ACL STATIC-HOSTS for ${srvIp}/${srvMac}, applied to VLAN ${v}`, ['arp access-list STATIC-HOSTS', `permit ip host ${srvIp} mac host ${srvMac}`, 'exit', `ip arp inspection filter STATIC-HOSTS vlan ${v}`], (d) => !!d.SW1.arpAcls['STATIC-HOSTS']?.some((e) => e.ip === srvIp) && d.SW1.dai.filters.some((f) => f.acl === 'STATIC-HOSTS' && f.vlan === v)),
        ],
      });
    },
  },
];

export { R_IFS, PASSWORDS, pinged };
