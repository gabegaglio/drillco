import { execute, help } from './src/engine/parser';
import { makeDevice, makeSession, prompt } from './src/engine/device';
import { generateScenario } from './src/scenarios';
import type { Ctx } from './src/engine/types';

let pass = 0;
let fail = 0;
function t(name: string, cond: boolean, extra?: unknown) {
  if (cond) {
    pass++;
  } else {
    fail++;
    console.log(`FAIL: ${name}`, extra ?? '');
  }
}

function fresh(kind: 'router' | 'switch' = 'router'): Ctx {
  const dev = makeDevice('R1', kind, [
    'GigabitEthernet0/0',
    'GigabitEthernet0/1',
    'FastEthernet0/1',
    'FastEthernet0/2',
  ]);
  return { dev, ses: makeSession(), devices: { R1: dev }, links: [], events: [] };
}

function run(ctx: Ctx, cmds: string[]): string[] {
  let out: string[] = [];
  for (const c of cmds) out = execute(c, ctx, 3);
  return out;
}

// --- mode navigation & abbreviation ---
{
  const ctx = fresh();
  run(ctx, ['en', 'conf t']);
  t('abbrev enable/conf t', ctx.ses.mode === 'config');
  run(ctx, ['hostname TEST-R1']);
  t('hostname', ctx.dev.name === 'TEST-R1');
  run(ctx, ['int g0/0', 'ip addr 10.1.1.1 255.255.255.0', 'no shut']);
  const i = ctx.dev.interfaces['GigabitEthernet0/0'];
  t('ip address + no shut', i.ip?.addr === '10.1.1.1' && !i.shutdown);
  run(ctx, ['end']);
  t('end→priv', ctx.ses.mode === 'priv');
}

// --- interface range prompt ---
{
  const ctx = fresh();
  run(ctx, ['en', 'conf t', 'int range f0/1 - 2']);
  t('range prompt shows config-if-range', prompt(ctx.dev, ctx.ses).endsWith('(config-if-range)#'), prompt(ctx.dev, ctx.ses));
  run(ctx, ['int g0/0']);
  t('single int back to config-if', prompt(ctx.dev, ctx.ses).endsWith('(config-if)#'), prompt(ctx.dev, ctx.ses));
}

// --- ambiguity & errors ---
{
  const ctx = fresh();
  run(ctx, ['en', 'conf t', 'int g0/0']);
  const amb = execute('s', ctx, 3);
  t('"s" ambiguous in config-if', amb[0].includes('Ambiguous'), amb);
  const inc = execute('ip', ctx, 3);
  t('"ip" incomplete', inc[0].includes('Incomplete'), inc);
  const inv = execute('banana', ctx, 3);
  t('invalid marker', inv.some((l) => l.includes('Invalid input')), inv);
}

// --- ? help ---
{
  const ctx = fresh();
  run(ctx, ['en']);
  const h = help('sh', ctx);
  t('? partial "sh" lists show', h.some((l) => l.trim().startsWith('show')), h);
  run(ctx, ['conf t', 'int g0/0']);
  const h2 = help('ip address ', ctx);
  t('? after "ip address" shows A.B.C.D + dhcp', h2.some((l) => l.includes('A.B.C.D')) && h2.some((l) => l.includes('dhcp')), h2);
}

// --- do + show run ---
{
  const ctx = fresh();
  run(ctx, ['en', 'conf t']);
  const out = execute('do show running-config', ctx, 3);
  t('do show run from config', out.some((l) => l.startsWith('hostname')), out.slice(0, 3));
}

// --- trunk encapsulation guard on a switch ---
{
  const ctx = fresh('switch');
  run(ctx, ['en', 'conf t', 'int f0/1']);
  const rej = execute('switchport mode trunk', ctx, 3);
  t('trunk rejected without encap', rej[0]?.includes('rejected'), rej);
  run(ctx, ['switchport trunk encapsulation dot1q', 'switchport mode trunk']);
  t('trunk ok after encap', ctx.dev.interfaces['FastEthernet0/1'].swMode === 'trunk');
}

// --- extended ACL with port-name canonicalization ---
{
  const ctx = fresh();
  run(ctx, ['en', 'conf t', 'ip access-list extended WEB', 'permit tcp any host 10.5.5.5 eq www']);
  t('ext ACL canonical', ctx.dev.acls.WEB?.entries[0]?.raw === 'permit tcp any host 10.5.5.5 eq 80', ctx.dev.acls.WEB?.entries);
}

