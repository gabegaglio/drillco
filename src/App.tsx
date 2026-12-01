import { useEffect, useMemo, useRef, useState } from 'react';
import type { DeviceState, PingEvent, ScenarioDef, ScenarioInstance, Session } from './engine/types';
import { makeSession, normalizeDevice } from './engine/device';
import { SCENARIO_DEFS, generateScenario, objectiveDevice } from './scenarios';
import { DOMAIN_NAMES, DOMAIN_WEIGHT, type Domain } from './domains';
import Terminal from './components/Terminal';
import PcSettings, { PcTabs, type PcView } from './components/PcSettings';
import Sandbox from './components/Sandbox';
import Topology from './components/Topology';
import SplitPane from './components/SplitPane';
import Reference from './components/Reference';
import { noteUrl, SHOW_VAULT } from './components/links';

type View = 'labs' | 'sandbox' | 'reference';
type Mode = 'practice' | 'exam';
interface Prog {
  done?: boolean;
  best?: { right: number; total: number; ms: number };
  attempts?: number;
}

const PROGRESS_KEY = 'ccd:progress2';
const store = {
  get<T>(k: string, d: T): T {
    try {
      const v = localStorage.getItem(k);
      return v === null ? d : (JSON.parse(v) as T);
    } catch {
      return d;
    }
  },
  set(k: string, v: unknown) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* storage unavailable */
    }
  },
};

/** In-progress lab, saved per scenario so a reload (or coming back to the lab) resumes it. */
interface SavedLab {
  seed: number;
  mode: Mode;
  devices: DeviceState[];
  sessions: Record<string, Session>;
  events: PingEvent[];
  activeDev: string;
  start: number;
  graded: { results: boolean[]; ms: number } | null;
}
const LAB_KEY = (id: string) => `ccd:lab:${id}`;
const MAX_BUFFER = 500;
const savedSeed = (id: string) => store.get<SavedLab | null>(LAB_KEY(id), null)?.seed;
const clearLab = (id: string) => {
  try {
    localStorage.removeItem(LAB_KEY(id));
  } catch {
    /* storage unavailable */
  }
};

/** The saved state for this exact instance (same lab + seed + device set), if any. */
function loadLab(inst: ScenarioInstance): SavedLab | null {
  const s = store.get<SavedLab | null>(LAB_KEY(inst.defId), null);
  if (!s || s.seed !== inst.seed || !Array.isArray(s.devices) || !s.sessions) return null;
  const ids = inst.devices.map((d) => d.id).join();
  if (s.devices.map((d) => d.id).join() !== ids) return null; // lab changed since it was saved
  return s;
}

/** numeric sort key for exam-topic strings: '2.5' < '3.3'; 'x' minors sort last in domain */
function topicKey(t: string): number {
  const [major, rest] = t.split('.');
  const minor = rest ? parseFloat(rest) : 0;
  return Number(major) * 100 + (Number.isNaN(minor) ? 99 : minor);
}
const byTopic = (a: ScenarioDef, b: ScenarioDef) => topicKey(a.topic) - topicKey(b.topic) || Number(!!a.troubleshoot) - Number(!!b.troubleshoot);
const EXAM_DEFS = SCENARIO_DEFS.filter((d) => d.tier === 'exam').sort(byTopic);
const DESCRIBE_DEFS = SCENARIO_DEFS.filter((d) => d.tier === 'describe').sort(byTopic);
const BEYOND_DEFS = SCENARIO_DEFS.filter((d) => d.tier === 'beyond').sort(byTopic);
const EXAM_DOMAINS = [...new Set(EXAM_DEFS.map((d) => d.topic[0]))].sort();

function parseHash(): { view: View; id?: string; seed?: number } {
  const [, view, id, seed] = window.location.hash.split('/');
  if (view === 'sandbox' || view === 'reference') return { view };
  return { view: 'labs', id: id || undefined, seed: seed ? +seed : undefined };
}

