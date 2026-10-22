import { useEffect, useRef, useState } from 'react';
import type { DeviceState, Link } from '../engine/types';
import { maskBits } from '../engine/topology';

const short = (n: string) =>
  n
    .replace('GigabitEthernet', 'g')
    .replace('FastEthernet', 'f')
    .replace('Port-channel', 'po')
    .replace('Tunnel', 'tun');

const VIRTUAL_IF = /^(Vlan|Port-channel|Tunnel|Loopback)/;

interface Props {
  devices: Record<string, DeviceState>;
  links: Link[];
  interactive?: boolean;
  onConnect?: (aDev: string, aIf: string, bDev: string, bIf: string) => void;
}

const W = 640;
const TOP = 42;
const ROW_GAP = 78;

/** Tiered layout: routers on top, switches in the middle, end devices (PCs) on the
 *  bottom — rows collapse when a tier has no devices. */
function layout(devices: Record<string, DeviceState>): {
  pos: Map<string, { x: number; y: number }>;
  H: number;
} {
  const kinds: DeviceState['kind'][] = ['router', 'switch', 'pc'];
  const rows = kinds
    .map((k) => Object.values(devices).filter((d) => d.kind === k).map((d) => d.id))
    .filter((r) => r.length > 0);
  const pos = new Map<string, { x: number; y: number }>();
  rows.forEach((row, ri) => {
    row.forEach((id, i) => {
      pos.set(id, { x: (W * (i + 1)) / (row.length + 1), y: TOP + ri * ROW_GAP });
    });
  });
  const H = rows.length ? TOP + (rows.length - 1) * ROW_GAP + 48 : 110;
  return { pos, H };
}

function freePorts(dev: DeviceState, links: Link[]): string[] {
  return Object.keys(dev.interfaces).filter(
    (n) =>
      !VIRTUAL_IF.test(n) &&
      !links.some((l) => (l.a[0] === dev.id && l.a[1] === n) || (l.b[0] === dev.id && l.b[1] === n)),
  );
}

function peerOf(links: Link[], devId: string, ifName: string): [string, string] | null {
  for (const l of links) {
    if (l.a[0] === devId && l.a[1] === ifName) return [l.b[0], l.b[1]];
    if (l.b[0] === devId && l.b[1] === ifName) return [l.a[0], l.a[1]];
  }
  return null;
}

/** Live diagram: routers/switches/PCs in tiers, one line per cable (parallel cables
 *  offset), hover a node for its interface details, and — when interactive —
 *  click node → click node → pick ports to run a cable. */
