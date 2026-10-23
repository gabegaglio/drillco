// PARKED — not part of the build. Restore to src/components/Quiz.tsx (see parked/quiz/README.md).
import { useEffect, useMemo, useRef, useState } from 'react';
import { nextQuestion, checkText, DOMAIN_NAMES, VAULT_QUESTIONS, EXAM_COMMAND_COUNT, GENERATORS, type Domain, type Question } from '../quiz/questions';
import { noteUrl } from './links';

const STATS_KEY = 'ccd:quiz-stats';
type Stats = Record<string, { right: number; total: number }>;
const loadStats = (): Stats => {
  try {
    return JSON.parse(localStorage.getItem(STATS_KEY) ?? '{}');
  } catch {
    return {};
  }
};
const DOMAINS: Domain[] = ['1', '2', '3', '4', '5'];

export default function Quiz() {
  const [domains, setDomains] = useState<Domain[]>([]);
  const [sources, setSources] = useState<('generated' | 'vault')[]>(['generated', 'vault']);
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 2 ** 31));
  const [stats, setStats] = useState<Stats>(loadStats);
  const [picked, setPicked] = useState<number[]>([]);
  const [text, setText] = useState('');
  const [shown, setShown] = useState<null | boolean>(null);
  const [session, setSession] = useState({ right: 0, total: 0, streak: 0 });
  const inputRef = useRef<HTMLInputElement>(null);

  const weak = useMemo(() => {
    const w: Record<string, number> = {};
    for (const d of DOMAINS) {
      const s = stats[d];
      w[d] = s && s.total >= 5 ? Math.max(0, 1 - s.right / s.total) * 1.5 : 0.3;
    }
    return w;
  }, [stats]);
  const q: Question = useMemo(() => nextQuestion(seed, { domains, sources }, weak), [seed, domains, sources]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setPicked([]);
    setText('');
    setShown(null);
    if (q.kind === 'text') setTimeout(() => inputRef.current?.focus(), 0);
  }, [q]);

  function record(ok: boolean) {
    setShown(ok);
    setSession((s) => ({ right: s.right + (ok ? 1 : 0), total: s.total + 1, streak: ok ? s.streak + 1 : 0 }));
    const next = { ...stats, [q.domain]: { right: (stats[q.domain]?.right ?? 0) + (ok ? 1 : 0), total: (stats[q.domain]?.total ?? 0) + 1 } };
    setStats(next);
    try {
      localStorage.setItem(STATS_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }
  const next = () => setSeed(Math.floor(Math.random() * 2 ** 31));
  function submit() {
    if (shown !== null) return next();
    if (q.kind === 'text') {
      if (text.trim()) record(checkText(q, text));
    } else if ((q.kind === 'mc' || q.kind === 'multi') && picked.length) {
      record([...picked].sort().join() === [...(q.correct ?? [])].sort().join());
    }
  }

  const toggleDomain = (d: Domain) => setDomains((ds) => (ds.includes(d) ? ds.filter((x) => x !== d) : [...ds, d]));
  const toggleSource = (s: 'generated' | 'vault') => setSources((ss) => (ss.includes(s) ? (ss.length > 1 ? ss.filter((x) => x !== s) : ss) : [...ss, s]));

  return (
    <main className="main quiz">
      <section className="panel quiz-filters">
        <div className="chips">
          {DOMAINS.map((d) => (
            <button key={d} className={`chip ${domains.length === 0 || domains.includes(d) ? 'on' : ''}`} onClick={() => toggleDomain(d)}>
              {d}. {DOMAIN_NAMES[d]}
            </button>
          ))}
          <button className={`chip ${sources.includes('generated') ? 'on' : ''}`} onClick={() => toggleSource('generated')}>
            Generated ({GENERATORS.length - 1} kinds)
          </button>
          <button className={`chip ${sources.includes('vault') ? 'on' : ''}`} onClick={() => toggleSource('vault')}>
            Vault ({VAULT_QUESTIONS.length} + {EXAM_COMMAND_COUNT} commands)
          </button>
          <span>
            Session {session.right}/{session.total}
          </span>
        </div>
      </section>
      <section className="panel quiz-card">
        <h2>{q.prompt}</h2>
        {q.code && <pre className="q-code">{q.code}</pre>}
        {(q.kind === 'mc' || q.kind === 'multi') && (
          <ol className="q-options">
            {q.options!.map((o, i) => (
              <li key={i}>
                <button disabled={shown !== null} className={picked.includes(i) ? 'picked' : ''} onClick={() => setPicked((p) => (q.kind === 'mc' ? [i] : p.includes(i) ? p.filter((x) => x !== i) : [...p, i]))}>
                  {o}
                </button>
              </li>
            ))}
          </ol>
        )}
        {q.kind === 'text' && <input ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} disabled={shown !== null} onKeyDown={(e) => e.key === 'Enter' && submit()} />}
        {q.kind === 'flash' && shown === null && <button onClick={() => setShown(false)}>Show answer</button>}
        {shown !== null && (
          <div>
            {q.kind !== 'flash' && <strong>{shown ? 'Correct.' : 'Not quite.'}</strong>}
            <p>{q.explain}</p>
            {q.note && (
              <a href={noteUrl(q.note)} target="_blank" rel="noreferrer">
                Open the vault note ↗
              </a>
            )}
          </div>
        )}
        <div>
          {q.kind === 'flash' && shown !== null ? (
            <>
              <button onClick={() => (record(true), next())}>I knew it</button>
              <button onClick={() => (record(false), next())}>I didn't</button>
            </>
          ) : (
            <button onClick={submit}>{shown === null ? 'Check' : 'Next'}</button>
          )}
        </div>
      </section>
    </main>
  );
}
