# Plan: Multi-device topologies + behavioral simulation

Goal: labs that benefit from a second device (CDP/LLDP, EtherChannel, STP, OSPF) get real peers,
and `ping` becomes a first-class verification tool — including *negative* objectives ("verify the
ping FAILS") for NAT and ACL labs.

Grading philosophy stays the same: objectives are checked against derived state. The new part is
that some state is now **derived from the topology + config of several devices** (does the LACP
bundle form? is the OSPF adjacency FULL? does a ping from PC1 reach the server and get a reply
back?), and some objectives are **event-based** (a ping the user actually ran, recorded in an
event log).

## 1. Topology model (`src/engine/topology.ts`)

- `Link = { a: [devId, ifaceName], b: [devId, ifaceName] }`, carried on `ScenarioInstance.links`.
- A link is **up** when both endpoint interfaces exist and are not shutdown.
- Every simulation below is a **pure function of (devices, links)** — recomputed on every render,
  so mis-configuring un-checks an objective, exactly like the config graders.

### L2 segments (the workhorse)
`l2Endpoints(world, devId, ifaceName)` — BFS from an interface across switches, VLAN-aware:
entering a switch access port tags the frame with that VLAN; it exits other access ports of the
same VLAN and trunks that allow it. Returns the set of L3 endpoints (router/PC interfaces, switch
SVIs) "on the same wire". Used by ping delivery, OSPF adjacency, and CDP/LLDP (direct links only).

### Protocol derivations
- **CDP/LLDP neighbors**: per direct link, both ends up + protocol enabled globally (and CDP
  per-interface) → each side sees the other. `show cdp neighbors` / `show lldp neighbors` become real.
- **EtherChannel**: bundle forms when both sides put their linked member ports in the same group
  with compatible modes (active+active, active+passive, desirable+desirable, desirable+auto, on+on)
  and links are up. `show etherchannel summary` shows SU vs SD/SD-down.
- **STP root election**: per VLAN, among switches: priority = 32768+vlan (24576+vlan for
  `root primary`, 28672+vlan for `root secondary`), tie-break by deterministic per-device MAC.
  `show spanning-tree` reports root; objectives grade "SW1 is the elected root", not just the command.
- **OSPF**: an interface is OSPF-enabled if covered by a `network` wildcard statement (or
  `ip ospf <pid> area`). Adjacency = two routers on the same segment, same subnet, same area, both
  non-passive, links up → FULL. Enabled subnets flood over adjacencies (iterated to convergence);
  `default-information originate` floods a default route. `show ip ospf neighbor` and O-routes in
  `show ip route` become real.

### Ping simulation
`simulatePing(world, fromDevId, dstIp)` walks the packet:
1. Source resolves a route (PC: connected or default gateway; router: longest-prefix over
   connected + static + OSPF + default).
2. Each hop: outbound ACL on egress, NAT translation at an inside→outside boundary
   (statics first, then dynamic list/pool/overload — untranslated if no rule matches, like IOS),
   L2 segment delivery to the next hop / destination, inbound ACL on ingress. Hop limit 16.
3. Delivery requires the destination to own the (possibly translated) address; then the **reply
   path is checked**: the destination must have a route back to the packet's source address —
   this is exactly why an untranslated private source fails past the ISP, and why NAT fixes it.
4. Result codes: `!!!!!` success, `.....` timeout (no route/no delivery), `U.U.U` ACL-denied.
   PCs print Windows-style output (`Reply from ...` / `Request timed out.` /
   `Destination host unreachable.`).
5. Every ping appends a `PingEvent { from, dst, success }` to the scenario's event log.

## 2. PC devices

- New device kind `'pc'` + new session mode `'pc'` (prompt `PC1>`). One `Ethernet0` interface,
  IP/mask/gateway preconfigured by the scenario.
- PC commands: `ping <ip>`, `ipconfig` — that's all a lab host needs.

## 3. Event-based objectives

`Objective.check` gains a second argument: `sim = { events, links }`.
- Config objectives keep recomputing from device state (unchanged).
- Ping objectives read the event log, e.g. "verify PC1 CANNOT reach the server":
  `events.some(e => e.from === 'PC1' && e.dst === serverIp && !e.success)` — once observed, it
  stays satisfied (the log persists for the scenario run), so the NAT lab can require the failure
  *before* the fix and the success *after*.

## 4. Scenario upgrades

| Lab | Topology | New behavioral objectives |
| --- | --- | --- |
| 2.3 CDP/LLDP | SW1 — SW2 (preconfigured) | neighbor actually visible via LLDP; CDP suppressed on the ISP-facing port |
| 2.4 EtherChannel | SW1 = 2 links = SW2 (LACP passive side preconfigured) | bundle actually forms (SU) against the peer |
| 2.5 STP | SW1 — SW2 triangle-ish, SW2 priority preset | SW1 *wins the election* for the VLAN |
| 3.4 OSPF | R1 — R2 (preconfigured) | adjacency FULL; R1 learns R2's LAN route; ping across succeeds |
| 4.1 NAT | PC1 — R1 — ISP — SERVER (ISP has no route to RFC1918) | ping PC1→SERVER **fails first** (proves the problem), NAT configured, ping **succeeds after** |
| 5.6 ACLs | PC1/PC2 — SW — R1 — SRV | ping from blocked host gets U (denied); ping from allowed host succeeds |

Every new objective ships with a hint (the exact ping command on the right device tab).
DHCP stays two independent devices (no behavior needed); other labs stay single-device.

## 5. Terminal `clear` command (drill convenience)

`clear` (alias `cls`) — empties the terminal scrollback for the current device, available in every
mode including PCs. Not a real IOS command (real IOS `clear` resets counters); the `?` help says so
explicitly so it never gets memorized as exam knowledge.

## 6. Testing

engine-test.ts grows behavioral assertions: CDP neighbor visibility flips with `no cdp run`;
EtherChannel SU only when modes are compatible; STP root flips with `root primary`; OSPF adjacency
requires same area + non-passive; NAT ping fails pre-NAT and succeeds post-NAT; ACL ping blocked vs
permitted; `clear` empties the buffer. The all-hints-complete-every-lab walkthrough stays green.

## Out of scope (deliberately)

MAC learning tables, ARP, STP port states/convergence timing, OSPF DR/BDR & metrics, NAT port
numbers, VTP/DTP negotiation, traceroute. The sim exists to make configs *verifiable*, not to be
a simulator.
