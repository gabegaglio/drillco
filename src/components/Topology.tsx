import { useEffect, useRef, useState } from 'react';
import type { DeviceState, Link } from '../engine/types';
import { maskBits, shortIf } from '../engine/net';
import { ifStatus, linkUp, isLogical, isPo } from '../engine/topology';

import { autoLayout, labWidth, W as FULL_W, type Pos, type Tool } from './layout';

const short = (n: string) => shortIf(n).replace('Gi', 'g').replace('Fa', 'f').replace('Po', 'po');

function freePorts(dev: DeviceState, links: Link[]): string[] {
  return Object.keys(dev.interfaces).filter(
    (n) => !isLogical(n) && !isPo(n) && !links.some((l) => (l.a[0] === dev.id && l.a[1] === n) || (l.b[0] === dev.id && l.b[1] === n)),
  );
}

function peerOf(links: Link[], devId: string, ifName: string): [string, string] | null {
  for (const l of links) {
    if (l.a[0] === devId && l.a[1] === ifName) return l.b;
    if (l.b[0] === devId && l.b[1] === ifName) return l.a;
  }
  return null;
}

/** Best default port for a new cable: gig uplinks between infrastructure, fast ports to hosts. */
function suggestPort(dev: DeviceState, other: DeviceState, links: Link[]): string {
  const free = freePorts(dev, links);
  if (dev.kind === 'switch' && other.kind !== 'pc') return free.find((n) => n.startsWith('Gigabit')) ?? free[0] ?? '';
  return free[0] ?? '';
}

interface Props {
  devices: Record<string, DeviceState>;
  links: Link[];
  /** stored positions (sandbox); devices without one are auto-placed */
  positions?: Pos;
  editable?: boolean;
  tool?: Tool;
  height?: number;
  activeDev?: string;
  onMove?: (id: string, x: number, y: number) => void;
  onConnect?: (aDev: string, aIf: string, bDev: string, bIf: string) => void;
  onDisconnect?: (link: Link) => void;
  onSelect?: (id: string) => void;
}

