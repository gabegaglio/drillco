import { useEffect, useRef, useState } from 'react';
import type { DeviceState, Link, PingEvent, Session } from '../engine/types';
import { makeDevice, makeSession, normalizeDevice } from '../engine/device';
import Terminal from './Terminal';
import PcSettings, { PcTabs, type PcView } from './PcSettings';
import Topology from './Topology';
import { autoLayout, type Pos, type Tool } from './layout';
import SplitPane from './SplitPane';

const KEY = 'ccd:sandbox';
const HKEY = 'ccd:sandbox-height';
const R_IFS = ['GigabitEthernet0/0', 'GigabitEthernet0/1', 'GigabitEthernet0/2'];
const SW_IFS = [...Array.from({ length: 12 }, (_, k) => `FastEthernet0/${k + 1}`), 'GigabitEthernet0/1', 'GigabitEthernet0/2'];

interface Saved {
  devices: Record<string, DeviceState>;
  links: Link[];
  pos?: Pos;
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

/** Auto-place a new device in its tier, in the first gap that doesn't crowd anything. */
function placeNew(kind: DeviceState['kind'], pos: Pos): { x: number; y: number } {
  const y0 = ROW_Y[kind];
  // slots 260 apart across the tier; when a tier fills up, a staggered second line below it
  for (let ring = 0; ring < 3; ring++) {
    for (let k = 0; k < 4; k++) {
      const x = 130 + k * 250 + (ring % 2) * 125;
      const y = y0 + ring * 75;
      if (x < 960 && !Object.values(pos).some((p) => Math.hypot(p.x - x, p.y - y) < 120)) return { x, y };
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
  const [height, setHeight] = useState<number>(() => {
    try {
      return Math.max(220, +(localStorage.getItem(HKEY) ?? 420));
    } catch {
      return 420;
    }
  });
  const [, setTick] = useState(0);
  const resizing = useRef<{ y: number; h: number; max: number } | null>(null);

  useEffect(() => {
    const s = load();
    devicesRef.current = s.devices;
    linksRef.current = s.links;
    posRef.current = s.pos ?? autoLayout(s.devices).pos;
    for (const d of Object.values(s.devices)) {
      sessionsRef.current[d.id] = makeSession(d.kind);
      sessionsRef.current[d.id].buffer.push(`--- Console: ${d.name} (${d.kind === 'switch' ? 'multilayer switch' : d.kind}) ---`, '');
    }
    setActiveDev(Object.keys(s.devices)[0] ?? '');
    setTick((t) => t + 1);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(HKEY, String(height));
    } catch {
      /* ignore */
    }
  }, [height]);

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ devices: devicesRef.current, links: linksRef.current, pos: posRef.current }));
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
    posRef.current[id] = placeNew(kind, posRef.current);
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
          : 'Drag devices to rearrange · click one to open its console · use Connect to cable two devices (CLI also works: connect g0/0 SW1 g0/1).'}
      </p>
      <Topology
        devices={devices}
        links={linksRef.current}
        positions={posRef.current}
        editable
        tool={tool}
        height={height}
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
      <div
        className="resize-bar"
        title="Drag to resize the canvas"
        onPointerDown={(e) => {
          e.preventDefault();
          // tallest canvas that still fits on screen (side-by-side layout); stacked layout can scroll
          const top = (e.currentTarget.previousElementSibling as HTMLElement | null)?.getBoundingClientRect().top ?? 0;
          const stacked = window.innerWidth <= 1000;
          resizing.current = { y: e.clientY, h: height, max: stacked ? 1400 : Math.max(220, window.innerHeight - top - 40) };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const r = resizing.current;
          if (r) setHeight(Math.round(Math.min(r.max, Math.max(200, r.h + (e.clientY - r.y)))));
        }}
        onPointerUp={(e) => {
          resizing.current = null;
          e.currentTarget.releasePointerCapture(e.pointerId);
        }}
        onPointerCancel={() => (resizing.current = null)}
      />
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