export default function Topology({ devices, links, interactive, onConnect }: Props) {
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [mouse, setMouse] = useState<{ x: number; y: number } | null>(null);
  const [selA, setSelA] = useState('');
  const [selB, setSelB] = useState('');
  const [hover, setHover] = useState<{ id: string; x: number; y: number; flip: boolean } | null>(
    null,
  );
  const wrapRef = useRef<HTMLDivElement>(null);

  const ids = Object.keys(devices);
  const { pos, H } = layout(devices);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);

  function cancel() {
    setFrom(null);
    setTo(null);
    setMouse(null);
    setSelA('');
    setSelB('');
  }

  function clickNode(id: string) {
    if (!interactive) return;
    if (!from) {
      setFrom(id);
      return;
    }
    if (id === from) {
      cancel();
      return;
    }
    if (!to) {
      const fa = freePorts(devices[from], links);
      const fb = freePorts(devices[id], links);
      if (!fa.length || !fb.length) {
        cancel();
        return;
      }
      setTo(id);
      setSelA(fa[0]);
      setSelB(fb[0]);
    }
  }

  function confirm() {
    if (from && to && selA && selB) onConnect?.(from, selA, to, selB);
    cancel();
  }

  if (!ids.length) {
    return <div className="topo-empty">No devices yet — spawn one below.</div>;
  }

  // group cables per device-pair so parallel runs render side by side
  const groups = new Map<string, number[]>();
  links.forEach((l, i) => {
    const key = [l.a[0], l.b[0]].sort().join('|');
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });

  const fromPos = from ? pos.get(from) : null;
  const hoverDev = hover ? devices[hover.id] : null;

  return (
    <div className="topo-wrap" ref={wrapRef}>
      <svg
        className="topo"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="topology"
        onMouseMove={(e) => {
          if (!from || to) return;
          const r = e.currentTarget.getBoundingClientRect();
          setMouse({ x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H });
        }}
        onClick={() => {
          if (from && !to) cancel(); // clicked empty space — abort the pending cable
        }}
      >
        {[...groups.values()].flat().map((li) => {
          const l = links[li];
          const pa = pos.get(l.a[0]);
          const pb = pos.get(l.b[0]);
          if (!pa || !pb) return null;
          const key = [l.a[0], l.b[0]].sort().join('|');
          const group = groups.get(key)!;
          const gi = group.indexOf(li);
          const n = group.length;
          // perpendicular offset so parallel cables show as separate lines
          const dx = pb.x - pa.x;
          const dy = pb.y - pa.y;
          const len = Math.hypot(dx, dy) || 1;
          const off = (gi - (n - 1) / 2) * 10;
          const ox = (-dy / len) * off;
          const oy = (dx / len) * off;
          const x1 = pa.x + ox;
          const y1 = pa.y + oy;
          const x2 = pb.x + ox;
          const y2 = pb.y + oy;
          const aUp = !devices[l.a[0]]?.interfaces[l.a[1]]?.shutdown;
          const bUp = !devices[l.b[0]]?.interfaces[l.b[1]]?.shutdown;
          const up = aUp && bUp;
          return (
            <g key={li}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={up ? '#57a663' : '#c65b5b'} strokeWidth="1.6" strokeDasharray={up ? undefined : '5,4'} />
              <text x={x1 + (x2 - x1) * 0.25} y={y1 + (y2 - y1) * 0.25 - 4} className="topo-if">{short(l.a[1])}</text>
              <text x={x1 + (x2 - x1) * 0.75} y={y1 + (y2 - y1) * 0.75 - 4} className="topo-if">{short(l.b[1])}</text>
            </g>
          );
        })}

        {fromPos && !to && mouse && (
          <line x1={fromPos.x} y1={fromPos.y} x2={mouse.x} y2={mouse.y} stroke="#4a7dbd" strokeWidth="1.5" strokeDasharray="4,3" />
        )}

        {ids.map((id) => {
          const p = pos.get(id)!;
          const d = devices[id];
          const highlight = id === from || id === to;
          return (
            <g
              key={id}
              className={interactive ? 'topo-clickable' : undefined}
              onClick={(e) => {
                e.stopPropagation();
                clickNode(id);
              }}
              onMouseEnter={(e) => {
                const wr = wrapRef.current?.getBoundingClientRect();
                if (!wr) return;
                const nr = e.currentTarget.getBoundingClientRect();
                const flip = nr.right - wr.left > wr.width - 230;
                setHover({
                  id,
                  x: flip ? nr.left - wr.left - 8 : nr.right - wr.left + 8,
                  y: Math.max(0, nr.top - wr.top - 4),
                  flip,
                });
              }}
              onMouseLeave={() => setHover(null)}
            >
              {d.kind === 'router' ? (
                <circle cx={p.x} cy={p.y} r="15" className={`topo-node topo-router ${highlight ? 'topo-active' : ''}`} />
              ) : d.kind === 'switch' ? (
                <rect x={p.x - 18} y={p.y - 12} width="36" height="24" rx="5" className={`topo-node topo-switch ${highlight ? 'topo-active' : ''}`} />
              ) : (
                <rect x={p.x - 12} y={p.y - 12} width="24" height="24" rx="2" className={`topo-node topo-pc ${highlight ? 'topo-active' : ''}`} />
              )}
              <text x={p.x} y={p.y + 27} className="topo-name">{d.name}</text>
            </g>
          );
        })}
      </svg>

      {hoverDev && hover && (
        <div
          className="topo-pop"
          style={{
            left: hover.x,
            top: hover.y,
            transform: hover.flip ? 'translateX(-100%)' : undefined,
          }}
        >
          <div className="topo-pop-title">
            {hoverDev.name} <span className="topo-pop-kind">{hoverDev.kind}</span>
          </div>
          <table>
            <tbody>
              {Object.values(hoverDev.interfaces).map((i) => {
                const peer = peerOf(links, hoverDev.id, i.name);
                const addrs = [
                  i.ip ? `${i.ip.addr}/${maskBits(i.ip.mask)}` : i.dhcp ? 'dhcp' : '',
                  ...i.ipv6.map((a) => a.split(' ')[0]),
                ].filter(Boolean);
                return (
                  <tr key={i.name}>
                    <td className="topo-pop-if">{short(i.name)}</td>
                    <td className={i.shutdown ? 'topo-pop-down' : 'topo-pop-up'}>
                      {i.shutdown ? 'shut' : 'up'}
                    </td>
                    <td>{addrs.join(' · ') || '—'}</td>
                    <td className="topo-pop-peer">
                      {peer ? `⟷ ${devices[peer[0]]?.name ?? peer[0]} ${short(peer[1])}` : ''}
                    </td>
                  </tr>
                );
              })}
              {hoverDev.defaultGateway && (
                <tr>
                  <td className="topo-pop-if">gw</td>
                  <td />
                  <td>{hoverDev.defaultGateway}</td>
                  <td />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {interactive && from && !to && (
        <div className="topo-status">Cabling from <b>{devices[from]?.name}</b> — click the device to connect to (Esc to cancel)</div>
      )}

      {interactive && from && to && (
        <div className="topo-dialog">
          <span>
            <b>{devices[from]?.name}</b>&nbsp;
            <select value={selA} onChange={(e) => setSelA(e.target.value)}>
              {freePorts(devices[from], links).map((p) => (
                <option key={p} value={p}>{short(p)}</option>
              ))}
            </select>
          </span>
          <span>⟷</span>
          <span>
            <b>{devices[to]?.name}</b>&nbsp;
            <select value={selB} onChange={(e) => setSelB(e.target.value)}>
              {freePorts(devices[to], links).map((p) => (
                <option key={p} value={p}>{short(p)}</option>
              ))}
            </select>
          </span>
          <button onClick={confirm}>Connect</button>
          <button onClick={cancel}>Cancel</button>
        </div>
      )}
    </div>
  );
}
