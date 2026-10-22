# Cisco CLI Drill

CCNA command-line drill trainer. The user types IOS commands into a simulated terminal to complete
randomized lab scenarios. **Grading is Boson NetSim-style: objectives check derived state, never
the keystroke sequence.** Since the multi-device upgrade, "derived state" includes a lightweight
behavioral simulation (`src/engine/topology.ts`): links, VLAN-aware L2 segments, CDP/LLDP
neighbors, EtherChannel formation, STP root election, OSPF adjacencies + route flooding, and a
ping path-walker with NAT translation and ACL matching. Objectives can also be **event-based**
(a ping the user ran, recorded in the scenario's PingEvent log — this is how the NAT lab requires
"watch the ping FAIL first, then fix it, then watch it succeed"). Anything deeper (MAC tables, ARP,
DR/BDR, port numbers) is deliberately out of scope — see PLAN-multi-device.md and PLAN-sandbox.md.

## Commands

- `npm run dev` — dev server
- `npm run build` — typecheck + production build
- `npm test` — engine smoke tests (`engine-test.ts`, runs via tsx; 31 assertions incl. a full
  hint-walkthrough of every scenario — **keep this green; run it after any engine/scenario change**)

## Architecture

```
src/engine/types.ts     All types: Mode (incl. 'pc'), DeviceState, Link, PingEvent, SimInfo, Ctx
src/engine/net.ts       Interface-name normalization, range parsing, validators (V), seeded RNG
src/engine/device.ts    Device/PC/session factories, prompt(), runningConfig() renderer
src/engine/topology.ts  Behavioral sim: L2 segments, discovery neighbors, channelBundled,
                        stpRootFor, ospfNeighbors/ospfRoutes, routesFor, aclPermits, simulatePing
src/engine/dsl.ts       Spec builder `c(modes, pattern, apply)` + KW_HELP keyword help text
src/engine/specs.ts     All config-command specs (~full vault dictionary; ACL specs generated in
                        loops; router-protocol commands dispatch on ses.routerProto; sandbox
                        connect/disconnect gated by ctx.sandbox)
src/engine/shows.ts     All `show` specs — many render from the topology sim, not just local state
src/scenarios.ts        29 scenario defs (16 original exam-topic labs, 6 upgraded to multi-device
                        topologies with ping objectives, + 13 vault-expansion labs)
src/components/Terminal.tsx  Terminal UI (Enter/?/Tab/arrow-history)
src/components/Topology.tsx  SVG topology diagram (labs + sandbox): tiered layout (routers top,
                        switches middle, PCs bottom) and hover popup listing a device's
                        interfaces (status, IP/CIDR, cable peer)
src/components/Sandbox.tsx   Free-play mode: spawn devices, cable via CLI, saved to localStorage
src/App.tsx             Sidebar grouped by exam domain (1–5, numerical order) with the 13
                        non-exam labs under a collapsible "Extra practice" category;
                        objectives+hints panel, tabs, progress
```

## Engine invariants (things that WILL break subtly if violated)

- **DSL pattern params may not contain `<` or `>` inside `<...>`** — the tokenizer regex stops at
  the first `>`. Use `X:X:X:X::/LEN`, never `X:X:X:X::/<0-128>`. (This was a real bug.)
- Matching is IOS-style unambiguous-prefix per token. Rules in `execute()`:
  - exact-typed keyword beats longer keywords it prefixes (`ip` wins over `ipv6`)
  - otherwise ≥2 distinct keywords matched by the final token → `% Ambiguous command`
  - full matches sorted by keyword-count specificity (`passive-interface default` beats the
    `passive-interface <iface>` rest-param spec)
  - a global-config command typed in a submode falls back: exits to `(config)#` then executes
    (real IOS behavior; hints rely on it)
- `?` and Tab are handled in Terminal.tsx via `help()` / `complete()`; help text is deliberately
  more detailed than real IOS (user request).
- Device `id` is stable and used for grading; `name` (hostname) changes with the `hostname` command.
  Objective `check` functions receive `Record<id, DeviceState>`.
- ACL entries store a canonical `raw` string (wildcard `0.0.0.0` → `host`, port names → numbers via
  `canonPort`). Scenario checks compare exact raw strings and entry ORDER.
- Extended-ACL and named-ACL specs are generated combinatorially in loops in specs.ts — don't
  hand-write individual permit/deny variants.
- Realism guards: `switchport mode trunk` on a switch requires `switchport trunk encapsulation
  dot1q` first (except Port-channels); port-security requires `switchport mode access`;
  `crypto key generate rsa` requires a domain name.

## Scenario conventions

- Original 16 labs map to the configure-verb exam topics (1.6, 1.8, 2.1–2.5, 3.3, 3.4, 4.1, 4.2,
  4.6, 4.8, 5.3, 5.6, 5.7) and carry `exam: true` on their ScenarioDef — that flag drives the
  sidebar split (exam domains vs. "Extra practice") and the header's separate progress counts.
  Keep it in sync with the vault's `EXAM-CONFIG-VS-DESCRIBE.md` 🔧 list if labs are added.
  The 13 vault-expansion labs cover HSRP, DHCP server, RIP, EIGRP,
  OSPF tuning, DNS, SNMP, Syslog, IOS upgrade, VTP/DTP, GRE, advanced L2 security, and PoE —
  sourced from the vault's `commands.md` dictionary.
- `generate(seed)` must be deterministic (mulberry32). Randomize = new seed; Restart = same seed.
- Every objective has `hint: string[]` — the exact commands, assumed to start from wherever the
  previous objective's hint left off (first objective starts from user EXEC; include
  `configure terminal`). engine-test.ts executes every hint sequence and asserts the lab completes —
  a hint that doesn't satisfy its own objective fails CI. Hints must be *executable* (no prose).
- Multi-device scenarios: prefix objective text with the device id (`R1: ...`, `PC1: ...`) —
  both the UI reader and the test harness route by that prefix.
- Objective checks receive `(devices, sim)`; use `sim.events` for ping objectives and
  `world(devices, sim)` + topology helpers for behavioral ones (adjacency formed, bundle up,
  elected root). Negative-ping objectives (e.g. NAT's "verify it fails FIRST") stay satisfied via
  the event log even after the fix makes later pings succeed.

## Windows gotcha

npm sometimes silently skips `@rolldown/binding-win32-x64-msvc` (npm optional-deps bug
npm/cli#4828). If `npm run build` dies with "Cannot find native binding": the fix that worked was
`npm pack @rolldown/binding-win32-x64-msvc@<rolldown version>` and extracting the tarball into
`node_modules/@rolldown/binding-win32-x64-msvc/`. A plain reinstall did NOT fix it.
