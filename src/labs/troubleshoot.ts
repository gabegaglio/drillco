// Troubleshooting labs: a working network with 1–2 randomly injected faults.
// You get the symptom, not the cause — like the exam's troubleshooting sims.
// Each fault is its own (vaguely worded) objective so progress is visible in practice
// mode; exam mode hides the checklist until you grade.

import type { Objective, ScenarioDef } from '../engine/types';
import { makeRng, type Rng } from '../engine/net';
import {
  SW_FA, router, mlswitch, makePc, wire, setIp, accessPort, trunkPort, addVlan, lab, sh, disp,
  vlanIds, subnets, randNet, hostN, PC_IF, W, iface, pinged, ospfFull, pcPrint, type Devs,
} from './common';
import { opTrunk, trunkAllows, ospfMismatch } from '../engine/topology';
import type { SimInfo } from '../engine/types';

interface Fault {
  /** mutate the healthy devices to break them */
  inject: (devs: Devs) => void;
  dev: string;
  hint: string[];
  nudge: string;
  fixed: (d: Devs, sim: SimInfo) => boolean;
}

function faultObjectives(r: Rng, pool: Fault[], devs: Devs, n: number): Objective[] {
  const chosen = r.shuffle(pool).slice(0, n);
  for (const f of chosen) f.inject(devs);
  return chosen.map((f, k) => ({
    text: `Problem ${k + 1} of ${chosen.length}: find it and fix it`,
    hint: f.hint,
    nudge: f.nudge,
    check: f.fixed,
    dev: f.dev,
  }));
}

const hostsUntouched = (prints: Record<string, string>) => (d: Devs) => Object.entries(prints).every(([id, p]) => pcPrint(d[id]) === p);

