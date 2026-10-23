import { execute, help, complete, matchSpec } from './src/engine/parser';
import { makeDevice, makeSession, prompt, runningConfig } from './src/engine/device';
import { type7 } from './src/engine/net';
import { SCENARIO_DEFS, objectiveDevice } from './src/scenarios';
import type { Ctx, DeviceState, Link, PingEvent, Session } from './src/engine/types';

let pass = 0;
let fail = 0;
function t(name: string, cond: boolean, extra?: unknown) {
  if (cond) pass++;
  else {
    fail++;
    console.log(`FAIL: ${name}`, extra ?? '');
  }
}

const R_IFS = ['GigabitEthernet0/0', 'GigabitEthernet0/1', 'GigabitEthernet0/2'];
const SW_IFS = ['FastEthernet0/1', 'FastEthernet0/2', 'FastEthernet0/3', 'GigabitEthernet0/1', 'GigabitEthernet0/2'];

function fresh(kind: 'router' | 'switch' = 'router'): Ctx {
  const dev = makeDevice(kind === 'router' ? 'R1' : 'SW1', kind, kind === 'router' ? R_IFS : SW_IFS);
  return { dev, ses: makeSession(), devices: { [dev.id]: dev }, links: [], events: [] };
}
const run = (ctx: Ctx, cmds: string[]) => {
  let out: string[] = [];
  for (const c of cmds) out = execute(c === '<Enter>' ? '' : c, ctx, 3);
  return out;
};
const has = (out: string[], s: string | RegExp) => out.some((l) => (typeof s === 'string' ? l.includes(s) : s.test(l)));

