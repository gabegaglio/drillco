import { useEffect, useRef, useState } from 'react';
import type { DeviceState, Link, PingEvent, Session } from '../engine/types';
import { makeDevice, makeSession } from '../engine/device';
import Terminal from './Terminal';
import Topology from './Topology';

const KEY = 'ccd:sandbox';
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

interface Saved {
  devices: Record<string, DeviceState>;
  links: Link[];
}

function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (s?.devices && s?.links) return s;
  } catch {
    /* fall through */
  }
  return { devices: {}, links: [] };
}

export default function Sandbox() {
  const devicesRef = useRef<Record<string, DeviceState>>({});
  const linksRef = useRef<Link[]>([]);
  const sessionsRef = useRef<Record<string, Session>>({});
  const eventsRef = useRef<PingEvent[]>([]);
  const [activeDev, setActiveDev] = useState('');
  const [, setTick] = useState(0);

  useEffect(() => {
    const s = load();
    devicesRef.current = s.devices;
    linksRef.current = s.links;
    for (const d of Object.values(s.devices)) {
      sessionsRef.current[d.id] = makeSession(d.kind);
      sessionsRef.current[d.id].buffer.push(`--- Console: ${d.id} (${d.kind}) ---`, '');
    }
    setActiveDev(Object.keys(s.devices)[0] ?? '');
    setTick((t) => t + 1);
  }, []);

  function save() {
    localStorage.setItem(KEY, JSON.stringify({ devices: devicesRef.current, links: linksRef.current }));
  }

  function refresh() {
    save();
    setTick((t) => t + 1);
  }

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
    const ses = makeSession(kind);
    ses.buffer.push(`--- Console: ${id} (${kind}) ---`, '');
    sessionsRef.current[id] = ses;
    setActiveDev(id);
    refresh();
  }

  function remove(id: string) {
    delete devicesRef.current[id];
    delete sessionsRef.current[id];
    linksRef.current = linksRef.current.filter((l) => l.a[0] !== id && l.b[0] !== id);
    if (activeDev === id) setActiveDev(Object.keys(devicesRef.current)[0] ?? '');
    refresh();
  }

  function reset() {
    devicesRef.current = {};
    linksRef.current = [];
    sessionsRef.current = {};
    eventsRef.current = [];
    setActiveDev('');
    localStorage.removeItem(KEY);
    setTick((t) => t + 1);
  }

  const devices = devicesRef.current;
  const dev = devices[activeDev];
  const ses = sessionsRef.current[activeDev];

  return (
    <main className="main">
      <section className="panel">
        <div className="panel-head">
          <h2>Sandbox</h2>
          <div className="panel-actions">
            <button onClick={() => spawn('router')}>+ Router</button>
            <button onClick={() => spawn('switch')}>+ Switch</button>
            <button onClick={() => spawn('pc')}>+ PC</button>
            <button onClick={reset}>Reset sandbox</button>
          </div>
        </div>
        <div className="sandbox-hint">
          Cable from the CLI:&nbsp;
          <code>connect &lt;your-if&gt; &lt;device&gt; &lt;their-if&gt;</code>&nbsp;·&nbsp;
          <code>disconnect &lt;your-if&gt;</code>&nbsp;·&nbsp;
          <code>connect available</code> lists your ports
          &nbsp;— e.g. on R1: <code>connect g0/0 SW1 g0/1</code>. Or click one device in the diagram, then another, and pick the ports.
          PCs take <code>ip address</code>, <code>gateway</code>, <code>ping</code>.
        </div>
        <Topology
          devices={devices}
          links={linksRef.current}
          interactive
          onConnect={(aDev, aIf, bDev, bIf) => {
            linksRef.current.push({ a: [aDev, aIf], b: [bDev, bIf] });
            refresh();
          }}
        />
      </section>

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
          {!Object.keys(devices).length && <span className="dev-tab-placeholder">Spawn a device to get a console</span>}
        </div>
        {dev && ses && (
          <Terminal
            key={activeDev}
            ctx={{
              dev,
              ses,
              devices,
              links: linksRef.current,
              events: eventsRef.current,
              sandbox: true,
              onTopologyChange: refresh,
            }}
            onChange={refresh}
          />
        )}
      </section>
    </main>
  );
}
