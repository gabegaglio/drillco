import { useEffect, useMemo, useRef, useState } from 'react';
import type { DeviceState, PingEvent, ScenarioDef, ScenarioInstance, Session } from './engine/types';
import { makeSession } from './engine/device';
import { SCENARIO_DEFS, generateScenario } from './scenarios';
import Terminal from './components/Terminal';
import Sandbox from './components/Sandbox';
import Topology from './components/Topology';

const PROGRESS_KEY = 'ccd:progress';
const LAST_KEY = 'ccd:lastScenario';

const DOMAIN_NAMES: Record<string, string> = {
  '1': 'Network Fundamentals',
  '2': 'Network Access',
  '3': 'IP Connectivity',
  '4': 'IP Services',
  '5': 'Security Fundamentals',
};

/** numeric sort key for exam-topic strings: '2.5' < '3.3'; 'x' minors ('3.x') sort last in domain */
function topicKey(t: string): number {
  const [major, rest] = t.split('.');
  const minor = rest ? parseFloat(rest) : 0;
  return Number(major) * 100 + (Number.isNaN(minor) ? 99 : minor);
}

const byTopic = (a: ScenarioDef, b: ScenarioDef) => topicKey(a.topic) - topicKey(b.topic);
const EXAM_DEFS = SCENARIO_DEFS.filter((d) => d.exam).sort(byTopic);
const EXTRA_DEFS = SCENARIO_DEFS.filter((d) => !d.exam).sort(byTopic);
const EXAM_DOMAINS = [...new Set(EXAM_DEFS.map((d) => d.topic[0]))];