// --- interface range + channel-group ---
{
  const ctx = fresh('switch');
  run(ctx, ['en', 'conf t', 'interface range f0/1 - 2', 'channel-group 3 mode active']);
  const a = ctx.dev.interfaces['FastEthernet0/1'].channelGroup;
  const b = ctx.dev.interfaces['FastEthernet0/2'].channelGroup;
  t('range channel-group', a?.id === 3 && b?.id === 3 && a.cgMode === 'active');
  t('Po3 auto-created', !!ctx.dev.interfaces['Port-channel3']);
}

// --- clear command ---
{
  const ctx = fresh();
  ctx.ses.buffer.push('line one', 'line two');
  run(ctx, ['clear']);
  t('clear empties the buffer', ctx.ses.buffer.length === 0, ctx.ses.buffer);
}

// --- sandbox: connect / disconnect / PC config / ping over the wire ---
{
  const r1 = makeDevice('R1', 'router', ['GigabitEthernet0/0']);
  const pc1 = makeDevice('PC1', 'pc', ['Ethernet0']);
  pc1.interfaces['Ethernet0'].shutdown = false;
  const devices = { R1: r1, PC1: pc1 };
  const links: any[] = [];
  const events: any[] = [];
  const rctx: Ctx = { dev: r1, ses: makeSession('router'), devices, links, events, sandbox: true };
  const pctx: Ctx = { dev: pc1, ses: makeSession('pc'), devices, links, events, sandbox: true };

  const noSandbox: Ctx = { ...rctx, sandbox: false };
  const refused = execute('connect g0/0 PC1 e0', noSandbox, 3);
  t('connect refused outside sandbox', refused[0].includes('Sandbox'), refused);

  run(rctx, ['connect g0/0 PC1 e0']);
  t('connect creates a link', links.length === 1, links);
  const dup = execute('connect g0/0 PC1 e0', rctx, 3);
  t('connect rejects an in-use interface', dup[0].includes('already cabled'), dup);

  run(rctx, ['enable', 'conf t', 'int g0/0', 'ip address 10.0.0.1 255.255.255.0', 'no shut', 'end']);
  run(pctx, ['ip address 10.0.0.50 255.255.255.0', 'gateway 10.0.0.1']);
  run(pctx, ['ping 10.0.0.1']);
  t('sandbox ping over cable succeeds', events.some((e) => e.from === 'PC1' && e.dst === '10.0.0.1' && e.success), events);

  run(rctx, ['disconnect g0/0']);
  t('disconnect removes the link', links.length === 0, links);
  run(pctx, ['ping 10.0.0.1']);
  t('ping fails after disconnect', events.some((e) => e.from === 'PC1' && !e.success), events);
}

// --- full scenario walkthroughs: every scenario's hints must complete it ---
import { SCENARIO_DEFS } from './src/scenarios';
import type { PingEvent } from './src/engine/types';
for (const def of SCENARIO_DEFS) {
  const inst = def.generate(12345);
  const devs: Record<string, any> = {};
  for (const d of inst.devices) devs[d.id] = d;
  // run each objective's hint against the right device (hints for multi-device
  // scenarios start with the device named in the objective text "R1:" / "PC1:")
  const sessions: Record<string, any> = {};
  for (const d of inst.devices) sessions[d.id] = makeSession(d.kind);
  const events: PingEvent[] = [];
  for (const obj of inst.objectives) {
    let devId = inst.devices[0].id;
    const m = obj.text.match(/^(\w+):/);
    if (m && devs[m[1]]) devId = m[1];
    const ctx: Ctx = { dev: devs[devId], ses: sessions[devId], devices: devs, links: inst.links, events };
    if (ctx.ses.mode === 'user') execute('enable', ctx, 3);
    for (const cmd of obj.hint) execute(cmd, ctx, 3);
  }
  const sim = { events, links: inst.links };
  const results = inst.objectives.map((o) => o.check(devs, sim));
  t(`scenario ${def.id}: all hints complete the lab`, results.every(Boolean), results.map((r, i) => (r ? '' : `#${i} ${inst.objectives[i].text}`)).filter(Boolean));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
