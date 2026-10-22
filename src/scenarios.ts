import type { DeviceState, Link, Objective, ScenarioDef, ScenarioInstance, SimInfo } from './engine/types';
import { makeDevice, makePc } from './engine/device';
import { makeRng, expandVlanList } from './engine/net';
import { channelBundled, stpRootFor, ospfNeighbors, discoveryNeighbors, type World } from './engine/topology';

const world = (d: Record<string, DeviceState>, sim: SimInfo): World => ({ devices: d, links: sim.links });
const pinged = (sim: SimInfo, from: string, dst: string, success: boolean) =>
  sim.events.some((e) => e.from === from && e.dst === dst && e.success === success);

const R_IFS = ['GigabitEthernet0/0', 'GigabitEthernet0/1', 'GigabitEthernet0/2'];
const SW_IFS = [
  'FastEthernet0/1',
  'FastEthernet0/2',
  'FastEthernet0/3',
  'FastEthernet0/4',
  'GigabitEthernet0/0',
  'GigabitEthernet0/1',
  'GigabitEthernet0/2',
];

type Devs = Record<string, DeviceState>;
const iface = (d: Devs, dev: string, i: string) => d[dev]?.interfaces[i];

function preIp(dev: DeviceState, ifName: string, addr: string, mask: string) {
  const i = dev.interfaces[ifName];
  i.ip = { addr, mask };
  i.shutdown = false;
}

