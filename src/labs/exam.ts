// Exam labs: the "configure and verify" topics of CCNA 200-301 v1.1.
// Every lab randomizes STRUCTURE (ports, hostnames, addressing, which variant of the task)
// not just values, states requirements instead of handing out answers, and grades the
// outcome (adjacency up, ping works, bundle formed) rather than exact keystrokes.

import type { ScenarioDef } from '../engine/types';
import { makeRng, ipInt, intIp, v6Compress, v6Expand, expandVlanList } from '../engine/net';
import { stpView, ospfSegmentRoles, discoveryNeighbors, duplexMismatch } from '../engine/topology';
import {
  R_IFS, SW_FA, R_NAMES, SW_NAMES, VLAN_NAMES, labPassword, labPasswords, USERS, DOMAINS, PC_IF,
  router, mlswitch, makePc, wire, stub, setIp, accessPort, trunkPort, addVlan, lab, obj, sh, disp,
  vlanIds, pickN, randNet, subnets, hostN, lastHost, maskOf,
  W, iface, pinged, loggedIn, ipIs, up, ospfOn, ospfFull, hasRoute, trunking, bundled, rootIs, saved, v6On, aclRaws, vtyAll,
} from './common';

const POS = [
  { label: 'first usable', at: (net: string, _b: number) => hostN(net, 1) },
  { label: 'second usable', at: (net: string, _b: number) => hostN(net, 2) },
  { label: 'last usable', at: (net: string, b: number) => lastHost(net, b) },
] as const;

