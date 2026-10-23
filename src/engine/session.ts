// Interactive prompts (Password:, [confirm], Destination filename) and the console
// messages a real device prints after state changes (%LINK, %LINEPROTO, %OSPF-5-ADJCHG,
// %SYS-5-CONFIG_I, BPDU guard err-disable, duplex mismatch).

import type { Ctx, DeviceState, Mode } from './types';
import { restoreStartup, snapshotConfig, configModified } from './device';
import {
  ifStatus,
  isL2Port,
  isPhysical,
  isSubif,
  ospfNeighbors,
  peerOf,
  linkParams,
  duplexMismatch,
  dhcpRequest,
  type World,
} from './topology';
import { shortIf } from './net';

const world = (ctx: Ctx): World => ({ devices: ctx.devices, links: ctx.links });
const EXEC: Mode[] = ['user', 'priv', 'pc'];

// ---------- interactive prompts ----------

export function startEnable(ctx: Ctx): string[] {
  const d = ctx.dev;
  if (ctx.ses.mode === 'priv') return [];
  if (!d.enableSecret && !d.enablePassword) {
    ctx.ses.mode = 'priv';
    return [];
  }
  ctx.ses.pending = { kind: 'enable', prompt: 'Password: ', mask: true, tries: 0 };
  return [];
}

/** `exit`/`logout` from EXEC: the console session ends; RETURN starts a new one. */
export function logout(ctx: Ctx): string[] {
  ctx.ses.mode = 'user';
  ctx.ses.pending = { kind: 'press-return', prompt: '' };
  return ['', `${ctx.dev.name} con0 is now available`, '', '', '', '', '', 'Press RETURN to get started.', ''];
}

function beginLogin(ctx: Ctx): string[] {
  const con = ctx.dev.lines.console;
  const out: string[] = [];
  if (ctx.dev.banner) out.push(ctx.dev.banner, '');
  if (con.loginLocal) {
    out.push('', 'User Access Verification', '');
    ctx.ses.pending = { kind: 'login-user', prompt: 'Username: ', tries: 0 };
  } else if (con.login && con.password) {
    out.push('', 'User Access Verification', '');
    ctx.ses.pending = { kind: 'login-pass', prompt: 'Password: ', mask: true, tries: 0 };
  } else if (con.login) {
    out.push('% Login disabled on line 0, until \'password\' is set');
    ctx.ses.pending = { kind: 'press-return', prompt: '' };
  } else {
    ctx.ses.pending = undefined;
    ctx.ses.mode = 'user';
  }
  return out;
}

export function startReload(ctx: Ctx): string[] {
  if (configModified(ctx.dev)) {
    ctx.ses.pending = { kind: 'confirm', prompt: 'System configuration has been modified. Save? [yes/no]: ', action: 'reload-save' };
  } else {
    ctx.ses.pending = { kind: 'confirm', prompt: 'Proceed with reload? [confirm]', action: 'reload' };
  }
  return [];
}

function doReload(ctx: Ctx): string[] {
  const d = ctx.dev;
  if (d.flash.bootSystem && d.flash.files.includes(d.flash.bootSystem)) d.flash.running = d.flash.bootSystem;
  else if (!d.flash.files.includes(d.flash.running) && d.flash.files.length) d.flash.running = d.flash.files[0];
  restoreStartup(d);
  ctx.ses.mode = 'user';
  ctx.ses.ifaces = [];
  ctx.ses.pending = { kind: 'press-return', prompt: '' };
  return [
    '',
    '%SYS-5-RELOAD: Reload requested by console. Reload Reason: Reload Command.',
    '',
    `Loading "flash:${d.flash.running}"...########################################`,
    '',
    d.startup ? '' : '         --- System Configuration Dialog ---  (no startup-config — skipped)',
    '',
    'Press RETURN to get started!',
    '',
  ];
}

export function saveConfig(dev: DeviceState): void {
  dev.startup = snapshotConfig(dev);
  dev.saved = true;
}