function vlansEqual(configured: string | undefined, expected: number[]): boolean {
  if (!configured) return false;
  const a = [...new Set(expandVlanList(configured))].sort((x, y) => x - y);
  const b = [...expected].sort((x, y) => x - y);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function inst(
  defId: string,
  topic: string,
  title: string,
  seed: number,
  description: string[],
  devices: DeviceState[],
  objectives: Objective[],
  links: Link[] = [],
): ScenarioInstance {
  return { defId, topic, title, seed, description, devices, objectives, links };
}

/** shorthand for a cable */
const wire = (ad: string, ai: string, bd: string, bi: string): Link => ({ a: [ad, ai], b: [bd, bi] });

export const SCENARIO_DEFS: ScenarioDef[] = [
  // ---------------- 1.6 IPv4 addressing ----------------
  {
    id: 'ipv4-basics',
    exam: true,
    topic: '1.6',
    title: 'IPv4 interface addressing',
    generate(seed) {
      const r = makeRng(seed);
      const host = r.pick(['HQ-R1', 'BRANCH-R1', 'EDGE-R1', 'CORE-R1']);
      const o2 = r.int(1, 220);
      const o3 = r.int(0, 250);
      const lan = { ip: `10.${o2}.${o3}.1`, mask: '255.255.255.0', cidr: '/24' };
      const m2 = r.pick([
        { mask: '255.255.255.128', cidr: '/25' },
        { mask: '255.255.255.192', cidr: '/26' },
        { mask: '255.255.255.224', cidr: '/27' },
      ]);
      const lan2 = { ip: `192.168.${r.int(1, 250)}.1`, ...m2 };
      const dev = makeDevice('R1', 'router', R_IFS);
      return inst(
        'ipv4-basics',
        '1.6',
        'IPv4 interface addressing',
        seed,
        [
          `You are bringing up a new branch router. Set its hostname to ${host}.`,
          `G0/0 is the first LAN: ${lan.ip} ${lan.cidr} (mask ${lan.mask}).`,
          `G0/1 is the second LAN: ${lan2.ip} ${lan2.cidr} (mask ${lan2.mask}).`,
          'Router ports are shut down by default — bring them up, then save your work.',
        ],
        [dev],
        [
          {
            text: `Set the hostname to ${host}`,
            hint: ['enable', 'configure terminal', `hostname ${host}`],
            check: (d) => d.R1.name === host,
          },
          {
            text: `Configure G0/0 with ${lan.ip} ${lan.mask} and enable it`,
            hint: ['interface g0/0', `ip address ${lan.ip} ${lan.mask}`, 'no shutdown'],
            check: (d) => {
              const i = iface(d, 'R1', 'GigabitEthernet0/0');
              return i?.ip?.addr === lan.ip && i.ip.mask === lan.mask && !i.shutdown;
            },
          },
          {
            text: `Configure G0/1 with ${lan2.ip} ${lan2.mask} and enable it`,
            hint: ['interface g0/1', `ip address ${lan2.ip} ${lan2.mask}`, 'no shutdown'],
            check: (d) => {
              const i = iface(d, 'R1', 'GigabitEthernet0/1');
              return i?.ip?.addr === lan2.ip && i.ip.mask === lan2.mask && !i.shutdown;
            },
          },
          {
            text: 'Save the configuration to NVRAM',
            hint: ['end', 'copy running-config startup-config'],
            check: (d) => !!d.R1.saved,
          },
        ],
      );
    },
  },

  // ---------------- 1.8 IPv6 addressing ----------------
  {
    id: 'ipv6-basics',
    exam: true,
    topic: '1.8',
    title: 'IPv6 addressing & prefix',
    generate(seed) {
      const r = makeRng(seed);
      const x = r.int(1, 9);
      const a1 = `2001:db8:${x}::1/64`;
      const p2 = `2001:db8:${x}:2::/64`;
      const dev = makeDevice('R1', 'router', R_IFS);
      dev.interfaces['GigabitEthernet0/0'].shutdown = false;
      dev.interfaces['GigabitEthernet0/1'].shutdown = false;
      return inst(
        'ipv6-basics',
        '1.8',
        'IPv6 addressing & prefix',
        seed,
        [
          'R1 must route IPv6 for two LANs (both interfaces are already up).',
          `G0/0 gets the static address ${a1}.`,
          `G0/1 should build its own interface ID from its MAC: use prefix ${p2} with EUI-64.`,
        ],
        [dev],
        [
          {
            text: 'Enable IPv6 routing on R1',
            hint: ['configure terminal', 'ipv6 unicast-routing'],
            check: (d) => d.R1.ipv6UnicastRouting,
          },
          {
            text: `Configure G0/0 with ${a1}`,
            hint: ['interface g0/0', `ipv6 address ${a1}`],
            check: (d) =>
              !!iface(d, 'R1', 'GigabitEthernet0/0')?.ipv6.some(
                (v) => v.toLowerCase() === a1.toLowerCase(),
              ),
          },
          {
            text: `Configure G0/1 with prefix ${p2} using EUI-64`,
            hint: ['interface g0/1', `ipv6 address ${p2} eui-64`],
            check: (d) =>
              !!iface(d, 'R1', 'GigabitEthernet0/1')?.ipv6.some(
                (v) => v.toLowerCase() === `${p2} eui-64`.toLowerCase(),
              ),
          },
        ],
      );
    },
  },

  // ---------------- 2.1 VLANs ----------------
  {
    id: 'vlans-access',
    exam: true,
    topic: '2.1',
    title: 'VLANs and access ports',
    generate(seed) {
      const r = makeRng(seed);
      const data = r.pick([10, 20, 30]);
      const voice = r.pick([50, 60, 70]);
      const guest = r.pick([80, 90, 99]);
      const dataName = r.pick(['USERS', 'OFFICE', 'STAFF']);
      const dev = makeDevice('SW1', 'switch', SW_IFS);
      return inst(
        'vlans-access',
        '2.1',
        'VLANs and access ports',
        seed,
        [
          `Create VLAN ${data} named ${dataName}, VLAN ${voice} named VOICE, and VLAN ${guest} named GUEST.`,
          `F0/1 connects a PC daisy-chained through an IP phone: data VLAN ${data}, voice VLAN ${voice}.`,
          `F0/2 connects a guest kiosk in VLAN ${guest}. Both should be static access ports.`,
        ],
        [dev],
        [
          {
            text: `Create VLAN ${data} named ${dataName}`,
            hint: ['configure terminal', `vlan ${data}`, `name ${dataName}`],
            check: (d) => d.SW1.vlans[data]?.name === dataName,
          },
          {
            text: `Create VLAN ${voice} named VOICE`,
            hint: [`vlan ${voice}`, 'name VOICE'],
            check: (d) => d.SW1.vlans[voice]?.name === 'VOICE',
          },
          {
            text: `Create VLAN ${guest} named GUEST`,
            hint: [`vlan ${guest}`, 'name GUEST'],
            check: (d) => d.SW1.vlans[guest]?.name === 'GUEST',
          },
          {
            text: `Make F0/1 an access port in VLAN ${data} with voice VLAN ${voice}`,
            hint: [
              'interface f0/1',
              'switchport mode access',
              `switchport access vlan ${data}`,
              `switchport voice vlan ${voice}`,
            ],
            check: (d) => {
              const i = iface(d, 'SW1', 'FastEthernet0/1');
              return i?.swMode === 'access' && i.accessVlan === data && i.voiceVlan === voice;
            },
          },
          {
            text: `Make F0/2 an access port in VLAN ${guest}`,
            hint: ['interface f0/2', 'switchport mode access', `switchport access vlan ${guest}`],
            check: (d) => {
              const i = iface(d, 'SW1', 'FastEthernet0/2');
              return i?.swMode === 'access' && i.accessVlan === guest;
            },
          },
        ],
      );
    },
  },

  // ---------------- 2.2 Trunking ----------------
  {
    id: 'trunking',
    exam: true,
    topic: '2.2',
    title: 'Interswitch trunk (802.1Q)',
    generate(seed) {
      const r = makeRng(seed);
      const native = r.pick([99, 199, 999]);
      const v1 = r.pick([10, 20]);
      const v2 = r.pick([30, 40]);
      const allowed = [v1, v2, native];
      const dev = makeDevice('SW1', 'switch', SW_IFS);
      return inst(
        'trunking',
        '2.2',
        'Interswitch trunk (802.1Q)',
        seed,
        [
          'G0/1 connects to a neighboring switch and must carry multiple VLANs.',
          'This switch supports ISL and 802.1Q, so the encapsulation must be set before trunking.',
          `Use native VLAN ${native} and allow only VLANs ${allowed.join(', ')} on the trunk.`,
        ],
        [dev],
        [
          {
            text: 'Set G0/1 encapsulation to 802.1Q and make it a static trunk',
            hint: [
              'configure terminal',
              'interface g0/1',
              'switchport trunk encapsulation dot1q',
              'switchport mode trunk',
            ],
            check: (d) => iface(d, 'SW1', 'GigabitEthernet0/1')?.swMode === 'trunk',
          },
          {
            text: `Set the native VLAN to ${native}`,
            hint: [`switchport trunk native vlan ${native}`],
            check: (d) => iface(d, 'SW1', 'GigabitEthernet0/1')?.trunkNative === native,
          },
          {
            text: `Allow only VLANs ${allowed.join(',')} on the trunk`,
            hint: [`switchport trunk allowed vlan ${allowed.join(',')}`],
            check: (d) => vlansEqual(iface(d, 'SW1', 'GigabitEthernet0/1')?.trunkAllowed, allowed),
          },
        ],
      );
    },
  },

  // ---------------- 2.3 CDP / LLDP ----------------
  {
    id: 'cdp-lldp',
    exam: true,
    topic: '2.3',
    title: 'Layer 2 discovery (CDP & LLDP)',
    generate(seed) {
      const sw1 = makeDevice('SW1', 'switch', SW_IFS);
      const sw2 = makeDevice('SW2', 'switch', SW_IFS);
      sw2.lldpRun = true; // the neighbor already runs LLDP
      const links = [wire('SW1', 'GigabitEthernet0/1', 'SW2', 'GigabitEthernet0/1')];
      return inst(
        'cdp-lldp',
        '2.3',
        'Layer 2 discovery (CDP & LLDP)',
        seed,
        [
          'SW2 (a neighbor that already runs LLDP) is cabled to your G0/1.',
          'A non-Cisco device is being added, so the open-standard LLDP is required on SW1 too.',
          'G0/2 faces the ISP — discovery advertisements must not leak out of it, but CDP should stay on everywhere else.',
          'Verify your work with "show lldp neighbors" and "show cdp neighbors".',
        ],
        [sw1, sw2],
        [
          {
            text: 'Enable LLDP globally on SW1 — SW2 should appear in "show lldp neighbors"',
            hint: ['configure terminal', 'lldp run', 'do show lldp neighbors'],
            check: (d, sim) =>
              d.SW1.lldpRun && discoveryNeighbors(world(d, sim), 'SW1', 'lldp').some((n) => n.peerDev.id === 'SW2'),
          },
          {
            text: 'Disable CDP on G0/2 only (keep it running globally)',
            hint: ['interface g0/2', 'no cdp enable'],
            check: (d) => d.SW1.cdpRun && iface(d, 'SW1', 'GigabitEthernet0/2')?.cdpEnabled === false,
          },
        ],
        links,
      );
    },
  },

  // ---------------- 2.4 EtherChannel ----------------
  {
    id: 'etherchannel',
    exam: true,
    topic: '2.4',
    title: 'EtherChannel (LACP)',
    generate(seed) {
      const r = makeRng(seed);
      const gid = r.int(1, 8);
      const sw1 = makeDevice('SW1', 'switch', SW_IFS);
      const sw2 = makeDevice('SW2', 'switch', SW_IFS);
      // peer side is prewired: LACP passive — it will only bundle if SW1 actively negotiates
      for (const n of ['FastEthernet0/1', 'FastEthernet0/2']) {
        sw2.interfaces[n].channelGroup = { id: gid, cgMode: 'passive' };
      }
      const links = [
        wire('SW1', 'FastEthernet0/1', 'SW2', 'FastEthernet0/1'),
        wire('SW1', 'FastEthernet0/2', 'SW2', 'FastEthernet0/2'),
      ];
      return inst(
        'etherchannel',
        '2.4',
        'EtherChannel (LACP)',
        seed,
        [
          `Two cables run to SW2, whose ports are already in channel-group ${gid} LACP *passive* mode.`,
          `Bundle F0/1 and F0/2 into channel-group ${gid} with LACP actively negotiating — passive+passive never forms.`,
          'Then make the logical port-channel an 802.1Q trunk.',
          'Verify with "show etherchannel summary" — Po flags should read (SU), members (P).',
        ],
        [sw1, sw2],
        [
          {
            text: `Add F0/1 and F0/2 to channel-group ${gid} in LACP active mode — the bundle must actually form against SW2`,
            hint: ['configure terminal', 'interface range f0/1 - 2', `channel-group ${gid} mode active`, 'do show etherchannel summary'],
            check: (d, sim) => {
              const a = iface(d, 'SW1', 'FastEthernet0/1')?.channelGroup;
              const b = iface(d, 'SW1', 'FastEthernet0/2')?.channelGroup;
              return a?.id === gid && b?.id === gid && channelBundled(world(d, sim), 'SW1', gid);
            },
          },
          {
            text: `Make Port-channel ${gid} an 802.1Q trunk`,
            hint: [`interface port-channel ${gid}`, 'switchport trunk encapsulation dot1q', 'switchport mode trunk'],
            check: (d) => iface(d, 'SW1', `Port-channel${gid}`)?.swMode === 'trunk',
          },
        ],
        links,
      );
    },
  },

  // ---------------- 2.5 STP toolkit ----------------
  {
    id: 'stp-toolkit',
    exam: true,
    topic: '2.5',
    title: 'STP root, PortFast & guards',
    generate(seed) {
      const r = makeRng(seed);
      const v = r.pick([10, 20, 30]);
      const sw1 = makeDevice('SW1', 'switch', SW_IFS);
      const sw2 = makeDevice('SW2', 'switch', SW_IFS);
      for (const sw of [sw1, sw2]) sw.vlans[v] = { id: v, name: `VLAN${String(v).padStart(4, '0')}` };
      sw2.stpRoot[v] = 'secondary'; // SW2 currently wins the election (28672 < 32768)
      const links = [wire('SW1', 'GigabitEthernet0/2', 'SW2', 'GigabitEthernet0/2')];
      return inst(
        'stp-toolkit',
        '2.5',
        'STP root, PortFast & guards',
        seed,
        [
          `SW2 currently holds the root role for VLAN ${v} (priority 28672) — check "show spanning-tree".`,
          `SW1 must WIN the election and become root for VLAN ${v}.`,
          'F0/3 connects a single PC: it should skip listening/learning and err-disable if a switch is ever plugged in.',
          'G0/1 is a downlink to an access switch that must never become root.',
        ],
        [sw1, sw2],
        [
          {
            text: `Make SW1 the elected root bridge for VLAN ${v}`,
            hint: ['configure terminal', `spanning-tree vlan ${v} root primary`, 'do show spanning-tree'],
            check: (d, sim) => stpRootFor(world(d, sim), v)?.id === 'SW1',
          },
          {
            text: 'Enable PortFast on F0/3',
            hint: ['interface f0/3', 'spanning-tree portfast'],
            check: (d) => !!iface(d, 'SW1', 'FastEthernet0/3')?.portfast,
          },
          {
            text: 'Enable BPDU Guard on F0/3',
            hint: ['spanning-tree bpduguard enable'],
            check: (d) => !!iface(d, 'SW1', 'FastEthernet0/3')?.bpduguard,
          },
          {
            text: 'Enable Root Guard on G0/1',
            hint: ['interface g0/1', 'spanning-tree guard root'],
            check: (d) => !!iface(d, 'SW1', 'GigabitEthernet0/1')?.rootguard,
          },
        ],
        links,
      );
    },
  },

  // ---------------- 3.3 Static routing ----------------
  {
    id: 'static-routes',
    exam: true,
    topic: '3.3',
    title: 'IPv4 & IPv6 static routes',
    generate(seed) {
      const r = makeRng(seed);
      const ispIp = `203.0.113.${r.int(1, 100)}`;
      const remoteNet = `172.16.${r.int(1, 100)}.0`;
      const nh1 = `10.0.0.${r.int(2, 100)}`;
      const nh2 = `10.0.1.${r.int(2, 100)}`;
      const ad = r.pick([90, 100, 150]);
      const v6nh = `2001:db8:ffff::${r.int(1, 9)}`;
      const dev = makeDevice('R1', 'router', R_IFS);
      preIp(dev, 'GigabitEthernet0/0', '10.0.0.1', '255.255.255.0');
      preIp(dev, 'GigabitEthernet0/1', '10.0.1.1', '255.255.255.0');
      return inst(
        'static-routes',
        '3.3',
        'IPv4 & IPv6 static routes',
        seed,
        [
          `Default route: all unknown traffic goes to the ISP at ${ispIp}.`,
          `Network route: reach ${remoteNet}/24 via ${nh1}.`,
          `Floating static: back up that same network via ${nh2} with AD ${ad} (used only if the primary dies).`,
          `IPv6: default route via ${v6nh}.`,
        ],
        [dev],
        [
          {
            text: `Configure a default route via ${ispIp}`,
            hint: ['configure terminal', `ip route 0.0.0.0 0.0.0.0 ${ispIp}`],
            check: (d) =>
              d.R1.staticRoutes.some(
                (x) => x.net === '0.0.0.0' && x.mask === '0.0.0.0' && x.via === ispIp && !x.ad,
              ),
          },
          {
            text: `Route ${remoteNet}/24 via ${nh1}`,
            hint: [`ip route ${remoteNet} 255.255.255.0 ${nh1}`],
            check: (d) =>
              d.R1.staticRoutes.some(
                (x) => x.net === remoteNet && x.mask === '255.255.255.0' && x.via === nh1 && !x.ad,
              ),
          },
          {
            text: `Add a floating static for ${remoteNet}/24 via ${nh2} with AD ${ad}`,
            hint: [`ip route ${remoteNet} 255.255.255.0 ${nh2} ${ad}`],
            check: (d) =>
              d.R1.staticRoutes.some(
                (x) => x.net === remoteNet && x.mask === '255.255.255.0' && x.via === nh2 && x.ad === ad,
              ),
          },
          {
            text: `Configure an IPv6 default route via ${v6nh}`,
            hint: [`ipv6 route ::/0 ${v6nh}`],
            check: (d) =>
              d.R1.ipv6Routes.some(
                (x) => x.prefix === '::/0' && x.via.toLowerCase() === v6nh.toLowerCase(),
              ),
          },
        ],
      );
    },
  },

  // ---------------- 3.4 OSPF ----------------
  {
    id: 'ospf-single-area',
    exam: true,
    topic: '3.4',
    title: 'Single-area OSPFv2',
    generate(seed) {
      const r = makeRng(seed);
      const pid = r.int(1, 100);
      const rid = `${r.int(1, 9)}.${r.int(1, 9)}.${r.int(1, 9)}.${r.int(1, 9)}`;
      const o = r.int(1, 100);
      const wanNet = `10.${o}.0.0`;
      const lanNet = `192.168.${o}.0`;
      const remoteLanIp = `172.16.${o}.1`;
      const dev = makeDevice('R1', 'router', R_IFS);
      preIp(dev, 'GigabitEthernet0/0', `10.${o}.0.1`, '255.255.255.0');
      preIp(dev, 'GigabitEthernet0/1', `192.168.${o}.1`, '255.255.255.0');
      const pid2 = r.int(1, 100);
      const r2 = makeDevice('R2', 'router', R_IFS);
      preIp(r2, 'GigabitEthernet0/0', `10.${o}.0.2`, '255.255.255.0');
      preIp(r2, 'GigabitEthernet0/1', remoteLanIp, '255.255.255.0');
      const links = [wire('R1', 'GigabitEthernet0/0', 'R2', 'GigabitEthernet0/0')];
      return inst(
        'ospf-single-area',
        '3.4',
        'Single-area OSPFv2',
        seed,
        [
          `R2 is across the WAN link on G0/0; its LAN is 172.16.${o}.0/24. Neither router runs OSPF yet — configure BOTH sides.`,
          `R2: OSPF process ${pid2}, router-id 2.2.2.2, activate ${wanNet}/24 and 172.16.${o}.0/24 in area 0. Its LAN port G0/1 has no OSPF neighbors.`,
          `R1: OSPF process ${pid}, router-id ${rid}, activate ${wanNet}/24 and ${lanNet}/24 in area 0. Same deal for its G0/1.`,
          `Note the process IDs differ (${pid2} vs ${pid}) — they are locally significant and do NOT need to match for the adjacency to form.`,
          'Wildcard masks! 0.0.0.255 for a /24. Verify with "show ip ospf neighbor" and "show ip route".',
        ],
        [dev, r2],
        [
          {
            text: `R2: start OSPF process ${pid2} and set router-id 2.2.2.2`,
            hint: ['configure terminal', `router ospf ${pid2}`, 'router-id 2.2.2.2'],
            check: (d) => d.R2.ospf?.pid === pid2 && d.R2.ospf.routerId === '2.2.2.2',
          },
          {
            text: `R2: activate ${wanNet}/24 and 172.16.${o}.0/24 in area 0`,
            hint: [`network ${wanNet} 0.0.0.255 area 0`, `network 172.16.${o}.0 0.0.0.255 area 0`],
            check: (d) =>
              !!d.R2.ospf?.networks.some((n) => n.ip === wanNet && n.wc === '0.0.0.255' && n.area === '0') &&
              !!d.R2.ospf?.networks.some((n) => n.ip === `172.16.${o}.0` && n.wc === '0.0.0.255' && n.area === '0'),
          },
          {
            text: 'R2: make G0/1 a passive interface (no OSPF speakers on its LAN)',
            hint: ['passive-interface g0/1'],
            check: (d) => !!d.R2.ospf?.passive.includes('GigabitEthernet0/1'),
          },
          {
            text: `R1: start OSPF process ${pid} and set router-id ${rid}`,
            hint: ['configure terminal', `router ospf ${pid}`, `router-id ${rid}`],
            check: (d) => d.R1.ospf?.pid === pid && d.R1.ospf.routerId === rid,
          },
          {
            text: `R1: activate ${wanNet}/24 in area 0 — the adjacency with R2 must reach FULL`,
            hint: [`network ${wanNet} 0.0.0.255 area 0`, 'do show ip ospf neighbor'],
            check: (d, sim) =>
              !!d.R1.ospf?.networks.some((n) => n.ip === wanNet && n.wc === '0.0.0.255' && n.area === '0') &&
              ospfNeighbors(world(d, sim), 'R1').some((n) => n.peer.id === 'R2'),
          },
          {
            text: `R1: activate ${lanNet}/24 in area 0`,
            hint: [`network ${lanNet} 0.0.0.255 area 0`],
            check: (d) =>
              !!d.R1.ospf?.networks.some((n) => n.ip === lanNet && n.wc === '0.0.0.255' && n.area === '0'),
          },
          {
            text: 'R1: make G0/1 a passive interface',
            hint: ['passive-interface g0/1'],
            check: (d) => !!d.R1.ospf?.passive.includes('GigabitEthernet0/1'),
          },
          {
            text: `R1: prove the route was learned — ping R2's LAN address ${remoteLanIp}`,
            hint: ['end', `ping ${remoteLanIp}`],
            check: (_d, sim) => pinged(sim, 'R1', remoteLanIp, true),
          },
        ],
        links,
      );
    },
  },

  // ---------------- 4.1 NAT ----------------
  {
    id: 'nat',
    exam: true,
    topic: '4.1',
    title: 'Inside source NAT (static + PAT pool)',
    generate(seed) {
      const r = makeRng(seed);
      const L = r.int(1, 200);
      const lanNet = `192.168.${L}.0`;
      const pcIp = `192.168.${L}.10`;
      const pubBase = `203.0.113`;
      const pcPub = `${pubBase}.5`;
      const poolStart = `${pubBase}.10`;
      const poolEnd = `${pubBase}.14`;
      const poolName = r.pick(['WAN-POOL', 'NAT-POOL', 'PUBLIC']);
      const aclNum = String(r.int(1, 99));
      const srvIp = '198.51.100.10';
      const dev = makeDevice('R1', 'router', R_IFS);
      preIp(dev, 'GigabitEthernet0/0', `192.168.${L}.1`, '255.255.255.0');
      preIp(dev, 'GigabitEthernet0/1', `${pubBase}.2`, '255.255.255.0');
      dev.staticRoutes.push({ net: '0.0.0.0', mask: '0.0.0.0', via: `${pubBase}.1` });
      const isp = makeDevice('ISP', 'router', R_IFS);
      preIp(isp, 'GigabitEthernet0/0', `${pubBase}.1`, '255.255.255.0');
      preIp(isp, 'GigabitEthernet0/1', '198.51.100.1', '255.255.255.0');
      // deliberately NO route on ISP back to RFC1918 space — that's the lesson
      const pc = makePc('PC1', pcIp, '255.255.255.0', `192.168.${L}.1`);
      const srv = makePc('SERVER', srvIp, '255.255.255.0', '198.51.100.1');
      const links = [
        wire('PC1', 'GigabitEthernet0/0', 'R1', 'GigabitEthernet0/0'),
        wire('R1', 'GigabitEthernet0/1', 'ISP', 'GigabitEthernet0/0'),
        wire('ISP', 'GigabitEthernet0/1', 'SERVER', 'GigabitEthernet0/0'),
      ];
      return inst(
        'nat',
        '4.1',
        'Inside source NAT (static + PAT pool)',
        seed,
        [
          `Topology: PC1 (${pcIp}) — R1 — ISP — SERVER (${srvIp}). R1 already has a default route; the ISP has NO route back to private space.`,
          `STEP 1: from the PC1 tab, ping the server and watch it fail — the reply dies at the ISP. Do this BEFORE configuring NAT.`,
          `Then fix it on R1: mark inside/outside, statically map PC1 to ${pcPub}, and set up PAT pool ${poolName} (${poolStart}–${poolEnd}, /24) for everyone else via ACL ${aclNum}.`,
          'Finish by proving the ping now works.',
        ],
        [dev, pc, isp, srv],
        [
          {
            text: `PC1: verify the problem first — ping ${srvIp} and observe it FAIL (no NAT yet)`,
            hint: [`ping ${srvIp}`],
            check: (_d, sim) => pinged(sim, 'PC1', srvIp, false),
          },
          {
            text: 'Mark G0/0 as the NAT inside interface',
            hint: ['configure terminal', 'interface g0/0', 'ip nat inside'],
            check: (d) => !!iface(d, 'R1', 'GigabitEthernet0/0')?.natInside,
          },
          {
            text: 'Mark G0/1 as the NAT outside interface',
            hint: ['interface g0/1', 'ip nat outside'],
            check: (d) => !!iface(d, 'R1', 'GigabitEthernet0/1')?.natOutside,
          },
          {
            text: `Statically map ${pcIp} to ${pcPub}`,
            hint: ['exit', `ip nat inside source static ${pcIp} ${pcPub}`],
            check: (d) => d.R1.nat.statics.some((s) => s.local === pcIp && s.global === pcPub),
          },
          {
            text: `Create ACL ${aclNum} permitting ${lanNet}/24`,
            hint: [`access-list ${aclNum} permit ${lanNet} 0.0.0.255`],
            check: (d) =>
              !!d.R1.acls[aclNum]?.entries.some((e) => e.raw === `permit ${lanNet} 0.0.0.255`),
          },
          {
            text: `Create pool ${poolName}: ${poolStart} – ${poolEnd}, netmask 255.255.255.0`,
            hint: [`ip nat pool ${poolName} ${poolStart} ${poolEnd} netmask 255.255.255.0`],
            check: (d) => {
              const p = d.R1.nat.pools[poolName];
              return p?.start === poolStart && p.end === poolEnd && p.mask === '255.255.255.0';
            },
          },
          {
            text: `Enable dynamic PAT: list ${aclNum} → pool ${poolName} with overload`,
            hint: [`ip nat inside source list ${aclNum} pool ${poolName} overload`],
            check: (d) =>
              d.R1.nat.dynamic.some((x) => x.acl === aclNum && x.pool === poolName && x.overload),
          },
          {
            text: `PC1: prove the fix — ping ${srvIp} again and watch it SUCCEED`,
            hint: [`ping ${srvIp}`],
            check: (_d, sim) => pinged(sim, 'PC1', srvIp, true),
          },
        ],
        links,
      );
    },
  },

  // ---------------- 4.2 NTP ----------------
  {
    id: 'ntp',
    exam: true,
    topic: '4.2',
    title: 'NTP client & server',
    generate(seed) {
      const r = makeRng(seed);
      const s1 = `10.10.10.${r.int(1, 50)}`;
      const s2 = `10.20.20.${r.int(1, 50)}`;
      const stratum = r.pick([3, 4, 5]);
      const dev = makeDevice('R1', 'router', R_IFS);
      return inst(
        'ntp',
        '4.2',
        'NTP client & server',
        seed,
        [
          `Sync R1's clock to two NTP servers: ${s1} (preferred) and ${s2}.`,
          `R1 also serves time to the LAN: if upstream dies, it should stay authoritative at stratum ${stratum}.`,
        ],
        [dev],
        [
          {
            text: `Configure NTP server ${s1} as the preferred source`,
            hint: ['configure terminal', `ntp server ${s1} prefer`],
            check: (d) => d.R1.ntp.servers.some((x) => x.ip === s1 && x.prefer),
          },
          {
            text: `Configure NTP server ${s2}`,
            hint: [`ntp server ${s2}`],
            check: (d) => d.R1.ntp.servers.some((x) => x.ip === s2 && !x.prefer),
          },
          {
            text: `Make R1 an authoritative NTP server at stratum ${stratum}`,
            hint: [`ntp master ${stratum}`],
            check: (d) => d.R1.ntp.master === stratum,
          },
          {
            text: 'Set the timezone to EST -5 and keep the hardware calendar synced from NTP',
            hint: ['clock timezone EST -5', 'ntp update-calendar'],
            check: (d) => d.R1.clockTimezone === 'EST -5' && d.R1.ntpUpdateCalendar === true,
          },
        ],
      );
    },
  },

  // ---------------- 4.6 DHCP client & relay ----------------
  {
    id: 'dhcp',
    exam: true,
    topic: '4.6',
    title: 'DHCP client & relay',
    generate(seed) {
      const r = makeRng(seed);
      const dhcpSrv = `10.99.99.${r.int(2, 100)}`;
      const client = makeDevice('R1', 'router', R_IFS);
      const relay = makeDevice('R2', 'router', R_IFS);
      preIp(relay, 'GigabitEthernet0/0', `192.168.50.1`, '255.255.255.0');
      return inst(
        'dhcp',
        '4.6',
        'DHCP client & relay',
        seed,
        [
          'Two separate jobs (use the device tabs):',
          'R1: its G0/0 uplink gets its address from the ISP via DHCP — and bring the port up.',
          `R2: clients on G0/0 broadcast DHCP discovers, but the DHCP server is remote at ${dhcpSrv}. Relay them.`,
        ],
        [client, relay],
        [
          {
            text: 'R1: make G0/0 a DHCP client and enable it',
            hint: ['configure terminal', 'interface g0/0', 'ip address dhcp', 'no shutdown'],
            check: (d) => {
              const i = iface(d, 'R1', 'GigabitEthernet0/0');
              return !!i?.dhcp && !i.shutdown;
            },
          },
          {
            text: `R2: relay DHCP broadcasts on G0/0 to ${dhcpSrv}`,
            hint: ['configure terminal', 'interface g0/0', `ip helper-address ${dhcpSrv}`],
            check: (d) => !!iface(d, 'R2', 'GigabitEthernet0/0')?.helpers.includes(dhcpSrv),
          },
        ],
      );
    },
  },

  // ---------------- 4.8 SSH ----------------
  {
    id: 'ssh',
    exam: true,
    topic: '4.8',
    title: 'Remote access with SSH',
    generate(seed) {
      const r = makeRng(seed);
      const host = r.pick(['SW-CORE', 'SW-ACCESS1', 'SW-MGMT']);
      const domain = r.pick(['lab.local', 'corp.example.com', 'branch.net']);
      const user = r.pick(['admin', 'netops', 'noc']);
      const pass = r.pick(['Cisco123', 'S3cur3!', 'Dr1ll-PW']);
      const dev = makeDevice('SW1', 'switch', SW_IFS);
      return inst(
        'ssh',
        '4.8',
        'Remote access with SSH',
        seed,
        [
          `Prepare ${host} for SSH-only management:`,
          `hostname ${host}, domain ${domain} (both are inputs to the RSA key name),`,
          `local user ${user} (secret ${pass}), 1024-bit RSA keys, SSH version 2,`,
          'and lock all 16 VTY lines to SSH with local login.',
        ],
        [dev],
        [
          {
            text: `Set the hostname to ${host}`,
            hint: ['configure terminal', `hostname ${host}`],
            check: (d) => d.SW1.name === host,
          },
          {
            text: `Set the domain name to ${domain}`,
            hint: [`ip domain-name ${domain}`],
            check: (d) => d.SW1.domainName === domain,
          },
          {
            text: `Create local user ${user} with secret ${pass}`,
            hint: [`username ${user} secret ${pass}`],
            check: (d) => d.SW1.users[user]?.secret === pass,
          },
          {
            text: 'Generate 1024-bit RSA keys (domain name must exist first)',
            hint: ['crypto key generate rsa modulus 1024'],
            check: (d) => (d.SW1.rsaKeyBits ?? 0) >= 1024,
          },
          {
            text: 'Force SSH version 2',
            hint: ['ip ssh version 2'],
            check: (d) => d.SW1.sshVersion === 2,
          },
          {
            text: 'On vty 0–15: require local login and allow only SSH',
            hint: ['line vty 0 15', 'login local', 'transport input ssh'],
            check: (d) => d.SW1.lines.vty.loginLocal === true && d.SW1.lines.vty.transport === 'ssh',
          },
        ],
      );
    },
  },

  // ---------------- 5.3 Local passwords ----------------
  {
    id: 'passwords',
    exam: true,
    topic: '5.3',
    title: 'Device access control (local passwords)',
    generate(seed) {
      const r = makeRng(seed);
      const enPw = r.pick(['En4ble!', 'Priv123', 'S3cret']);
      const conPw = r.pick(['ConsolePW', 'C0ns0le', 'LocalOnly1']);
      const vtyPw = r.pick(['RemotePW', 'T3lnet!', 'Vty-Pass']);
      const dev = makeDevice('R1', 'router', R_IFS);
      return inst(
        'passwords',
        '5.3',
        'Device access control (local passwords)',
        seed,
        [
          'Lock down R1 with local passwords:',
          `privileged EXEC secret ${enPw}, console password ${conPw}, vty password ${vtyPw},`,
          'and make sure no password sits in the config as plaintext.',
        ],
        [dev],
        [
          {
            text: `Set the enable secret to ${enPw}`,
            hint: ['configure terminal', `enable secret ${enPw}`],
            check: (d) => d.R1.enableSecret === enPw,
          },
          {
            text: `Require password ${conPw} on the console line`,
            hint: ['line console 0', `password ${conPw}`, 'login'],
            check: (d) => d.R1.lines.console.password === conPw && d.R1.lines.console.login === true,
          },
          {
            text: `Require password ${vtyPw} on all vty lines`,
            hint: ['line vty 0 15', `password ${vtyPw}`, 'login'],
            check: (d) => d.R1.lines.vty.password === vtyPw && d.R1.lines.vty.login === true,
          },
          {
            text: 'Encrypt all plaintext passwords in the config',
            hint: ['exit', 'service password-encryption'],
            check: (d) => d.R1.svcPwdEnc,
          },
        ],
      );
    },
  },

  // ---------------- 5.6 ACLs ----------------
  {
    id: 'acls',
    exam: true,
    topic: '5.6',
    title: 'Standard & extended ACLs',
    generate(seed) {
      const r = makeRng(seed);
      const badIp = `192.168.10.${r.int(2, 50)}`;
      const goodIp = `192.168.10.${r.int(51, 100)}`;
      const lan = '192.168.10.0';
      const srv = `10.50.50.${r.int(2, 100)}`;
      const stdNum = String(r.int(1, 99));
      const extName = r.pick(['WEB-ONLY', 'SRV-FILTER', 'DMZ-IN']);
      const dev = makeDevice('R1', 'router', R_IFS);
      preIp(dev, 'GigabitEthernet0/0', '192.168.10.1', '255.255.255.0');
      preIp(dev, 'GigabitEthernet0/1', '10.50.50.1', '255.255.255.0');
      const swx = makeDevice('SWX', 'switch', SW_IFS); // dumb preconfigured access switch
      const pcBad = makePc('PC1', badIp, '255.255.255.0', '192.168.10.1');
      const pcGood = makePc('PC2', goodIp, '255.255.255.0', '192.168.10.1');
      const server = makePc('SRV', srv, '255.255.255.0', '10.50.50.1');
      const links = [
        wire('PC1', 'GigabitEthernet0/0', 'SWX', 'FastEthernet0/1'),
        wire('PC2', 'GigabitEthernet0/0', 'SWX', 'FastEthernet0/2'),
        wire('SWX', 'GigabitEthernet0/1', 'R1', 'GigabitEthernet0/0'),
        wire('R1', 'GigabitEthernet0/1', 'SRV', 'GigabitEthernet0/0'),
      ];
      return inst(
        'acls',
        '5.6',
        'Standard & extended ACLs',
        seed,
        [
          `PC1 (${badIp}, compromised) and PC2 (${goodIp}) sit behind SWX on ${lan}/24. The server is ${srv} behind G0/1.`,
          `Standard ACL ${stdNum}: block PC1, allow the rest of ${lan}/24. Apply it OUTBOUND on G0/1 (standard ACLs go close to the destination).`,
          `Named extended ACL ${extName} INBOUND on G0/0: allow TCP to ${srv} on 80/443, allow ICMP to it, deny all other IP to it, then permit everything else. Order matters — first match wins.`,
          'Prove it with pings from both PC tabs: PC1 must be blocked (U = admin denied), PC2 must get through.',
        ],
        [dev, pcBad, pcGood, swx, server],
        [
          {
            text: `ACL ${stdNum} line 1: deny host ${badIp}`,
            hint: ['configure terminal', `access-list ${stdNum} deny host ${badIp}`],
            check: (d) => d.R1.acls[stdNum]?.entries[0]?.raw === `deny host ${badIp}`,
          },
          {
            text: `ACL ${stdNum} line 2: permit ${lan}/24`,
            hint: [`access-list ${stdNum} permit ${lan} 0.0.0.255`],
            check: (d) => d.R1.acls[stdNum]?.entries[1]?.raw === `permit ${lan} 0.0.0.255`,
          },
          {
            text: `Apply ACL ${stdNum} outbound on G0/1`,
            hint: ['interface g0/1', `ip access-group ${stdNum} out`],
            check: (d) => iface(d, 'R1', 'GigabitEthernet0/1')?.aclOut === stdNum,
          },
          {
            text: `Create named extended ACL ${extName}: permit tcp → 80, tcp → 443, icmp → ${srv}; deny other ip → ${srv}; permit ip any any`,
            hint: [
              'exit',
              `ip access-list extended ${extName}`,
              `permit tcp any host ${srv} eq 80`,
              `permit tcp any host ${srv} eq 443`,
              `permit icmp any host ${srv}`,
              `deny ip any host ${srv}`,
              'permit ip any any',
            ],
            check: (d) => {
              const e = d.R1.acls[extName]?.entries;
              return (
                !!e &&
                e.length === 5 &&
                e[0].raw === `permit tcp any host ${srv} eq 80` &&
                e[1].raw === `permit tcp any host ${srv} eq 443` &&
                e[2].raw === `permit icmp any host ${srv}` &&
                e[3].raw === `deny ip any host ${srv}` &&
                e[4].raw === 'permit ip any any'
              );
            },
          },
          {
            text: `Apply ${extName} inbound on G0/0`,
            hint: ['exit', 'interface g0/0', `ip access-group ${extName} in`],
            check: (d) => iface(d, 'R1', 'GigabitEthernet0/0')?.aclIn === extName,
          },
          {
            text: `PC1: ping ${srv} — it must be BLOCKED by ACL ${stdNum}`,
            hint: [`ping ${srv}`],
            check: (_d, sim) => pinged(sim, 'PC1', srv, false),
          },
          {
            text: `PC2: ping ${srv} — it must SUCCEED`,
            hint: [`ping ${srv}`],
            check: (_d, sim) => pinged(sim, 'PC2', srv, true),
          },
        ],
        links,
      );
    },
  },

  // ---------------- 5.7 Layer 2 security ----------------
  {
    id: 'l2-security',
    exam: true,
    topic: '5.7',
    title: 'Port security, DHCP snooping & DAI',
    generate(seed) {
      const r = makeRng(seed);
      const v = r.pick([10, 20, 30]);
      const max = r.pick([2, 3]);
      const dev = makeDevice('SW1', 'switch', SW_IFS);
      dev.vlans[v] = { id: v, name: `VLAN${String(v).padStart(4, '0')}` };
      return inst(
        'l2-security',
        '5.7',
        'Port security, DHCP snooping & DAI',
        seed,
        [
          `F0/1 is a user port in VLAN ${v}: allow at most ${max} MAC addresses, restrict (drop + log) on violation, and remember learned MACs in the config.`,
          `Protect VLAN ${v} against rogue DHCP servers and ARP poisoning.`,
          'G0/1 is the uplink toward the real DHCP server — it must be trusted.',
          'Note: port security requires the port to be a static access port first.',
        ],
        [dev],
        [
          {
            text: `Make F0/1 a static access port in VLAN ${v}`,
            hint: ['configure terminal', 'interface f0/1', 'switchport mode access', `switchport access vlan ${v}`],
            check: (d) => {
              const i = iface(d, 'SW1', 'FastEthernet0/1');
              return i?.swMode === 'access' && i.accessVlan === v;
            },
          },
          {
            text: `Enable port security on F0/1: max ${max} MACs, violation restrict, sticky learning`,
            hint: [
              'switchport port-security',
              `switchport port-security maximum ${max}`,
              'switchport port-security violation restrict',
              'switchport port-security mac-address sticky',
            ],
            check: (d) => {
              const p = iface(d, 'SW1', 'FastEthernet0/1')?.portSec;
              return !!p?.enabled && p.maximum === max && p.violation === 'restrict' && !!p.sticky;
            },
          },
          {
            text: `Enable DHCP snooping globally and on VLAN ${v}`,
            hint: ['exit', 'ip dhcp snooping', `ip dhcp snooping vlan ${v}`],
            check: (d) => d.SW1.snooping.enabled && d.SW1.snooping.vlans.includes(v),
          },
          {
            text: 'Trust the uplink G0/1 for DHCP snooping',
            hint: ['interface g0/1', 'ip dhcp snooping trust'],
            check: (d) => !!iface(d, 'SW1', 'GigabitEthernet0/1')?.snoopTrust,
          },
          {
            text: `Enable Dynamic ARP Inspection on VLAN ${v}`,
            hint: ['exit', `ip arp inspection vlan ${v}`],
            check: (d) => d.SW1.dai.vlans.includes(v),
          },
        ],
      );
    },
  },
];

// ================= Vault-expansion labs =================

SCENARIO_DEFS.push(
  // ---------------- 3.5 HSRP ----------------
  {
    id: 'hsrp',
    topic: '3.5',
    title: 'First-hop redundancy (HSRP)',
    generate(seed) {
      const r = makeRng(seed);
      const h = r.int(1, 200);
      const g = r.pick([1, 5, 10]);
      const vip = `10.${h}.0.1`;
      const dev = makeDevice('R1', 'router', R_IFS);
      preIp(dev, 'GigabitEthernet0/0', `10.${h}.0.2`, '255.255.255.0');
      const r2 = makeDevice('R2', 'router', R_IFS);
      preIp(r2, 'GigabitEthernet0/0', `10.${h}.0.3`, '255.255.255.0');
      r2.interfaces['GigabitEthernet0/0'].standby = { version: 2, groups: { [g]: { ip: vip, priority: 90 } } };
      const links = [wire('R1', 'GigabitEthernet0/0', 'R2', 'GigabitEthernet0/0')];
      return inst(
        'hsrp',
        '3.5',
        'First-hop redundancy (HSRP)',
        seed,
        [
          `R1 and R2 share the LAN 10.${h}.0.0/24; hosts use virtual gateway ${vip}.`,
          `R2 is already in HSRPv2 group ${g} with priority 90. R1 must become the ACTIVE router:`,
          `version 2, group ${g}, virtual IP ${vip}, priority 110, and it must preempt (reclaim the role after a reboot).`,
          'Verify with "show standby brief".',
        ],
        [dev, r2],
        [
          {
            text: 'On G0/0: enable HSRP version 2',
            hint: ['configure terminal', 'interface g0/0', 'standby version 2'],
            check: (d) => iface(d, 'R1', 'GigabitEthernet0/0')?.standby?.version === 2,
          },
          {
            text: `Configure virtual IP ${vip} for group ${g}`,
            hint: [`standby ${g} ip ${vip}`],
            check: (d) => iface(d, 'R1', 'GigabitEthernet0/0')?.standby?.groups[g]?.ip === vip,
          },
          {
            text: 'Set priority 110 (higher than R2\'s 90)',
            hint: [`standby ${g} priority 110`],
            check: (d) => iface(d, 'R1', 'GigabitEthernet0/0')?.standby?.groups[g]?.priority === 110,
          },
          {
            text: 'Enable preemption',
            hint: [`standby ${g} preempt`],
            check: (d) => iface(d, 'R1', 'GigabitEthernet0/0')?.standby?.groups[g]?.preempt === true,
          },
        ],
        links,
      );
    },
  },

  // ---------------- 4.6b DHCP server ----------------
  {
    id: 'dhcp-server',
    topic: '4.6',
    title: 'IOS DHCP server',
    generate(seed) {
      const r = makeRng(seed);
      const D = r.int(1, 200);
      const net = `192.168.${D}.0`;
      const gw = `192.168.${D}.1`;
      const dns = `8.8.8.8`;
      const pool = r.pick(['LAN-POOL', 'OFFICE', 'FLOOR1']);
      const domain = r.pick(['lab.local', 'corp.example.com']);
      const dev = makeDevice('R1', 'router', R_IFS);
      preIp(dev, 'GigabitEthernet0/0', gw, '255.255.255.0');
      return inst(
        'dhcp-server',
        '4.6',
        'IOS DHCP server',
        seed,
        [
          `R1 will serve DHCP for ${net}/24 (its G0/0 is ${gw}).`,
          `Reserve ${net.replace(/0$/, '1')}–${net.replace(/0$/, '10')} for infrastructure, then build pool ${pool}:`,
          `network ${net}/24, gateway ${gw}, DNS ${dns}, domain ${domain}, 7-day lease.`,
          'Verify with "show ip dhcp binding" and "show run".',
        ],
        [dev],
        [
          {
            text: `Exclude ${net.replace(/0$/, '1')} – ${net.replace(/0$/, '10')} from assignment`,
            hint: ['configure terminal', `ip dhcp excluded-address 192.168.${D}.1 192.168.${D}.10`],
            check: (d) =>
              d.R1.dhcpServer.excluded.some((e) => e.low === `192.168.${D}.1` && e.high === `192.168.${D}.10`),
          },
          {
            text: `Create pool ${pool} for ${net}/24`,
            hint: [`ip dhcp pool ${pool}`, `network ${net} 255.255.255.0`],
            check: (d) =>
              d.R1.dhcpServer.pools[pool]?.network?.net === net &&
              d.R1.dhcpServer.pools[pool]?.network?.mask === '255.255.255.0',
          },
          {
            text: `Advertise default gateway ${gw}`,
            hint: [`default-router ${gw}`],
            check: (d) => d.R1.dhcpServer.pools[pool]?.defaultRouter === gw,
          },
          {
            text: `Advertise DNS server ${dns} and domain ${domain}`,
            hint: [`dns-server ${dns}`, `domain-name ${domain}`],
            check: (d) =>
              d.R1.dhcpServer.pools[pool]?.dnsServer === dns && d.R1.dhcpServer.pools[pool]?.domainName === domain,
          },
          {
            text: 'Set a 7-day lease',
            hint: ['lease 7'],
            check: (d) => d.R1.dhcpServer.pools[pool]?.lease === '7',
          },
        ],
      );
    },
  },

  // ---------------- RIP ----------------
  {
    id: 'rip',
    topic: '3.x',
    title: 'RIPv2',
    generate(seed) {
      const r = makeRng(seed);
      const o = r.int(1, 100);
      const dev = makeDevice('R1', 'router', R_IFS);
      preIp(dev, 'GigabitEthernet0/0', `10.${o}.0.1`, '255.255.255.0');
      preIp(dev, 'GigabitEthernet0/1', `172.16.${o}.1`, '255.255.255.0');
      return inst(
        'rip',
        '3.x',
        'RIPv2',
        seed,
        [
          'Enable RIP the right way: version 2, no classful auto-summarization.',
          `Advertise both connected networks (RIP network statements are CLASSFUL: 10.0.0.0 and 172.16.0.0).`,
          'G0/1 has only end hosts — no RIP updates out of it, and advertise your default route to RIP neighbors.',
        ],
        [dev],
        [
          {
            text: 'Enable RIP version 2 and disable auto-summary',
            hint: ['configure terminal', 'router rip', 'version 2', 'no auto-summary'],
            check: (d) => d.R1.rip?.version === 2 && d.R1.rip.autoSummary === false,
          },
          {
            text: 'Advertise 10.0.0.0 and 172.16.0.0 (classful!)',
            hint: ['network 10.0.0.0', 'network 172.16.0.0'],
            check: (d) => !!d.R1.rip && d.R1.rip.networks.includes('10.0.0.0') && d.R1.rip.networks.includes('172.16.0.0'),
          },
          {
            text: 'Make G0/1 passive',
            hint: ['passive-interface g0/1'],
            check: (d) => !!d.R1.rip?.passive.includes('GigabitEthernet0/1'),
          },
          {
            text: 'Advertise the default route into RIP',
            hint: ['default-information originate'],
            check: (d) => d.R1.rip?.defaultInfo === true,
          },
        ],
      );
    },
  },

  // ---------------- EIGRP ----------------
  {
    id: 'eigrp',
    topic: '3.x',
    title: 'EIGRP basics',
    generate(seed) {
      const r = makeRng(seed);
      const asn = r.pick([1, 10, 100]);
      const o = r.int(1, 100);
      const rid = `${r.int(1, 9)}.${r.int(1, 9)}.${r.int(1, 9)}.${r.int(1, 9)}`;
      const dev = makeDevice('R1', 'router', R_IFS);
      preIp(dev, 'GigabitEthernet0/0', `10.${o}.0.1`, '255.255.255.0');
      preIp(dev, 'GigabitEthernet0/1', `10.${o}.1.1`, '255.255.255.0');
      return inst(
        'eigrp',
        '3.x',
        'EIGRP basics',
        seed,
        [
          `Enable EIGRP AS ${asn} with router-id ${rid} and no auto-summary.`,
          `Activate it PRECISELY on both /24s using wildcard masks — 10.${o}.0.0 0.0.0.255 and 10.${o}.1.0 0.0.0.255`,
          '(a bare classful "network 10.0.0.0" would match every 10.x interface).',
        ],
        [dev],
        [
          {
            text: `Start EIGRP AS ${asn}, set router-id ${rid}, disable auto-summary`,
            hint: ['configure terminal', `router eigrp ${asn}`, `eigrp router-id ${rid}`, 'no auto-summary'],
            check: (d) => d.R1.eigrp?.asn === asn && d.R1.eigrp.routerId === rid && !d.R1.eigrp.autoSummary,
          },
          {
            text: `Activate 10.${o}.0.0/24 with a wildcard mask`,
            hint: [`network 10.${o}.0.0 0.0.0.255`],
            check: (d) => !!d.R1.eigrp?.networks.some((n) => n.net === `10.${o}.0.0` && n.wc === '0.0.0.255'),
          },
          {
            text: `Activate 10.${o}.1.0/24 with a wildcard mask`,
            hint: [`network 10.${o}.1.0 0.0.0.255`],
            check: (d) => !!d.R1.eigrp?.networks.some((n) => n.net === `10.${o}.1.0` && n.wc === '0.0.0.255'),
          },
        ],
      );
    },
  },

  // ---------------- OSPF tuning ----------------
  {
    id: 'ospf-tuning',
    topic: '3.4',
    title: 'OSPF cost, DR election & timers',
    generate(seed) {
      const r = makeRng(seed);
      const o = r.int(1, 100);
      const cost = r.pick([15, 25, 50]);
      const dev = makeDevice('R1', 'router', R_IFS);
      preIp(dev, 'GigabitEthernet0/0', `10.${o}.0.1`, '255.255.255.0');
      preIp(dev, 'GigabitEthernet0/1', `10.${o}.1.1`, '255.255.255.0');
      dev.ospf = { pid: 1, networks: [{ ip: `10.${o}.0.0`, wc: '0.0.255.255', area: '0' }], passive: [], noPassive: [] };
      return inst(
        'ospf-tuning',
        '3.4',
        'OSPF cost, DR election & timers',
        seed,
        [
          'OSPF process 1 is already running. Tune it:',
          'Gigabit links all cost 1 by default — fix the reference bandwidth to 10000 Mbps so OSPF can tell 1G from 10G.',
          `Then: manual cost ${cost} on G0/0, make G0/1 never win DR election, and set aggressive timers (hello 5 / dead 20) on G0/0.`,
          'Verify with "show ip ospf interface brief".',
        ],
        [dev],
        [
          {
            text: 'Set auto-cost reference-bandwidth to 10000 (Mbps)',
            hint: ['configure terminal', 'router ospf 1', 'auto-cost reference-bandwidth 10000'],
            check: (d) => d.R1.ospfRefBw === 10000,
          },
          {
            text: `Set a manual OSPF cost of ${cost} on G0/0`,
            hint: ['interface g0/0', `ip ospf cost ${cost}`],
            check: (d) => iface(d, 'R1', 'GigabitEthernet0/0')?.ospfCost === cost,
          },
          {
            text: 'Make G0/1 ineligible to become DR/BDR',
            hint: ['interface g0/1', 'ip ospf priority 0'],
            check: (d) => iface(d, 'R1', 'GigabitEthernet0/1')?.ospfPriority === 0,
          },
          {
            text: 'Set hello 5 / dead 20 on G0/0 (must match the neighbor!)',
            hint: ['interface g0/0', 'ip ospf hello-interval 5', 'ip ospf dead-interval 20'],
            check: (d) => {
              const i = iface(d, 'R1', 'GigabitEthernet0/0');
              return i?.ospfHello === 5 && i.ospfDead === 20;
            },
          },
        ],
      );
    },
  },

  // ---------------- 4.3 DNS ----------------
  {
    id: 'dns',
    topic: '4.3',
    title: 'IOS DNS server',
    generate(seed) {
      const r = makeRng(seed);
      const web = `10.10.10.${r.int(2, 100)}`;
      const files = `10.10.20.${r.int(2, 100)}`;
      const upstream = '8.8.8.8';
      const dev = makeDevice('R1', 'router', R_IFS);
      return inst(
        'dns',
        '4.3',
        'IOS DNS server',
        seed,
        [
          'R1 will answer DNS for the LAN.',
          `Static mappings: web → ${web} and files → ${files}; anything unknown goes upstream to ${upstream}.`,
          'Verify with "show hosts".',
        ],
        [dev],
        [
          {
            text: 'Enable the DNS server function',
            hint: ['configure terminal', 'ip dns server'],
            check: (d) => d.R1.dns.server,
          },
          {
            text: `Map hostname "web" to ${web}`,
            hint: [`ip host web ${web}`],
            check: (d) => d.R1.dns.hosts['web'] === web,
          },
          {
            text: `Map hostname "files" to ${files}`,
            hint: [`ip host files ${files}`],
            check: (d) => d.R1.dns.hosts['files'] === files,
          },
          {
            text: `Forward unknown lookups to ${upstream}`,
            hint: [`ip name-server ${upstream}`],
            check: (d) => d.R1.dns.nameServer === upstream,
          },
        ],
      );
    },
  },

  // ---------------- 4.4 SNMP ----------------
  {
    id: 'snmp',
    topic: '4.4',
    title: 'SNMPv2c monitoring',
    generate(seed) {
      const r = makeRng(seed);
      const nms = `10.99.99.${r.int(2, 100)}`;
      const ro = r.pick(['public-ro', 'monitor1', 'readonly7']);
      const rw = r.pick(['secret-rw', 'manage1', 'control7']);
      const dev = makeDevice('SW1', 'switch', SW_IFS);
      return inst(
        'snmp',
        '4.4',
        'SNMPv2c monitoring',
        seed,
        [
          `The NMS at ${nms} monitors this switch over SNMPv2c.`,
          `Read-only community: ${ro}. Read-write community: ${rw} (keep them different!).`,
          'Document the device (contact NOC, location HQ-CLOSET-2) and send it interface up/down traps.',
        ],
        [dev],
        [
          {
            text: 'Set contact to NOC and location to HQ-CLOSET-2',
            hint: ['configure terminal', 'snmp-server contact NOC', 'snmp-server location HQ-CLOSET-2'],
            check: (d) => d.SW1.snmp.contact === 'NOC' && d.SW1.snmp.location === 'HQ-CLOSET-2',
          },
          {
            text: `Create read-only community ${ro}`,
            hint: [`snmp-server community ${ro} ro`],
            check: (d) => d.SW1.snmp.communities.some((c) => c.str === ro && c.mode === 'ro'),
          },
          {
            text: `Create read-write community ${rw}`,
            hint: [`snmp-server community ${rw} rw`],
            check: (d) => d.SW1.snmp.communities.some((c) => c.str === rw && c.mode === 'rw'),
          },
          {
            text: `Send notifications to ${nms} (version 2c, community ${ro})`,
            hint: [`snmp-server host ${nms} version 2c ${ro}`],
            check: (d) => d.SW1.snmp.hosts.some((h) => h.ip === nms && h.version === '2c' && h.community === ro),
          },
          {
            text: 'Enable linkdown/linkup traps',
            hint: ['snmp-server enable traps snmp linkdown linkup'],
            check: (d) => d.SW1.snmp.traps.some((t) => t.includes('linkdown') && t.includes('linkup')),
          },
        ],
      );
    },
  },

  // ---------------- 4.5 Syslog ----------------
  {
    id: 'syslog',
    topic: '4.5',
    title: 'Syslog logging',
    generate(seed) {
      const r = makeRng(seed);
      const srv = `10.99.99.${r.int(2, 100)}`;
      const dev = makeDevice('R1', 'router', R_IFS);
      return inst(
        'syslog',
        '4.5',
        'Syslog logging',
        seed,
        [
          'Set up proper logging on R1:',
          `keep everything (level 7, debugging) in the RAM buffer, ship level 6 (informational) and up to the Syslog server ${srv},`,
          'timestamp messages with date/time, and stop log output from interrupting what you type on the console.',
          'Severity mnemonic: Every Awesome Cisco Engineer Will Need Ice-cream Daily (0–7).',
        ],
        [dev],
        [
          {
            text: 'Log level 7 (debugging) to the RAM buffer',
            hint: ['configure terminal', 'logging buffered debugging'],
            check: (d) => d.R1.syslog.buffered === 'debugging',
          },
          {
            text: `Send logs to the Syslog server ${srv}`,
            hint: [`logging host ${srv}`],
            check: (d) => d.R1.syslog.hosts.includes(srv),
          },
          {
            text: 'Limit what goes to the server to informational (6) and up',
            hint: ['logging trap informational'],
            check: (d) => d.R1.syslog.trap === 'informational',
          },
          {
            text: 'Timestamp log messages with date and time',
            hint: ['service timestamps log datetime'],
            check: (d) => d.R1.syslog.timestamps === 'datetime',
          },
          {
            text: 'On the console line: reprint interrupted commands (logging synchronous)',
            hint: ['line console 0', 'logging synchronous'],
            check: (d) => d.R1.lines.console.synchronous === true,
          },
        ],
      );
    },
  },

  // ---------------- 4.9 IOS upgrade ----------------
  {
    id: 'ios-upgrade',
    topic: '4.9',
    title: 'IOS upgrade via TFTP',
    generate(seed) {
      const newImage = 'c2900-universalk9-mz.SPA.158-3.M2.bin';
      const dev = makeDevice('R1', 'router', R_IFS);
      return inst(
        'ios-upgrade',
        '4.9',
        'IOS upgrade via TFTP',
        seed,
        [
          `A new IOS image (${newImage}) sits on the TFTP server.`,
          'Pull it into flash, point the boot system at it, and reload.',
          'Check your work along the way with "show flash" and "show version".',
        ],
        [dev],
        [
          {
            text: 'Copy the new image from TFTP into flash',
            hint: ['copy tftp: flash:', 'show flash'],
            check: (d) => d.R1.flash.files.includes(newImage),
          },
          {
            text: 'Configure the router to boot the new image',
            hint: ['configure terminal', `boot system flash:${newImage}`],
            check: (d) => d.R1.flash.bootSystem === newImage,
          },
          {
            text: 'Reload — "show version" must report the new image running',
            hint: ['end', 'reload', 'show version'],
            check: (d) => d.R1.flash.running === newImage,
          },
        ],
      );
    },
  },

  // ---------------- 2.x VTP / DTP ----------------
  {
    id: 'vtp-dtp',
    topic: '2.x',
    title: 'VTP & DTP hardening',
    generate(seed) {
      const r = makeRng(seed);
      const domain = r.pick(['CORP', 'CAMPUS', 'BRANCH7']);
      const dev = makeDevice('SW1', 'switch', SW_IFS);
      return inst(
        'vtp-dtp',
        '2.x',
        'VTP & DTP hardening',
        seed,
        [
          `This switch joins VTP domain ${domain}, but must NEVER sync VLANs from other switches — or overwrite theirs.`,
          'Trunk G0/1 manually (802.1Q) and turn DTP negotiation off entirely on it.',
          'Verify with "show vtp status" and "show interfaces g0/1 switchport".',
        ],
        [dev],
        [
          {
            text: `Set the VTP domain to ${domain}`,
            hint: ['configure terminal', `vtp domain ${domain}`],
            check: (d) => d.SW1.vtp.domain === domain,
          },
          {
            text: 'Set VTP transparent mode (no syncing either direction)',
            hint: ['vtp mode transparent'],
            check: (d) => d.SW1.vtp.mode === 'transparent',
          },
          {
            text: 'Make G0/1 a static 802.1Q trunk',
            hint: ['interface g0/1', 'switchport trunk encapsulation dot1q', 'switchport mode trunk'],
            check: (d) => iface(d, 'SW1', 'GigabitEthernet0/1')?.swMode === 'trunk',
          },
          {
            text: 'Disable DTP negotiation on G0/1',
            hint: ['switchport nonegotiate'],
            check: (d) => iface(d, 'SW1', 'GigabitEthernet0/1')?.nonegotiate === true,
          },
        ],
      );
    },
  },

  // ---------------- 5.5/WAN GRE tunnel ----------------
  {
    id: 'gre-tunnel',
    topic: '5.5',
    title: 'GRE tunnel',
    generate(seed) {
      const r = makeRng(seed);
      const t = r.pick([0, 1, 5]);
      const dev = makeDevice('R1', 'router', R_IFS);
      preIp(dev, 'GigabitEthernet0/0', '203.0.113.1', '255.255.255.252');
      const r2 = makeDevice('R2', 'router', R_IFS);
      preIp(r2, 'GigabitEthernet0/0', '203.0.113.2', '255.255.255.252');
      const tun2 = `Tunnel${t}`;
      r2.interfaces[tun2] = { ...makeDevice('x', 'router', [tun2]).interfaces[tun2], shutdown: false };
      r2.interfaces[tun2].ip = { addr: '10.99.99.2', mask: '255.255.255.252' };
      r2.interfaces[tun2].tunnelSource = 'GigabitEthernet0/0';
      r2.interfaces[tun2].tunnelDest = '203.0.113.1';
      const links = [wire('R1', 'GigabitEthernet0/0', 'R2', 'GigabitEthernet0/0')];
      return inst(
        'gre-tunnel',
        '5.5',
        'GRE tunnel',
        seed,
        [
          `R2 has already built its side of GRE tunnel ${t} (10.99.99.2/30, destination 203.0.113.1).`,
          `Build R1's side: interface Tunnel${t}, address 10.99.99.1/30,`,
          "source G0/0 (its IP becomes the outer packet's source), destination R2's underlay address 203.0.113.2.",
        ],
        [dev, r2],
        [
          {
            text: `Create Tunnel${t} with IP 10.99.99.1/30 and bring it up`,
            hint: ['configure terminal', `interface tunnel ${t}`, 'ip address 10.99.99.1 255.255.255.252', 'no shutdown'],
            check: (d) => {
              const i = iface(d, 'R1', `Tunnel${t}`);
              return i?.ip?.addr === '10.99.99.1' && i.ip.mask === '255.255.255.252' && !i.shutdown;
            },
          },
          {
            text: 'Set the tunnel source to G0/0',
            hint: ['tunnel source g0/0'],
            check: (d) => iface(d, 'R1', `Tunnel${t}`)?.tunnelSource === 'GigabitEthernet0/0',
          },
          {
            text: "Set the tunnel destination to R2's 203.0.113.2",
            hint: ['tunnel destination 203.0.113.2'],
            check: (d) => iface(d, 'R1', `Tunnel${t}`)?.tunnelDest === '203.0.113.2',
          },
        ],
        links,
      );
    },
  },

  // ---------------- 5.7+ advanced L2 security ----------------
  {
    id: 'l2-adv',
    topic: '5.7',
    title: 'Snooping rate-limit, DAI validation & ARP ACLs',
    generate(seed) {
      const r = makeRng(seed);
      const v = r.pick([10, 20, 30]);
      const rate = r.pick([10, 15, 20]);
      const srvIp = `192.168.${v}.100`;
      const srvMac = '000a.000b.000c';
      const dev = makeDevice('SW1', 'switch', SW_IFS);
      dev.vlans[v] = { id: v, name: `VLAN${String(v).padStart(4, '0')}` };
      dev.snooping = { enabled: true, vlans: [v], option82: true };
      dev.dai.vlans = [v];
      dev.interfaces['FastEthernet0/1'].swMode = 'access';
      dev.interfaces['FastEthernet0/1'].accessVlan = v;
      return inst(
        'l2-adv',
        '5.7',
        'Snooping rate-limit, DAI validation & ARP ACLs',
        seed,
        [
          `DHCP snooping and DAI already run on VLAN ${v}. Harden them:`,
          `rate-limit DHCP on the user port F0/1 to ${rate} pps, and disable Option 82 insertion (this switch is not a relay).`,
          `Enable all three DAI validation checks. The server ${srvIp} has a STATIC address (${srvMac}) — no snooping binding exists, so DAI needs an ARP ACL (call it STATIC-HOSTS).`,
          'Finally, let err-disabled ports auto-recover from DAI rate-limit violations after 180 seconds.',
        ],
        [dev],
        [
          {
            text: `Rate-limit DHCP to ${rate} pps on F0/1`,
            hint: ['configure terminal', 'interface f0/1', `ip dhcp snooping limit rate ${rate}`],
            check: (d) => iface(d, 'SW1', 'FastEthernet0/1')?.snoopRate === rate,
          },
          {
            text: 'Disable Option 82 insertion',
            hint: ['exit', 'no ip dhcp snooping information option'],
            check: (d) => d.SW1.snooping.option82 === false,
          },
          {
            text: 'Enable all three DAI validation checks (dst-mac, ip, src-mac)',
            hint: ['ip arp inspection validate dst-mac', 'ip arp inspection validate ip', 'ip arp inspection validate src-mac'],
            check: (d) =>
              ['dst-mac', 'ip', 'src-mac'].every((x) => d.SW1.dai.validate.includes(x)),
          },
          {
            text: `ARP ACL STATIC-HOSTS: permit ${srvIp} at ${srvMac}, applied to VLAN ${v}`,
            hint: [
              'arp access-list STATIC-HOSTS',
              `permit ip host ${srvIp} mac host ${srvMac}`,
              'exit',
              `ip arp inspection filter STATIC-HOSTS vlan ${v}`,
            ],
            check: (d) =>
              !!d.SW1.arpAcls['STATIC-HOSTS']?.some((e) => e.ip === srvIp && e.mac === srvMac) &&
              d.SW1.dai.filters.some((f) => f.acl === 'STATIC-HOSTS' && f.vlan === v),
          },
          {
            text: 'Auto-recover err-disabled ports from arp-inspection after 180s',
            hint: ['errdisable recovery cause arp-inspection', 'errdisable recovery interval 180'],
            check: (d) =>
              d.SW1.errdisable.causes.includes('arp-inspection') && d.SW1.errdisable.interval === 180,
          },
        ],
      );
    },
  },

  // ---------------- 1.1h PoE policing ----------------
  {
    id: 'poe',
    topic: '1.1h',
    title: 'PoE power policing',
    generate(seed) {
      const dev = makeDevice('SW1', 'switch', SW_IFS);
      return inst(
        'poe',
        '1.1h',
        'PoE power policing',
        seed,
        [
          'Two powered devices: the AP on F0/1 is critical (log if it overdraws, keep it up);',
          'the camera on F0/2 is untrusted — err-disable it if it draws more than its allocation.',
          'Verify with "show power inline police f0/1".',
        ],
        [dev],
        [
          {
            text: 'F0/1: police power, action LOG (restart + syslog, no err-disable)',
            hint: ['configure terminal', 'interface f0/1', 'power inline police action log'],
            check: (d) => iface(d, 'SW1', 'FastEthernet0/1')?.poePolice === 'log',
          },
          {
            text: 'F0/2: police power with the default err-disable action',
            hint: ['interface f0/2', 'power inline police'],
            check: (d) => iface(d, 'SW1', 'FastEthernet0/2')?.poePolice === 'err-disable',
          },
        ],
      );
    },
  },
);

export function generateScenario(defId: string, seed?: number): ScenarioInstance {
  const def = SCENARIO_DEFS.find((d) => d.id === defId)!;
  return def.generate(seed ?? Math.floor(Math.random() * 2 ** 31));
}