export const TS_LABS: ScenarioDef[] = [
  // ======================= VLANs & trunks =======================
  {
    id: 'ts-vlan-trunk',
    tier: 'exam',
    troubleshoot: true,
    topic: '2.2',
    title: 'Troubleshoot: VLANs & trunks',
    note: 'study/ccna/day-17-vlan-2/vlan-2',
    generate(seed) {
      const r = makeRng(seed);
      const [v, other] = vlanIds(r, 2);
      const [net] = subnets(r, 24, 1);
      const p1 = r.pick(SW_FA.slice(0, 8));
      const p2 = r.pick(SW_FA.slice(0, 8));
      const SW1 = mlswitch('SW1');
      const SW2 = mlswitch('SW2');
      for (const sw of [SW1, SW2]) {
        addVlan(sw, v, 'USERS');
        addVlan(sw, other, 'SALES');
        trunkPort(sw, 'GigabitEthernet0/1');
      }
      accessPort(SW1, p1, v);
      accessPort(SW2, p2, v);
      const PC1 = makePc('PC1', hostN(net, 11), '255.255.255.0');
      const PC2 = makePc('PC2', hostN(net, 22), '255.255.255.0');
      const devs: Devs = { SW1, SW2, PC1, PC2 };
      const pool: Fault[] = [
        {
          dev: 'SW2',
          inject: (d) => void (d.SW2.interfaces[p2].accessVlan = other),
          hint: ['enable', 'show vlan brief', 'configure terminal', `interface ${sh(p2)}`, `switchport access vlan ${v}`],
          nudge: 'Check which VLAN each PC\'s port is really in ("show vlan brief" on both switches).',
          fixed: (d) => d.SW2.interfaces[p2].accessVlan === v,
        },
        {
          dev: 'SW2',
          inject: (d) => void delete d.SW2.vlans[v],
          hint: ['enable', 'show vlan brief', 'configure terminal', `vlan ${v}`, 'name USERS'],
          nudge: 'A port assigned to a VLAN that doesn\'t exist on that switch is inactive — it forwards nothing.',
          fixed: (d) => !!d.SW2.vlans[v],
        },
        {
          dev: 'SW1',
          inject: (d) => void (d.SW1.interfaces['GigabitEthernet0/1'].trunkAllowed = String(other)),
          hint: ['enable', 'show interfaces trunk', 'configure terminal', 'interface g0/1', `switchport trunk allowed vlan add ${v}`],
          nudge: '"show interfaces trunk": compare "Vlans allowed on trunk" on both ends.',
          fixed: (d) => trunkAllows(d.SW1.interfaces['GigabitEthernet0/1'], v),
        },
        {
          dev: 'SW2',
          inject: (d) => void (d.SW2.interfaces['GigabitEthernet0/1'].swMode = 'access'),
          hint: ['enable', 'show interfaces g0/1 switchport', 'configure terminal', 'interface g0/1', 'switchport mode trunk'],
          nudge: 'Is the inter-switch link actually trunking on both sides? "show interfaces g0/1 switchport".',
          fixed: (d, sim) => opTrunk(W(d, sim), d.SW2, d.SW2.interfaces['GigabitEthernet0/1']),
        },
        {
          dev: 'SW1',
          inject: (d) => void (d.SW1.interfaces['GigabitEthernet0/1'].shutdown = true),
          hint: ['enable', 'show interfaces status', 'configure terminal', 'interface g0/1', 'no shutdown'],
          nudge: 'Start at Layer 1: "show interfaces status" / "show ip interface brief".',
          fixed: (d) => !d.SW1.interfaces['GigabitEthernet0/1'].shutdown,
        },
      ];
      const faults = faultObjectives(r, pool, devs, r.int(1, 2));
      const prints = { PC1: pcPrint(PC1), PC2: pcPrint(PC2) };
      return lab({
        defId: 'ts-vlan-trunk', topic: '2.2', title: 'Troubleshoot: VLANs & trunks', seed,
        description: [
          `PC1 (${hostN(net, 11)}) and PC2 (${hostN(net, 22)}) are both supposed to be in VLAN ${v}, across the SW1 ↔ SW2 trunk (G0/1 ↔ G0/1).`,
          'Ticket: "PC1 can\'t reach PC2." Find and fix the cause(s) on the switches. Don\'t touch the PCs.',
        ],
        devices: [SW1, SW2, PC1, PC2],
        links: [wire('SW1', 'GigabitEthernet0/1', 'SW2', 'GigabitEthernet0/1'), wire('PC1', PC_IF, 'SW1', p1), wire('PC2', PC_IF, 'SW2', p2)],
        objectives: [
          ...faults,
          { text: `PC1: verify — ping PC2 (${hostN(net, 22)}) succeeds, PCs unchanged`, hint: [`ping ${hostN(net, 22)}`], dev: 'PC1', check: (d, sim) => pinged(sim, 'PC1', hostN(net, 22), true) && hostsUntouched(prints)(d) },
        ],
      });
    },
  },

  // ======================= OSPF adjacency =======================
  {
    id: 'ts-ospf',
    tier: 'exam',
    troubleshoot: true,
    topic: '3.4',
    title: 'Troubleshoot: OSPF neighbors',
    note: 'study/ccna/day-28-ospf-3/ospf-3',
    generate(seed) {
      const r = makeRng(seed);
      const [lan1, lan2] = subnets(r, 24, 2, '192');
      const wan = randNet(r, 30, '10');
      const R1 = router('R1');
      const R2 = router('R2');
      setIp(R1, 'GigabitEthernet0/0', hostN(lan1, 1), '255.255.255.0');
      setIp(R1, 'GigabitEthernet0/1', hostN(wan, 1), '255.255.255.252');
      setIp(R2, 'GigabitEthernet0/0', hostN(lan2, 1), '255.255.255.0');
      setIp(R2, 'GigabitEthernet0/1', hostN(wan, 2), '255.255.255.252');
      R1.ospf = { pid: 1, routerId: '1.1.1.1', networks: [{ ip: wan, wc: '0.0.0.3', area: '0' }, { ip: lan1, wc: '0.0.0.255', area: '0' }], passive: ['GigabitEthernet0/0'], noPassive: [] };
      R2.ospf = { pid: 1, routerId: '2.2.2.2', networks: [{ ip: wan, wc: '0.0.0.3', area: '0' }, { ip: lan2, wc: '0.0.0.255', area: '0' }], passive: ['GigabitEthernet0/0'], noPassive: [] };
      const PC1 = makePc('PC1', hostN(lan1, 10), '255.255.255.0', hostN(lan1, 1));
      const PC2 = makePc('PC2', hostN(lan2, 10), '255.255.255.0', hostN(lan2, 1));
      const devs: Devs = { R1, R2, PC1, PC2 };
      const wrongArea = String(r.pick([1, 2, 10]));
      const badHello = r.pick([5, 15, 30]);
      const pool: Fault[] = [
        {
          dev: 'R2',
          inject: (d) => void (d.R2.ospf!.networks[0].area = wrongArea),
          hint: ['enable', 'show ip protocols', 'configure terminal', 'router ospf 1', `no network ${wan} 0.0.0.3 area ${wrongArea}`, `network ${wan} 0.0.0.3 area 0`],
          nudge: 'Both ends of a link must be in the same area. "show ip protocols" / "show ip ospf interface brief" show the area per interface.',
          fixed: (d) => d.R2.ospf?.networks.every((n) => n.ip !== wan || n.area === '0' || n.area === '0.0.0.0') ?? false,
        },
        {
          dev: 'R2',
          inject: (d) => {
            d.R2.interfaces['GigabitEthernet0/1'].ospfHello = badHello;
            d.R2.interfaces['GigabitEthernet0/1'].ospfDead = badHello * 4;
          },
          hint: ['enable', 'show ip ospf interface g0/1', 'configure terminal', 'interface g0/1', 'no ip ospf hello-interval', 'no ip ospf dead-interval'],
          nudge: 'Hello/dead intervals must match. "show ip ospf interface g0/1" on both routers: "Timer intervals configured".',
          fixed: (d) => {
            const a = d.R1.interfaces['GigabitEthernet0/1'];
            const b = d.R2.interfaces['GigabitEthernet0/1'];
            return (b.ospfHello ?? 10) === (a.ospfHello ?? 10) && (b.ospfDead ?? (b.ospfHello ?? 10) * 4) === (a.ospfDead ?? (a.ospfHello ?? 10) * 4);
          },
        },
        {
          dev: 'R1',
          inject: (d) => void d.R1.ospf!.passive.push('GigabitEthernet0/1'),
          hint: ['enable', 'show ip protocols', 'configure terminal', 'router ospf 1', 'no passive-interface g0/1'],
          nudge: 'A passive interface sends no hellos — fine for a LAN, fatal for a transit link. Check "Passive Interface(s)" in "show ip protocols".',
          fixed: (d) => !d.R1.ospf?.passive.includes('GigabitEthernet0/1'),
        },
        {
          dev: 'R1',
          inject: (d) => void (d.R1.ospf!.networks[0] = { ip: hostN(wan, 2), wc: '0.0.0.0', area: '0' }),
          hint: ['enable', 'show ip ospf interface brief', 'configure terminal', 'router ospf 1', `no network ${hostN(wan, 2)} 0.0.0.0 area 0`, `network ${wan} 0.0.0.3 area 0`],
          nudge: 'Is G0/1 even running OSPF? "show ip ospf interface brief" lists only the interfaces a network statement matched.',
          fixed: (d, sim) => {
            const w = W(d, sim);
            return ospfMismatch(w, d.R1, d.R1.interfaces['GigabitEthernet0/1'], d.R2, d.R2.interfaces['GigabitEthernet0/1']) !== 'not enabled';
          },
        },
        {
          dev: 'R2',
          inject: (d) => void (d.R2.ospf!.routerId = '1.1.1.1'),
          hint: ['enable', 'show ip ospf', 'configure terminal', 'router ospf 1', 'router-id 2.2.2.2', 'end', 'clear ip ospf process', 'yes'],
          nudge: 'Watch the console: two routers can\'t share a router ID. "show ip ospf" shows each router\'s RID.',
          fixed: (d) => d.R2.ospf?.routerId !== '1.1.1.1',
        },
      ];
      const faults = faultObjectives(r, pool, devs, r.int(1, 2));
      const prints = { PC1: pcPrint(PC1), PC2: pcPrint(PC2) };
      return lab({
        defId: 'ts-ospf', topic: '3.4', title: 'Troubleshoot: OSPF neighbors', seed,
        description: [
          `R1 (LAN ${lan1}/24) and R2 (LAN ${lan2}/24) should be OSPF neighbors over ${wan}/30, process 1, area 0.`,
          'Ticket: "the branches can\'t see each other since last night\'s change." "show ip ospf neighbor" is empty. Fix it.',
        ],
        devices: [R1, R2, PC1, PC2],
        links: [wire('R1', 'GigabitEthernet0/1', 'R2', 'GigabitEthernet0/1'), wire('PC1', PC_IF, 'R1', 'GigabitEthernet0/0'), wire('PC2', PC_IF, 'R2', 'GigabitEthernet0/0')],
        objectives: [
          ...faults,
          { text: 'R1: verify — the adjacency is FULL', hint: ['show ip ospf neighbor'], dev: 'R1', check: (d, sim) => ospfFull(d, sim, 'R1', 'R2') },
          { text: `PC1: verify — ping PC2 (${hostN(lan2, 10)})`, hint: [`ping ${hostN(lan2, 10)}`], dev: 'PC1', check: (d, sim) => pinged(sim, 'PC1', hostN(lan2, 10), true) && hostsUntouched(prints)(d) },
        ],
      });
    },
  },

  // ======================= Static routing & ACLs =======================
  {
    id: 'ts-routing',
    tier: 'exam',
    troubleshoot: true,
    topic: '3.3',
    title: 'Troubleshoot: static routes & ACLs',
    note: 'study/ccna/day-11-static-routing/static-routing',
    generate(seed) {
      const r = makeRng(seed);
      const [lan1, lan2] = subnets(r, 24, 2, '172');
      const wan = randNet(r, 30, '10');
      const R1 = router('R1');
      const R2 = router('R2');
      setIp(R1, 'GigabitEthernet0/0', hostN(lan1, 1), '255.255.255.0');
      setIp(R1, 'GigabitEthernet0/1', hostN(wan, 1), '255.255.255.252');
      setIp(R2, 'GigabitEthernet0/0', hostN(lan2, 1), '255.255.255.0');
      setIp(R2, 'GigabitEthernet0/1', hostN(wan, 2), '255.255.255.252');
      R1.staticRoutes.push({ net: lan2, mask: '255.255.255.0', via: hostN(wan, 2) });
      R2.staticRoutes.push({ net: lan1, mask: '255.255.255.0', via: hostN(wan, 1) });
      const PC1 = makePc('PC1', hostN(lan1, 10), '255.255.255.0', hostN(lan1, 1));
      const PC2 = makePc('PC2', hostN(lan2, 10), '255.255.255.0', hostN(lan2, 1));
      const devs: Devs = { R1, R2, PC1, PC2 };
      const wrongNh = hostN(wan, 6); // not on any connected subnet → the route never installs
      const pool: Fault[] = [
        {
          dev: 'R1',
          inject: (d) => void (d.R1.staticRoutes[0].via = wrongNh),
          hint: ['enable', 'show ip route static', 'configure terminal', `no ip route ${lan2} 255.255.255.0 ${wrongNh}`, `ip route ${lan2} 255.255.255.0 ${hostN(wan, 2)}`],
          nudge: 'A static route whose next hop isn\'t on a connected subnet never makes it into the routing table. Compare "show running-config | include ip route" with "show ip route".',
          fixed: (d) => d.R1.staticRoutes.some((s) => s.net === lan2 && (s.via === hostN(wan, 2) || s.via === 'GigabitEthernet0/1' || s.iface === 'GigabitEthernet0/1')),
        },
        {
          dev: 'R2',
          inject: (d) => void (d.R2.staticRoutes = []),
          hint: ['enable', 'show ip route', 'configure terminal', `ip route ${lan1} 255.255.255.0 ${hostN(wan, 1)}`],
          nudge: 'Pings need a path BOTH ways. Does R2 know how to get back to PC1\'s subnet?',
          fixed: (d) => d.R2.staticRoutes.some((s) => s.net === lan1),
        },
        {
          dev: 'R2',
          inject: (d) => {
            d.R2.acls['110'] = { id: '110', type: 'extended', named: false, entries: [{ seq: 10, action: 'deny', raw: `deny icmp any ${lan2} 0.0.0.255` }, { seq: 20, action: 'permit', raw: 'permit tcp any any' }] };
            d.R2.interfaces['GigabitEthernet0/1'].aclIn = '110';
          },
          hint: ['enable', 'show ip interface g0/1', 'show access-lists', 'configure terminal', 'interface g0/1', 'no ip access-group 110 in'],
          nudge: '"U.U.U" in a ping means an ACL sent "administratively prohibited". "show ip interface" lists the ACLs applied to each interface.',
          fixed: (d) => d.R2.interfaces['GigabitEthernet0/1'].aclIn !== '110' || !!d.R2.acls['110']?.entries.some((e) => e.raw.startsWith('permit icmp') || e.raw === 'permit ip any any'),
        },
        {
          dev: 'R2',
          inject: (d) => void (d.R2.interfaces['GigabitEthernet0/0'].shutdown = true),
          hint: ['enable', 'show ip interface brief', 'configure terminal', 'interface g0/0', 'no shutdown'],
          nudge: 'Start with "show ip interface brief" on every router on the path.',
          fixed: (d) => !d.R2.interfaces['GigabitEthernet0/0'].shutdown,
        },
      ];
      const faults = faultObjectives(r, pool, devs, r.int(1, 2));
      const prints = { PC1: pcPrint(PC1), PC2: pcPrint(PC2) };
      return lab({
        defId: 'ts-routing', topic: '3.3', title: 'Troubleshoot: static routes & ACLs', seed,
        description: [
          `PC1 (${hostN(lan1, 10)}) behind R1 must reach PC2 (${hostN(lan2, 10)}) behind R2. The routers use static routes over ${wan}/30.`,
          'Ticket: "PC1 can\'t ping PC2." Use ping and traceroute from the routers to localize the break, then fix it.',
        ],
        devices: [R1, R2, PC1, PC2],
        links: [wire('R1', 'GigabitEthernet0/1', 'R2', 'GigabitEthernet0/1'), wire('PC1', PC_IF, 'R1', 'GigabitEthernet0/0'), wire('PC2', PC_IF, 'R2', 'GigabitEthernet0/0')],
        objectives: [
          ...faults,
          { text: `PC1: verify — ping PC2 (${hostN(lan2, 10)})`, hint: [`ping ${hostN(lan2, 10)}`], dev: 'PC1', check: (d, sim) => pinged(sim, 'PC1', hostN(lan2, 10), true) && hostsUntouched(prints)(d) },
        ],
      });
    },
  },

  // ======================= Inter-VLAN routing =======================
  {
    id: 'ts-intervlan',
    tier: 'exam',
    troubleshoot: true,
    topic: '2.1',
    title: 'Troubleshoot: router-on-a-stick',
    note: 'study/ccna/day-18-vlan-3/vlan-3',
    generate(seed) {
      const r = makeRng(seed);
      const [va, vb] = vlanIds(r, 2);
      const [na, nb] = subnets(r, 24, 2);
      const [pa, pb] = r.shuffle(SW_FA.slice(0, 6)).slice(0, 2);
      const R1 = router('R1');
      const SW1 = mlswitch('SW1');
      R1.interfaces['GigabitEthernet0/0'].shutdown = false;
      for (const [v, n] of [[va, na], [vb, nb]] as const) {
        const sub = `GigabitEthernet0/0.${v}`;
        R1.interfaces[sub] = { ...router('x').interfaces['GigabitEthernet0/0'], name: sub, shutdown: false, encap: { vlan: v }, ip: { addr: hostN(n, 1), mask: '255.255.255.0' } };
        addVlan(SW1, v);
      }
      accessPort(SW1, pa, va);
      accessPort(SW1, pb, vb);
      trunkPort(SW1, 'GigabitEthernet0/1');
      const PC1 = makePc('PC1', hostN(na, 20), '255.255.255.0', hostN(na, 1));
      const PC2 = makePc('PC2', hostN(nb, 20), '255.255.255.0', hostN(nb, 1));
      const devs: Devs = { R1, SW1, PC1, PC2 };
      const subB = `GigabitEthernet0/0.${vb}`;
      const wrongV = va + vb > 1000 ? 3 : va + vb;
      const pool: Fault[] = [
        {
          dev: 'R1',
          inject: (d) => void (d.R1.interfaces[subB].encap = { vlan: wrongV }),
          hint: ['enable', 'show running-config interface g0/0.' + vb, 'configure terminal', `interface g0/0.${vb}`, `encapsulation dot1Q ${vb}`],
          nudge: 'The subinterface NUMBER is just a label — the "encapsulation dot1Q" VLAN is what matters. "show vlans" / "show run interface".',
          fixed: (d) => Object.values(d.R1.interfaces).some((i) => i.encap?.vlan === vb && i.ip?.addr === hostN(nb, 1)),
        },
        {
          dev: 'SW1',
          inject: (d) => void (d.SW1.interfaces['GigabitEthernet0/1'].trunkAllowed = String(va)),
          hint: ['enable', 'show interfaces trunk', 'configure terminal', 'interface g0/1', `switchport trunk allowed vlan add ${vb}`],
          nudge: 'Is every user VLAN allowed on the trunk toward the router? "show interfaces trunk".',
          fixed: (d) => trunkAllows(d.SW1.interfaces['GigabitEthernet0/1'], vb),
        },
        {
          dev: 'R1',
          inject: (d) => void (d.R1.interfaces['GigabitEthernet0/0'].shutdown = true),
          hint: ['enable', 'show ip interface brief', 'configure terminal', 'interface g0/0', 'no shutdown'],
          nudge: 'Every subinterface is down? Look at the physical parent.',
          fixed: (d) => !d.R1.interfaces['GigabitEthernet0/0'].shutdown,
        },
        {
          dev: 'SW1',
          inject: (d) => void (d.SW1.interfaces[pb].accessVlan = va),
          hint: ['enable', 'show vlan brief', 'configure terminal', `interface ${sh(pb)}`, `switchport access vlan ${vb}`],
          nudge: 'Is PC2\'s port in PC2\'s VLAN? "show vlan brief".',
          fixed: (d) => d.SW1.interfaces[pb].accessVlan === vb,
        },
      ];
      const faults = faultObjectives(r, pool, devs, r.int(1, 2));
      const prints = { PC1: pcPrint(PC1), PC2: pcPrint(PC2) };
      return lab({
        defId: 'ts-intervlan', topic: '2.1', title: 'Troubleshoot: router-on-a-stick', seed,
        description: [
          `PC1 is in VLAN ${va} (${na}/24, ${disp(pa)}), PC2 in VLAN ${vb} (${nb}/24, ${disp(pb)}). R1 routes between them on G0/0 subinterfaces; SW1 G0/1 is the trunk.`,
          'Ticket: "PC1 and PC2 can\'t talk to each other." Fix the network — the PCs are configured correctly.',
        ],
        devices: [R1, SW1, PC1, PC2],
        links: [wire('R1', 'GigabitEthernet0/0', 'SW1', 'GigabitEthernet0/1'), wire('PC1', PC_IF, 'SW1', pa), wire('PC2', PC_IF, 'SW1', pb)],
        objectives: [
          ...faults,
          { text: `PC1: verify — ping PC2 (${hostN(nb, 20)})`, hint: [`ping ${hostN(nb, 20)}`], dev: 'PC1', check: (d, sim) => pinged(sim, 'PC1', hostN(nb, 20), true) && hostsUntouched(prints)(d) },
        ],
      });
    },
  },
];

export { iface };