/** "ip address 10.1.1.1 255.255.255.0" → "ip address A.B.C.D A.B.C.D" */
function skeleton(cmd: string): string {
  return cmd
    .split(' ')
    .map((t) =>
      /^\d{1,3}(\.\d{1,3}){3}$/.test(t)
        ? 'A.B.C.D'
        : /^[0-9a-f]*:[0-9a-f:]*(\/\d+)?$/i.test(t) && t.includes(':')
          ? 'X:X::X' + (t.includes('/') ? '/LEN' : '')
          : /^\d+$/.test(t)
            ? 'N'
            : t,
    )
    .join(' ');
}

const SIDE_DEFAULT = 270;
const SIDE_MIN = 180;
const SIDE_MAX = 520;

const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

export default function App() {
  const initial = parseHash();
  const [view, setView] = useState<View>(initial.view);
  const [mode, setMode] = useState<Mode>(() => store.get('ccd:mode', 'practice'));
  const [theme, setTheme] = useState<string>(() => store.get('ccd:theme', 'system'));
  const [defId, setDefId] = useState<string>(() => initial.id ?? store.get('ccd:lastScenario', EXAM_DEFS[0].id));
  const [instance, setInstance] = useState<ScenarioInstance>(() => generateScenario(defId, initial.seed ?? savedSeed(defId)));
  const [restarts, setRestarts] = useState(0);
  const [progress, setProgress] = useState<Record<string, Prog>>(() => store.get(PROGRESS_KEY, {}));
  const [drawer, setDrawer] = useState(false);
  const [sideW, setSideW] = useState<number>(() => store.get('ccd:sideW', SIDE_DEFAULT));
  const [sideHidden, setSideHidden] = useState<boolean>(() => store.get('ccd:sideHidden', false));
  const sideDrag = useRef(false);
  const [openTiers, setOpenTiers] = useState<Record<string, boolean>>(() => ({
    describe: DESCRIBE_DEFS.some((d) => d.id === defId),
    beyond: BEYOND_DEFS.some((d) => d.id === defId),
  }));

  useEffect(() => store.set('ccd:mode', mode), [mode]);
  useEffect(() => store.set('ccd:sideW', sideW), [sideW]);
  useEffect(() => store.set('ccd:sideHidden', sideHidden), [sideHidden]);
  useEffect(() => {
    store.set('ccd:theme', theme);
    if (theme === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);
  useEffect(() => {
    const target = view === 'labs' ? `#/labs/${instance.defId}/${instance.seed}` : `#/${view}`;
    if (window.location.hash !== target) history.replaceState(null, '', target);
  }, [view, instance]);
  useEffect(() => {
    const onHash = () => {
      const h = parseHash();
      setView(h.view);
      if (h.view === 'labs' && h.id && (h.id !== instance.defId || (h.seed && h.seed !== instance.seed))) {
        setDefId(h.id);
        setInstance(generateScenario(h.id, h.seed ?? savedSeed(h.id)));
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  });

  function pick(id: string, seed?: number) {
    setView('labs');
    setDefId(id);
    store.set('ccd:lastScenario', id);
    setInstance(generateScenario(id, seed ?? savedSeed(id)));
    setDrawer(false);
  }

  function saveProgress(id: string, p: Prog) {
    setProgress((cur) => {
      const next = { ...cur, [id]: { ...cur[id], ...p } };
      store.set(PROGRESS_KEY, next);
      return next;
    });
  }

  /** Next lab, weighted by blueprint % and by what you haven't mastered. */
  function drillMe() {
    const weights = EXAM_DEFS.map((d) => {
      const p = progress[d.id];
      const mastered = p?.best && p.best.right === p.best.total;
      return DOMAIN_WEIGHT[d.topic[0] as Domain] * (mastered ? 0.25 : p?.done ? 0.6 : 1.4) * (d.id === defId ? 0.1 : 1);
    });
    let x = Math.random() * weights.reduce((a, b) => a + b, 0);
    for (let k = 0; k < EXAM_DEFS.length; k++) {
      x -= weights[k];
      if (x <= 0) return pick(EXAM_DEFS[k].id);
    }
    pick(EXAM_DEFS[0].id);
  }

  const examDone = EXAM_DEFS.filter((d) => progress[d.id]?.done).length;

  const item = (d: ScenarioDef) => {
    const p = progress[d.id];
    return (
      <button key={d.id} className={`scenario-item ${view === 'labs' && d.id === defId ? 'active' : ''}`} onClick={() => pick(d.id)}>
        <span className="scenario-topic">{d.topic}</span>
        <span className="scenario-title">
          {d.troubleshoot && <span className="ts-badge" title="Troubleshooting lab">fix</span>}
          {d.title}
        </span>
        {p?.best ? (
          <span className={`scenario-score ${p.best.right === p.best.total ? 'full' : ''}`} title={`Best exam-mode score, ${fmt(p.best.ms)}`}>
            {Math.round((100 * p.best.right) / p.best.total)}%
          </span>
        ) : p?.done ? (
          <span className="scenario-done">✓</span>
        ) : null}
      </button>
    );
  };

  return (
    <div className="app">
      <header className="header">
        <button className="menu-btn" aria-label="Labs" onClick={() => setDrawer((o) => !o)}>
          ☰
        </button>
        <h1>
          DRILLCO <span className="h1-sub">CCNA 200-301</span>
        </h1>
        <nav className="nav">
          {(
            [
              ['labs', 'Labs'],
              ['sandbox', 'Sandbox'],
              ['reference', 'Commands'],
            ] as const
          ).map(([v, label]) => (
            <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>
              {label}
            </button>
          ))}
        </nav>
        <div className="header-right">
          {view === 'labs' && (
            <>
              <div className="seg" role="radiogroup" aria-label="Mode">
                <button className={mode === 'practice' ? 'on' : ''} onClick={() => setMode('practice')} title="Live checkmarks and hints">
                  Practice
                </button>
                <button className={mode === 'exam' ? 'on' : ''} onClick={() => setMode('exam')} title="Timed, no hints, graded at the end">
                  Exam
                </button>
              </div>
              <button onClick={drillMe} title="Pick my next lab (weighted by exam % and what I haven't mastered)">
                Drill me
              </button>
            </>
          )}
          <span className="header-progress">
            {examDone}/{EXAM_DEFS.length} exam labs
          </span>
          <button
            className="theme-btn"
            title="Theme: follows your system, or force dark / light"
            onClick={() => setTheme((t) => (t === 'system' ? 'dark' : t === 'dark' ? 'light' : 'system'))}
          >
            {theme === 'light' ? 'Light' : theme === 'dark' ? 'Dark' : 'Auto'} theme
          </button>
        </div>
      </header>

      <div className="layout">
        {view === 'labs' && (
          <aside className={`sidebar ${drawer ? 'open' : ''} ${sideHidden ? 'hidden' : ''}`} style={{ ['--side-w' as string]: `${sideW}px` }}>
            <div className="side-top">
              <span>Labs</span>
              <button className="side-collapse" title="Collapse the lab list" aria-label="Collapse the lab list" onClick={() => setSideHidden(true)}>
                «
              </button>
            </div>
            {EXAM_DOMAINS.map((dom) => (
              <div key={dom}>
                <div className="side-head">
                  {dom} · {DOMAIN_NAMES[dom as Domain]}
                  <span className="side-weight">{DOMAIN_WEIGHT[dom as Domain]}%</span>
                </div>
                {EXAM_DEFS.filter((d) => d.topic[0] === dom).map(item)}
              </div>
            ))}
            {(
              [
                ['describe', 'Describe-level (bonus)', 'on the exam as concepts', DESCRIBE_DEFS],
                ['beyond', 'Beyond CCNA v1.1', 'not on the exam', BEYOND_DEFS],
              ] as const
            ).map(([k, label, sub, defs]) => (
              <div key={k}>
                <button className="side-head side-toggle" onClick={() => setOpenTiers((o) => ({ ...o, [k]: !o[k] }))}>
                  {openTiers[k] ? '▾' : '▸'} {label}
                  <span className="side-sub">{sub}</span>
                </button>
                {openTiers[k] && defs.map(item)}
              </div>
            ))}
          </aside>
        )}
        {view === 'labs' && !sideHidden && (
          <div
            className="side-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the lab list"
            title="Drag to resize · double-click to reset"
            onPointerDown={(e) => {
              sideDrag.current = true;
              (e.target as Element).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!sideDrag.current) return;
              const left = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().left;
              const w = e.clientX - left;
              if (w < SIDE_MIN - 60) {
                // dragged well past the minimum: snap shut, like a Windows/VS Code pane
                sideDrag.current = false;
                setSideHidden(true);
                return;
              }
              setSideW(Math.min(SIDE_MAX, Math.max(SIDE_MIN, w)));
            }}
            onPointerUp={() => (sideDrag.current = false)}
            onDoubleClick={() => setSideW(SIDE_DEFAULT)}
          />
        )}
        {view === 'labs' && sideHidden && (
          <button className="side-rail" title="Show the lab list" aria-label="Show the lab list" onClick={() => setSideHidden(false)}>
            <span>»</span>
            <span className="side-rail-label">Labs</span>
          </button>
        )}
        {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}

        {view === 'labs' && (
          <LabView
            key={`${instance.defId}-${instance.seed}-${mode}-${restarts}`}
            instance={instance}
            def={SCENARIO_DEFS.find((d) => d.id === instance.defId)!}
            mode={mode}
            progress={progress[instance.defId]}
            onRestart={() => {
              clearLab(defId);
              setRestarts((n) => n + 1);
              setInstance(generateScenario(defId, instance.seed));
            }}
            onRandomize={() => {
              clearLab(defId);
              setInstance(generateScenario(defId));
            }}
            onProgress={(p) => saveProgress(instance.defId, p)}
          />
        )}
        {view === 'sandbox' && <Sandbox />}
        {view === 'reference' && <Reference />}
      </div>
    </div>
  );
}

interface LabProps {
  instance: ScenarioInstance;
  def: ScenarioDef;
  mode: Mode;
  progress?: Prog;
  onRestart: () => void;
  onRandomize: () => void;
  onProgress: (p: Prog) => void;
}

function LabView({ instance: generated, def, mode, progress, onRestart, onRandomize, onProgress }: LabProps) {
  const [saved] = useState(() => loadLab(generated));
  const resume = saved?.mode === mode ? saved : null; // exam timer/grade only carry over within the same mode
  const instance = useMemo(
    () => (saved ? { ...generated, devices: saved.devices.map(normalizeDevice) } : generated),
    [generated, saved],
  );
  const devMap = useMemo(() => {
    const m: Record<string, DeviceState> = {};
    for (const d of instance.devices) m[d.id] = d;
    return m;
  }, [instance]);
  const sessions = useRef<Record<string, Session>>({});
  const events = useRef<PingEvent[]>([]);
  if (!Object.keys(sessions.current).length && saved) {
    sessions.current = saved.sessions;
    events.current = saved.events ?? [];
  }
  if (!Object.keys(sessions.current).length) {
    for (const d of instance.devices) {
      const s = makeSession(d.kind);
      s.buffer.push(
        d.kind === 'pc'
          ? `--- ${d.name} (host) — ping, tracert, ipconfig [/all|/renew|/release], arp -a ---`
          : `--- ${d.name} console (${d.kind === 'switch' ? 'multilayer switch' : 'router'}) — ? for help, ★ = on the exam, Tab completes ---`,
        '',
      );
      sessions.current[d.id] = s;
    }
  }
  const firstDev = instance.devices.find((d) => d.kind !== 'pc')?.id ?? instance.devices[0].id;
  const [activeDev, setActiveDev] = useState(saved && devMap[saved.activeDev] ? saved.activeDev : firstDev);
  const [, setTick] = useState(0);
  const [pcView, setPcView] = useState<PcView>('cmd');
  const [hintLv, setHintLv] = useState<Record<number, number>>({});
  const startRef = useRef(resume?.start ?? Date.now());
  const [now, setNow] = useState(Date.now());
  const [graded, setGraded] = useState<{ results: boolean[]; ms: number } | null>(resume?.graded ?? null);

  function saveLab(over: Partial<SavedLab> = {}) {
    const trimmed: Record<string, Session> = {};
    for (const [id, s] of Object.entries(sessions.current)) trimmed[id] = { ...s, buffer: s.buffer.slice(-MAX_BUFFER) };
    store.set(LAB_KEY(instance.defId), {
      seed: instance.seed,
      mode,
      devices: instance.devices,
      sessions: trimmed,
      events: events.current,
      activeDev,
      start: startRef.current,
      graded,
      ...over,
    } satisfies SavedLab);
  }
  const selectDev = (id: string) => {
    setActiveDev(id);
    saveLab({ activeDev: id });
  };
  const exam = mode === 'exam';
  const limitMs = Math.max(8, instance.objectives.length * 3) * 60000;

  useEffect(() => {
    if (!exam || graded) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [exam, graded]);

  const sim = { events: events.current, links: instance.links };
  const live = instance.objectives.map((o) => {
    try {
      return o.check(devMap, sim);
    } catch {
      return false;
    }
  });
  const allDone = live.length > 0 && live.every(Boolean);

  useEffect(() => {
    if (!exam && allDone && !progress?.done) onProgress({ done: true });
  }, [allDone]); // eslint-disable-line react-hooks/exhaustive-deps

  function grade() {
    const ms = Date.now() - startRef.current;
    const right = live.filter(Boolean).length;
    setGraded({ results: live, ms });
    saveLab({ graded: { results: live, ms } });
    const best = progress?.best;
    const better = !best || right / live.length > best.right / best.total || (right === best.right && ms < best.ms);
    onProgress({ attempts: (progress?.attempts ?? 0) + 1, ...(better ? { best: { right, total: live.length, ms } } : {}), ...(right === live.length ? { done: true } : {}) });
  }

  const dev = devMap[activeDev];
  const ses = sessions.current[activeDev];
  const multi = instance.devices.length > 1;

  const cycleHint = (i: number) =>
    setHintLv((h) => {
      const cur = h[i] ?? 0;
      const o = instance.objectives[i];
      let next = cur + 1;
      if (next === 1 && !o.nudge) next = 2;
      if (next > 3) next = 0;
      return { ...h, [i]: next };
    });

  const task = (
    <section className="panel task">
      <div className="panel-head">
        <h2>
          <span className="badge">{instance.topic}</span> {instance.title}
        </h2>
        <div className="panel-actions">
          <button onClick={onRestart} title="Same lab, same values, fresh devices">
            Restart
          </button>
          <button onClick={onRandomize} title="Same skill, new topology/values/variant">
            New variant
          </button>
          <button onClick={() => navigator.clipboard?.writeText(window.location.href)} title="Copy a link to exactly this lab">
            Copy link
          </button>
          {SHOW_VAULT && def.note && (
            <a className="btn" href={noteUrl(def.note)} target="_blank" rel="noreferrer" title="Open the matching note in your vault (notes.lan)">
              Vault note ↗
            </a>
          )}
        </div>
      </div>
      <div className="tags">
        {def.tier === 'exam' && <span className="tag exam">exam topic</span>}
        {def.tier === 'describe' && <span className="tag describe">describe-level</span>}
        {def.tier === 'beyond' && <span className="tag beyond">beyond CCNA</span>}
        {def.troubleshoot && <span className="tag ts">troubleshooting</span>}
        {exam && !graded && (
          <span className={`tag timer ${now - startRef.current > limitMs ? 'over' : ''}`}>
            ⏱ {fmt(now - startRef.current)} / {fmt(limitMs)}
          </span>
        )}
      </div>
      <div className="description">
        {instance.description.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </div>

      {multi && (
        <details className="lab-topo" open>
          <summary>Topology — hover a device for its interfaces, click to open its console</summary>
          <Topology devices={devMap} links={instance.links} activeDev={activeDev} onSelect={selectDev} />
        </details>
      )}

      <ol className="objectives">
        {instance.objectives.map((o, i) => {
          const state = exam ? (graded ? (graded.results[i] ? 'done' : 'missed') : '') : live[i] ? 'done' : '';
          const lv = hintLv[i] ?? 0;
          const devId = objectiveDevice(instance, i);
          return (
            <li key={i} className={state}>
              <div className="objective-row">
                <span className="objective-mark">{state === 'done' ? '✓' : state === 'missed' ? '✗' : i + 1}</span>
                <span className="objective-text">{o.text}</span>
                {(!exam || graded) && (
                  <button className="hint-btn" onClick={() => cycleHint(i)}>
                    {lv === 0 ? 'Hint' : lv === 3 ? 'Hide' : lv === 1 ? 'More' : 'Commands'}
                  </button>
                )}
              </div>
              {lv === 1 && o.nudge && <p className="nudge">{o.nudge}</p>}
              {lv >= 2 && (
                <div className="hint">
                  {multi && <div className="hint-dev">on {devMap[devId]?.name ?? devId}:</div>}
                  <pre>{o.hint.map((h) => (h === '<Enter>' ? '⏎ (press Enter)' : lv === 2 ? skeleton(h) : h)).join('\n')}</pre>
                  {lv === 2 && <div className="hint-note">Values hidden — fill them in from the task. "Commands" again shows everything.</div>}
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {exam && !graded && (
        <div className="exam-bar">
          <span>Exam mode: no hints, no live checks. Grade when you think you're done.</span>
          <button className="primary" onClick={grade}>
            Grade
          </button>
        </div>
      )}
      {exam && graded && (
        <div className={`complete-banner ${graded.results.every(Boolean) ? '' : 'partial'}`}>
          Score {graded.results.filter(Boolean).length}/{graded.results.length} in {fmt(graded.ms)}
          {progress?.best && ` · best ${progress.best.right}/${progress.best.total} (${fmt(progress.best.ms)})`}. Missed items now show hints.
          <div className="banner-actions">
            <button onClick={onRestart}>Retry this lab</button>
            <button className="primary" onClick={onRandomize}>
              New variant
            </button>
          </div>
        </div>
      )}
      {!exam && allDone && (
        <div className="complete-banner">
          Lab complete. Run "New variant" for different ports, addressing and task wording — or try it in Exam mode.
        </div>
      )}
    </section>
  );

  const term = (
    <section className="term-panel">
      <div className="dev-tabs" role="tablist">
        {instance.devices.map((d) => (
          <button key={d.id} role="tab" aria-selected={d.id === activeDev} className={`dev-tab ${d.id === activeDev ? 'active' : ''} kind-${d.kind}`} onClick={() => selectDev(d.id)}>
            {d.name}
            {d.name !== d.id ? <span className="dev-id"> {d.id}</span> : null}
          </button>
        ))}
      </div>
      {dev?.kind === 'pc' && <PcTabs value={pcView} onChange={setPcView} />}
      {dev && ses && (dev.kind === 'pc' && pcView === 'ip' ? (
        <PcSettings key={activeDev} ctx={{ dev, ses, devices: devMap, links: instance.links, events: events.current }} onChange={() => {
            saveLab();
            setTick((t) => t + 1);
          }} />
      ) : (
        <Terminal key={activeDev} ctx={{ dev, ses, devices: devMap, links: instance.links, events: events.current, sessions: sessions.current }} onChange={() => {
            saveLab();
            setTick((t) => t + 1);
          }} />
      ))}
    </section>
  );

  return (
    <main className="main">
      <SplitPane left={task} right={term} storageKey="ccd:split-lab" initial={0.42} />
    </main>
  );
}
