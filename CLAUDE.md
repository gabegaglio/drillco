# Cisco CLI Drill

CCNA 200-301 (v1.1) command-line trainer. The user types IOS commands into simulated routers,
multilayer switches and PCs to complete randomized, exam-style labs. **Grading checks the resulting
state/behavior (adjacency up, ping works, bundle formed), never the keystroke sequence.**
It is a structured drill, not a Packet Tracer clone: simulate what the exam asks you to configure,
verify and interpret — nothing deeper.

## Commands

- `npm run dev` — dev server · `npm run build` — typecheck + production build
- `npm test` — engine-test.ts (tsx): IOS-behavior assertions + **every lab's hints executed across 8
  seeds** + an audit that exam-tier labs only use exam-tagged commands. **Keep it green.**
- `npx oxlint src` — lint (keep at 0 warnings)

## Architecture

```
src/engine/types.ts     All state types. DeviceState, IfaceState, Session (incl. pending prompts), Spec (avail/exam)
src/engine/net.ts       IPv4/IPv6 math, iface normalization + IOS sort order, type 7 / type 5 encodings, seeded RNG
src/engine/dsl.ts       Spec builder c(modes, pattern, apply) + KW_HELP. Numeric params enforce their <lo-hi> range
src/engine/parser.ts    IOS parser: per-word abbreviation/ambiguity (incl. phantom keywords), submode→global fallback,
                        do, | include/exclude/begin/section/count, ? help (★ = exam), Tab (incl. interface names)
src/engine/ioskw.ts     "Phantom" real-IOS keywords (not simulated) so abbreviations are ambiguous like on a real box
src/engine/exam.ts      EXAM_STEMS (which commands are on the exam) + context gates (switchport only on L2 ports, …)
src/engine/session.ts   Interactive prompts (enable/console login, [confirm], filename, RSA modulus) and the console
                        log messages computed by diffing state before/after each command (%LINK, %LINEPROTO, %OSPF…)
src/engine/specs.ts     All config/exec command handlers, incl. `no` forms and IOS's semantic rejections
src/engine/shows.ts     `show` output in real IOS formats (ip route, spanning-tree, ospf, interfaces, …)
src/engine/topology.ts  The simulation: interface state, DTP/trunks, L2 flooding (VLAN/802.1Q/subinterfaces/SVIs/
                        Po), STP election + roles, OSPF (RID, metrics, DR/BDR, mismatches), RIB, ping walk
                        (ACL hits, NAT, proxy ARP, ARP cache), DHCP relay leases, MAC table
src/engine/device.ts    Device factory, running-config renderer (IOS section order), startup snapshot/reload
src/labs/common.ts      Lab helpers: devices, cabling, addressing, name pools, outcome-based grading helpers
src/labs/exam.ts        Exam-tier labs (configure-and-verify blueprint topics)
src/labs/troubleshoot.ts Fault-injection labs (healthy network + 1–2 random faults; symptom-only task text)
src/labs/extra.ts       Describe-tier and Beyond-CCNA labs
src/scenarios.ts        Lab registry + objectiveDevice()
src/components/         Terminal, Topology (+layout.ts), Sandbox, SplitPane, Reference, links.ts
src/App.tsx             Shell: Labs (practice/exam mode), Sandbox, Commands reference; hash routing #/labs/<id>/<seed>
parked/quiz/            Shelved exam-question drill (not built) — see its README
```

## Engine invariants (break these and things fail subtly)

- DSL pattern params may not contain `<`, `>` or `|` inside `<...>` (tokenizer). Optional `[...]` tokens are
  skipped when the next word doesn't fit them; put them at the end or before a distinct keyword.
- Matching walks word by word. At each position the candidate keyword set includes phantom keywords from
  ioskw.ts; ≥2 matches with no exact match → `% Ambiguous command`. A phantom typed in full prints a
  "not simulated" note ONLY if no simulated spec anywhere uses that keyword (else it's `% Invalid input`).
- `Spec.avail` gates commands by context (device kind, L2 vs L3 port, subinterface). Decorated in exam.ts.
- `Spec.exam` comes from EXAM_STEMS in exam.ts. Exam-tier lab hints may only use exam commands (CI audit).
- Device `id` is stable and used for grading; `name` changes with `hostname`.
- Everything in topology.ts is a pure function of (devices, links) except the ARP cache, ACL hit counters,
  NAT translations and DHCP bindings, which only real pings / leases mutate.
- Switches are 3560-style multilayer switches: `switchport trunk encapsulation dot1q` before `mode trunk`,
  `ip routing` enables routing, `no switchport` makes a routed port, VLAN 1 SVI exists and is shut.
- Interface status: admin down if shut; physical up only with a cable to a live peer port or `stub: true`
  (cabled to off-lab equipment). Scenario ports that should come up need a link or `stub()`.
- Lab devices' initial config is their startup-config (lab() snapshots it); `saved()` = startup == running.

## Lab conventions

- `tier`: `exam` (configure/verify topics), `describe` (on the exam as concepts), `beyond` (not on v1.1).
  `troubleshoot: true` labs are exam-tier fault injection.
- `generate(seed)` must be deterministic (makeRng). Randomize STRUCTURE, not just values: ports,
  hostnames, addressing, and which variant of the task.
- Task text states requirements ("the last usable host of 10.1.2.64/27"), not the answer.
- Every objective has `hint: string[]` — executable commands, starting from wherever the previous hint
  for that device left off. `'<Enter>'` = press Enter at a prompt. Optional `nudge` (concept, no commands).
- Hints route to the device in `obj.dev`, else the `R1:`-style text prefix, else the first device.
- Checks grade outcomes via common.ts helpers (ospfOn, ospfFull, pinged, trunking, bundled, rootIs, …).

## Windows gotcha

npm sometimes silently skips `@rolldown/binding-win32-x64-msvc` (npm/cli#4828). If `npm run build` dies with
"Cannot find native binding": `npm pack @rolldown/binding-win32-x64-msvc@<rolldown version>` and extract the
tarball into `node_modules/@rolldown/binding-win32-x64-msvc/`. A plain reinstall did NOT fix it.