export function handlePending(raw: string, ctx: Ctx): string[] {
  const p = ctx.ses.pending!;
  const d = ctx.dev;
  const ans = raw.trim();
  switch (p.kind) {
    case 'enable': {
      const ok = d.enableSecret ? ans === d.enableSecret : ans === d.enablePassword;
      ctx.events.push({ from: d.id, dst: 'enable', success: ok });
      if (ok) {
        ctx.ses.pending = undefined;
        ctx.ses.mode = 'priv';
        return [];
      }
      p.tries = (p.tries ?? 0) + 1;
      if (p.tries >= 3) {
        ctx.ses.pending = undefined;
        return ['% Bad secrets', ''];
      }
      return [];
    }
    case 'press-return':
      return beginLogin(ctx);
    case 'login-user':
      ctx.ses.pending = { kind: 'login-pass', prompt: 'Password: ', mask: true, tries: p.tries, user: ans };
      return [];
    case 'login-pass': {
      const con = d.lines.console;
      let ok: boolean;
      if (con.loginLocal) {
        const u = p.user ? d.users[p.user] : undefined;
        ok = !!u && (u.secret ?? u.password) === ans;
      } else ok = ans === con.password;
      ctx.events.push({ from: d.id, dst: 'console-login', success: ok });
      if (ok) {
        ctx.ses.pending = undefined;
        ctx.ses.mode = 'user';
        return [];
      }
      const tries = (p.tries ?? 0) + 1;
      if (tries >= 3) {
        ctx.ses.pending = { kind: 'press-return', prompt: '' };
        return [con.loginLocal ? '% Login invalid' : '% Bad passwords', '', 'Press RETURN to get started.'];
      }
      if (con.loginLocal) {
        ctx.ses.pending = { kind: 'login-user', prompt: 'Username: ', tries };
        return ['% Login invalid', ''];
      }
      ctx.ses.pending = { ...p, tries };
      return [];
    }
    case 'filename': {
      ctx.ses.pending = undefined;
      if (ans === '' || ans === 'startup-config') {
        saveConfig(d);
        return ['Building configuration...', '[OK]'];
      }
      return [`%Error opening flash:${ans} (simulated: only startup-config is supported here)`];
    }
    case 'confirm': {
      ctx.ses.pending = undefined;
      const no = p.action === 'clear-ospf' ? !/^y/i.test(ans) : /^n/i.test(ans);
      if (p.action === 'reload-save') {
        if (/^y/i.test(ans)) {
          saveConfig(d);
          ctx.ses.pending = { kind: 'confirm', prompt: 'Proceed with reload? [confirm]', action: 'reload' };
          return ['Building configuration...', '[OK]'];
        }
        if (/^n/i.test(ans)) {
          ctx.ses.pending = { kind: 'confirm', prompt: 'Proceed with reload? [confirm]', action: 'reload' };
          return [];
        }
        ctx.ses.pending = p;
        return ['% Please answer \'yes\' or \'no\'.'];
      }
      if (no) return [];
      if (p.action === 'reload') return doReload(ctx);
      if (p.action === 'erase-start') {
        d.startup = null;
        d.saved = false;
        return ['[OK]', 'Erase of nvram: complete', '%SYS-7-NV_BLOCK_INIT: Initialized the geometry of nvram'];
      }
      return [];
    }
    case 'modulus': {
      ctx.ses.pending = undefined;
      const bits = ans === '' ? 512 : +ans;
      if (!/^\d*$/.test(ans) || bits < 360 || bits > 4096) return ['% You must specify a number between 360 and 4096.'];
      d.rsaKeyBits = bits;
      return [`% Generating ${bits} bit RSA keys, keys will be non-exportable...`, '[OK] (elapsed time was 1 seconds)'];
    }
  }
  return [];
}

// ---------- console messages after a command ----------

type Snap = { mode: Mode; state: Map<string, string> };

