import { useEffect, useRef, useState } from 'react';
import type { DeviceState, Link, PingEvent, Session } from '../engine/types';
import { makeDevice, makeSession, normalizeDevice } from '../engine/device';
import Terminal from './Terminal';
import PcSettings, { PcTabs, type PcView } from './PcSettings';
import Topology from './Topology';
import { autoLayout, type Pos, type Tool, type View, type Vis } from './layout';
import SplitPane from './SplitPane';

const KEY = 'ccd:sandbox';
const R_IFS = ['GigabitEthernet0/0', 'GigabitEthernet0/1', 'GigabitEthernet0/2'];
const SW_IFS = [...Array.from({ length: 12 }, (_, k) => `FastEthernet0/${k + 1}`), 'GigabitEthernet0/1', 'GigabitEthernet0/2'];

interface Saved {
  devices: Record<string, DeviceState>;
  links: Link[];
  pos?: Pos;
  view?: View;
}

function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (s?.devices && s?.links) {
      for (const d of Object.values(s.devices as Record<string, DeviceState>)) normalizeDevice(d);
      return s;
    }
  } catch {
    /* fall through */
  }
  return { devices: {}, links: [], pos: {} };
}

const ROW_Y: Record<DeviceState['kind'], number> = { router: 60, switch: 210, pc: 360 };

const crowded = (pos: Pos, x: number, y: number) => Object.values(pos).some((p) => Math.hypot(p.x - x, p.y - y) < 120);

/** Auto-place a new device: in its tier if that spot is on screen, else in the first free
 *  spot spiralling out from the middle of what you're looking at. */
function placeNew(kind: DeviceState['kind'], pos: Pos, vis: Vis | null): { x: number; y: number } {
  const tiered = placeTier(kind, pos);
  const inView = (q: { x: number; y: number }) => !vis || (q.x > vis.x + 40 && q.x < vis.x + vis.w - 40 && q.y > vis.y + 30 && q.y < vis.y + vis.h - 40);
  if (!vis || (inView(tiered) && !crowded(pos, tiered.x, tiered.y))) return tiered;
  const c = { x: vis.x + vis.w / 2, y: vis.y + vis.h / 2 };
  for (let r = 0; r < 10; r++) {
    const n = Math.max(1, r * 8);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * 2 * Math.PI;
      const x = Math.round(c.x + Math.cos(a) * r * 80);
      const y = Math.round(c.y + Math.sin(a) * r * 80);
      if (!crowded(pos, x, y)) return { x, y };
    }
  }
  return { x: Math.round(c.x), y: Math.round(c.y) };
}

/** First gap in the device's tier that doesn't crowd anything. */
function placeTier(kind: DeviceState['kind'], pos: Pos): { x: number; y: number } {
  const y0 = ROW_Y[kind];
  // slots 260 apart across the tier; when a tier fills up, a staggered second line below it
  for (let ring = 0; ring < 3; ring++) {
    for (let k = 0; k < 4; k++) {
      const x = 130 + k * 250 + (ring % 2) * 125;
      const y = y0 + ring * 75;
      if (x < 960 && !crowded(pos, x, y)) return { x, y };
    }
  }
  return { x: 500, y: y0 };
}