// ---------- navigation & abbreviation ----------
{
  const ctx = fresh();
  run(ctx, ['en', 'conf t']);
  t('abbrev enable/conf t', ctx.ses.mode === 'config');
  run(ctx, ['hostname TEST-R1', 'int g0/0', 'ip addr 10.1.1.1 255.255.255.0', 'no shut']);
  const i = ctx.dev.interfaces['GigabitEthernet0/0'];
  t('ip address + no shut', i.ip?.addr === '10.1.1.1' && !i.shutdown);
  run(ctx, ['end']);
  t('end → priv', ctx.ses.mode === 'priv');
}
{
  const ctx = fresh();
  run(ctx, ['en']);
  t('"con t" is ambiguous (configure/connect)', has(execute('con t', ctx, 3), 'Ambiguous'));
  t('"cl" is ambiguous (clear/clock)', has(execute('cl', ctx, 3), 'Ambiguous'));
  run(ctx, ['conf t']);
  t('"i ro" ambiguous at the first word', has(execute('i ro 10.0.0.0 255.0.0.0 1.1.1.1', ctx, 3), 'Ambiguous'));
  t('"ip ro" ambiguous (route/routing)', has(execute('ip ro 10.0.0.0 255.0.0.0 1.1.1.1', ctx, 3), 'Ambiguous'));
  run(ctx, ['int g0/0']);
  t('"s" ambiguous in config-if', has(execute('s', ctx, 3), 'Ambiguous'));
  t('"ip" incomplete', has(execute('ip', ctx, 3), 'Incomplete'));
  t('invalid marker', has(execute('banana', ctx, 3), 'Invalid input'));
  t('"setup"-style phantom gets a not-simulated note', has(execute('mtu 1400', ctx, 3), 'simulate'));
}
// ---------- user EXEC vs privileged ----------
{
  const ctx = fresh();
  t('user EXEC: show ip int brief works', has(execute('sh ip int br', ctx, 3), 'Interface'));
  const sr = execute('show running-config', ctx, 3);
  t('user EXEC: show running-config rejected at the keyword', has(sr, 'Invalid input') && sr[0].indexOf('^') === 3 + 'show '.length, sr);
  t('unknown EXEC word → Translating…', has(execute('shw', ctx, 3), 'Translating "shw"'));
}
// ---------- ? help & Tab ----------
{
  const ctx = fresh();
  run(ctx, ['en']);
  t('? partial "sh" lists show', has(help('sh', ctx), /show/));
  t('? marks exam commands with ★', has(help('', ctx), /★ configure/));
  run(ctx, ['conf t', 'int g0/0']);
  const h2 = help('ip address ', ctx);
  t('? after "ip address" shows A.B.C.D + dhcp, not IPv6', has(h2, 'A.B.C.D') && has(h2, 'dhcp') && !has(h2, 'X:X'), h2);
  run(ctx, ['exit']);
  t('Tab completes interface type', complete('int gi', ctx) === 'int GigabitEthernet', complete('int gi', ctx));
  t('? shows real-but-unsimulated keywords', has(help('', ctx), 'not simulated'));
}
// ---------- do + filters ----------
{
  const ctx = fresh();
  run(ctx, ['en', 'conf t']);
  t('do show run from config', has(execute('do show running-config', ctx, 3), /^hostname R1/));
  t('| include filters output', (() => {
    const o = execute('do show running-config | include hostname', ctx, 3);
    return o.length === 1 && o[0] === 'hostname R1';
  })());
  t('write saves', (run(ctx, ['end']), has(execute('wr', ctx, 3), '[OK]')) && !!ctx.dev.startup);
}
// ---------- no forms ----------
{
  const ctx = fresh('switch');
  run(ctx, ['en', 'conf t', 'vlan 10', 'exit', 'no vlan 10']);
  t('no vlan', !ctx.dev.vlans[10]);
  t('no vlan 1 refused', has(execute('no vlan 1', ctx, 3), 'may not be deleted'));
  run(ctx, ['ip route 10.0.0.0 255.0.0.0 1.1.1.1', 'no ip route 10.0.0.0 255.0.0.0 1.1.1.1']);
  t('no ip route', ctx.dev.staticRoutes.length === 0);
  run(ctx, ['int f0/1', 'switchport mode access']);
  t('access vlan auto-creates', has(execute('switchport access vlan 50', ctx, 3), 'Creating vlan 50') && !!ctx.dev.vlans[50]);
  run(ctx, ['no switchport access vlan']);
  t('no switchport access vlan → 1', ctx.dev.interfaces['FastEthernet0/1'].accessVlan === 1);
  t('switch port has no "ip address"', has(execute('ip address 10.0.0.1 255.255.255.0', ctx, 3), 'Invalid input'));
  run(ctx, ['no switchport', 'ip address 10.0.0.1 255.255.255.0']);
  t('routed port takes an IP', ctx.dev.interfaces['FastEthernet0/1'].ip?.addr === '10.0.0.1');
}
// ---------- semantic rejections ----------
{
  const ctx = fresh();
  run(ctx, ['en', 'conf t', 'int g0/0']);
  t('network address rejected', has(execute('ip address 10.0.0.0 255.255.255.0', ctx, 3), 'Bad mask /24'));
  t('non-contiguous mask rejected', has(execute('ip address 10.0.0.1 255.0.255.0', ctx, 3), 'Bad mask 0xFF00FF00'));
  run(ctx, ['ip address 10.1.1.1 255.255.255.0', 'int g0/1']);
  t('overlap rejected', has(execute('ip address 10.1.1.2 255.255.255.0', ctx, 3), 'overlaps with GigabitEthernet0/0'));
  run(ctx, ['exit']);
  t('inconsistent route rejected', has(execute('ip route 10.1.1.5 255.255.255.0 1.1.1.1', ctx, 3), 'Inconsistent'));
  t('vlan 5000 rejected', has(execute('vlan 5000', ctx, 3), 'Invalid'));
}
{
  const ctx = fresh('switch');
  run(ctx, ['en', 'conf t']);
  t('STP priority must be a 4096 multiple', has(execute('spanning-tree vlan 1 priority 4097', ctx, 3), 'increments of 4096'));
  run(ctx, ['int f0/1']);
  t('trunk needs encapsulation first', has(execute('switchport mode trunk', ctx, 3), 'Command rejected'));
}
// ---------- passwords, prompts, encodings ----------
{
  t('type 7 encodes like IOS', type7('cisco', 8) === '0822455D0A16', type7('cisco', 8));
  const ctx = fresh();
  // test values are built at runtime so secret scanners don't mistake them for credentials
  const en = ['lab', 'enable', 7].join('-');
  const con = ['lab', 'console', 3].join('-');
  run(ctx, ['en', 'conf t', `enable secret ${en}`, 'service password-encryption', 'line con 0', `password ${con}`, 'login', 'end']);
  const cfg = runningConfig(ctx.dev);
  t('secret shown hashed', has(cfg, /^enable secret 5 \$1\$/) && !has(cfg, en));
  t('line password type 7', has(cfg, /^ password 7 [0-9A-F]+$/));
  run(ctx, ['disable', 'enable']);
  t('enable prompts for Password:', prompt(ctx.dev, ctx.ses) === 'Password: ');
  run(ctx, ['wrong']);
  t('wrong secret keeps prompting', ctx.ses.mode === 'user' && !!ctx.ses.pending);
  run(ctx, [en]);
  t('right secret → priv', ctx.ses.mode === 'priv' && !ctx.ses.pending);
  run(ctx, ['exit', '<Enter>']);
  t('console login prompt', prompt(ctx.dev, ctx.ses) === 'Password: ');
  run(ctx, [con]);
  t('console login works', ctx.ses.mode === 'user' && !ctx.ses.pending);
}
{
  const ctx = fresh();
  run(ctx, ['en', 'conf t', 'hostname X1', 'end', 'copy running-config startup-config', '<Enter>']);
  t('copy run start saves', !!ctx.dev.startup);
  run(ctx, ['conf t', 'hostname X2', 'end', 'reload', 'no', '<Enter>', '<Enter>']);
  t('reload restores startup (unsaved change lost)', ctx.dev.name === 'X1', ctx.dev.name);
}
// ---------- links, logs, routing table ----------
{
  const r1 = makeDevice('R1', 'router', R_IFS);
  const r2 = makeDevice('R2', 'router', R_IFS);
  const links: Link[] = [{ a: ['R1', 'GigabitEthernet0/0'], b: ['R2', 'GigabitEthernet0/0'] }];
  const devices = { R1: r1, R2: r2 };
  const sessions: Record<string, Session> = { R1: makeSession(), R2: makeSession() };
  const events: PingEvent[] = [];
  const c1: Ctx = { dev: r1, ses: sessions.R1, devices, links, events, sessions };
  const c2: Ctx = { dev: r2, ses: sessions.R2, devices, links, events, sessions };
  const o1 = run(c1, ['en', 'conf t', 'int g0/0', 'ip address 10.0.0.1 255.255.255.0', 'no shutdown']);
  t('no shut toward a shut peer: no LINK up yet', !has(o1, 'changed state to up'), o1);
  const o2 = run(c2, ['en', 'conf t', 'int g0/0', 'ip address 10.0.0.2 255.255.255.0', 'no shutdown']);
  t('%LINK-5-CHANGED + %LINEPROTO up', has(o2, '%LINK-5-CHANGED: Interface GigabitEthernet0/0, changed state to up') && has(o2, '%LINEPROTO-5-UPDOWN'), o2);
  t('peer console gets %LINK-3-UPDOWN', sessions.R1.buffer.some((l) => l.includes('%LINK-3-UPDOWN')), sessions.R1.buffer);
  run(c1, ['end']);
  const rt = execute('show ip route', c1, 3);
  t('show ip route: classful heading + C/L', has(rt, '10.0.0.0/8 is variably subnetted, 2 subnets, 2 masks') && has(rt, /^C {8}10\.0\.0\.0\/24 is directly connected/) && has(rt, /^L {8}10\.0\.0\.1\/32/), rt);
  const p = execute('ping 10.0.0.2', c1, 3);
  t('first ping loses one to ARP (.!!!!)', has(p, '.!!!!'), p);
  t('second ping is clean', has(execute('ping 10.0.0.2', c1, 3), '!!!!!'));
  const ul = execute('show interfaces g0/1', c1, 3);
  t('uncabled port shut → admin down', has(ul, 'administratively down'));
  run(c1, ['conf t', 'int g0/1', 'no shut', 'end']);
  t('uncabled port up → down/down', has(execute('show ip interface brief', c1, 3), /GigabitEthernet0\/1 +unassigned +YES unset +down +down/));
}
// ---------- router-on-a-stick + L3 switch ----------
{
  const r1 = makeDevice('R1', 'router', R_IFS);
  const sw = makeDevice('SW1', 'switch', SW_IFS);
  const pc1 = makeDevice('PC1', 'pc', ['GigabitEthernet0/0']);
  const pc2 = makeDevice('PC2', 'pc', ['GigabitEthernet0/0']);
  pc1.interfaces['GigabitEthernet0/0'] = { ...pc1.interfaces['GigabitEthernet0/0'], shutdown: false, ip: { addr: '192.168.10.10', mask: '255.255.255.0' } };
  pc2.interfaces['GigabitEthernet0/0'] = { ...pc2.interfaces['GigabitEthernet0/0'], shutdown: false, ip: { addr: '192.168.20.10', mask: '255.255.255.0' } };
  pc1.defaultGateway = '192.168.10.1';
  pc2.defaultGateway = '192.168.20.1';
  const devices: Record<string, DeviceState> = { R1: r1, SW1: sw, PC1: pc1, PC2: pc2 };
  const links: Link[] = [
    { a: ['R1', 'GigabitEthernet0/0'], b: ['SW1', 'GigabitEthernet0/1'] },
    { a: ['PC1', 'GigabitEthernet0/0'], b: ['SW1', 'FastEthernet0/1'] },
    { a: ['PC2', 'GigabitEthernet0/0'], b: ['SW1', 'FastEthernet0/2'] },
  ];
  const events: PingEvent[] = [];
  const cr: Ctx = { dev: r1, ses: makeSession(), devices, links, events };
  const cs: Ctx = { dev: sw, ses: makeSession(), devices, links, events };
  const cp: Ctx = { dev: pc1, ses: makeSession('pc'), devices, links, events };
  run(cs, ['en', 'conf t', 'vlan 10', 'vlan 20', 'int f0/1', 'sw mo acc', 'sw acc vlan 10', 'int f0/2', 'sw mo acc', 'sw acc vlan 20', 'int g0/1', 'sw tr enc dot1q', 'sw mo tr']);
  run(cr, ['en', 'conf t', 'int g0/0', 'no shut', 'int g0/0.10', 'encapsulation dot1Q 10', 'ip address 192.168.10.1 255.255.255.0', 'int g0/0.20', 'encapsulation dot1Q 20', 'ip address 192.168.20.1 255.255.255.0']);
  t('subinterface prompt', prompt(r1, cr.ses) === 'R1(config-subif)#');
  run(cp, ['ping 192.168.20.10']);
  t('ROAS: PC1 → PC2 across VLANs', events.some((e) => e.from === 'PC1' && e.success), events);
}
{
  const sw = makeDevice('SW1', 'switch', SW_IFS);
  const pc1 = makeDevice('PC1', 'pc', ['GigabitEthernet0/0']);
  const pc2 = makeDevice('PC2', 'pc', ['GigabitEthernet0/0']);
  pc1.interfaces['GigabitEthernet0/0'] = { ...pc1.interfaces['GigabitEthernet0/0'], shutdown: false, ip: { addr: '10.1.10.5', mask: '255.255.255.0' } };
  pc2.interfaces['GigabitEthernet0/0'] = { ...pc2.interfaces['GigabitEthernet0/0'], shutdown: false, ip: { addr: '10.1.20.5', mask: '255.255.255.0' } };
  pc1.defaultGateway = '10.1.10.1';
  pc2.defaultGateway = '10.1.20.1';
  const devices: Record<string, DeviceState> = { SW1: sw, PC1: pc1, PC2: pc2 };
  const links: Link[] = [{ a: ['PC1', 'GigabitEthernet0/0'], b: ['SW1', 'FastEthernet0/1'] }, { a: ['PC2', 'GigabitEthernet0/0'], b: ['SW1', 'FastEthernet0/2'] }];
  const events: PingEvent[] = [];
  const cs: Ctx = { dev: sw, ses: makeSession(), devices, links, events };
  run(cs, ['en', 'conf t', 'vlan 10', 'vlan 20', 'int f0/1', 'sw mo acc', 'sw acc vl 10', 'int f0/2', 'sw mo acc', 'sw acc vl 20', 'int vlan 10', 'ip add 10.1.10.1 255.255.255.0', 'int vlan 20', 'ip add 10.1.20.1 255.255.255.0']);
  run({ dev: pc1, ses: makeSession('pc'), devices, links, events }, ['ping 10.1.20.5']);
  t('SVIs without ip routing: no inter-VLAN', events.length === 1 && !events[0].success, events);
  run(cs, ['exit', 'ip routing']);
  run({ dev: pc1, ses: makeSession('pc'), devices, links, events }, ['ping 10.1.20.5']);
  t('ip routing on L3 switch: inter-VLAN works', events.length === 2 && events[1].success, events);
}
// ---------- sandbox cabling ----------
{
  const r1 = makeDevice('R1', 'router', ['GigabitEthernet0/0']);
  const pc1 = makeDevice('PC1', 'pc', ['Ethernet0']);
  pc1.interfaces['Ethernet0'].shutdown = false;
  const devices = { R1: r1, PC1: pc1 };
  const links: Link[] = [];
  const events: PingEvent[] = [];
  const rctx: Ctx = { dev: r1, ses: makeSession('router'), devices, links, events, sandbox: true };
  const pctx: Ctx = { dev: pc1, ses: makeSession('pc'), devices, links, events, sandbox: true };
  t('connect refused outside sandbox', has(execute('connect g0/0 PC1 e0', { ...rctx, sandbox: false }, 3), 'Sandbox'));
  run(rctx, ['connect g0/0 PC1 e0']);
  t('connect creates a link', links.length === 1);
  run(rctx, ['enable', 'conf t', 'int g0/0', 'ip address 10.0.0.1 255.255.255.0', 'no shut', 'end']);
  run(pctx, ['ip address 10.0.0.50 255.255.255.0', 'gateway 10.0.0.1', 'ping 10.0.0.1']);
  t('sandbox ping over the cable', events.some((e) => e.from === 'PC1' && e.success), events);
  run(rctx, ['disconnect g0/0']);
  t('disconnect removes the link', links.length === 0);
}

