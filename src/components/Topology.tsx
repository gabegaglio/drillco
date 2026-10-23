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
  const [wire, setWire] = useState<{ from: string; x: number; y: number; armed: boolean } | null>(null);
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<{ a: string; b: string; pa: string; pb: string } | null>(null);
  const [selLink, setSelLink] = useState<number | null>(null);
  const [hover, setHover] = useState<{ id: string; x: number; y: number; flip: boolean } | null>(null);

  const W = editable ? FULL_W : labWidth(devices);
  const auto = autoLayout(devices, positions ?? {}, W);
  const positionsOrAuto = auto.pos;
  const pos: Pos = { ...auto.pos };
  if (drag?.moved) pos[drag.id] = { x: drag.x, y: drag.y };
  // fixed-height canvas (sandbox): make the drawing's aspect match the box so it fills it
  // edge to edge at any size, and never shrink below the lowest device
  const [boxW, setBoxW] = useState(0);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !height) return;
    const ro = new ResizeObserver(([e]) => setBoxW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);
  const lowest = Math.max(0, ...Object.values(auto.pos).map((p) => p.y)) + 50;
  const H = height ? Math.max(boxW ? (height * W) / boxW : height, lowest) : Math.max(auto.height, 160);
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

  // screen → drawing coordinates through the SVG's own transform, so letterboxing
  // (canvas shape ≠ drawing shape) can't make dragged devices drift from the cursor
  const toSvg = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current!;
    const m = svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };
  const nodeAt = (x: number, y: number, except?: string) =>
    Object.keys(pos).find((id) => id !== except && Math.hypot(pos[id].x - x, pos[id].y - y) < 34);

  function openPicker(aId: string, bId: string) {
    const a = devices[aId];
    const b = devices[bId];
    const pa = suggestPort(a, b, links);
    const pb = suggestPort(b, a, links);
    if (pa && pb) setDialog({ a: a.id, b: b.id, pa, pb });
    else setDialog(null);
    setNotice(!pa || !pb ? `${!pa ? a.name : b.name} has no free ports.` : '');
  }

  function down(e: React.PointerEvent, id: string) {
    e.stopPropagation();
    setHover(null);
    setSelLink(null);
    const p = toSvg(e);
    if (editable && tool === 'cable') {
      // click-click: second click on another device finishes the connection
      if (wire && wire.from !== id) {
        openPicker(wire.from, id);
        setWire(null);
        return;
      }
      setDialog(null);
      setWire({ from: id, x: p.x, y: p.y, armed: false });
      return;
    }
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setDrag({ id, dx: p.x - pos[id].x, dy: p.y - pos[id].y, moved: false, x: pos[id].x, y: pos[id].y });
  }
  function move(e: React.PointerEvent) {
    const p = toSvg(e);
    if (wire) setWire({ ...wire, x: p.x, y: p.y });
    if (drag) {
      const x = Math.min(W - 30, Math.max(30, p.x - drag.dx));
      const y = Math.min(H - 30, Math.max(25, p.y - drag.dy));
      const moved = drag.moved || Math.hypot(x - (positionsOrAuto[drag.id]?.x ?? x), y - (positionsOrAuto[drag.id]?.y ?? y)) > 4;
      setDrag({ ...drag, x, y, moved });
    }
  }
  function up(e: React.PointerEvent) {
    if (wire && !wire.armed) {
      const p = toSvg(e);
      const target = nodeAt(p.x, p.y, wire.from);
      if (target) {
        // dragged straight onto another device
        openPicker(wire.from, target);
        setWire(null);
      } else {
        // a plain click on the first device: keep the line attached to the cursor
        setWire({ ...wire, x: p.x, y: p.y, armed: true });
      }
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

  // cable geometry: parallel cables are spread apart; each port label sits a fixed distance out
  // from its device (staggered per parallel cable so labels on a bundle don't collide)
  const geo = links.flatMap((l, li) => {
    const pa = pos[l.a[0]];
    const pb = pos[l.b[0]];
    if (!pa || !pb) return [];
    const group = groups.get([l.a[0], l.b[0]].sort().join('|'))!;
    const gi = group.indexOf(li);
    const n = group.length;
    const dx = pb.x - pa.x;
    const dy = pb.y - pa.y;
    const len = Math.hypot(dx, dy) || 1;
    const [ux, uy] = [dx / len, dy / len];
    const off = (gi - (n - 1) / 2) * 18;
    const [ox, oy] = [-uy * off, ux * off];
    const [x1, y1, x2, y2] = [pa.x + ox, pa.y + oy, pb.x + ox, pb.y + oy];
    const d = Math.max(30, Math.min(len / 2 - 16, 64 + (n > 1 ? gi * 30 : 0)));
    // nudge the label off the line, to the outer side of the bundle
    const side = off === 0 ? 1 : Math.sign(off);
    const [px, py] = [-uy * 9 * side, ux * 9 * side];
    return [
      {
        li,
        x1,
        y1,
        x2,
        y2,
        isUp: linkUp(world, l) && linkUp(world, { a: l.b, b: l.a }),
        // each label slides along its cable: start point, direction, distance, max distance
        la: { x0: x1 + px, y0: y1 + py + 4, ux, uy, d, max: len / 2 - 8, text: short(l.a[1]), x: 0, y: 0 },
        lb: { x0: x2 + px, y0: y2 + py + 4, ux: -ux, uy: -uy, d, max: len / 2 - 8, text: short(l.b[1]), x: 0, y: 0 },
      },
    ];
  });
  // collision pass: a label overlapping one already placed slides further along its own cable
  const placed: { x: number; y: number; w: number }[] = [];
  const hits = (x: number, y: number, w: number) => placed.some((q) => Math.abs(q.x - x) < (q.w + w) / 2 + 2 && Math.abs(q.y - y) < 14);
  for (const lab of geo.flatMap((g) => [g.la, g.lb]).sort((a, b) => a.d - b.d)) {
    const w = lab.text.length * 7.2 + 4;
    let d = lab.d;
    for (let k = 0; k < 8 && hits(lab.x0 + lab.ux * d, lab.y0 + lab.uy * d, w) && d + 16 <= Math.max(lab.max, lab.d); k++) d += 16;
    lab.x = lab.x0 + lab.ux * d;
    lab.y = lab.y0 + lab.uy * d;
    placed.push({ x: lab.x, y: lab.y, w });
  }

  return (
    <div className={`topo-wrap ${editable ? 'editable' : ''} tool-${tool}`} ref={wrapRef}>
      <svg
        ref={svgRef}
        className="topo"
        viewBox={`0 0 ${W} ${H}`}
        style={height ? { height: Math.max(height, boxW ? (lowest * boxW) / W : 0) } : undefined}
        role="img"
        aria-label="network topology"
        onPointerMove={move}
        onPointerUp={up}
        onPointerLeave={() => setHover(null)}
        onClick={() => {
          setSelLink(null);
          if (wire?.armed) setWire(null);
        }}
      >
        {geo.map((g) => (
          <g key={g.li} className={`topo-link ${g.isUp ? 'up' : 'down'} ${selLink === g.li ? 'sel' : ''}`}>
            <line x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2} className="topo-link-line" />
            {editable && (
              <line
                x1={g.x1}
                y1={g.y1}
                x2={g.x2}
                y2={g.y2}
                className="topo-link-hit"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelLink(g.li);
                }}
              />
            )}
          </g>
        ))}
        {/* port labels sit above every cable, outlined in the canvas color so lines never cover them */}
        <g className="topo-labels">
          {geo.flatMap((g) => [
            <text key={`${g.li}a`} x={g.la.x} y={g.la.y} className="topo-if">
              {g.la.text}
            </text>,
            <text key={`${g.li}b`} x={g.lb.x} y={g.lb.y} className="topo-if">
              {g.lb.text}
            </text>,
          ])}
        </g>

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
              onClick={(e) => e.stopPropagation()} // a device click must not reach the canvas's "cancel" handler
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

      {editable && tool === 'cable' && !dialog && (
        <div className="topo-status">
          {notice ||
            (wire
              ? `Connecting from ${devices[wire.from]?.name} — now click the device to connect to (Esc or click empty space to cancel).`
              : 'Connect mode: click the first device, then the second. You\'ll pick the ports next.')}
        </div>
      )}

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