export const EXAM_LABS: ScenarioDef[] = [
  // ======================= 1.6 IPv4 addressing & subnetting =======================
  {
    id: 'ipv4-basics',
    tier: 'exam',
    topic: '1.6',
    title: 'IPv4 addressing & subnetting',
    note: 'study/ccna/day-13-subnetting-1/subnetting-1',
    generate(seed) {
      const r = makeRng(seed);
      const host = r.pick(R_NAMES);
      const [ifA, ifB] = pickN(r, R_IFS, 2);
      const mk = () => {
        const bits = r.int(24, 30);
        const net = randNet(r, bits);
        const pos = r.pick(POS);
        return { bits, net, mask: maskOf(bits), pos, ip: pos.at(net, bits) };
      };
      const A = mk();
      let B = mk();
      while (B.net === A.net) B = mk();
      const R1 = router('R1');
      stub(R1, ifA, ifB);
      const objs = [
        obj(`Set the hostname to ${host}`, ['enable', 'configure terminal', `hostname ${host}`], (d) => d.R1.name === host),
        ...[A, B].map((x, k) => {
          const ifn = k === 0 ? ifA : ifB;
          return obj(
            `${disp(ifn)}: assign the ${x.pos.label} host address of ${x.net}/${x.bits} and bring the port up`,
            [`interface ${sh(ifn)}`, `ip address ${x.ip} ${x.mask}`, 'no shutdown'],
            (d, sim) => ipIs(iface(d, 'R1', ifn), x.ip, x.mask) && up(d, sim, 'R1', ifn),
            `/${x.bits} = ${x.mask}. Block size ${2 ** (32 - x.bits)}: network ${x.net}, so first usable is network+1 and last usable is broadcast−1. Router ports start "administratively down".`,
          );
        }),
        obj(
          'Save the finished configuration so it survives a reload',
          ['end', 'copy running-config startup-config', '<Enter>'],
          (d) => saved(d, 'R1'),
          'running-config lives in RAM. copy running-config startup-config (or write memory) puts it in NVRAM — do it LAST, after every change.',
        ),
      ];
      return lab({
        defId: 'ipv4-basics', topic: '1.6', title: 'IPv4 addressing & subnetting', seed,
        description: [
          `A new branch router needs addressing. Name it ${host}.`,
          `${disp(ifA)} connects LAN A: ${A.net}/${A.bits} — the router takes the ${A.pos.label} host address.`,
          `${disp(ifB)} connects LAN B: ${B.net}/${B.bits} — the router takes the ${B.pos.label} host address.`,
          'Work out the masks and addresses yourself, then verify with "show ip interface brief".',
        ],
        devices: [R1],
        objectives: objs,
      });
    },
  },

  // ======================= 1.8 IPv6 addressing =======================
  {
    id: 'ipv6-basics',
    tier: 'exam',
    topic: '1.8',
    title: 'IPv6 addressing & prefixes',
    note: 'study/ccna/day-32-ipv6-2/ipv6-2',
    generate(seed) {
      const r = makeRng(seed);
      const g = r.int(1, 0xfff).toString(16);
      const p = (k: number) => `2001:db8:${g}:${(k).toString(16)}::`;
      const [i1, i2, i3] = r.shuffle(R_IFS);
      const s1 = r.int(1, 9) * (r.chance(0.5) ? 1 : 16);
      const ll = `fe80::${r.int(1, 9)}`;
      const R1 = router('R1');
      stub(R1, i1, i2, i3);
      const addr1 = `${p(r.int(1, 15))}${s1.toString(16)}/64`;
      const pfx2 = `${p(r.int(16, 31))}/64`;
      const ll3 = r.chance(0.5);
      const objs = [
        obj('Make R1 route IPv6 between its interfaces', ['enable', 'configure terminal', 'ipv6 unicast-routing'], (d) => d.R1.ipv6UnicastRouting, 'IPv6 routing is OFF by default on IOS — interfaces get addresses but the router won\'t forward between them.'),
        obj(`${disp(i1)}: static global unicast ${addr1.toUpperCase()}, port up`, [`interface ${sh(i1)}`, `ipv6 address ${addr1}`, 'no shutdown'], (d, sim) => v6On(iface(d, 'R1', i1), addr1) && up(d, sim, 'R1', i1)),
        obj(
          `${disp(i2)}: prefix ${pfx2.toUpperCase()} with the interface ID built from the MAC (modified EUI-64), port up`,
          [`interface ${sh(i2)}`, `ipv6 address ${pfx2} eui-64`, 'no shutdown'],
          (d, sim) => v6On(iface(d, 'R1', i2), pfx2, 'eui-64') && up(d, sim, 'R1', i2),
          'EUI-64: split the 48-bit MAC in half, insert FFFE, flip the 7th bit. "show ipv6 interface brief" shows the result.',
        ),
        ll3
          ? obj(
              `${disp(i3)}: no global address — just a manual link-local of ${ll.toUpperCase()}, port up`,
              [`interface ${sh(i3)}`, `ipv6 address ${ll} link-local`, 'no shutdown'],
              (d, sim) => {
                const i = iface(d, 'R1', i3);
                return !!i?.ipv6LinkLocal && v6Compress(v6Expand(i.ipv6LinkLocal)!) === v6Compress(v6Expand(ll)!) && up(d, sim, 'R1', i3);
              },
              'Link-locals (FE80::/10) are auto-generated with EUI-64, but you can set one by hand with the link-local keyword.',
            )
          : obj(
              `${disp(i3)}: enable IPv6 with only an automatic link-local address (no global), port up`,
              [`interface ${sh(i3)}`, 'ipv6 enable', 'no shutdown'],
              (d, sim) => !!iface(d, 'R1', i3)?.ipv6Enable && !iface(d, 'R1', i3)?.ipv6.length && up(d, sim, 'R1', i3),
              '"ipv6 enable" turns IPv6 on and creates the FE80:: link-local without assigning a global address.',
            ),
      ];
      return lab({
        defId: 'ipv6-basics', topic: '1.8', title: 'IPv6 addressing & prefixes', seed,
        description: [
          'R1 is joining the IPv6 rollout. Three LANs, three styles of addressing:',
          `${disp(i1)} gets a static address, ${disp(i2)} derives its interface ID from its MAC, ${disp(i3)} ${ll3 ? 'gets a hand-picked link-local only' : 'runs IPv6 with only a link-local'}.`,
          'Verify with "show ipv6 interface brief" — note the EUI-64 and link-local addresses IOS builds.',
        ],
        devices: [R1],
        objectives: objs,
      });
    },
  },

  // ======================= 2.1 VLANs & access ports =======================
  {
    id: 'vlans-access',
    tier: 'exam',
    topic: '2.1',
    title: 'VLANs & access ports (data + voice)',
    note: 'study/ccna/day-16-vlan-1/vlan-1',
    generate(seed) {
      const r = makeRng(seed);
      const [data, voice, guest] = vlanIds(r, 3);
      const [dataName, guestName] = pickN(r, VLAN_NAMES.filter((n) => n !== 'GUEST'), 1).concat(['GUEST']);
      const host = r.pick(SW_NAMES);
      const ports = r.shuffle(SW_FA.slice(0, 4));
      const phonePort = ports[0];
      const kioskPort = ports[1];
      const start = r.int(5, 9);
      const len = r.int(3, 4);
      const range = Array.from({ length: len }, (_, k) => `FastEthernet0/${start + k}`);
      const SW1 = mlswitch('SW1');
      SW1.name = host;
      stub(SW1, phonePort, kioskPort, ...range);
      const objs = [
        obj(`Create VLAN ${data} named ${dataName}`, ['enable', 'configure terminal', `vlan ${data}`, `name ${dataName}`], (d) => d.SW1.vlans[data]?.name === dataName),
        obj(`Create VLAN ${voice} named VOICE and VLAN ${guest} named ${guestName}`, [`vlan ${voice}`, 'name VOICE', `vlan ${guest}`, `name ${guestName}`], (d) => d.SW1.vlans[voice]?.name === 'VOICE' && d.SW1.vlans[guest]?.name === guestName),
        obj(
          `${disp(phonePort)}: static access port — PC data in VLAN ${data}, the IP phone in VLAN ${voice}`,
          [`interface ${sh(phonePort)}`, 'switchport mode access', `switchport access vlan ${data}`, `switchport voice vlan ${voice}`],
          (d) => {
            const i = iface(d, 'SW1', phonePort);
            return i?.swMode === 'access' && i.accessVlan === data && i.voiceVlan === voice;
          },
          'A phone + PC daisy-chain uses one access port: the PC\'s frames are untagged (access VLAN), the phone tags its own (voice VLAN).',
        ),
        obj(`${disp(kioskPort)}: static access port in VLAN ${guest}`, [`interface ${sh(kioskPort)}`, 'switchport mode access', `switchport access vlan ${guest}`], (d) => {
          const i = iface(d, 'SW1', kioskPort);
          return i?.swMode === 'access' && i.accessVlan === guest;
        }),
        obj(
          `${disp(range[0])} through ${disp(range[range.length - 1])}: static access ports in VLAN ${data} (configure them in one go)`,
          [`interface range ${sh(range[0])} - ${start + len - 1}`, 'switchport mode access', `switchport access vlan ${data}`],
          (d) => range.every((n) => iface(d, 'SW1', n)?.swMode === 'access' && iface(d, 'SW1', n)?.accessVlan === data),
          '"interface range f0/5 - 8" applies every following command to all ports in the range.',
        ),
      ];
      return lab({
        defId: 'vlans-access', topic: '2.1', title: 'VLANs & access ports (data + voice)', seed,
        description: [
          `${host} is a new access switch (Layer 3-capable, routing off).`,
          `${disp(phonePort)} feeds a desk with an IP phone and a PC daisy-chained behind it. ${disp(kioskPort)} is a guest kiosk.`,
          `A row of user desks hangs off ${disp(range[0])}–${disp(range[range.length - 1])}.`,
          'Verify with "show vlan brief" and "show interfaces f0/x switchport".',
        ],
        devices: [SW1],
        objectives: objs,
      });
    },
  },

  // ======================= 2.2 Trunking between two switches =======================
  {
    id: 'trunking',
    tier: 'exam',
    topic: '2.2',
    title: '802.1Q trunk between switches',
    note: 'study/ccna/day-17-vlan-2/vlan-2',
    generate(seed) {
      const r = makeRng(seed);
      const [users, extra, native] = vlanIds(r, 3);
      const usersName = r.pick(VLAN_NAMES);
      const up1 = r.pick(['GigabitEthernet0/1', 'GigabitEthernet0/2']);
      const up2 = r.pick(['GigabitEthernet0/1', 'GigabitEthernet0/2']);
      const p1 = r.pick(SW_FA.slice(0, 8));
      const p2 = r.pick(SW_FA.slice(0, 8));
      const net = randNet(r, 24);
      const pc1Ip = hostN(net, r.int(10, 60));
      const pc2Ip = hostN(net, r.int(61, 120));
      const useAdd = r.chance(0.5);
      const SW1 = mlswitch('SW1');
      const SW2 = mlswitch('SW2');
      SW1.name = 'ACC-SW1';
      SW2.name = 'ACC-SW2';
      for (const [v, n] of [[users, usersName], [extra, 'VLAN' + extra], [native, 'NATIVE']] as const) addVlan(SW2, v, n);
      accessPort(SW2, p2, users);
      trunkPort(SW2, up2, { native, allowed: [users, extra, native].sort((a, b) => a - b).join(',') });
      if (useAdd) {
        addVlan(SW1, extra);
        addVlan(SW1, native, 'NATIVE');
        trunkPort(SW1, up1, { native: 1, allowed: [extra, native].sort((a, b) => a - b).join(',') });
        SW1.interfaces[up1].swMode = 'trunk';
      }
      const PC1 = makePc('PC1', pc1Ip, '255.255.255.0');
      const PC2 = makePc('PC2', pc2Ip, '255.255.255.0');
      const allowed = [users, extra, native].sort((a, b) => a - b);
      const objs = [
        obj(`SW1: create VLAN ${users} named ${usersName}`, ['enable', 'configure terminal', `vlan ${users}`, `name ${usersName}`], (d) => d.SW1.vlans[users]?.name === usersName),
        obj(`SW1: put PC1's port ${disp(p1)} in VLAN ${users} as a static access port`, [`interface ${sh(p1)}`, 'switchport mode access', `switchport access vlan ${users}`], (d) => iface(d, 'SW1', p1)?.swMode === 'access' && iface(d, 'SW1', p1)?.accessVlan === users),
        useAdd
          ? obj(
              `SW1: ${disp(up1)} is already a trunk — add VLAN ${users} to its allowed list WITHOUT retyping the existing VLANs`,
              [`interface ${sh(up1)}`, `switchport trunk allowed vlan add ${users}`],
              (d, sim) => trunking(d, sim, 'SW1', up1) && sameSet(expandVlanList(iface(d, 'SW1', up1)?.trunkAllowed ?? ''), allowed),
              '"switchport trunk allowed vlan 10" REPLACES the list. "… allowed vlan add 10" appends.',
            )
          : obj(
              `SW1: make ${disp(up1)} a static 802.1Q trunk that allows only VLANs ${allowed.join(',')}`,
              [`interface ${sh(up1)}`, 'switchport trunk encapsulation dot1q', 'switchport mode trunk', `switchport trunk allowed vlan ${allowed.join(',')}`],
              (d, sim) => trunking(d, sim, 'SW1', up1) && iface(d, 'SW1', up1)?.swMode === 'trunk' && sameSet(expandVlanList(iface(d, 'SW1', up1)?.trunkAllowed ?? ''), allowed),
              'This multilayer switch supports ISL and 802.1Q, so set "switchport trunk encapsulation dot1q" BEFORE "switchport mode trunk".',
            ),
        obj(
          `SW1: match SW2's native VLAN on the trunk (find it with "show interfaces trunk" on SW2)`,
          [`interface ${sh(up1)}`, `switchport trunk native vlan ${native}`],
          (d) => iface(d, 'SW1', up1)?.trunkNative === native,
          'Native VLAN mismatches leak traffic between VLANs and CDP logs %CDP-4-NATIVE_VLAN_MISMATCH. Check the other side first.',
        ),
        obj(`PC1: verify — ping PC2 (${pc2Ip}) across the trunk`, [`ping ${pc2Ip}`], (_d, sim) => pinged(sim, 'PC1', pc2Ip, true)),
      ];
      return lab({
        defId: 'trunking', topic: '2.2', title: '802.1Q trunk between switches', seed,
        description: [
          `PC1 (${pc1Ip}) on SW1 ${disp(p1)} and PC2 (${pc2Ip}) on SW2 ${disp(p2)} are both in VLAN ${users}.`,
          `The switches connect SW1 ${disp(up1)} ↔ SW2 ${disp(up2)}. SW2 is already configured — use its console to look, not to change.`,
          `Finish SW1 so VLAN ${users} crosses the trunk${useAdd ? ' (its trunk already exists)' : ''}.`,
        ],
        devices: [SW1, SW2, PC1, PC2],
        links: [wire('SW1', up1, 'SW2', up2), wire('PC1', PC_IF, 'SW1', p1), wire('PC2', PC_IF, 'SW2', p2)],
        objectives: objs,
      });
    },
  },

  // ======================= 2.1.c Inter-VLAN: router-on-a-stick =======================
  {
    id: 'intervlan-roas',
    tier: 'exam',
    topic: '2.1',
    title: 'Inter-VLAN routing: router-on-a-stick',
    note: 'study/ccna/day-18-vlan-3/vlan-3',
    generate(seed) {
      const r = makeRng(seed);
      const [va, vb] = vlanIds(r, 2);
      const [na, nb] = subnets(r, 24, 2);
      const gwFirst = r.chance(0.5);
      const gw = (net: string) => (gwFirst ? hostN(net, 1) : hostN(net, 254));
      const rIf = r.pick(['GigabitEthernet0/0', 'GigabitEthernet0/1']);
      const swUp = r.pick(['GigabitEthernet0/1', 'GigabitEthernet0/2']);
      const [pa, pb] = pickN(r, SW_FA.slice(0, 6), 2);
      const nativeA = r.chance(0.35);
      const switchDone = r.chance(0.5);
      const R1 = router('R1');
      const SW1 = mlswitch('SW1');
      addVlan(SW1, va, r.pick(VLAN_NAMES));
      addVlan(SW1, vb, r.pick(VLAN_NAMES));
      accessPort(SW1, pa, va);
      accessPort(SW1, pb, vb);
      if (switchDone) trunkPort(SW1, swUp, nativeA ? { native: va } : {});
      else if (nativeA) SW1.interfaces[swUp].trunkNative = va;
      const PC1 = makePc('PC1', hostN(na, 10), '255.255.255.0', gw(na));
      const PC2 = makePc('PC2', hostN(nb, 10), '255.255.255.0', gw(nb));
      const subA = `${rIf}.${va}`;
      const subB = `${rIf}.${vb}`;
      const objs = [
        obj(`R1: bring up the physical trunk port ${disp(rIf)} (it carries no IP itself)`, ['enable', 'configure terminal', `interface ${sh(rIf)}`, 'no shutdown'], (d) => iface(d, 'R1', rIf)?.shutdown === false, 'Subinterfaces inherit the physical port\'s state — a shut parent means every subinterface is down.'),
        obj(
          `R1: subinterface ${disp(subA)} — 802.1Q VLAN ${va}${nativeA ? ' (the trunk\'s NATIVE VLAN)' : ''}, gateway ${gw(na)}/24`,
          [`interface ${sh(subA)}`, `encapsulation dot1Q ${va}${nativeA ? ' native' : ''}`, `ip address ${gw(na)} 255.255.255.0`],
          (d) => {
            const i = Object.values(d.R1.interfaces).find((x) => x.encap?.vlan === va);
            return !!i && ipIs(i, gw(na), '255.255.255.0') && (!nativeA || !!i.encap?.native);
          },
          `Each VLAN needs its own subinterface: "interface g0/0.${va}", then "encapsulation dot1Q ${va}" BEFORE the IP address (IOS refuses an IP until the encapsulation is set).`,
        ),
        obj(`R1: subinterface ${disp(subB)} — 802.1Q VLAN ${vb}, gateway ${gw(nb)}/24`, [`interface ${sh(subB)}`, `encapsulation dot1Q ${vb}`, `ip address ${gw(nb)} 255.255.255.0`], (d) => {
          const i = Object.values(d.R1.interfaces).find((x) => x.encap?.vlan === vb);
          return !!i && ipIs(i, gw(nb), '255.255.255.0');
        }),
        ...(switchDone
          ? []
          : [
              obj(`SW1: make ${disp(swUp)} (toward R1) an 802.1Q trunk`, ['enable', 'configure terminal', `interface ${sh(swUp)}`, 'switchport trunk encapsulation dot1q', 'switchport mode trunk'], (d, sim) => trunking(d, sim, 'SW1', swUp)),
            ]),
        obj(`PC1: verify — ping PC2 (${hostN(nb, 10)}) in the other VLAN`, [`ping ${hostN(nb, 10)}`], (_d, sim) => pinged(sim, 'PC1', hostN(nb, 10), true)),
      ];
      return lab({
        defId: 'intervlan-roas', topic: '2.1', title: 'Inter-VLAN routing: router-on-a-stick', seed,
        description: [
          `PC1 is in VLAN ${va} (${na}/24), PC2 in VLAN ${vb} (${nb}/24). Their gateways are the ${gwFirst ? 'first' : 'last'} usable addresses.`,
          `One cable runs R1 ${disp(rIf)} ↔ SW1 ${disp(swUp)}. ${switchDone ? 'SW1 is already trunking.' : 'SW1 still needs its trunk.'}${nativeA ? ` VLAN ${va} is the trunk's native (untagged) VLAN.` : ''}`,
          'Route between the VLANs with subinterfaces on R1 (router-on-a-stick).',
        ],
        devices: [R1, SW1, PC1, PC2],
        links: [wire('R1', rIf, 'SW1', swUp), wire('PC1', PC_IF, 'SW1', pa), wire('PC2', PC_IF, 'SW1', pb)],
        objectives: objs,
      });
    },
  },

  // ======================= 2.1.c Inter-VLAN: Layer 3 switch SVIs =======================
  {
    id: 'intervlan-svi',
    tier: 'exam',
    topic: '2.1',
    title: 'Inter-VLAN routing: Layer 3 switch (SVIs)',
    note: 'study/ccna/day-18-vlan-3/vlan-3',
    generate(seed) {
      const r = makeRng(seed);
      const [va, vb] = vlanIds(r, 2);
      const [na, nb] = subnets(r, 24, 2);
      const link = randNet(r, 30, '10');
      const [pa, pb] = pickN(r, SW_FA.slice(0, 8), 2);
      const routedUplink = r.chance(0.5);
      const SW1 = mlswitch('SW1');
      SW1.name = r.pick(['DIST-SW1', 'CORE-SW1', 'L3-SW1']);
      const PC1 = makePc('PC1', hostN(na, 50), '255.255.255.0', hostN(na, 1));
      const PC2 = makePc('PC2', hostN(nb, 50), '255.255.255.0', hostN(nb, 1));
      const devices = [SW1, PC1, PC2];
      const links = [wire('PC1', PC_IF, 'SW1', pa), wire('PC2', PC_IF, 'SW1', pb)];
      let R1;
      if (routedUplink) {
        R1 = router('R1');
        R1.name = 'WAN-RTR';
        setIp(R1, 'GigabitEthernet0/0', hostN(link, 2), '255.255.255.252');
        R1.staticRoutes.push({ net: na, mask: '255.255.255.0', via: hostN(link, 1) }, { net: nb, mask: '255.255.255.0', via: hostN(link, 1) });
        R1.interfaces['Loopback0'] = { ...router('x').interfaces['GigabitEthernet0/0'], name: 'Loopback0', shutdown: false, ip: { addr: '8.8.8.8', mask: '255.255.255.255' } };
        devices.push(R1);
        links.push(wire('SW1', 'GigabitEthernet0/1', 'R1', 'GigabitEthernet0/0'));
      }
      const objs = [
        obj(`SW1: create VLANs ${va} and ${vb}, and put PC1 (${disp(pa)}) in ${va} and PC2 (${disp(pb)}) in ${vb}`, ['enable', 'configure terminal', `vlan ${va}`, `vlan ${vb}`, `interface ${sh(pa)}`, 'switchport mode access', `switchport access vlan ${va}`, `interface ${sh(pb)}`, 'switchport mode access', `switchport access vlan ${vb}`], (d) => !!d.SW1.vlans[va] && !!d.SW1.vlans[vb] && iface(d, 'SW1', pa)?.accessVlan === va && iface(d, 'SW1', pb)?.accessVlan === vb),
        obj(
          `SW1: SVIs for both VLANs using the PCs' gateway addresses (${hostN(na, 1)} and ${hostN(nb, 1)})`,
          [`interface vlan ${va}`, `ip address ${hostN(na, 1)} 255.255.255.0`, 'no shutdown', `interface vlan ${vb}`, `ip address ${hostN(nb, 1)} 255.255.255.0`, 'no shutdown'],
          (d, sim) => ipIs(iface(d, 'SW1', `Vlan${va}`), hostN(na, 1), '255.255.255.0') && ipIs(iface(d, 'SW1', `Vlan${vb}`), hostN(nb, 1), '255.255.255.0') && up(d, sim, 'SW1', `Vlan${va}`),
          'An SVI is up/up only when its VLAN exists AND at least one port in that VLAN is up.',
        ),
        obj('SW1: turn on IP routing between the SVIs', ['exit', 'ip routing'], (d) => d.SW1.ipRouting, 'A multilayer switch only switches until "ip routing" is enabled — then it routes between its SVIs.'),
        ...(routedUplink
          ? [
              obj(
                `SW1: make G0/1 (toward WAN-RTR) a routed port with ${hostN(link, 1)}/30, and send unknown traffic to WAN-RTR (${hostN(link, 2)})`,
                ['interface g0/1', 'no switchport', `ip address ${hostN(link, 1)} 255.255.255.252`, 'no shutdown', 'exit', `ip route 0.0.0.0 0.0.0.0 ${hostN(link, 2)}`],
                (d, sim) => !!iface(d, 'SW1', 'GigabitEthernet0/1')?.routed && ipIs(iface(d, 'SW1', 'GigabitEthernet0/1'), hostN(link, 1), '255.255.255.252') && hasRoute(d, sim, 'SW1', '0.0.0.0', 0),
                '"no switchport" turns a switch port into a router port that can hold an IP address.',
              ),
            ]
          : []),
        obj(`PC1: verify — ping PC2 (${hostN(nb, 50)})`, [`ping ${hostN(nb, 50)}`], (_d, sim) => pinged(sim, 'PC1', hostN(nb, 50), true)),
        ...(routedUplink ? [obj('PC1: verify — ping the WAN router\'s 8.8.8.8 loopback', ['ping 8.8.8.8'], (_d, sim) => pinged(sim, 'PC1', '8.8.8.8', true))] : []),
      ];
      return lab({
        defId: 'intervlan-svi', topic: '2.1', title: 'Inter-VLAN routing: Layer 3 switch (SVIs)', seed,
        description: [
          `No router this time: ${SW1.name} is a multilayer switch and will route between VLAN ${va} (${na}/24) and VLAN ${vb} (${nb}/24) itself.`,
          `PC1 is on ${disp(pa)}, PC2 on ${disp(pb)}; both use .1 as their gateway.`,
          ...(routedUplink ? [`${disp('GigabitEthernet0/1')} connects to WAN-RTR, which already routes back to both LANs.`] : []),
        ],
        devices,
        links,
        objectives: objs,
      });
    },
  },

  // ======================= 2.3 CDP / LLDP =======================
  {
    id: 'cdp-lldp',
    tier: 'exam',
    topic: '2.3',
    title: 'Layer 2 discovery: CDP & LLDP',
    note: 'study/ccna/day-36-cdp-lldp/cdp-lldp',
    generate(seed) {
      const r = makeRng(seed);
      const [upPort, edgePort] = pickN(r, [...SW_FA.slice(0, 8), 'GigabitEthernet0/1', 'GigabitEthernet0/2'], 2);
      const coreName = r.pick(['CORE-SW9', 'DIST-SW4', 'MDF-CORE', 'BLDG-B-SW', 'NEXUS-01']);
      const edgeName = r.pick(['ISP-CPE', 'EDGE-RTR7', 'WAN-GW', 'FW-OUTSIDE']);
      const lldpTx = r.chance(0.5);
      const SW1 = mlswitch('SW1');
      const CORE = mlswitch('CORE');
      CORE.name = coreName;
      CORE.lldpRun = true;
      const EDGE = router('EDGE');
      EDGE.name = edgeName;
      EDGE.interfaces['GigabitEthernet0/0'].shutdown = false;
      const corePort = r.pick(['GigabitEthernet0/1', 'GigabitEthernet0/2', r.pick(SW_FA)]);
      const objs = [
        obj(
          `Use CDP to find which SW1 port connects to ${coreName}, and set that port's description to UPLINK-${coreName}`,
          ['enable', 'show cdp neighbors', 'configure terminal', `interface ${sh(upPort)}`, `description UPLINK-${coreName}`],
          (d) => (iface(d, 'SW1', upPort)?.description ?? '').toUpperCase().includes(coreName),
          '"show cdp neighbors": the Local Intrfce column is YOUR port, Port ID is THEIRS.',
        ),
        obj(
          `Run LLDP on SW1 so ${coreName} (a multivendor-ready switch) shows up in "show lldp neighbors"`,
          ['exit', 'lldp run', 'do show lldp neighbors'],
          (d, sim) => d.SW1.lldpRun && discoveryNeighbors(W(d, sim), 'SW1', 'lldp').some((n) => n.peerDev.id === 'CORE'),
          'LLDP is OFF by default on Cisco IOS; CDP is ON by default. "lldp run" is global.',
        ),
        lldpTx
          ? obj(
              `${disp(edgePort)} faces ${edgeName} (not ours): stop SW1 sending LLDP out of it, but keep LLDP on everywhere else`,
              [`interface ${sh(edgePort)}`, 'no lldp transmit'],
              (d) => iface(d, 'SW1', edgePort)?.lldpTx === false && d.SW1.lldpRun,
              'Per-interface LLDP control is split: "no lldp transmit" / "no lldp receive".',
            )
          : obj(
              `${disp(edgePort)} faces ${edgeName} (not ours): stop CDP advertisements on that port only — CDP stays on globally`,
              [`interface ${sh(edgePort)}`, 'no cdp enable'],
              (d) => iface(d, 'SW1', edgePort)?.cdpEnabled === false && d.SW1.cdpRun,
              '"no cdp run" would kill CDP everywhere. "no cdp enable" is per-interface.',
            ),
      ];
      return lab({
        defId: 'cdp-lldp', topic: '2.3', title: 'Layer 2 discovery: CDP & LLDP', seed,
        description: [
          'You inherited SW1 with no documentation. Two of its ports are cabled: one to the core switch, one to an outside device.',
          `Discover the topology from the CLI — the diagram doesn't label ports this time.`,
          `${edgeName} is on ${disp(edgePort)}; don't leak discovery info to it.`,
        ],
        devices: [SW1, CORE, EDGE],
        links: [wire('SW1', upPort, 'CORE', corePort), wire('SW1', edgePort, 'EDGE', 'GigabitEthernet0/0')],
        objectives: objs,
      });
    },
  },

  // ======================= 2.4 EtherChannel =======================
  {
    id: 'etherchannel',
    tier: 'exam',
    topic: '2.4',
    title: 'EtherChannel (LACP / PAgP / static, L2 & L3)',
    note: 'study/ccna/day-23-etherchannel/etherchannel',
    generate(seed) {
      const r = makeRng(seed);
      const peerMode = r.pick(['passive', 'active', 'auto', 'desirable', 'on'] as const);
      const myMode = { passive: 'active', active: r.pick(['active', 'passive']), auto: 'desirable', desirable: r.pick(['desirable', 'auto']), on: 'on' }[peerMode];
      const proto = peerMode === 'on' ? 'static (no negotiation protocol)' : peerMode === 'active' || peerMode === 'passive' ? 'LACP' : 'PAgP';
      const gid = r.int(1, 8);
      const peerGid = r.chance(0.5) ? gid : r.int(1, 8);
      const n = r.int(2, 3);
      const s1 = r.int(1, 9);
      const s2 = r.int(1, 9);
      const mine = Array.from({ length: n }, (_, k) => `FastEthernet0/${s1 + k}`);
      const theirs = Array.from({ length: n }, (_, k) => `FastEthernet0/${s2 + k}`);
      const l3 = r.chance(0.35);
      const link = randNet(r, 30, '10');
      const SW1 = mlswitch('SW1');
      const SW2 = mlswitch('SW2');
      for (const p of theirs) {
        SW2.interfaces[p].channelGroup = { id: peerGid, cgMode: peerMode };
        if (l3) SW2.interfaces[p].routed = true;
      }
      const po2 = `Port-channel${peerGid}`;
      SW2.interfaces[po2] = { ...mlswitch('x').interfaces['FastEthernet0/1'], name: po2 };
      if (l3) {
        SW2.ipRouting = true;
        SW2.interfaces[po2].routed = true;
        setIp(SW2, po2, hostN(link, 2), '255.255.255.252');
      } else trunkPort(SW2, po2);
      const rangeHint = `interface range ${sh(mine[0])} - ${s1 + n - 1}`;
      const objs = [
        obj(
          `Bundle ${mine.map(disp).join(', ')} into channel-group ${gid} so it negotiates with SW2 — the bundle must actually come up (SU / P flags)`,
          ['enable', 'configure terminal', rangeHint, ...(l3 ? ['no switchport'] : []), `channel-group ${gid} mode ${myMode}`, 'do show etherchannel summary'],
          (d, sim) => mine.every((p) => iface(d, 'SW1', p)?.channelGroup?.id === gid) && bundled(d, sim, 'SW1', gid),
          `SW2 runs ${proto} in "${peerMode}" mode. Compatible pairs: active+active/passive (LACP), desirable+desirable/auto (PAgP), on+on. passive+passive and auto+auto never form.`,
        ),
        l3
          ? obj(
              `Make it a Layer 3 EtherChannel: Port-channel ${gid} gets ${hostN(link, 1)}/30 — then ping SW2 (${hostN(link, 2)})`,
              ['exit', 'ip routing', `interface port-channel ${gid}`, 'no switchport', `ip address ${hostN(link, 1)} 255.255.255.252`, 'end', `ping ${hostN(link, 2)}`],
              (d, sim) => ipIs(iface(d, 'SW1', `Port-channel${gid}`), hostN(link, 1), '255.255.255.252') && pinged(sim, 'SW1', hostN(link, 2), true),
              'For an L3 EtherChannel the member ports AND the Port-channel are "no switchport"; the IP goes on the Port-channel.',
            )
          : obj(
              `Make Port-channel ${gid} an 802.1Q trunk`,
              [`interface port-channel ${gid}`, 'switchport trunk encapsulation dot1q', 'switchport mode trunk'],
              (d, sim) => trunking(d, sim, 'SW1', `Port-channel${gid}`),
              'Configure the logical Port-channel, not the members — members inherit it.',
            ),
      ];
      return lab({
        defId: 'etherchannel', topic: '2.4', title: 'EtherChannel (LACP / PAgP / static, L2 & L3)', seed,
        description: [
          `${n} parallel cables run SW1 ${disp(mine[0])}–${disp(mine[n - 1])} ↔ SW2 ${disp(theirs[0])}–${disp(theirs[n - 1])}.`,
          `SW2's side is done: channel-group ${peerGid}, ${proto}, mode ${peerMode}${l3 ? ', routed (Layer 3)' : ', trunking'}. Group numbers are locally significant.`,
          `Without EtherChannel, STP would block all but one link. Build SW1's side.`,
        ],
        devices: [SW1, SW2],
        links: mine.map((p, k) => wire('SW1', p, 'SW2', theirs[k])),
        objectives: objs,
      });
    },
  },

  // ======================= 2.5 STP: root, Rapid PVST+, PortFast & guards =======================
  {
    id: 'stp-toolkit',
    tier: 'exam',
    topic: '2.5',
    title: 'Rapid PVST+: root election, PortFast & guards',
    note: 'study/ccna/day-22-rapid-stp/rapid-stp',
    generate(seed) {
      const r = makeRng(seed);
      const [v] = vlanIds(r, 1);
      const sw2Pri = r.pick([4096, 8192, 16384, 24576, 28672]);
      const explicit = r.chance(0.5) ? r.pick([0, 4096, 8192, 12288].filter((p) => p < sw2Pri)) : null;
      const cross = r.chance(0.5);
      const edge = r.pick(SW_FA.slice(0, 10));
      const globalPf = r.chance(0.35);
      const SW1 = mlswitch('SW1');
      const SW2 = mlswitch('SW2');
      for (const sw of [SW1, SW2]) addVlan(sw, v);
      SW2.stpPri[v] = sw2Pri;
      SW2.stpMode = 'rapid-pvst';
      for (const p of ['GigabitEthernet0/1', 'GigabitEthernet0/2']) {
        trunkPort(SW1, p);
        trunkPort(SW2, p);
      }
      stub(SW1, edge);
      accessPort(SW1, edge, v);
      // SW1 G0/1 ↔ SW2 G0/(1|2): with SW1 as root, SW2's root port is the one facing SW1's lower port (G0/1)
      const sw2Root = cross ? 'GigabitEthernet0/2' : 'GigabitEthernet0/1';
      const sw2Alt = cross ? 'GigabitEthernet0/1' : 'GigabitEthernet0/2';
      const objs = [
        obj('SW1: run Rapid PVST+ (802.1w per VLAN) like SW2', ['enable', 'configure terminal', 'spanning-tree mode rapid-pvst'], (d) => d.SW1.stpMode === 'rapid-pvst'),
        obj(
          explicit === null
            ? `SW1: win the root election for VLAN ${v} using the root-primary macro`
            : `SW1: win the root election for VLAN ${v} by setting an explicit bridge priority of ${explicit}`,
          [explicit === null ? `spanning-tree vlan ${v} root primary` : `spanning-tree vlan ${v} priority ${explicit}`, 'do show spanning-tree vlan ' + v],
          (d, sim) => rootIs(d, sim, v, 'SW1') && (explicit === null || d.SW1.stpPri[v] === explicit),
          `SW2's priority is ${sw2Pri} (+${v} sys-id-ext). Lowest bridge ID wins: priority first, then MAC. Priorities go in steps of 4096. "root primary" picks 24576 — or 4096 below the current root if that's already lower.`,
        ),
        globalPf
          ? obj(
              'SW1: make EVERY access port an edge port with BPDU Guard, using the global defaults',
              ['spanning-tree portfast default', 'spanning-tree portfast bpduguard default'],
              (d) => !!d.SW1.portfastDefault && !!d.SW1.bpduguardDefault,
              'The global forms apply to all access ports (PortFast) / all PortFast ports (BPDU Guard).',
            )
          : obj(
              `SW1: ${disp(edge)} serves a single PC — skip listening/learning, and err-disable it if a switch is ever plugged in`,
              [`interface ${sh(edge)}`, 'spanning-tree portfast', 'spanning-tree bpduguard enable'],
              (d) => !!iface(d, 'SW1', edge)?.portfast && !!iface(d, 'SW1', edge)?.bpduguard,
              'PortFast = edge port, straight to forwarding. BPDU Guard = err-disable on any received BPDU.',
            ),
        obj(
          `SW2: with SW1 now root, find SW2's Alternate (blocking) port for VLAN ${v} and enable Loop Guard on it`,
          ['show spanning-tree vlan ' + v, 'configure terminal', `interface ${sh(sw2Alt)}`, 'spanning-tree guard loop'],
          (d, sim) => {
            const view = stpView(W(d, sim), 'SW2', v);
            const alt = view?.ports.find((p) => p.role === 'Altn')?.name;
            return !!alt && !!iface(d, 'SW2', alt)?.loopguard;
          },
          `Read "show spanning-tree" on SW2: Role column Root/Desg/Altn. Both uplinks cost the same, so SW2 picks the one connected to SW1's LOWER port ID as its root port. (Here: root port ${disp(sw2Root)}.)`,
        ),
        obj(
          `SW1: protect the root role — Root Guard on both uplinks to SW2`,
          ['enable', 'configure terminal', 'interface range g0/1 - 2', 'spanning-tree guard root'],
          (d) => ['GigabitEthernet0/1', 'GigabitEthernet0/2'].every((p) => !!iface(d, 'SW1', p)?.rootguard),
          'Root Guard goes on DESIGNATED ports that should never lead toward the root — i.e. the root bridge\'s downlinks.',
        ),
      ];
      return lab({
        defId: 'stp-toolkit', topic: '2.5', title: 'Rapid PVST+: root election, PortFast & guards', seed,
        description: [
          `SW1 and SW2 are joined by two trunks (SW1 G0/1 ↔ SW2 ${disp(cross ? 'GigabitEthernet0/2' : 'GigabitEthernet0/1')}, SW1 G0/2 ↔ SW2 ${disp(cross ? 'GigabitEthernet0/1' : 'GigabitEthernet0/2')}) — a loop STP must break.`,
          `SW2 currently wins the election for VLAN ${v} (priority ${sw2Pri}). Make SW1 the root, then harden the edge.`,
          'Use "show spanning-tree" on both switches as you go — the roles change live.',
        ],
        devices: [SW1, SW2],
        links: [wire('SW1', 'GigabitEthernet0/1', 'SW2', cross ? 'GigabitEthernet0/2' : 'GigabitEthernet0/1'), wire('SW1', 'GigabitEthernet0/2', 'SW2', cross ? 'GigabitEthernet0/1' : 'GigabitEthernet0/2')],
        objectives: objs,
      });
    },
  },

  // ======================= 3.3 Static routing (IPv4 + IPv6) =======================
  {
    id: 'static-routes',
    tier: 'exam',
    topic: '3.3',
    title: 'IPv4 & IPv6 static routes (network, host, floating)',
    note: 'study/ccna/day-11-static-routing/static-routing',
    generate(seed) {
      const r = makeRng(seed);
      const [lan1, lan2] = subnets(r, 24, 2, '172');
      const p1 = randNet(r, 30, '10');
      let backup = randNet(r, 30, '10');
      if (backup === p1) backup = intIp(ipInt(p1) + 4);
      const server = `${r.int(1, 223)}.${r.int(0, 255)}.${r.int(0, 255)}.${r.int(1, 254)}`;
      const form = r.pick(['next-hop', 'exit-interface', 'fully specified'] as const);
      const ad = r.pick([5, 10, 50, 120, 200, 250]);
      const v6g = r.int(1, 0xfff).toString(16);
      const R1 = router('R1');
      const R2 = router('R2');
      setIp(R1, 'GigabitEthernet0/0', hostN(lan1, 1), '255.255.255.0');
      setIp(R1, 'GigabitEthernet0/1', hostN(p1, 1), '255.255.255.252');
      setIp(R1, 'GigabitEthernet0/2', hostN(backup, 1), '255.255.255.252');
      setIp(R2, 'GigabitEthernet0/0', hostN(lan2, 1), '255.255.255.0');
      setIp(R2, 'GigabitEthernet0/1', hostN(p1, 2), '255.255.255.252');
      setIp(R2, 'GigabitEthernet0/2', hostN(backup, 2), '255.255.255.252');
      R2.interfaces['Loopback0'] = { ...router('x').interfaces['GigabitEthernet0/0'], name: 'Loopback0', shutdown: false, ip: { addr: server, mask: '255.255.255.255' } };
      R2.staticRoutes.push({ net: lan1, mask: '255.255.255.0', via: hostN(p1, 1) }, { net: lan1, mask: '255.255.255.0', via: hostN(backup, 1), ad: 200 });
      R1.interfaces['GigabitEthernet0/1'].ipv6.push(`2001:db8:${v6g}:12::1/64`);
      R2.interfaces['GigabitEthernet0/1'].ipv6.push(`2001:db8:${v6g}:12::2/64`);
      R2.interfaces['GigabitEthernet0/1'].ipv6LinkLocal = 'FE80::2';
      R1.ipv6UnicastRouting = true;
      const PC1 = makePc('PC1', hostN(lan1, 10), '255.255.255.0', hostN(lan1, 1));
      const PC2 = makePc('PC2', hostN(lan2, 10), '255.255.255.0', hostN(lan2, 1));
      const nh = hostN(p1, 2);
      const routeHint =
        form === 'next-hop'
          ? `ip route ${lan2} 255.255.255.0 ${nh}`
          : form === 'exit-interface'
            ? `ip route ${lan2} 255.255.255.0 g0/1`
            : `ip route ${lan2} 255.255.255.0 g0/1 ${nh}`;
      const v6ll = r.chance(0.5);
      const objs = [
        obj(
          `R1: static route to PC2's LAN ${lan2}/24 over the primary link — ${form === 'next-hop' ? 'using the next-hop address' : form === 'exit-interface' ? 'using only the exit interface' : 'fully specified (exit interface AND next hop)'}`,
          ['enable', 'configure terminal', routeHint],
          (d) =>
            d.R1.staticRoutes.some((s) => s.net === lan2 && s.mask === '255.255.255.0' && !s.ad &&
              (form === 'next-hop' ? s.via === nh && !s.iface : form === 'exit-interface' ? s.via === 'GigabitEthernet0/1' : s.iface === 'GigabitEthernet0/1' && s.via === nh)),
          'ip route <network> <mask> <next-hop | exit-interface | exit-interface next-hop>. The network must be the network address, not a host in it.',
        ),
        obj(
          `R1: host route to the server ${server} (R2's loopback) via the primary link's next hop`,
          [`ip route ${server} 255.255.255.255 ${nh}`],
          (d) => d.R1.staticRoutes.some((s) => s.net === server && s.mask === '255.255.255.255' && (s.via === nh || s.via === 'GigabitEthernet0/1' || s.iface === 'GigabitEthernet0/1')),
          'A host route is a /32: mask 255.255.255.255.',
        ),
        obj(
          `R1: floating static backup to ${lan2}/24 via the backup link (next hop ${hostN(backup, 2)}), administrative distance ${ad}`,
          [`ip route ${lan2} 255.255.255.0 ${hostN(backup, 2)} ${ad}`],
          (d) => d.R1.staticRoutes.some((s) => s.net === lan2 && s.mask === '255.255.255.0' && s.via === hostN(backup, 2) && s.ad === ad),
          'A floating static has a HIGHER AD than the primary (static = 1), so it stays out of the routing table until the primary disappears.',
        ),
        obj(
          v6ll
            ? `R1: IPv6 default route toward R2's link-local FE80::2 on G0/1`
            : `R1: IPv6 default route via R2's global address 2001:DB8:${v6g.toUpperCase()}:12::2`,
          [v6ll ? 'ipv6 route ::/0 g0/1 fe80::2' : `ipv6 route ::/0 2001:db8:${v6g}:12::2`],
          (d) => d.R1.ipv6Routes.some((x) => x.prefix === '::/0' && (v6ll ? x.via === 'fe80::2' && x.iface === 'GigabitEthernet0/1' : v6Compress(v6Expand(x.via) ?? [0]) === v6Compress(v6Expand(`2001:db8:${v6g}:12::2`)!))),
          v6ll ? 'A link-local next hop is only unique per link, so IOS requires the exit interface too: ipv6 route ::/0 g0/1 FE80::2.' : '::/0 is the IPv6 default route.',
        ),
        obj(`PC1: verify — ping PC2 (${hostN(lan2, 10)})`, [`ping ${hostN(lan2, 10)}`], (_d, sim) => pinged(sim, 'PC1', hostN(lan2, 10), true)),
        obj(
          'R1: prove the floating route — shut G0/1, then ping PC2 again from R1 (it must succeed over G0/2)',
          ['configure terminal', 'interface g0/1', 'shutdown', 'end', `ping ${hostN(lan2, 10)}`],
          (_d, sim) => pinged(sim, 'R1', hostN(lan2, 10), true, 'GigabitEthernet0/2'),
          'When G0/1 goes down, its connected and static routes are withdrawn and the floating static (higher AD) takes over. Check "show ip route" before and after.',
        ),
      ];
      return lab({
        defId: 'static-routes', topic: '3.3', title: 'IPv4 & IPv6 static routes (network, host, floating)', seed,
        description: [
          `R1 (LAN ${lan1}/24) and R2 (LAN ${lan2}/24) are joined by a primary link (G0/1, ${p1}/30) and a backup link (G0/2, ${backup}/30).`,
          `R2 also hosts a server address ${server}/32 on Loopback0 and already routes back to R1's LAN.`,
          'Give R1 the routes. Verify with "show ip route" — notice which routes are actually installed.',
        ],
        devices: [R1, R2, PC1, PC2],
        links: [wire('R1', 'GigabitEthernet0/1', 'R2', 'GigabitEthernet0/1'), wire('R1', 'GigabitEthernet0/2', 'R2', 'GigabitEthernet0/2'), wire('PC1', PC_IF, 'R1', 'GigabitEthernet0/0'), wire('PC2', PC_IF, 'R2', 'GigabitEthernet0/0')],
        objectives: objs,
      });
    },
  },

  // ======================= 3.4 Single-area OSPFv2 =======================
  {
    id: 'ospf-single-area',
    tier: 'exam',
    topic: '3.4',
    title: 'Single-area OSPFv2 (adjacency, RID, passive, p2p / DR)',
    note: 'study/ccna/day-26-ospf-1/ospf-1',
    generate(seed) {
      const r = makeRng(seed);
      const broadcast = r.chance(0.4);
      const pid = r.int(1, 100);
      const pid2 = r.int(1, 100);
      const rid = `${r.int(1, 9)}.${r.int(1, 9)}.${r.int(1, 9)}.${r.int(1, 9)}`;
      const ifCmd = r.chance(0.35);
      const [lan1, lan2] = subnets(r, 24, 2, '192');
      const wan = broadcast ? randNet(r, 24, '10') : randNet(r, 30, '10');
      const wbits = broadcast ? 24 : 30;
      const wmask = maskOf(wbits);
      const wc = broadcast ? '0.0.0.255' : '0.0.0.3';
      const R1 = router('R1');
      const R2 = router('R2');
      setIp(R1, 'GigabitEthernet0/0', hostN(lan1, 1), '255.255.255.0');
      setIp(R1, 'GigabitEthernet0/1', hostN(wan, 1), wmask);
      setIp(R2, 'GigabitEthernet0/0', hostN(lan2, 1), '255.255.255.0');
      setIp(R2, 'GigabitEthernet0/1', hostN(wan, 2), wmask);
      R2.ospf = { pid: pid2, routerId: '2.2.2.2', networks: [{ ip: wan, wc, area: '0' }, { ip: lan2, wc: '0.0.0.255', area: '0' }], passive: ['GigabitEthernet0/0'], noPassive: [] };
      const PC1 = makePc('PC1', hostN(lan1, 10), '255.255.255.0', hostN(lan1, 1));
      const PC2 = makePc('PC2', hostN(lan2, 10), '255.255.255.0', hostN(lan2, 1));
      const devices = [R1, R2, PC1, PC2];
      const links = [wire('PC1', PC_IF, 'R1', 'GigabitEthernet0/0'), wire('PC2', PC_IF, 'R2', 'GigabitEthernet0/0')];
      let drGoal: 'win' | 'never' = 'win';
      if (broadcast) {
        const R3 = router('R3');
        setIp(R3, 'GigabitEthernet0/1', hostN(wan, 3), wmask);
        R3.ospf = { pid: 1, routerId: '3.3.3.3', networks: [{ ip: wan, wc, area: '0' }], passive: [], noPassive: [] };
        R2.interfaces['GigabitEthernet0/1'].ospfPriority = r.pick([1, 50, 100]);
        const SWX = mlswitch('SWX');
        devices.push(R3, SWX);
        links.push(wire('R1', 'GigabitEthernet0/1', 'SWX', 'FastEthernet0/1'), wire('R2', 'GigabitEthernet0/1', 'SWX', 'FastEthernet0/2'), wire('R3', 'GigabitEthernet0/1', 'SWX', 'FastEthernet0/3'));
        drGoal = r.pick(['win', 'never'] as const);
      } else {
        R2.interfaces['GigabitEthernet0/1'].ospfNetType = 'point-to-point';
        links.push(wire('R1', 'GigabitEthernet0/1', 'R2', 'GigabitEthernet0/1'));
      }
      const enableHints = ifCmd
        ? ['interface g0/1', `ip ospf ${pid} area 0`, 'interface g0/0', `ip ospf ${pid} area 0`]
        : [`network ${wan} ${wc} area 0`, `network ${lan1} 0.0.0.255 area 0`];
      const objs = [
        obj(`R1: start OSPF process ${pid} with router ID ${rid}`, ['enable', 'configure terminal', `router ospf ${pid}`, `router-id ${rid}`], (d) => d.R1.ospf?.pid === pid && d.R1.ospf.routerId === rid, 'Process IDs are locally significant — they don\'t have to match R2\'s. Set the RID before neighbors form (otherwise "clear ip ospf process").'),
        obj(
          `R1: run OSPF area 0 on BOTH the transit link (G0/1) and the LAN (G0/0)${ifCmd ? ' — enable it with interface commands, not network statements' : ''}`,
          enableHints,
          (d, sim) => ospfOn(d, sim, 'R1', 'GigabitEthernet0/1') && ospfOn(d, sim, 'R1', 'GigabitEthernet0/0') && (!ifCmd || !!iface(d, 'R1', 'GigabitEthernet0/1')?.ospf),
          ifCmd ? '"ip ospf <pid> area <area>" under the interface.' : `network <address> <WILDCARD> area 0. The wildcard is the inverse mask: /${wbits} → ${wc}. Any wildcard that matches the interface IP works.`,
        ),
        obj('R1: the LAN has no OSPF routers — stop hellos on G0/0 but keep advertising its subnet', [...(ifCmd ? ['exit', `router ospf ${pid}`] : []), 'passive-interface g0/0'], (d) => !!d.R1.ospf && (d.R1.ospf.passiveDefault ? !d.R1.ospf.noPassive.includes('GigabitEthernet0/0') : d.R1.ospf.passive.includes('GigabitEthernet0/0'))),
        ...(broadcast
          ? [
              obj(
                drGoal === 'win'
                  ? 'R1: become the DR on the shared transit LAN, whatever the other routers\' priorities are'
                  : 'R1: never become DR or BDR on the shared transit LAN',
                ['interface g0/1', `ip ospf priority ${drGoal === 'win' ? 255 : 0}`],
                (d, sim) => {
                  const roles = ospfSegmentRoles(W(d, sim), d.R1, d.R1.interfaces['GigabitEthernet0/1']);
                  return drGoal === 'win' ? roles.state === 'DR' && ospfFull(d, sim, 'R1', 'R2') : d.R1.interfaces['GigabitEthernet0/1'].ospfPriority === 0;
                },
                'DR election: highest interface priority (0 = never), then highest RID. It is NOT preemptive in real IOS — a new DR needs the old one to go away (clear ip ospf process).',
              ),
            ]
          : [
              obj(
                'R1: match R2\'s network type on the /30 link (point-to-point: no DR/BDR election)',
                ['interface g0/1', 'ip ospf network point-to-point'],
                (d) => d.R1.interfaces['GigabitEthernet0/1'].ospfNetType === 'point-to-point',
                'Ethernet defaults to broadcast (DR/BDR). On a 2-router link, point-to-point skips the election and the wait timer.',
              ),
            ]),
        obj('R1: verify — the adjacency with R2 reaches FULL', ['do show ip ospf neighbor'], (d, sim) => ospfFull(d, sim, 'R1', 'R2'), 'No adjacency? Compare both sides: area, subnet/mask, hello/dead timers, passive-interface, duplicate router IDs.'),
        obj(`R1: verify — R2's LAN ${lan2}/24 appears as an OSPF (O) route`, ['do show ip route ospf'], (d, sim) => hasRoute(d, sim, 'R1', lan2, 24, 'O')),
        obj(`PC1: ping PC2 (${hostN(lan2, 10)})`, [`ping ${hostN(lan2, 10)}`], (_d, sim) => pinged(sim, 'PC1', hostN(lan2, 10), true)),
      ];
      return lab({
        defId: 'ospf-single-area', topic: '3.4', title: 'Single-area OSPFv2 (adjacency, RID, passive, p2p / DR)', seed,
        description: [
          broadcast
            ? `R1, R2 and R3 share a transit LAN ${wan}/24 through SWX. R2 (RID 2.2.2.2) and R3 (3.3.3.3) already run OSPF area 0.`
            : `R1 and R2 share a /30 transit link ${wan}/30 (G0/1). R2 (RID 2.2.2.2, process ${pid2}) already runs OSPF area 0 as point-to-point.`,
          `R1's LAN is ${lan1}/24 on G0/0; R2's LAN is ${lan2}/24.`,
          'Bring R1 into OSPF. Watch for the %OSPF-5-ADJCHG message when the neighbor comes up.',
        ],
        devices,
        links,
        objectives: objs,
      });
    },
  },

  // ======================= 3.4 OSPF tuning =======================
  {
    id: 'ospf-tuning',
    tier: 'exam',
    topic: '3.4',
    title: 'OSPF cost, reference bandwidth & timers',
    note: 'study/ccna/day-27-ospf-2/ospf-2',
    generate(seed) {
      const r = makeRng(seed);
      const wan = randNet(r, 30, '10');
      const lan = randNet(r, 24, '192');
      const hello = r.pick([2, 5, 15, 20]);
      const dead = hello * 4;
      const cost = r.pick([10, 15, 25, 50, 100]);
      const refbw = r.pick([1000, 10000, 100000]);
      const R1 = router('R1');
      const R2 = router('R2');
      setIp(R1, 'GigabitEthernet0/1', hostN(wan, 1), '255.255.255.252');
      setIp(R1, 'GigabitEthernet0/0', hostN(lan, 1), '255.255.255.0');
      stub(R1, 'GigabitEthernet0/0');
      setIp(R2, 'GigabitEthernet0/1', hostN(wan, 2), '255.255.255.252');
      R1.ospf = { pid: 1, routerId: '1.1.1.1', networks: [{ ip: '0.0.0.0', wc: '255.255.255.255', area: '0' }], passive: [], noPassive: [] };
      R2.ospf = { pid: 1, routerId: '2.2.2.2', networks: [{ ip: wan, wc: '0.0.0.3', area: '0' }], passive: [], noPassive: [] };
      R2.interfaces['GigabitEthernet0/1'].ospfHello = hello;
      R2.interfaces['GigabitEthernet0/1'].ospfDead = dead;
      R2.ospfRefBw = refbw;
      const objs = [
        obj(
          'R1: R2 changed its hello/dead timers and the adjacency dropped. Find R2\'s timers and match them on G0/1',
          ['enable', 'show ip ospf neighbor', 'configure terminal', 'interface g0/1', `ip ospf hello-interval ${hello}`, `ip ospf dead-interval ${dead}`],
          (d, sim) => ospfFull(d, sim, 'R1', 'R2'),
          'Hello and dead intervals must match exactly or neighbors never form. "show ip ospf interface g0/1" on R2 shows its timers.',
        ),
        obj(
          `R1: use the same reference bandwidth as R2 (find it with "show ip ospf" on R2) so 1G and faster links get distinct costs`,
          ['exit', 'router ospf 1', `auto-cost reference-bandwidth ${refbw}`],
          (d) => d.R1.ospfRefBw === refbw,
          'Default reference bandwidth is 100 Mbps → every link ≥100M costs 1. Cost = reference ÷ interface bandwidth. Keep it identical on every router.',
        ),
        obj(`R1: override the LAN interface G0/0's OSPF cost to ${cost}`, ['interface g0/0', `ip ospf cost ${cost}`], (d) => d.R1.interfaces['GigabitEthernet0/0'].ospfCost === cost, '"ip ospf cost" overrides the bandwidth-based calculation on that interface.'),
        obj('R1: the LAN has no OSPF neighbors — make G0/0 passive', ['router ospf 1', 'passive-interface g0/0'], (d) => !!d.R1.ospf?.passive.includes('GigabitEthernet0/0') || (!!d.R1.ospf?.passiveDefault && !d.R1.ospf.noPassive.includes('GigabitEthernet0/0'))),
        obj(`R2: verify — the route to ${lan}/24 shows the new metric (${cost + Math.max(1, Math.floor((refbw * 1000) / 1000000))})`, ['enable', 'show ip route ospf'], (d, sim) => hasRoute(d, sim, 'R2', lan, 24, 'O')),
      ];
      return lab({
        defId: 'ospf-tuning', topic: '3.4', title: 'OSPF cost, reference bandwidth & timers', seed,
        description: [
          `R1 and R2 run OSPF on ${wan}/30. R1 advertises its LAN ${lan}/24.`,
          'The R2 admin tuned their side and broke the adjacency. Investigate from R2\'s console (read-only), then fix and tune R1.',
        ],
        devices: [R1, R2],
        links: [wire('R1', 'GigabitEthernet0/1', 'R2', 'GigabitEthernet0/1')],
        objectives: objs,
      });
    },
  },

  // ======================= 4.1 NAT =======================
  {
    id: 'nat',
    tier: 'exam',
    topic: '4.1',
    title: 'Inside source NAT: static, pool & PAT',
    generate(seed) {
      const r = makeRng(seed);
      const variant = r.pick(['static+pat-pool', 'pool', 'pat-interface'] as const);
      const lanNet = randNet(r, 24, r.pick(['10', '172', '192'] as const));
      const pcIp = hostN(lanNet, r.int(10, 50));
      const pc2Ip = hostN(lanNet, r.int(51, 99));
      const pub = `203.0.113`;
      const pcPub = `${pub}.${r.int(3, 9)}`;
      const poolStart = `${pub}.${r.int(10, 20)}`;
      const poolEnd = intIp(ipInt(poolStart) + r.int(3, 8));
      const poolName = r.pick(['WAN-POOL', 'NAT-POOL', 'PUBLIC', 'INET']);
      const aclNum = String(r.int(1, 99));
      const srvIp = `198.51.100.${r.int(10, 200)}`;
      const R1 = router('R1');
      setIp(R1, 'GigabitEthernet0/0', hostN(lanNet, 1), '255.255.255.0');
      setIp(R1, 'GigabitEthernet0/1', `${pub}.2`, '255.255.255.0');
      R1.staticRoutes.push({ net: '0.0.0.0', mask: '0.0.0.0', via: `${pub}.1` });
      const ISP = router('ISP');
      setIp(ISP, 'GigabitEthernet0/0', `${pub}.1`, '255.255.255.0');
      setIp(ISP, 'GigabitEthernet0/1', '198.51.100.1', '255.255.255.0');
      const PC1 = makePc('PC1', pcIp, '255.255.255.0', hostN(lanNet, 1));
      const PC2 = makePc('PC2', pc2Ip, '255.255.255.0', hostN(lanNet, 1));
      const SRV = makePc('SERVER', srvIp, '255.255.255.0', '198.51.100.1');
      const SWL = mlswitch('SWL');
      const wcNet = `${lanNet} 0.0.0.255`;
      const objs = [
        obj(`PC1: prove the problem first — ping the server ${srvIp} and watch it FAIL (private source, no NAT yet)`, [`ping ${srvIp}`], (_d, sim) => pinged(sim, 'PC1', srvIp, false), 'The ISP has no route back to RFC 1918 space, so the echo reply has nowhere to go.'),
        obj('R1: mark the inside and outside interfaces', ['enable', 'configure terminal', 'interface g0/0', 'ip nat inside', 'interface g0/1', 'ip nat outside'], (d) => !!iface(d, 'R1', 'GigabitEthernet0/0')?.natInside && !!iface(d, 'R1', 'GigabitEthernet0/1')?.natOutside),
        ...(variant === 'static+pat-pool'
          ? [obj(`R1: PC1 must ALWAYS appear as ${pcPub} (one-to-one, permanent)`, ['exit', `ip nat inside source static ${pcIp} ${pcPub}`], (d) => d.R1.nat.statics.some((s) => s.local === pcIp && s.global === pcPub), 'Static NAT: ip nat inside source static <inside-local> <inside-global>.')]
          : []),
        obj(`R1: standard ACL ${aclNum} identifies the inside LAN ${lanNet}/24`, [...(variant === 'static+pat-pool' ? [] : ['exit']), `access-list ${aclNum} permit ${wcNet}`], (d) => aclRaws(d, 'R1', aclNum).includes(`permit ${wcNet}`)),
        ...(variant === 'pat-interface'
          ? [
              obj(
                'R1: everyone else shares G0/1\'s own address (PAT / overload on the interface)',
                [`ip nat inside source list ${aclNum} interface g0/1 overload`],
                (d) => d.R1.nat.dynamic.some((x) => x.acl === aclNum && x.iface === 'GigabitEthernet0/1' && x.overload),
                'The classic home-router setup: no pool, translate to the outside interface address, overload = port numbers.',
              ),
            ]
          : [
              obj(`R1: pool ${poolName} = ${poolStart} – ${poolEnd}, mask 255.255.255.0`, [`ip nat pool ${poolName} ${poolStart} ${poolEnd} netmask 255.255.255.0`], (d) => {
                const p = d.R1.nat.pools[poolName];
                return p?.start === poolStart && p.end === poolEnd && p.mask === '255.255.255.0';
              }),
              obj(
                variant === 'pool' ? `R1: dynamic NAT (one-to-one from the pool, NO overload) for ACL ${aclNum}` : `R1: PAT for ACL ${aclNum} using the pool (overload)`,
                [`ip nat inside source list ${aclNum} pool ${poolName}${variant === 'pool' ? '' : ' overload'}`],
                (d) => d.R1.nat.dynamic.some((x) => x.acl === aclNum && x.pool === poolName && x.overload === (variant !== 'pool')),
                'Without "overload" each inside host needs its own pool address; with it, hosts share addresses using ports (PAT).',
              ),
            ]),
        obj(`PC2: verify — ping the server ${srvIp} and SUCCEED`, [`ping ${srvIp}`], (_d, sim) => pinged(sim, 'PC2', srvIp, true)),
        obj('R1: verify — a translation for PC2 shows in "show ip nat translations"', ['do show ip nat translations'], (d) => (d.R1.natXlate ?? []).some((x) => x.il.split(':')[0] === pc2Ip)),
      ];
      // the PC2 ping objective must run from PC2 and the verify from R1
      return lab({
        defId: 'nat', topic: '4.1', title: 'Inside source NAT: static, pool & PAT', seed,
        description: [
          `LAN ${lanNet}/24 (PC1 ${pcIp}, PC2 ${pc2Ip}) sits behind R1. R1 has a default route to the ISP; the ISP has NO route back to private space.`,
          variant === 'pat-interface'
            ? 'No public pool was bought — share R1\'s outside address.'
            : `The ISP assigned ${poolStart}–${poolEnd}${variant === 'static+pat-pool' ? ` plus ${pcPub} for PC1` : ''}.`,
          'Prove the failure, configure NAT, prove the fix.',
        ],
        devices: [R1, ISP, PC1, PC2, SRV, SWL],
        links: [wire('PC1', PC_IF, 'SWL', 'FastEthernet0/1'), wire('PC2', PC_IF, 'SWL', 'FastEthernet0/2'), wire('SWL', 'GigabitEthernet0/1', 'R1', 'GigabitEthernet0/0'), wire('R1', 'GigabitEthernet0/1', 'ISP', 'GigabitEthernet0/0'), wire('ISP', 'GigabitEthernet0/1', 'SERVER', PC_IF)],
        objectives: objs,
      });
    },
  },

  // ======================= 4.2 NTP =======================
  {
    id: 'ntp',
    tier: 'exam',
    topic: '4.2',
    title: 'NTP client & server',
    note: 'study/ccna/day-37-ntp/network-time-protocol',
    generate(seed) {
      const r = makeRng(seed);
      const link = randNet(r, 30, '10');
      const stratum = r.pick([2, 3, 4, 5]);
      const backup = `10.${r.int(0, 255)}.${r.int(0, 255)}.${r.int(1, 254)}`;
      const tz = r.pick([['EST', -5], ['CST', -6], ['PST', -8], ['GMT', 0], ['CET', 1]] as const);
      const R1 = router('R1');
      const R2 = router('R2');
      R2.name = 'TIME-RTR';
      setIp(R1, 'GigabitEthernet0/0', hostN(link, 1), '255.255.255.252');
      setIp(R2, 'GigabitEthernet0/0', hostN(link, 2), '255.255.255.252');
      const objs = [
        { ...obj(`TIME-RTR: act as an authoritative NTP server at stratum ${stratum}`, ['enable', 'configure terminal', `ntp master ${stratum}`], (d) => d.R2.ntp.master === stratum, '"ntp master" makes the router serve its own clock. Its clients sync one stratum below it.'), dev: 'R2' },
        obj(`R1: sync to TIME-RTR (${hostN(link, 2)}) as the preferred server`, ['enable', 'configure terminal', `ntp server ${hostN(link, 2)} prefer`], (d) => d.R1.ntp.servers.some((s) => s.ip === hostN(link, 2) && s.prefer)),
        obj(`R1: add ${backup} as a backup NTP server`, [`ntp server ${backup}`], (d) => d.R1.ntp.servers.some((s) => s.ip === backup && !s.prefer)),
        obj(`R1: set the timezone to ${tz[0]} (UTC${tz[1] >= 0 ? '+' : ''}${tz[1]}) and keep the hardware calendar updated from NTP`, [`clock timezone ${tz[0]} ${tz[1]}`, 'ntp update-calendar'], (d) => d.R1.clockTimezone === `${tz[0]} ${tz[1]}` && !!d.R1.ntpUpdateCalendar),
        obj('R1: verify with "show ntp associations" — the * marks the system peer', ['do show ntp associations'], (d) => d.R1.ntp.servers.length >= 2),
      ];
      return lab({
        defId: 'ntp', topic: '4.2', title: 'NTP client & server', seed,
        description: [`TIME-RTR (R2) will be the site's time source; R1 is a client on ${link}/30.`, 'Configure both, then verify. (Clocks must agree for logs, certificates and AAA.)'],
        devices: [R1, R2],
        links: [wire('R1', 'GigabitEthernet0/0', 'R2', 'GigabitEthernet0/0')],
        objectives: objs,
      });
    },
  },

  // ======================= 4.6 DHCP client & relay =======================
  {
    id: 'dhcp',
    tier: 'exam',
    topic: '4.6',
    title: 'DHCP client & relay (ip helper-address)',
    note: 'study/ccna/day-39-dhcp/dhcp',
    generate(seed) {
      const r = makeRng(seed);
      const [userNet, srvNet] = subnets(r, 24, 2);
      const wan = `203.0.113.0`;
      const R2 = router('R2');
      const SRV = router('SRV');
      SRV.name = 'DHCP-SRV';
      const ISP = router('ISP');
      setIp(R2, 'GigabitEthernet0/0', hostN(userNet, 1), '255.255.255.0');
      setIp(R2, 'GigabitEthernet0/1', hostN(srvNet, 1), '255.255.255.0');
      setIp(SRV, 'GigabitEthernet0/0', hostN(srvNet, 10), '255.255.255.0');
      SRV.staticRoutes.push({ net: userNet, mask: '255.255.255.0', via: hostN(srvNet, 1) });
      SRV.dhcpServer.pools['USERS'] = { network: { net: userNet, mask: '255.255.255.0' }, defaultRouter: hostN(userNet, 1), dnsServer: '8.8.8.8' };
      SRV.dhcpServer.excluded.push({ low: hostN(userNet, 1), high: hostN(userNet, 9) });
      setIp(ISP, 'GigabitEthernet0/0', `${hostN(wan, 1)}`, '255.255.255.0');
      ISP.dhcpServer.pools['CUSTOMERS'] = { network: { net: wan, mask: '255.255.255.0' }, defaultRouter: hostN(wan, 1) };
      ISP.dhcpServer.excluded.push({ low: hostN(wan, 1), high: hostN(wan, 49) });
      const R1 = router('R1');
      const PC1 = makePc('PC1', '0.0.0.0', '0.0.0.0');
      PC1.interfaces[PC_IF].ip = undefined;
      PC1.interfaces[PC_IF].dhcp = true;
      const SWU = mlswitch('SWU');
      const objs = [
        obj(
          `R2: relay the DHCP broadcasts on the user LAN (G0/0) to DHCP-SRV at ${hostN(srvNet, 10)}`,
          ['enable', 'configure terminal', 'interface g0/0', `ip helper-address ${hostN(srvNet, 10)}`],
          (d) => !!iface(d, 'R2', 'GigabitEthernet0/0')?.helpers.includes(hostN(srvNet, 10)),
          'Routers don\'t forward broadcasts. "ip helper-address" goes on the interface where the CLIENTS are, pointing at the server.',
        ),
        obj('PC1: get an address via DHCP ("ipconfig /renew") — it must come from the USERS pool', ['ipconfig /renew'], (d) => {
          const ip = d.PC1.interfaces[PC_IF].ip?.addr;
          return !!ip && ip.startsWith(userNet.split('.').slice(0, 3).join('.')) && d.PC1.defaultGateway === hostN(userNet, 1);
        }, 'DORA: Discover (broadcast) → Offer → Request → Ack. The relay turns the broadcast into a unicast to the server, adding its own interface IP (giaddr) so the server picks the right pool.'),
        obj(
          'R1: its G0/0 uplink to the ISP gets its address by DHCP — configure it and bring it up',
          ['enable', 'configure terminal', 'interface g0/0', 'ip address dhcp', 'no shutdown'],
          (d) => !!iface(d, 'R1', 'GigabitEthernet0/0')?.dhcp && !!iface(d, 'R1', 'GigabitEthernet0/0')?.ip,
          'Watch for %DHCP-6-ADDRESS_ASSIGN. The router also installs a default route from the DHCP-supplied gateway.',
        ),
      ];
      return lab({
        defId: 'dhcp', topic: '4.6', title: 'DHCP client & relay (ip helper-address)', seed,
        description: [
          `Users on ${userNet}/24 (behind R2 G0/0) need addresses from DHCP-SRV in the server subnet ${srvNet}/24 — a different subnet.`,
          'Separately, R1 is a branch router whose ISP hands out WAN addresses by DHCP.',
          'DHCP-SRV and the ISP are already configured.',
        ],
        devices: [R2, PC1, SWU, SRV, R1, ISP],
        links: [wire('PC1', PC_IF, 'SWU', 'FastEthernet0/1'), wire('SWU', 'GigabitEthernet0/1', 'R2', 'GigabitEthernet0/0'), wire('R2', 'GigabitEthernet0/1', 'SRV', 'GigabitEthernet0/0'), wire('R1', 'GigabitEthernet0/0', 'ISP', 'GigabitEthernet0/0')],
        objectives: objs,
      });
    },
  },

  // ======================= 4.8 SSH =======================
  {
    id: 'ssh',
    tier: 'exam',
    topic: '4.8',
    title: 'Remote management with SSH',
    note: 'study/ccna/day-42-ssh/ssh',
    generate(seed) {
      const r = makeRng(seed);
      const host = r.pick(SW_NAMES);
      const domain = r.pick(DOMAINS);
      const user = r.pick(USERS);
      const pass = labPassword(r);
      const bits = r.pick([1024, 2048]);
      const all16 = r.chance(0.5);
      const mgmt = randNet(r, 24, '10');
      const mv = r.pick([1, 99, 10, 100]);
      const SW1 = mlswitch('SW1');
      stub(SW1, 'GigabitEthernet0/1');
      if (mv !== 1) {
        addVlan(SW1, mv, 'MGMT');
        trunkPort(SW1, 'GigabitEthernet0/1');
      }
      const objs = [
        obj(`Management SVI: VLAN ${mv} with ${hostN(mgmt, 2)}/24, default gateway ${hostN(mgmt, 1)}`, ['enable', 'configure terminal', `interface vlan ${mv}`, `ip address ${hostN(mgmt, 2)} 255.255.255.0`, 'no shutdown', 'exit', `ip default-gateway ${hostN(mgmt, 1)}`], (d) => ipIs(iface(d, 'SW1', `Vlan${mv}`), hostN(mgmt, 2), '255.255.255.0') && iface(d, 'SW1', `Vlan${mv}`)?.shutdown === false && d.SW1.defaultGateway === hostN(mgmt, 1), 'A Layer 2 switch is managed through an SVI; with IP routing off it needs "ip default-gateway" to reach other subnets.'),
        obj(`Hostname ${host} and domain ${domain} (together they name the RSA key)`, [`hostname ${host}`, `ip domain-name ${domain}`], (d) => d.SW1.name === host && d.SW1.domainName === domain),
        obj(`Generate ${bits}-bit RSA keys`, ['crypto key generate rsa', String(bits)], (d) => d.SW1.rsaKeyBits === bits, 'SSH needs an RSA key pair; ≥768 bits for SSHv2. IOS asks "How many bits in the modulus".'),
        obj('Allow only SSH version 2', ['ip ssh version 2'], (d) => d.SW1.sshVersion === 2),
        obj(`Local account ${user} with a hashed password ${pass}`, [`username ${user} secret ${pass}`], (d) => d.SW1.users[user]?.secret === pass, '"secret" stores a hash; "password" stores plaintext (or weak type 7).'),
        obj(
          `VTY lines ${all16 ? '0–15' : '0–4'}: log in with the local account and accept SSH only`,
          [`line vty 0 ${all16 ? 15 : 4}`, 'login local', 'transport input ssh'],
          (d) => vtyAll(d.SW1, 0, all16 ? 15 : 4, (l) => !!l.loginLocal && l.transport === 'ssh'),
          '"login local" = use the username database. "transport input ssh" blocks Telnet.',
        ),
      ];
      return lab({
        defId: 'ssh', topic: '4.8', title: 'Remote management with SSH', seed,
        description: [
          `Prepare this switch for secure remote management as ${host}.${domain}.`,
          `Management lives in VLAN ${mv}${mv === 1 ? ' (still the default VLAN on this switch)' : ''}; Telnet must not be possible.`,
          'Verify with "show ip ssh" and "show running-config | section line vty".',
        ],
        devices: [SW1],
        objectives: objs,
      });
    },
  },

  // ======================= 5.3 Local passwords =======================
  {
    id: 'passwords',
    tier: 'exam',
    topic: '5.3',
    title: 'Device access control: local passwords',
    note: 'study/ccna/day-3-cli-intro/cli_intro',
    generate(seed) {
      const r = makeRng(seed);
      const [enPw, conPw, vtyPw] = labPasswords(r, 3);
      const timeout = r.pick([5, 10, 15]);
      const R1 = router('R1');
      R1.name = r.pick(R_NAMES);
      const objs = [
        obj(`Protect privileged EXEC with the hashed secret ${enPw}`, ['enable', 'configure terminal', `enable secret ${enPw}`], (d) => d.R1.enableSecret === enPw, '"enable secret" (hashed) always beats "enable password" (plaintext) if both exist.'),
        obj(`Console: require the password ${conPw} at login, and log idle sessions out after ${timeout} minutes`, ['line console 0', `password ${conPw}`, 'login', `exec-timeout ${timeout} 0`], (d) => d.R1.lines.console.password === conPw && !!d.R1.lines.console.login && d.R1.lines.console.execTimeout === `${timeout} 0`, 'A line password does nothing until "login" tells the line to ask for it.'),
        obj(`VTY 0–15: require the password ${vtyPw}`, ['line vty 0 15', `password ${vtyPw}`, 'login'], (d) => vtyAll(d.R1, 0, 15, (l) => l.password === vtyPw && !!l.login)),
        obj('No password may sit in the config in plaintext', ['exit', 'service password-encryption'], (d) => d.R1.svcPwdEnc, '"service password-encryption" turns line/user passwords into type 7 — weak, but not plaintext. Check "show running-config".'),
        obj(
          'Prove it: log out of the console and back in with the console password, then enter privileged mode with the secret',
          ['end', 'exit', '<Enter>', conPw, 'enable', enPw],
          (_d, sim) => loggedIn(sim, 'R1', 'console-login') && loggedIn(sim, 'R1', 'enable'),
          '"exit" from EXEC ends the console session. Press Enter, answer "Password:" (nothing echoes), then "enable".',
        ),
      ];
      return lab({
        defId: 'passwords', topic: '5.3', title: 'Device access control: local passwords', seed,
        description: [`Lock down ${R1.name}'s local access: privileged mode, the console, and the VTY lines.`, 'Then actually test the console login — on a real device you\'d rather find mistakes now than when you\'re locked out.'],
        devices: [R1],
        objectives: objs,
      });
    },
  },

  // ======================= 5.6 ACLs =======================
  {
    id: 'acls',
    tier: 'exam',
    topic: '5.6',
    title: 'Standard & extended ACLs (placement, editing)',
    note: 'study/ccna/day-35-extended-acl/extended-acl',
    generate(seed) {
      const r = makeRng(seed);
      const lan = randNet(r, 24, '192');
      const srvNet = randNet(r, 24, '10');
      const bad = hostN(lan, r.int(2, 50));
      const good = hostN(lan, r.int(51, 120));
      const srv = hostN(srvNet, r.int(2, 100));
      const named = r.chance(0.5);
      const stdId = named ? r.pick(['BLOCK-PC1', 'NO-INFECTED', 'STD-FILTER']) : String(r.int(1, 99));
      const extId = r.chance(0.5) ? r.pick(['WEB-ONLY', 'SRV-FILTER', 'DMZ-IN']) : String(r.int(100, 199));
      const ports = r.pick([[80, 443], [443], [80], [22, 443], [53, 443]]);
      const editVariant = r.chance(0.5);
      const R1 = router('R1');
      setIp(R1, 'GigabitEthernet0/0', hostN(lan, 1), '255.255.255.0');
      setIp(R1, 'GigabitEthernet0/1', hostN(srvNet, 1), '255.255.255.0');
      const mgmtHost = hostN(lan, r.int(121, 200));
      if (editVariant) {
        R1.acls['VTY-MGMT'] = { id: 'VTY-MGMT', type: 'standard', named: true, entries: [{ seq: 10, action: 'permit', raw: `permit host ${good}` }, { seq: 20, action: 'deny', raw: 'deny any' }] };
      }
      const SWX = mlswitch('SWX');
      const PC1 = makePc('PC1', bad, '255.255.255.0', hostN(lan, 1));
      const PC2 = makePc('PC2', good, '255.255.255.0', hostN(lan, 1));
      const SRV = makePc('SRV', srv, '255.255.255.0', hostN(srvNet, 1));
      const extEntries = [...ports.map((p) => `permit tcp any host ${srv} eq ${p}`), `permit icmp any host ${srv}`, `deny ip any host ${srv}`, 'permit ip any any'];
      const objs = [
        obj(
          `Standard ACL ${stdId}: deny PC1 (${bad}), permit everything else`,
          named ? ['enable', 'configure terminal', `ip access-list standard ${stdId}`, `deny host ${bad}`, 'permit any'] : ['enable', 'configure terminal', `access-list ${stdId} deny host ${bad}`, `access-list ${stdId} permit any`],
          (d) => {
            const e = aclRaws(d, 'R1', stdId);
            return e[0] === `deny host ${bad}` && e.length >= 2 && (e[1] === 'permit any' || e[1] === `permit ${lan} 0.0.0.255`);
          },
          'Every ACL ends with an invisible "deny any" — without a permit, it blocks everything. Order matters: first match wins.',
        ),
        obj(
          `Apply ${stdId} where standard ACLs belong: as close to the DESTINATION (the server) as possible`,
          [...(named ? ['exit'] : []), 'interface g0/1', `ip access-group ${stdId} out`],
          (d) => iface(d, 'R1', 'GigabitEthernet0/1')?.aclOut === stdId,
          'Standard ACLs only match the source, so put them near the destination (here: outbound on the server-facing port).',
        ),
        obj(
          `Extended ACL ${extId}: to ${srv} allow only TCP ${ports.join(' and ')} plus ping (ICMP); deny other IP to the server; allow all other traffic`,
          /^\d+$/.test(extId) ? ['exit', ...extEntries.map((e) => `access-list ${extId} ${e}`)] : ['exit', `ip access-list extended ${extId}`, ...extEntries],
          (d) => {
            const e = aclRaws(d, 'R1', extId);
            const mustBefore = (a: string, b: string) => e.indexOf(a) >= 0 && e.indexOf(a) < e.indexOf(b);
            return extEntries.every((x) => e.includes(x)) && extEntries.slice(0, -2).every((x) => mustBefore(x, `deny ip any host ${srv}`)) && mustBefore(`deny ip any host ${srv}`, 'permit ip any any');
          },
          'permit tcp any host <server> eq <port>. Put specific permits before the deny, and finish with "permit ip any any" or everything else dies.',
        ),
        obj(
          `Apply ${extId} where extended ACLs belong: as close to the SOURCE (the user LAN) as possible`,
          [...(/^\d+$/.test(extId) ? [] : ['exit']), 'interface g0/0', `ip access-group ${extId} in`],
          (d) => iface(d, 'R1', 'GigabitEthernet0/0')?.aclIn === extId,
          'Extended ACLs can match the destination too, so drop unwanted traffic early: inbound on the user-facing port.',
        ),
        ...(editVariant
          ? [
              obj(
                `ACL VTY-MGMT exists (10 permit PC2, 20 deny any). Insert a line with sequence number 15 permitting ${mgmtHost} — don't delete and retype the ACL`,
                ['exit', 'ip access-list standard VTY-MGMT', `15 permit host ${mgmtHost}`, 'do show access-lists VTY-MGMT'],
                (d) => {
                  const a = d.R1.acls['VTY-MGMT'];
                  return !!a && a.entries.findIndex((e) => e.raw === `permit host ${mgmtHost}`) === 1 && a.entries[2]?.raw === 'deny any';
                },
                'Named ACLs (and numbered ones edited via "ip access-list") accept a sequence number in front of the entry.',
              ),
              obj('Restrict SSH/Telnet into R1 to the hosts in VTY-MGMT', ['line vty 0 15', 'access-class VTY-MGMT in'], (d) => vtyAll(d.R1, 0, 15, (l) => l.accessClass === 'VTY-MGMT'), 'On VTY lines it\'s "access-class", not "ip access-group".'),
            ]
          : []),
        obj(`PC1: ping the server ${srv} — it must be BLOCKED`, [`ping ${srv}`], (_d, sim) => pinged(sim, 'PC1', srv, false)),
        obj(`PC2: ping the server ${srv} — it must SUCCEED`, [`ping ${srv}`], (_d, sim) => pinged(sim, 'PC2', srv, true)),
      ];
      return lab({
        defId: 'acls', topic: '5.6', title: 'Standard & extended ACLs (placement, editing)', seed,
        description: [
          `PC1 (${bad}) is compromised; PC2 (${good}) is fine. Both sit behind SWX on ${lan}/24 (R1 G0/0). The server ${srv} is behind G0/1.`,
          'Filter with one standard and one extended ACL, each in its textbook location. Then prove the result with pings.',
          'Check hit counters with "show access-lists" after pinging.',
        ],
        devices: [R1, SWX, PC1, PC2, SRV],
        links: [wire('PC1', PC_IF, 'SWX', 'FastEthernet0/1'), wire('PC2', PC_IF, 'SWX', 'FastEthernet0/2'), wire('SWX', 'GigabitEthernet0/1', 'R1', 'GigabitEthernet0/0'), wire('R1', 'GigabitEthernet0/1', 'SRV', PC_IF)],
        objectives: objs,
      });
    },
  },

  // ======================= 5.7 Layer 2 security =======================
  {
    id: 'l2-security',
    tier: 'exam',
    topic: '5.7',
    title: 'Port security, DHCP snooping & DAI',
    generate(seed) {
      const r = makeRng(seed);
      const [v] = vlanIds(r, 1);
      const max = r.pick([1, 2, 3, 4]);
      const viol = r.pick(['restrict', 'protect', 'shutdown'] as const);
      const sticky = r.chance(0.6);
      const userPort = r.pick(SW_FA.slice(0, 10));
      const uplink = r.pick(['GigabitEthernet0/1', 'GigabitEthernet0/2']);
      const SW1 = mlswitch('SW1');
      addVlan(SW1, v, 'USERS');
      stub(SW1, userPort, uplink);
      const vdesc = { restrict: 'drop the offending frames and log/count them', protect: 'silently drop the offending frames', shutdown: 'err-disable the port (the default)' }[viol];
      const objs = [
        obj(`${disp(userPort)}: static access port in VLAN ${v}`, ['enable', 'configure terminal', `interface ${sh(userPort)}`, 'switchport mode access', `switchport access vlan ${v}`], (d) => iface(d, 'SW1', userPort)?.swMode === 'access' && iface(d, 'SW1', userPort)?.accessVlan === v, 'Port security refuses to run on a dynamic (DTP) port — make it a static access port first.'),
        obj(
          `${disp(userPort)}: port security — at most ${max} MAC${max > 1 ? 's' : ''}, ${vdesc}${sticky ? ', and learn MACs into the running-config' : ''}`,
          ['switchport port-security', ...(max !== 1 ? [`switchport port-security maximum ${max}`] : []), ...(viol !== 'shutdown' ? [`switchport port-security violation ${viol}`] : []), ...(sticky ? ['switchport port-security mac-address sticky'] : [])],
          (d) => {
            const p = iface(d, 'SW1', userPort)?.portSec;
            return !!p?.enabled && (p.maximum ?? 1) === max && (p.violation ?? 'shutdown') === viol && !!p.sticky === sticky;
          },
          'Violation modes: shutdown (err-disable, default), restrict (drop + log + count), protect (drop silently). Default maximum is 1.',
        ),
        obj(`DHCP snooping: on globally and for VLAN ${v}`, ['exit', 'ip dhcp snooping', `ip dhcp snooping vlan ${v}`], (d) => d.SW1.snooping.enabled && d.SW1.snooping.vlans.includes(v), 'Snooping needs BOTH the global command and the VLAN list.'),
        obj(`Trust the uplink ${disp(uplink)} toward the real DHCP server`, [`interface ${sh(uplink)}`, 'ip dhcp snooping trust'], (d) => !!iface(d, 'SW1', uplink)?.snoopTrust, 'All ports are untrusted by default: DHCP OFFERs arriving on them are dropped.'),
        obj(`Dynamic ARP Inspection on VLAN ${v} (trusting the same uplink)`, ['exit', `ip arp inspection vlan ${v}`, `interface ${sh(uplink)}`, 'ip arp inspection trust'], (d) => d.SW1.dai.vlans.includes(v) && !!iface(d, 'SW1', uplink)?.daiTrust, 'DAI checks ARP messages against the DHCP snooping binding table.'),
      ];
      return lab({
        defId: 'l2-security', topic: '5.7', title: 'Port security, DHCP snooping & DAI', seed,
        description: [`Harden access switch SW1. Users sit on ${disp(userPort)} in VLAN ${v}; the uplink ${disp(uplink)} leads to the legitimate DHCP server.`, 'Verify with "show port-security interface …", "show ip dhcp snooping", "show ip arp inspection".'],
        devices: [SW1],
        objectives: objs,
      });
    },
  },

  // ======================= 1.4 Interface & cable issues =======================
  {
    id: 'interface-issues',
    tier: 'exam',
    topic: '1.4',
    title: 'Interface issues: speed, duplex & err-disable',
    troubleshoot: true,
    note: 'study/ccna/day-9-switch-interfaces/switch-interfaces',
    generate(seed) {
      const r = makeRng(seed);
      const fault = r.pick(['duplex', 'speed', 'shutdown'] as const);
      const p1 = r.pick(SW_FA.slice(0, 8));
      const p2 = r.pick(SW_FA.slice(0, 8));
      const net = randNet(r, 24, '10');
      const SW1 = mlswitch('SW1');
      const SW2 = mlswitch('SW2');
      for (const [sw, ip] of [[SW1, hostN(net, 1)], [SW2, hostN(net, 2)]] as const) {
        sw.interfaces['Vlan1'].shutdown = false;
        sw.interfaces['Vlan1'].ip = { addr: ip, mask: '255.255.255.0' };
      }
      if (fault === 'duplex') {
        SW2.interfaces[p2].speed = '100';
        SW2.interfaces[p2].duplex = 'full';
      } else if (fault === 'speed') {
        SW1.interfaces[p1].speed = '100';
        SW2.interfaces[p2].speed = '10';
      } else SW2.interfaces[p2].shutdown = true;
      const where = fault === 'shutdown' ? 'SW2' : 'SW1';
      const fix =
        fault === 'duplex'
          ? ['enable', `show interfaces ${sh(p1)}`, 'configure terminal', `interface ${sh(p1)}`, 'speed 100', 'duplex full']
          : fault === 'speed'
            ? ['enable', 'show interfaces status', 'configure terminal', `interface ${sh(p1)}`, 'speed 10']
            : ['enable', 'show interfaces status', 'configure terminal', `interface ${sh(p2)}`, 'no shutdown'];
      const objs = [
        obj(
          `${where}: find out why SW1 ↔ SW2 is ${fault === 'duplex' ? 'slow' : 'down'} and fix it — link up/up with matching speed and duplex`,
          fix,
          (d, sim) => up(d, sim, 'SW1', p1) && up(d, sim, 'SW2', p2) && !duplexMismatch(W(d, sim), d.SW1, d.SW1.interfaces[p1]),
          fault === 'duplex'
            ? 'One side is hard-coded, the other auto-negotiates and falls back to HALF duplex. Symptoms: late collisions on the half side, CRC errors/runts on the full side, %CDP-4-DUPLEX_MISMATCH. Hard-code both sides the same, or set both to auto.'
            : fault === 'speed'
              ? 'Mismatched hard-coded speeds = no link at all (down/down, "notconnect"). Compare "show interfaces status" on both switches.'
              : '"show interfaces status": "disabled" means administratively shut down — on which switch?',
        ),
        obj("SW1: verify — ping SW2's management address", ['end', `ping ${hostN(net, 2)}`], (_d, sim) => pinged(sim, 'SW1', hostN(net, 2), true)),
      ];
      return lab({
        defId: 'interface-issues', topic: '1.4', title: 'Interface issues: speed, duplex & err-disable', seed,
        description: [
          `SW1 ${disp(p1)} ↔ SW2 ${disp(p2)} is the only link between two closets. Users report it is ${fault === 'duplex' ? 'painfully slow' : 'down'}.`,
          'Diagnose from the CLI: show interfaces, show interfaces status, and the console log messages.',
        ],
        devices: [SW1, SW2],
        links: [wire('SW1', p1, 'SW2', p2)],
        objectives: objs,
      });
    },
  },
];


function sameSet(a: number[], b: number[]): boolean {
  const x = [...new Set(a)].sort((m, n) => m - n);
  const y = [...new Set(b)].sort((m, n) => m - n);
  return x.length === y.length && x.every((v, k) => v === y[k]);
}
