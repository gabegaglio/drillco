import { useMemo, useState } from 'react';
import { ALL } from '../engine/parser';
import type { Mode, Spec } from '../engine/types';

const MODE_LABEL: Record<Mode, string> = {
  user: 'User EXEC',
  priv: 'Priv EXEC',
  config: 'Global',
  'config-if': 'Interface',
  'config-subif': 'Subinterface',
  'config-vlan': 'VLAN',
  'config-line': 'Line',
  'config-router': 'Router',
  'config-std-nacl': 'Std ACL',
  'config-ext-nacl': 'Ext ACL',
  'config-dhcp': 'DHCP pool',
  'config-arp-nacl': 'ARP ACL',
  pc: 'PC',
};

function pattern(s: Spec): string {
  return s.toks
    .map((t) => {
      const w = t.kind === 'kw' ? t.word : `<${t.placeholder ?? t.word}>`;
      return t.optional ? `[${w}]` : w;
    })
    .join(' ');
}

interface Row {
  cmd: string;
  modes: string;
  exam: boolean;
  help: string;
}

function rows(): Row[] {
  const seen = new Map<string, Row>();
  for (const s of ALL) {
    let cmd = pattern(s);
    // collapse the generated ACL entry permutations into one readable line each
    if (/^(access-list <|permit |deny )/.test(cmd) && /(any|host|A\.B\.C\.D)/.test(cmd)) {
      cmd = cmd
        .replace(/(host <A\.B\.C\.D>|<A\.B\.C\.D> <A\.B\.C\.D>|any)/g, '{any | host A.B.C.D | A.B.C.D WILDCARD}')
        .replace(/(\{any \| host A\.B\.C\.D \| A\.B\.C\.D WILDCARD\} ?)+/g, (m) => (m.split('{').length > 2 ? '<source> <destination> ' : '<source> '))
        .trim();
    }
    const modes = [...new Set(s.modes.map((m) => MODE_LABEL[m]))].join(', ');
    const key = `${modes}|${cmd}`;
    if (seen.has(key)) continue;
    const GENERIC = new Set(['any', 'host', 'in', 'out', 'eq', 'enable', 'disable', 'default', 'no', 'all', 'none', 'add']);
    let help =
      [...s.toks].reverse().find((t) => t.kind === 'kw' && !GENERIC.has(t.word) && t.help)?.help ??
      s.toks.find((t) => t.kind !== 'kw' && t.help)?.help ??
      '';
    if (/^(access-list <1|permit|deny)/.test(cmd) && !cmd.includes('remark')) {
      const act = cmd.includes('deny') ? 'Deny' : 'Permit';
      help = cmd.includes('<destination>')
        ? `${act} matching packets — extended ACL entry (protocol, source, destination${cmd.includes(' eq ') ? ', destination port' : ''})`
        : `${act} matching packets — standard ACL entry (source address only)`;
    }
    if (s.toks[0]?.word === 'no' && help) help = `Remove / undo: ${help.charAt(0).toLowerCase()}${help.slice(1)}`;
    seen.set(key, { cmd, modes, exam: !!s.exam, help });
  }
  return [...seen.values()].sort((a, b) => a.cmd.localeCompare(b.cmd));
}

export default function Reference() {
  const all = useMemo(rows, []);
  const [q, setQ] = useState('');
  const [examOnly, setExamOnly] = useState(true);
  const [mode, setMode] = useState('');
  const list = all.filter(
    (r) => (!examOnly || r.exam) && (!mode || r.modes.includes(mode)) && (!q || r.cmd.toLowerCase().includes(q.toLowerCase()) || r.help.toLowerCase().includes(q.toLowerCase())),
  );
  const examCount = all.filter((r) => r.exam).length;
  return (
    <main className="main reference">
      <section className="panel">
        <div className="toolbar">
          <input className="search" placeholder="Search commands or descriptions…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="">All modes</option>
            {[...new Set(Object.values(MODE_LABEL))].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" checked={examOnly} onChange={(e) => setExamOnly(e.target.checked)} /> Exam commands only
          </label>
        </div>
        <p className="hint-line">
          {examCount} of {all.length} simulated commands are on the CCNA 200-301 v1.1 exam (★ in the CLI's <code>?</code> help). The CLI also knows the rest of
          IOS's keywords so abbreviations behave like a real router — <code>?</code> lists those as "not simulated".
        </p>
      </section>
      <section className="panel ref-table-wrap">
        <table className="ref-table">
          <thead>
            <tr>
              <th>Command</th>
              <th>Mode</th>
              <th>What it does</th>
            </tr>
          </thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.modes + r.cmd}>
                <td>
                  <code>{r.cmd}</code> {r.exam && <span className="star" title="On the CCNA exam">★</span>}
                </td>
                <td className="muted">{r.modes}</td>
                <td>{r.help}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.length && <p className="hint-line">No commands match.</p>}
      </section>
    </main>
  );
}