export default function Topology({ devices, links, positions, editable, tool = 'move', height, activeDev, onMove, onConnect, onDisconnect, onSelect }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number; moved: boolean; x: number; y: number } | null>(null);
  const [wire, setWire] = useState<{ from: string; x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<{ a: string; b: string; pa: string; pb: string } | null>(null);
  const [selLink, setSelLink] = useState<number | null>(null);
  const [hover, setHover] = useState<{ id: string; x: number; y: number; flip: boolean } | null>(null);

  const W = editable ? FULL_W : labWidth(devices);
  const auto = autoLayout(devices, positions ?? {}, W);
  const pos: Pos = { ...auto.pos };
  if (drag?.moved) pos[drag.id] = { x: drag.x, y: drag.y };
  const H = height ?? Math.max(auto.height, 160);
  const world = { devices, links };

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWire(null);
        setDialog(null);
        setSelLink(null);
      }
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);

  const toSvg = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  const nodeAt = (x: number, y: number, except?: string) =>
    Object.keys(pos).find((id) => id !== except && Math.hypot(pos[id].x - x, pos[id].y - y) < 34);

  function down(e: React.PointerEvent, id: string) {
    e.stopPropagation();
    setHover(null);
    setSelLink(null);
    const p = toSvg(e);
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (editable && tool === 'cable') {
      setWire({ from: id, x: p.x, y: p.y });
      return;
    }
    setDrag({ id, dx: p.x - pos[id].x, dy: p.y - pos[id].y, moved: false, x: pos[id].x, y: pos[id].y });
  }
  function move(e: React.PointerEvent) {
    const p = toSvg(e);
    if (wire) setWire({ ...wire, x: p.x, y: p.y });
    if (drag) {
      const x = Math.min(W - 30, Math.max(30, p.x - drag.dx));
      const y = Math.min(H - 30, Math.max(25, p.y - drag.dy));
      const moved = drag.moved || Math.hypot(x - pos[drag.id].x, y - pos[drag.id].y) > 4;
      setDrag({ ...drag, x, y, moved });
    }
  }
  function up(e: React.PointerEvent) {
    if (wire) {
      const p = toSvg(e);
      const target = nodeAt(p.x, p.y, wire.from);
      if (target) {
        const a = devices[wire.from];
        const b = devices[target];
        const pa = suggestPort(a, b, links);
        const pb = suggestPort(b, a, links);
        if (pa && pb) setDialog({ a: a.id, b: b.id, pa, pb });
      }
      setWire(null);
    }
    if (drag) {
      if (drag.moved) onMove?.(drag.id, Math.round(drag.x), Math.round(drag.y));
      else onSelect?.(drag.id);
      setDrag(null);
    }
  }

  const ids = Object.keys(devices);
  if (!ids.length) {
    return (
      <div className="topo-empty" style={{ height: height ?? 160 }}>
        No devices yet — add a router, switch or PC.
      </div>
    );
  }

  // parallel cables between the same pair render side by side
  const groups = new Map<string, number[]>();
  links.forEach((l, i) => {
    const key = [l.a[0], l.b[0]].sort().join('|');
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const hoverDev = hover ? devices[hover.id] : null;

  return (
    <div className={`topo-wrap ${editable ? 'editable' : ''} tool-${tool}`} ref={wrapRef}>
      <svg
        ref={svgRef}
        className="topo"
        viewBox={`0 0 ${W} ${H}`}
        style={height ? { height } : undefined}
        role="img"
        aria-label="network topology"
        onPointerMove={move}
        onPointerUp={up}
        onPointerLeave={() => setHover(null)}
        onClick={() => setSelLink(null)}
      >
        {links.map((l, li) => {
          const pa = pos[l.a[0]];
          const pb = pos[l.b[0]];
          if (!pa || !pb) return null;
          const group = groups.get([l.a[0], l.b[0]].sort().join('|'))!;
          const gi = group.indexOf(li);
          const dx = pb.x - pa.x;
          const dy = pb.y - pa.y;
          const len = Math.hypot(dx, dy) || 1;
          const off = (gi - (group.length - 1) / 2) * 12;
          const ox = (-dy / len) * off;
          const oy = (dx / len) * off;
          const [x1, y1, x2, y2] = [pa.x + ox, pa.y + oy, pb.x + ox, pb.y + oy];
          const isUp = linkUp(world, l) && linkUp(world, { a: l.b, b: l.a });
          const lab = (t: number) => ({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t - 6 });
          return (
            <g key={li} className={`topo-link ${isUp ? 'up' : 'down'} ${selLink === li ? 'sel' : ''}`}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} className="topo-link-line" />
              {editable && (
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  className="topo-link-hit"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelLink(li);
                  }}
                />
              )}
              <text {...lab(0.22)} className="topo-if">{short(l.a[1])}</text>
              <text {...lab(0.78)} className="topo-if">{short(l.b[1])}</text>
            </g>
          );
        })}

        {wire && pos[wire.from] && <line x1={pos[wire.from].x} y1={pos[wire.from].y} x2={wire.x} y2={wire.y} className="topo-wire" />}

        {ids.map((id) => {
          const p = pos[id];
          const d = devices[id];
          const cls = `topo-node topo-${d.kind}${d.kind === 'switch' && d.ipRouting ? ' l3' : ''}${id === activeDev ? ' active' : ''}`;
          return (
            <g
              key={id}
              className="topo-g"
              onPointerDown={(e) => down(e, id)}
              onDoubleClick={() => onSelect?.(id)}
              onPointerEnter={(e) => {
                if (drag || wire) return;
                const wr = wrapRef.current?.getBoundingClientRect();
                const nr = (e.currentTarget as SVGGElement).getBoundingClientRect();
                if (!wr) return;
                const flip = nr.right - wr.left > wr.width - 280;
                setHover({ id, x: flip ? nr.left - wr.left - 8 : nr.right - wr.left + 8, y: Math.max(0, nr.top - wr.top - 6), flip });
              }}
              onPointerLeave={() => setHover(null)}
            >
              {d.kind === 'router' ? (
                <>
                  <circle cx={p.x} cy={p.y} r="22" className={cls} />
                  <path d={`M${p.x - 11} ${p.y - 4}h22m-5-5l5 5-5 5M${p.x + 11} ${p.y + 5}h-22m5-5l-5 5 5 5`} className="topo-glyph" />
                </>
              ) : d.kind === 'switch' ? (
                <>
                  <rect x={p.x - 28} y={p.y - 17} width="56" height="34" rx="6" className={cls} />
                  <path d={`M${p.x - 15} ${p.y - 5}h30m-5-4l5 4-5 4M${p.x + 15} ${p.y + 6}h-30m5-4l-5 4 5 4`} className="topo-glyph" />
                </>
              ) : (
                <>
                  <rect x={p.x - 17} y={p.y - 14} width="34" height="24" rx="3" className={cls} />
                  <rect x={p.x - 8} y={p.y + 12} width="16" height="4" className="topo-glyph-fill" />
                </>
              )}
              <text x={p.x} y={p.y + (d.kind === 'pc' ? 34 : 38)} className="topo-name">{d.name}</text>
            </g>
          );
        })}
      </svg>

      {hoverDev && hover && <DevicePopup dev={hoverDev} links={links} devices={devices} x={hover.x} y={hover.y} flip={hover.flip} />}

      {editable && selLink !== null && links[selLink] && (
        <div className="topo-dialog">
          <span>
            {devices[links[selLink].a[0]]?.name} {short(links[selLink].a[1])} ⟷ {devices[links[selLink].b[0]]?.name} {short(links[selLink].b[1])}
          </span>
          <button
            onClick={() => {
              onDisconnect?.(links[selLink]);
              setSelLink(null);
            }}
          >
            Unplug
          </button>
          <button onClick={() => setSelLink(null)}>Cancel</button>
        </div>
      )}

      {dialog && (
        <div className="topo-dialog">
          <label>
            <b>{devices[dialog.a].name}</b>
            <select value={dialog.pa} onChange={(e) => setDialog({ ...dialog, pa: e.target.value })}>
              {freePorts(devices[dialog.a], links).map((p) => (
                <option key={p} value={p}>{short(p)}</option>
              ))}
            </select>
          </label>
          <span>⟷</span>
          <label>
            <b>{devices[dialog.b].name}</b>
            <select value={dialog.pb} onChange={(e) => setDialog({ ...dialog, pb: e.target.value })}>
              {freePorts(devices[dialog.b], links).map((p) => (
                <option key={p} value={p}>{short(p)}</option>
              ))}
            </select>
          </label>
          <button
            className="primary"
            onClick={() => {
              onConnect?.(dialog.a, dialog.pa, dialog.b, dialog.pb);
              setDialog(null);
            }}
          >
            Connect
          </button>
          <button onClick={() => setDialog(null)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

function DevicePopup({ dev, links, devices, x, y, flip }: { dev: DeviceState; links: Link[]; devices: Record<string, DeviceState>; x: number; y: number; flip: boolean }) {
  const world = { devices, links };
  const rows = Object.values(dev.interfaces).filter((i) => {
    const cabled = !!peerOf(links, dev.id, i.name);
    return cabled || i.ip || i.ipv6.length || i.swMode || i.channelGroup || (isLogical(i.name) && i.name !== 'Vlan1') || dev.kind !== 'switch';
  });
  const hidden = Object.keys(dev.interfaces).length - rows.length;
  return (
    <div className="topo-pop" style={{ left: x, top: y, transform: flip ? 'translateX(-100%)' : undefined }}>
      <div className="topo-pop-title">
        {dev.name} <span className="topo-pop-kind">{dev.kind === 'switch' ? (dev.ipRouting ? 'L3 switch (routing on)' : 'L3 switch') : dev.kind}</span>
      </div>
      <table>
        <tbody>
          {rows.map((i) => {
            const peer = peerOf(links, dev.id, i.name);
            const st = ifStatus(world, dev, i);
            const addrs = [i.ip ? `${i.ip.addr}/${maskBits(i.ip.mask)}` : i.dhcp ? 'dhcp' : '', ...i.ipv6.map((a) => a.split(' ')[0])].filter(Boolean);
            const l2 = dev.kind === 'switch' && !i.routed && !isLogical(i.name) ? (i.swMode === 'trunk' ? 'trunk' : `vlan ${i.accessVlan}`) : '';
            return (
              <tr key={i.name}>
                <td className="topo-pop-if">{short(i.name)}</td>
                <td className={st.proto === 'up' ? 'topo-pop-up' : 'topo-pop-down'}>{st.status === 'administratively down' ? 'shut' : st.proto === 'up' ? 'up' : 'down'}</td>
                <td>{addrs.join(' · ') || l2 || '—'}</td>
                <td className="topo-pop-peer">{peer ? `⟷ ${devices[peer[0]]?.name ?? peer[0]} ${short(peer[1])}` : ''}</td>
              </tr>
            );
          })}
          {dev.defaultGateway && (
            <tr>
              <td className="topo-pop-if">gw</td>
              <td />
              <td>{dev.defaultGateway}</td>
              <td />
            </tr>
          )}
        </tbody>
      </table>
      {hidden > 0 && <div className="topo-pop-more">+{hidden} unused ports</div>}
    </div>
  );
}