export default function Sandbox() {
  const devicesRef = useRef<Record<string, DeviceState>>({});
  const linksRef = useRef<Link[]>([]);
  const posRef = useRef<Pos>({});
  const sessionsRef = useRef<Record<string, Session>>({});
  const eventsRef = useRef<PingEvent[]>([]);
  const [activeDev, setActiveDev] = useState('');
  const [pcView, setPcView] = useState<PcView>('cmd');
  const [tool, setTool] = useState<Tool>('move');
  const [, setTick] = useState(0);
  const viewRef = useRef<View | undefined>(undefined);
  const visRef = useRef<Vis | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [fitSignal, setFitSignal] = useState(0);

  useEffect(() => {
    const s = load();
    devicesRef.current = s.devices;
    linksRef.current = s.links;
    posRef.current = s.pos ?? autoLayout(s.devices).pos;
    viewRef.current = s.view;
    for (const d of Object.values(s.devices)) {
      sessionsRef.current[d.id] = makeSession(d.kind);
      sessionsRef.current[d.id].buffer.push(`--- Console: ${d.name} (${d.kind === 'switch' ? 'multilayer switch' : d.kind}) ---`, '');
    }
    setActiveDev(Object.keys(s.devices)[0] ?? '');
    setLoaded(true);
  }, []);

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ devices: devicesRef.current, links: linksRef.current, pos: posRef.current, view: viewRef.current }));
    } catch {
      /* storage full / unavailable — the sandbox still works for this session */
    }
  }
  const refresh = () => {
    save();
    setTick((t) => t + 1);
  };

  function nextName(prefix: string): string {
    let n = 1;
    while (devicesRef.current[`${prefix}${n}`]) n++;
    return `${prefix}${n}`;
  }

  function spawn(kind: 'router' | 'switch' | 'pc') {
    const id = nextName(kind === 'router' ? 'R' : kind === 'switch' ? 'SW' : 'PC');
    const dev = makeDevice(id, kind, kind === 'router' ? R_IFS : kind === 'switch' ? SW_IFS : ['GigabitEthernet0/0']);
    if (kind === 'pc') dev.interfaces['GigabitEthernet0/0'].shutdown = false;
    devicesRef.current[id] = dev;
    posRef.current[id] = placeNew(kind, posRef.current, visRef.current);
    const ses = makeSession(kind);
    ses.buffer.push(`--- Console: ${id} (${kind === 'switch' ? 'multilayer switch' : kind}) ---`, '');
    sessionsRef.current[id] = ses;
    setActiveDev(id);
    refresh();
  }

  function remove(id: string) {
    delete devicesRef.current[id];
    delete sessionsRef.current[id];
    delete posRef.current[id];
    linksRef.current = linksRef.current.filter((l) => l.a[0] !== id && l.b[0] !== id);
    if (activeDev === id) setActiveDev(Object.keys(devicesRef.current)[0] ?? '');
    refresh();
  }

  function reset() {
    if (Object.keys(devicesRef.current).length && !confirm('Remove every device and cable from the sandbox?')) return;
    devicesRef.current = {};
    linksRef.current = [];
    posRef.current = {};
    sessionsRef.current = {};
    eventsRef.current = [];
    setActiveDev('');
    refresh();
  }

  const devices = devicesRef.current;
  const dev = devices[activeDev];
  const ses = sessionsRef.current[activeDev];

  const canvas = (
    <section className="panel sandbox-panel">
      <div className="toolbar">
        <div className="btn-group">
          <button onClick={() => spawn('router')}>+ Router</button>
          <button onClick={() => spawn('switch')}>+ Switch</button>
          <button onClick={() => spawn('pc')}>+ PC</button>
        </div>
        <div className="btn-group seg" role="radiogroup" aria-label="Tool">
          <button className={tool === 'move' ? 'on' : ''} onClick={() => setTool('move')} title="Drag devices to move them">
            Move
          </button>
          <button className={tool === 'cable' ? 'on' : ''} onClick={() => setTool('cable')} title="Connect two devices with a cable: click one, then the other">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="3" cy="13" r="2" fill="currentColor" />
              <circle cx="13" cy="3" r="2" fill="currentColor" />
              <line x1="3" y1="13" x2="13" y2="3" stroke="currentColor" strokeWidth="1.8" />
            </svg>
            Connect
          </button>
        </div>
        <div className="btn-group">
          <button
            onClick={() => {
              posRef.current = autoLayout(devices).pos;
              refresh();
              setFitSignal((n) => n + 1);
            }}
            title="Line every device back up in tiers"
          >
            Auto-arrange
          </button>
          <button onClick={reset}>Reset</button>
        </div>
      </div>
      <p className="hint-line">
        {tool === 'cable'
          ? 'Click a cable to unplug it. Click Move when you are done wiring.'
          : 'Drag devices to rearrange · drag empty space or scroll to pan, Ctrl+scroll to zoom · click a device to open its console · use Connect to cable two devices (or CLI: connect g0/0 SW1 g0/1).'}
      </p>
      {loaded && (
      <Topology
        devices={devices}
        links={linksRef.current}
        positions={posRef.current}
        editable
        tool={tool}
        view={viewRef.current}
        fitSignal={fitSignal}
        onView={(v, vis) => {
          viewRef.current = v;
          visRef.current = vis;
          save();
        }}
        activeDev={activeDev}
        onMove={(id, x, y) => {
          posRef.current[id] = { x, y };
          refresh();
        }}
        onSelect={(id) => setActiveDev(id)}
        onConnect={(a, ai, b, bi) => {
          linksRef.current.push({ a: [a, ai], b: [b, bi] });
          refresh();
        }}
        onDisconnect={(l) => {
          linksRef.current = linksRef.current.filter((x) => x !== l);
          refresh();
        }}
      />
      )}
    </section>
  );

  const term = (
    <section className="term-panel">
      <div className="dev-tabs">
        {Object.values(devices).map((d) => (
          <span key={d.id} className={`dev-tab ${d.id === activeDev ? 'active' : ''}`} onClick={() => setActiveDev(d.id)}>
            {d.name}
            {d.name !== d.id ? ` (${d.id})` : ''}
            <button
              className="dev-tab-x"
              title={`Remove ${d.id}`}
              onClick={(e) => {
                e.stopPropagation();
                remove(d.id);
              }}
            >
              ×
            </button>
          </span>
        ))}
        {!Object.keys(devices).length && <span className="dev-tab-placeholder">Add a device to get a console</span>}
      </div>
      {dev?.kind === 'pc' && <PcTabs value={pcView} onChange={setPcView} />}
      {dev && ses && dev.kind === 'pc' && pcView === 'ip' ? (
        <PcSettings key={activeDev} ctx={{ dev, ses, devices, links: linksRef.current, events: eventsRef.current }} onChange={refresh} />
      ) : dev && ses ? (
        <Terminal
          key={activeDev}
          ctx={{ dev, ses, devices, links: linksRef.current, events: eventsRef.current, sessions: sessionsRef.current, sandbox: true, onTopologyChange: refresh }}
          onChange={refresh}
        />
      ) : (
        <div className="terminal empty" />
      )}
    </section>
  );

  return (
    <main className="main">
      <SplitPane left={canvas} right={term} storageKey="ccd:split-sandbox" initial={0.55} />
    </main>
  );
}