function loadProgress(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export default function App() {
  const [defId, setDefId] = useState<string>(
    () => localStorage.getItem(LAST_KEY) ?? SCENARIO_DEFS[0].id,
  );
  const [instance, setInstance] = useState<ScenarioInstance>(() => generateScenario(defId));
  const sessionsRef = useRef<Record<string, Session>>({});
  const [activeDev, setActiveDev] = useState('');
  const [, setTick] = useState(0);
  const [progress, setProgress] = useState<Record<string, boolean>>(loadProgress);
  const [openHints, setOpenHints] = useState<Set<number>>(new Set());
  const [view, setView] = useState<'labs' | 'sandbox'>('labs');
  const [extraOpen, setExtraOpen] = useState<boolean>(() =>
    EXTRA_DEFS.some((d) => d.id === defId),
  );

  const devMap = useMemo(() => {
    const m: Record<string, DeviceState> = {};
    for (const d of instance.devices) m[d.id] = d;
    return m;
  }, [instance]);

  const eventsRef = useRef<PingEvent[]>([]);

  // (Re)initialize sessions when the instance changes
  useEffect(() => {
    const s: Record<string, Session> = {};
    for (const d of instance.devices) {
      s[d.id] = makeSession(d.kind);
      s[d.id].buffer.push(`--- Console: ${d.id} (${d.kind}) ---`, '');
    }
    sessionsRef.current = s;
    eventsRef.current = [];
    setActiveDev(instance.devices[0].id);
    setOpenHints(new Set());
  }, [instance]);

  function pickScenario(id: string) {
    setView('labs');
    setDefId(id);
    localStorage.setItem(LAST_KEY, id);
    setInstance(generateScenario(id));
  }

  const sim = { events: eventsRef.current, links: instance.links };
  const results = instance.objectives.map((o) => o.check(devMap, sim));
  const allDone = results.length > 0 && results.every(Boolean);

  useEffect(() => {
    if (allDone && !progress[instance.defId]) {
      const next = { ...progress, [instance.defId]: true };
      setProgress(next);
      localStorage.setItem(PROGRESS_KEY, JSON.stringify(next));
    }
  }, [allDone, instance.defId, progress]);

  const examDone = EXAM_DEFS.filter((d) => progress[d.id]).length;
  const extraDone = EXTRA_DEFS.filter((d) => progress[d.id]).length;
  const ses = sessionsRef.current[activeDev];
  const dev = devMap[activeDev];

  const scenarioItem = (d: ScenarioDef) => (
    <button
      key={d.id}
      className={`scenario-item ${view === 'labs' && d.id === defId ? 'active' : ''}`}
      onClick={() => pickScenario(d.id)}
    >
      <span className="scenario-topic">{d.topic}</span>
      <span className="scenario-title">{d.title}</span>
      {progress[d.id] && <span className="scenario-done">✓</span>}
    </button>
  );

  return (
    <div className="app">
      <header className="header">
        <h1>Cisco CLI Drill</h1>
        <span className="header-progress">
          {examDone} / {EXAM_DEFS.length} exam labs · {extraDone} / {EXTRA_DEFS.length} extra
        </span>
      </header>

      <div className="layout">
        <aside className="sidebar">
          <button
            className={`scenario-item sandbox-item ${view === 'sandbox' ? 'active' : ''}`}
            onClick={() => setView('sandbox')}
          >
            <span className="scenario-topic">🛠</span>
            <span className="scenario-title">Sandbox (free play)</span>
          </button>

          {EXAM_DOMAINS.map((dom) => (
            <div key={dom}>
              <div className="side-head">
                {dom} · {DOMAIN_NAMES[dom] ?? ''}
              </div>
              {EXAM_DEFS.filter((d) => d.topic[0] === dom).map(scenarioItem)}
            </div>
          ))}

          <button className="side-head side-toggle" onClick={() => setExtraOpen((o) => !o)}>
            {extraOpen ? '▾' : '▸'} Extra practice
            <span className="side-sub">not configure-tested</span>
          </button>
          {extraOpen && EXTRA_DEFS.map(scenarioItem)}
        </aside>

        {view === 'sandbox' && <Sandbox />}
        {view === 'labs' && (
        <main className="main">
          <section className="panel">
            <div className="panel-head">
              <h2>
                {instance.topic} — {instance.title}
              </h2>
              <div className="panel-actions">
                <button onClick={() => setInstance(generateScenario(defId, instance.seed))}>
                  Restart
                </button>
                <button onClick={() => setInstance(generateScenario(defId))}>Randomize</button>
              </div>
            </div>
            <div className="description">
              {instance.description.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </div>

            <details className="lab-topo" open>
              <summary>Topology (hover a device for its interfaces)</summary>
              <Topology devices={devMap} links={instance.links} />
            </details>

            <ol className="objectives">
              {instance.objectives.map((o, i) => (
                <li key={i} className={results[i] ? 'done' : ''}>
                  <div className="objective-row">
                    <span className="objective-mark">{results[i] ? '✓' : '○'}</span>
                    <span className="objective-text">{o.text}</span>
                    <button
                      className="hint-btn"
                      onClick={() =>
                        setOpenHints((prev) => {
                          const next = new Set(prev);
                          if (next.has(i)) next.delete(i);
                          else next.add(i);
                          return next;
                        })
                      }
                    >
                      {openHints.has(i) ? 'Hide hint' : 'Hint'}
                    </button>
                  </div>
                  {openHints.has(i) && <pre className="hint">{o.hint.join('\n')}</pre>}
                </li>
              ))}
            </ol>

            {allDone && (
              <div className="complete-banner">
                Lab complete — nice work. Hit Randomize to run it again with new values.
              </div>
            )}
          </section>

          <section className="term-panel">
            <div className="dev-tabs">
              {instance.devices.map((d) => (
                <button
                  key={d.id}
                  className={`dev-tab ${d.id === activeDev ? 'active' : ''}`}
                  onClick={() => setActiveDev(d.id)}
                >
                  {d.name}
                  {d.name !== d.id ? ` (${d.id})` : ''}
                </button>
              ))}
            </div>
            {dev && ses && (
              <Terminal
                key={String(instance.seed) + activeDev}
                ctx={{ dev, ses, devices: devMap, links: instance.links, events: eventsRef.current }}
                onChange={() => setTick((t) => t + 1)}
              />
            )}
          </section>
        </main>
        )}
      </div>
    </div>
  );
}