function stateSnapshot(w: World): Map<string, string> {
  const m = new Map<string, string>();
  for (const d of Object.values(w.devices)) {
    if (d.kind === 'pc') continue;
    for (const i of Object.values(d.interfaces)) {
      if (isSubif(i.name)) continue;
      const s = ifStatus(w, d, i);
      m.set(`if|${d.id}|${i.name}`, `${s.status}|${s.proto}`);
      if (isPhysical(i.name) && duplexMismatch(w, d, i)) m.set(`dup|${d.id}|${i.name}`, '1');
    }
    if (d.ospf) {
      for (const n of ospfNeighbors(w, d.id)) {
        if (n.state.startsWith('FULL')) m.set(`ospf|${d.id}|${n.localIf}|${n.peerRid}`, String(d.ospf.pid));
      }
    }
  }
  return m;
}

export function preCommand(ctx: Ctx): Snap {
  return { mode: ctx.ses.mode, state: stateSnapshot(world(ctx)) };
}

/** BPDU guard: an edge port that hears a BPDU (a switch plugged in) goes err-disabled. */
function enforceGuards(w: World, msgs: Map<string, string[]>) {
  for (const d of Object.values(w.devices)) {
    if (d.kind !== 'switch') continue;
    for (const i of Object.values(d.interfaces)) {
      if (!isPhysical(i.name) || !isL2Port(d, i) || i.shutdown || i.errdisabled) continue;
      const edge = !!i.portfast || (!!d.portfastDefault && i.swMode === 'access');
      const guard = (i.bpduguard || (d.bpduguardDefault && edge)) && !i.bpduguardDisable && !i.bpdufilter;
      if (!guard) continue;
      const pe = peerOf(w, d.id, i.name);
      if (!pe || pe.dev.kind !== 'switch' || !isL2Port(pe.dev, pe.iface) || pe.iface.shutdown || pe.iface.bpdufilter) continue;
      i.errdisabled = 'bpduguard';
      push(msgs, d.id, `%SPANTREE-2-BLOCK_BPDUGUARD: Received BPDU on port ${i.name} with BPDU Guard enabled. Disabling port.`);
      push(msgs, d.id, `%PM-4-ERR_DISABLE: bpduguard error detected on ${shortIf(i.name)}, putting ${shortIf(i.name)} in err-disable state`);
    }
  }
}

function push(msgs: Map<string, string[]>, id: string, line: string) {
  msgs.set(id, [...(msgs.get(id) ?? []), line]);
}

function diff(w: World, before: Map<string, string>, after: Map<string, string>, msgs: Map<string, string[]>) {
  for (const [k, v] of after) {
    const [kind, devId, a, b] = k.split('|');
    const prev = before.get(k);
    if (kind === 'if') {
      const [st, pr] = v.split('|');
      const [pst, ppr] = (prev ?? 'administratively down|down').split('|');
      if (st === pst && pr === ppr) continue;
      const n = a;
      const link = (s: string, sev: 3 | 5) =>
        push(msgs, devId, sev === 5 ? `%LINK-5-CHANGED: Interface ${n}, changed state to ${s}` : `%LINK-3-UPDOWN: Interface ${n}, changed state to ${s}`);
      const proto = (s: string) => push(msgs, devId, `%LINEPROTO-5-UPDOWN: Line protocol on Interface ${n}, changed state to ${s}`);
      if (st === 'administratively down') {
        link('administratively down', 5);
        if (ppr === 'up') proto('down');
      } else if (pst === 'administratively down') {
        if (st === 'up') {
          link('up', 5);
          if (pr === 'up') proto('up');
        }
      } else if (st === 'up' && pst !== 'up') {
        link('up', 3);
        if (pr === 'up') proto('up');
      } else if (pst === 'up' && st !== 'up') {
        link('down', 3);
        if (ppr === 'up') proto('down');
      } else if (pr !== ppr) {
        proto(pr);
      }
    } else if (kind === 'dup' && !prev) {
      const d = w.devices[devId];
      const i = d.interfaces[a];
      const pe = peerOf(w, devId, a);
      if (pe && i && d.cdpRun && pe.dev.cdpRun) {
        const theirs = linkParams(w, pe.dev, pe.iface).duplex;
        push(msgs, devId, `%CDP-4-DUPLEX_MISMATCH: duplex mismatch discovered on ${a} (not ${theirs} duplex), with ${pe.dev.name} ${pe.iface.name} (${theirs} duplex).`);
      }
    } else if (kind === 'ospf' && !prev) {
      push(msgs, devId, `%OSPF-5-ADJCHG: Process ${v}, Nbr ${b} on ${a} from LOADING to FULL, Loading Done`);
    }
  }
  for (const [k, v] of before) {
    if (after.has(k)) continue;
    const [kind, devId, a, b] = k.split('|');
    if (kind === 'ospf' && w.devices[devId]) {
      const localUp = after.get(`if|${devId}|${a}`)?.endsWith('|up');
      push(
        msgs,
        devId,
        `%OSPF-5-ADJCHG: Process ${v}, Nbr ${b} on ${a} from FULL to DOWN, Neighbor Down: ${localUp ? 'Dead timer expired' : 'Interface down or detached'}`,
      );
    }
  }
}