// ---------- every lab: hints complete it, across seeds; exam labs only use exam commands ----------
const SEEDS = [12345, 1, 2, 3, 42, 777, 9001, 31337];
const nonExam = new Map<string, Set<string>>();
for (const def of SCENARIO_DEFS) {
  for (const seed of SEEDS) {
    const inst = def.generate(seed);
    const devs: Record<string, DeviceState> = {};
    for (const d of inst.devices) devs[d.id] = d;
    const sessions: Record<string, Session> = {};
    for (const d of inst.devices) sessions[d.id] = makeSession(d.kind);
    const events: PingEvent[] = [];
    inst.objectives.forEach((obj, k) => {
      const devId = objectiveDevice(inst, k);
      const ctx: Ctx = { dev: devs[devId], ses: sessions[devId], devices: devs, links: inst.links, events, sessions };
      // a hint that starts with an EXEC command assumes you left config mode first (like a student would)
      if (!['user', 'priv', 'pc'].includes(ctx.ses.mode) && /^(enable|show|configure|ping|traceroute|copy|write|reload|clear|disable)\b/.test(obj.hint[0] ?? '')) execute('end', ctx, 3);
      if (ctx.ses.mode === 'user' && !ctx.ses.pending && !obj.hint[0]?.startsWith('en')) execute('enable', ctx, 3);
      for (const raw of obj.hint) {
        if (raw.startsWith('(')) continue; // prose annotation
        const cmd = raw === '<Enter>' ? '' : raw;
        if (def.tier === 'exam' && !ctx.ses.pending && cmd) {
          const spec = matchSpec(cmd, ctx);
          if (spec && !spec.exam) {
            if (!nonExam.has(def.id)) nonExam.set(def.id, new Set());
            nonExam.get(def.id)!.add(cmd);
          }
        }
        const out = execute(cmd, ctx, 3);
        if (has(out, 'Invalid input') || has(out, 'Incomplete') || has(out, 'Ambiguous')) {
          t(`${def.id}@${seed}: hint "${raw}" on ${devId} parses`, false, out.slice(0, 3));
        }
      }
    });
    const sim = { events, links: inst.links };
    const results = inst.objectives.map((o) => o.check(devs, sim));
    t(`${def.id}@${seed}: all hints complete the lab`, results.every(Boolean), results.map((r, i) => (r ? '' : `#${i} ${inst.objectives[i].text}`)).filter(Boolean));
  }
}
for (const [id, cmds] of nonExam) t(`${id}: exam lab hints use only exam commands`, false, [...cmds]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
