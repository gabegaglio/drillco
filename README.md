# Cisco CLI Drill

A browser-based Cisco IOS command-line trainer for the **CCNA 200-301 (v1.1)** exam — structured,
randomized labs instead of rebuilding Packet Tracer topologies by hand.

- **Labs** for every configure-and-verify exam topic, plus troubleshooting labs with randomly injected
  faults. Each run randomizes ports, addressing, hostnames and the task variant; grading checks what the
  network actually does (adjacencies, pings, bundles, root election), not your exact keystrokes.
- **Practice mode** (live checkmarks, three-step hints) and **Exam mode** (timed, no hints, graded at the end).
- **An IOS-faithful CLI**: word-by-word abbreviation with real ambiguity, `?` help (★ marks exam commands),
  Tab completion, `do`, `| include/section/begin`, `no` forms, password prompts, reload/startup-config,
  console log messages, and `show` output in real IOS formats.
- **Sandbox** with drag-to-move devices, drag-to-cable, auto-arrange and a resizable canvas.
- **Command reference** of everything simulated, filterable to exam commands.

```
npm install
npm run dev     # dev server
npm test        # engine + every-lab walkthrough tests
npm run build
```