const SEV_NAMES = ['emergencies', 'alerts', 'critical', 'errors', 'warnings', 'notifications', 'informational', 'debugging'];

function stamp(d: DeviceState, line: string): string {
  const n = d.logBuf.length + 1;
  let pre = '';
  if (d.syslog.sequence) pre += `${String(n).padStart(6, '0')}: `;
  if (d.syslog.timestamps === 'datetime') {
    const s = 60 + n * 7;
    pre += `*Mar  1 00:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.${String((n * 137) % 1000).padStart(3, '0')}: `;
  } else if (d.syslog.timestamps === 'uptime') {
    const s = 60 + n * 7;
    pre += `00:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}: `;
  }
  return pre + line;
}

export function postCommand(ctx: Ctx, snap: Snap): string[] {
  const w = world(ctx);
  const msgs = new Map<string, string[]>();
  enforceGuards(w, msgs);
  for (const d of Object.values(w.devices)) {
    if (d.kind === 'pc') continue;
    for (const i of Object.values(d.interfaces)) {
      if (!i.dhcp || i.ip || ifStatus(w, d, i).status !== 'up') continue;
      const lease = dhcpRequest(w, d, i);
      if (!lease) continue;
      i.ip = { addr: lease.ip, mask: lease.mask };
      if (lease.gw && !d.staticRoutes.some((r) => r.net === '0.0.0.0')) d.staticRoutes.push({ net: '0.0.0.0', mask: '0.0.0.0', via: lease.gw, ad: 254 });
      push(msgs, d.id, `%DHCP-6-ADDRESS_ASSIGN: Interface ${i.name} assigned DHCP address ${lease.ip}, mask ${lease.mask}, hostname ${d.name}`);
    }
  }
  diff(w, snap.state, stateSnapshot(w), msgs);
  if (!EXEC.includes(snap.mode) && ctx.ses.mode === 'priv' && !ctx.ses.pending) {
    push(msgs, ctx.dev.id, '%SYS-5-CONFIG_I: Configured from console by console');
  }
  let mine: string[] = [];
  for (const [id, lines] of msgs) {
    const d = ctx.devices[id] ?? (id === ctx.dev.id ? ctx.dev : undefined);
    if (!d) continue;
    const consoleMax = d.syslog.consoleOff ? -1 : SEV_NAMES.indexOf(d.syslog.console ?? 'debugging');
    const shown: string[] = [];
    for (const l of lines) {
      const st = stamp(d, l);
      d.logBuf.push(st);
      if (d.logBuf.length > 200) d.logBuf.shift();
      const sev = +(l.match(/^%[A-Z0-9_]+-(\d)-/)?.[1] ?? 6);
      if (sev <= consoleMax) shown.push(st);
    }
    if (!shown.length) continue;
    if (id === ctx.dev.id) mine = shown;
    else ctx.sessions?.[id]?.buffer.push('', ...shown);
  }
  return mine.length ? ['', ...mine] : [];
}
