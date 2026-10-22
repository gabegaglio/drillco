# Plan: Sandbox mode

Free-play environment — no objectives, no grading. Spawn devices, cable them from the CLI, and
practice any command the engine knows against the live simulation (ping, CDP/LLDP, OSPF
adjacencies, EtherChannel, STP, NAT — everything the scenario engine derives works here too).

## UI

- Sidebar gets a **Sandbox** entry above the labs. Selecting it swaps the objectives panel for the
  sandbox panel; the device tabs + terminal work exactly as in labs.
- Sandbox panel, top to bottom:
  1. **Hint banner** (always visible):
     `connect <your-if> <device> <their-if>   ·   disconnect <your-if>   —  e.g. on R1:  connect g0/0 SW1 g0/1`
  2. **Topology diagram** — small live SVG: devices laid out on an ellipse (router = circle,
     switch = rounded rect, PC = square), name under each node, a line per cable with the two
     short interface names at the line's ends. Redraws on every connect/disconnect/shutdown.
  3. **Spawn buttons**: `+ Router` `+ Switch` `+ PC` (auto-named R1/R2…, SW1…, PC1…), each device
     tab gets a small ✕ to remove it (cables to it are dropped), plus **Reset sandbox**.

## CLI meta-commands (drill-app only, flagged as such in `?` help)

- `connect <local-if> <device> <their-if>` — run on the device you're cabling FROM.
  Errors: unknown interface, unknown device, either interface already cabled.
- `disconnect <local-if>` — unplugs the cable on that interface (either end can do it).
- Available from user/priv/pc modes. Gated by a `sandbox` flag on the engine context so the same
  specs refuse to run inside graded labs (`% connect is only available in Sandbox mode.`).
- PCs additionally get `ip address <ip> <mask>` and `gateway <ip>` in sandbox so hosts are
  configurable without a DHCP server (they also work in labs — harmless).

## Persistence

Sandbox topology (devices + links, both plain data) saves to localStorage (`ccd:sandbox`) on every
change and restores on load. Sessions/terminal buffers are not persisted.

## Out of scope

Drag-to-reposition nodes, cable types (crossover/serial), per-link speeds, spawning via CLI
(buttons are cleaner; `connect`/`disconnect` are the CLI part per the design request).
