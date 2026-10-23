// PARKED — not part of the build. Restore to src/quiz/questions.ts (see parked/quiz/README.md).
//
// Exam-question drill: generated interpretation questions (infinitely random) plus the
// vault's own quiz bank and command dictionary.

import vaultQuiz from './vault-quiz.json';
import vaultCommands from './vault-commands.json';
import { makeRng, type Rng, ipInt, intIp, bitsMask, maskBits, netOf, broadcastOf, v6Expand, v6Compress, eui64Words } from '../engine/net';
import { renderRoutes, ROUTE_CODES } from '../engine/shows';
import { isExamPath } from '../engine/exam';
import type { Route } from '../engine/topology';
import { DOMAIN_NAMES, DOMAIN_WEIGHT, type Domain } from '../domains';

export { DOMAIN_NAMES, DOMAIN_WEIGHT, type Domain };

export interface Question {
  id: string;
  domain: Domain;
  topic: string;
  source: 'generated' | 'vault';
  kind: 'mc' | 'multi' | 'text' | 'flash';
  prompt: string;
  code?: string;
  options?: string[];
  correct?: number[];
  accept?: string[];
  explain: string;
  note?: string;
}

const shuffleOpts = (r: Rng, right: string, wrong: string[]) => {
  const opts = r.shuffle([right, ...[...new Set(wrong)].filter((w) => w !== right).slice(0, 3)]);
  return { options: opts, correct: [opts.indexOf(right)] };
};
const randHostIp = (r: Rng) => {
  const first = r.pick([10, 172, 192, r.int(11, 126), r.int(128, 191)]);
  const second = first === 172 ? r.int(16, 31) : first === 192 ? 168 : r.int(0, 255);
  return `${first}.${second}.${r.int(0, 255)}.${r.int(1, 254)}`;
};

type Gen = (r: Rng) => Question;

const subnetQ: Gen = (r) => {
  const bits = r.int(17, 30);
  const ip = randHostIp(r);
  const mask = bitsMask(bits);
  const net = netOf(ip, mask);
  const bc = broadcastOf(ip, mask);
  const field = r.pick(['network', 'broadcast', 'first', 'last', 'hosts'] as const);
  const ans = { network: net, broadcast: bc, first: intIp(ipInt(net) + 1), last: intIp(ipInt(bc) - 1), hosts: String(2 ** (32 - bits) - 2) }[field];
  const ask = { network: 'network address', broadcast: 'broadcast address', first: 'first usable host address', last: 'last usable host address', hosts: 'number of usable host addresses' }[field];
  return {
    id: `subnet-${ip}-${bits}-${field}`, domain: '1', topic: '1.6', source: 'generated', kind: 'text',
    prompt: `A host is configured as ${ip}/${bits}. What is the ${ask} of its subnet?`,
    accept: [ans],
    explain: `/${bits} = ${mask}, block size ${2 ** (32 - bits)}. Network ${net}, broadcast ${bc}, usable ${intIp(ipInt(net) + 1)} – ${intIp(ipInt(bc) - 1)} (${2 ** (32 - bits) - 2} hosts).`,
    note: 'study/ccna/day-13-subnetting-1/subnetting-1',
  };
};

const maskQ: Gen = (r) => {
  const bits = r.int(8, 30);
  const mode = r.pick(['toMask', 'toCidr', 'wildcard'] as const);
  const mask = bitsMask(bits);
  const wc = intIp(~ipInt(mask) >>> 0);
  if (mode === 'toCidr') return { id: `mask-${bits}-c`, domain: '1', topic: '1.6', source: 'generated', kind: 'text', prompt: `What prefix length (e.g. /24) is the mask ${mask}?`, accept: [`/${bits}`, String(bits)], explain: `${mask} has ${bits} one-bits → /${bits}.` };
  if (mode === 'wildcard') return { id: `mask-${bits}-w`, domain: '5', topic: '5.6', source: 'generated', kind: 'text', prompt: `What wildcard mask matches a /${bits} network (as used in ACLs and OSPF network statements)?`, accept: [wc], explain: `Wildcard = 255.255.255.255 − ${mask} = ${wc}.` };
  return { id: `mask-${bits}-m`, domain: '1', topic: '1.6', source: 'generated', kind: 'text', prompt: `Write /${bits} as a dotted-decimal subnet mask.`, accept: [mask], explain: `/${bits} → ${mask}.` };
};

const wildcardMatchQ: Gen = (r) => {
  const bits = r.pick([16, 20, 22, 24, 26, 27, 28]);
  const base = netOf(randHostIp(r), bitsMask(bits));
  const wc = intIp(~ipInt(bitsMask(bits)) >>> 0);
  const inside = r.chance(0.5);
  const size = 2 ** (32 - bits);
  const probe = inside ? intIp(ipInt(base) + r.int(1, size - 2)) : intIp(ipInt(base) + size + r.int(1, Math.min(size, 200)));
  return {
    id: `wcm-${base}-${probe}`, domain: '5', topic: '5.6', source: 'generated', kind: 'mc',
    prompt: `Does the ACL entry "access-list 10 permit ${base} ${wc}" match a packet from ${probe}?`,
    options: ['Yes — it matches', 'No — it does not match'], correct: [inside ? 0 : 1],
    explain: `Wildcard ${wc}: 0-bits must match, 1-bits are "don't care". It covers ${base} – ${intIp(ipInt(base) + size - 1)}.`,
    note: 'study/ccna/day-34-standard-acl/standard-acls',
  };
};

const ADS: [string, number][] = [['Connected', 0], ['Static', 1], ['eBGP', 20], ['EIGRP (internal)', 90], ['OSPF', 110], ['IS-IS', 115], ['RIP', 120], ['EIGRP (external)', 170], ['iBGP', 200]];

const adQ: Gen = (r) => {
  if (r.chance(0.5)) {
    const [name, ad] = r.pick(ADS);
    return { id: `ad-${name}`, domain: '3', topic: '3.2', source: 'generated', kind: 'text', prompt: `What is the default administrative distance of ${name} routes?`, accept: [String(ad)], explain: ADS.map(([n, a]) => `${n} ${a}`).join(' · ') };
  }
  const pair = r.shuffle(ADS.slice(1)).slice(0, r.int(2, 3));
  const best = pair.reduce((a, b) => (b[1] < a[1] ? b : a));
  return {
    id: `ad-cmp-${pair.map((p) => p[0]).join('-')}`, domain: '3', topic: '3.2', source: 'generated', kind: 'mc',
    prompt: `A router learns the same prefix (same length) from ${pair.map((p) => p[0]).join(', ')}. Which one goes into the routing table?`,
    options: pair.map((p) => p[0]), correct: [pair.indexOf(best)],
    explain: `Same prefix length → lowest administrative distance wins: ${pair.map((p) => `${p[0]} ${p[1]}`).join(', ')}.`,
    note: 'study/ccna/day-24-dynamic-routing/dynamic-routing',
  };
};

const routeSelectQ: Gen = (r) => {
  const major = `10.${r.int(0, 255)}.0.0`;
  const nh = [`192.168.${r.int(0, 255)}.2`, `192.168.${r.int(0, 255)}.6`, `192.168.${r.int(0, 255)}.10`];
  const third = r.int(0, 200);
  const o2 = major.split('.')[1];
  const routes: Route[] = [
    { net: '0.0.0.0', mask: '0.0.0.0', via: nh[0], iface: 'GigabitEthernet0/0', type: 'S', ad: 1, metric: 0 },
    { net: major, mask: '255.255.0.0', via: nh[1], iface: 'GigabitEthernet0/1', type: 'O', ad: 110, metric: r.int(2, 40) },
    { net: `10.${o2}.${third}.0`, mask: '255.255.255.0', via: nh[2], iface: 'GigabitEthernet0/2', type: 'S', ad: 1, metric: 0 },
    { net: `10.${o2}.${third}.128`, mask: '255.255.255.192', via: nh[1], iface: 'GigabitEthernet0/1', type: 'O', ad: 110, metric: r.int(2, 40) },
  ];
  for (const k of [0, 1, 2]) {
    const ifNet = nh[k].replace(/\.\d+$/, '.0');
    routes.push({ net: intIp(ipInt(ifNet) + (k === 0 ? 0 : k === 1 ? 4 : 8)), mask: '255.255.255.252', iface: `GigabitEthernet0/${k}`, type: 'C', ad: 0, metric: 0 });
  }
  const targets = [
    { ip: `10.${o2}.${third}.${r.int(129, 190)}`, via: nh[1] },
    { ip: `10.${o2}.${third}.${r.int(1, 120)}`, via: nh[2] },
    { ip: `10.${o2}.${(third + r.int(1, 50)) % 256}.${r.int(1, 254)}`, via: nh[1] },
    { ip: `172.${r.int(16, 31)}.${r.int(0, 255)}.${r.int(1, 254)}`, via: nh[0] },
  ];
  const t = r.pick(targets);
  const table = [...ROUTE_CODES.slice(0, 2), '       ...', '', `Gateway of last resort is ${nh[0]} to network 0.0.0.0`, '', ...renderRoutes(routes)];
  return {
    id: `rs-${t.ip}`, domain: '3', topic: '3.2', source: 'generated', kind: 'mc',
    prompt: `R1's routing table is below. Which next hop does R1 use for a packet to ${t.ip}?`,
    code: table.join('\n'), options: [...nh, 'None — the packet is dropped'], correct: [nh.indexOf(t.via)],
    explain: 'Longest prefix match first: of all routes that contain the destination, the one with the longest mask wins — AD and metric only break ties between identical prefixes.',
    note: 'study/ccna/day-11-routing-funds/routing-funds',
  };
};

const stpRootQ: Gen = (r) => {
  const names = ['SW1', 'SW2', 'SW3', 'SW4'].slice(0, r.int(3, 4));
  const vlan = r.pick([1, 10, 20, 30]);
  const tie = r.chance(0.5);
  const sw = names.map((n) => {
    const pri = tie ? 32768 : r.pick([4096, 8192, 24576, 28672, 32768, 32768]);
    const mac = Array.from({ length: 6 }, () => r.int(0, 255).toString(16).padStart(2, '0')).join('');
    return { n, pri, mac: `${mac.slice(0, 4)}.${mac.slice(4, 8)}.${mac.slice(8)}` };
  });
  const root = [...sw].sort((a, b) => a.pri - b.pri || a.mac.localeCompare(b.mac))[0];
  return {
    id: `stp-root-${sw.map((s) => s.mac).join('-')}`, domain: '2', topic: '2.5', source: 'generated', kind: 'mc',
    prompt: `These switches run PVST+ for VLAN ${vlan}. Which one becomes the root bridge?`,
    code: sw.map((s) => `${s.n}:  Bridge ID  Priority ${s.pri + vlan}  (priority ${s.pri} sys-id-ext ${vlan})\n            Address  ${s.mac}`).join('\n'),
    options: sw.map((s) => s.n), correct: [sw.indexOf(root)],
    explain: `Lowest bridge ID wins: priority first (${root.pri + vlan}), then the lowest MAC (${root.mac}) breaks ties.`,
    note: 'study/ccna/day-20-stp-1/spanning-tree-1',
  };
};

const v6TypeQ: Gen = (r) => {
  const kinds: [string, () => string][] = [
    ['Global unicast', () => `2${r.int(0, 15).toString(16)}${r.int(0, 255).toString(16).padStart(2, '0')}:${r.int(0, 65535).toString(16)}::${r.int(1, 255).toString(16)}`],
    ['Link-local', () => `FE80::${r.int(1, 65535).toString(16)}:${r.int(1, 65535).toString(16)}`],
    ['Unique local', () => `FD${r.int(0, 255).toString(16).padStart(2, '0')}:${r.int(0, 65535).toString(16)}::${r.int(1, 255).toString(16)}`],
    ['Multicast', () => r.pick(['FF02::1', 'FF02::2', 'FF02::5', 'FF02::1:FF00:1', 'FF05::101'])],
  ];
  const [right, mk] = r.pick(kinds);
  const addr = mk().toUpperCase();
  return {
    id: `v6t-${addr}`, domain: '1', topic: '1.9', source: 'generated', kind: 'mc',
    prompt: `What type of IPv6 address is ${addr}?`, options: kinds.map((k) => k[0]), correct: [kinds.findIndex((k) => k[0] === right)],
    explain: 'Global unicast 2000::/3 · Unique local FC00::/7 (FD in practice) · Link-local FE80::/10 · Multicast FF00::/8.',
    note: 'study/ccna/day-32-ipv6-2/ipv6-2',
  };
};

const v6CompressQ: Gen = (r) => {
  const w = [0x2001, 0x0db8, r.pick([0, r.int(1, 0xfff)]), 0, 0, r.pick([0, r.int(1, 0xff)]), 0, r.int(1, 0xff)];
  const full = w.map((x) => x.toString(16).padStart(4, '0')).join(':').toUpperCase();
  return { id: `v6c-${full}`, domain: '1', topic: '1.8', source: 'generated', kind: 'text', prompt: `Write ${full} in its shortest valid form.`, accept: [v6Compress(w)], explain: 'Drop leading zeros in each hextet, then replace the LONGEST run of all-zero hextets (only one run) with "::".', note: 'study/ccna/day-31-ipv6-1/ipv6-1' };
};

const eui64Q: Gen = (r) => {
  const mac = Array.from({ length: 6 }, () => r.int(0, 255).toString(16).padStart(2, '0')).join('');
  const dotted = `${mac.slice(0, 4)}.${mac.slice(4, 8)}.${mac.slice(8)}`.toUpperCase();
  const id = eui64Words(dotted.toLowerCase()).map((x) => x.toString(16).toUpperCase()).join(':');
  const pfx = `2001:DB8:${r.int(1, 0xfff).toString(16).toUpperCase()}:${r.int(1, 0xfff).toString(16).toUpperCase()}`;
  const full = v6Compress(v6Expand(`${pfx}::`)!.slice(0, 4).concat(eui64Words(dotted.toLowerCase())));
  return { id: `eui-${mac}`, domain: '1', topic: '1.9', source: 'generated', kind: 'text', prompt: `An interface with MAC ${dotted} runs "ipv6 address ${pfx}::/64 eui-64". What is its full IPv6 address?`, accept: [full], explain: `Split the MAC, insert FFFE, flip the 7th bit of the first byte → interface ID ${id}.`, note: 'study/ccna/day-32-ipv6-2/ipv6-2' };
};

const ospfCostQ: Gen = (r) => {
  const ref = r.pick([100, 1000, 10000, 100000]);
  const bw = r.pick([['FastEthernet (100 Mb/s)', 100000], ['GigabitEthernet (1 Gb/s)', 1000000], ['TenGigabitEthernet (10 Gb/s)', 10000000], ['Ethernet (10 Mb/s)', 10000]] as const);
  const cost = Math.max(1, Math.floor((ref * 1000) / bw[1]));
  return { id: `ospfc-${ref}-${bw[1]}`, domain: '3', topic: '3.4', source: 'generated', kind: 'text', prompt: `OSPF reference bandwidth is ${ref} Mb/s${ref === 100 ? ' (the default)' : ''}. What is the OSPF cost of a ${bw[0]} interface?`, accept: [String(cost)], explain: `cost = reference ÷ interface bandwidth = ${ref} Mb/s ÷ ${bw[1] / 1000} Mb/s, minimum 1 → ${cost}.`, note: 'study/ccna/day-27-ospf-2/ospf-2' };
};

const ospfDrQ: Gen = (r) => {
  const rs = ['R1', 'R2', 'R3', 'R4'].map((n, k) => ({ n, pri: r.pick([0, 1, 1, 1, 50, 100, 255]), rid: `${k + 1}.${r.int(1, 9)}.${r.int(1, 9)}.${r.int(1, 9)}` }));
  if (rs.every((x) => x.pri === 0)) rs[0].pri = 1;
  const elig = rs.filter((x) => x.pri > 0).sort((a, b) => b.pri - a.pri || ipInt(b.rid) - ipInt(a.rid));
  const which = r.pick(['DR', 'BDR'] as const);
  const right = which === 'DR' ? elig[0] : elig[1];
  if (!right) return ospfCostQ(r);
  return { id: `dr-${rs.map((x) => x.pri + x.rid).join()}-${which}`, domain: '3', topic: '3.4', source: 'generated', kind: 'mc', prompt: `Four routers start OSPF on the same broadcast segment at the same time. Which becomes the ${which}?`, code: rs.map((x) => `${x.n}: interface priority ${x.pri}, router ID ${x.rid}`).join('\n'), options: rs.map((x) => x.n), correct: [rs.indexOf(right)], explain: 'Highest interface priority wins (0 = never), then the highest router ID. The runner-up becomes BDR.', note: 'study/ccna/day-28-ospf-3/ospf-3' };
};

interface VaultQ { day: number; lesson: string; note: string; title: string; q: string; code?: string; options?: { k: string; t: string }[]; answer?: string[]; why?: string; answerText?: string }
interface VaultCmd { cmd: string; mode: string; desc: string; section: string }

const DAY_TOPIC: Record<number, string> = {
  2: '1.3', 3: '5.3', 4: '1.0', 5: '1.13', 6: '1.13', 7: '1.6', 8: '1.6', 9: '1.4', 10: '1.0', 11: '3.1', 12: '3.2', 13: '1.6', 14: '1.6', 15: '1.6',
  16: '2.1', 17: '2.2', 18: '2.1', 19: '2.2', 20: '2.5', 21: '2.5', 22: '2.5', 23: '2.4', 24: '3.2', 25: '3.2', 26: '3.4', 27: '3.4', 28: '3.4', 29: '3.5',
  30: '1.5', 31: '1.8', 32: '1.9', 33: '3.3', 34: '5.6', 35: '5.6', 36: '2.3', 37: '4.2', 38: '4.3', 39: '4.6', 40: '4.4', 41: '4.5', 42: '4.8',
};

const VAULT_Q = (vaultQuiz as VaultQ[]).map((v, k): Question => {
  const topic = DAY_TOPIC[v.day] ?? '1.0';
  const base = { id: `v-${k}`, domain: topic[0] as Domain, topic, source: 'vault' as const, note: v.note, code: v.code };
  const prompt = (v.title && !v.q.toLowerCase().startsWith(v.title.toLowerCase()) ? `${v.title}: ` : '') + v.q;
  if (v.options && v.answer) {
    return { ...base, kind: v.answer.length > 1 ? 'multi' : 'mc', prompt, options: v.options.map((o) => o.t), correct: v.answer.map((a) => v.options!.findIndex((o) => o.k === a)).filter((x) => x >= 0), explain: v.why || 'From your vault quiz.' };
  }
  return { ...base, kind: 'flash', prompt, explain: v.answerText ?? '' };
});

const EXAM_CMDS = (vaultCommands as VaultCmd[]).filter((c) => {
  const kwPath = c.cmd.replace(/<[^>]+>|\[[^\]]+\]|\{[^}]+\}/g, '*').split(/\s+/).map((w) => (/^[a-z][a-z0-9-]*$/.test(w) ? w : '*')).join(' ');
  return /^[a-z]/.test(c.cmd) && !/Windows|Linux|PC/i.test(c.mode) && isExamPath(kwPath.replace(/^no /, ''));
});

const cmdRecallQ: Gen = (r) => {
  const c = r.pick(EXAM_CMDS);
  const same = EXAM_CMDS.filter((x) => x.section === c.section && x.cmd !== c.cmd);
  const pool = same.length >= 3 ? same : EXAM_CMDS.filter((x) => x.cmd !== c.cmd);
  const { options, correct } = shuffleOpts(r, c.cmd, r.shuffle(pool).slice(0, 3).map((x) => x.cmd));
  return { id: `cmd-${c.cmd}`, domain: '2', topic: '1.0', source: 'vault', kind: 'mc', prompt: `Which command does this? — ${c.desc}${c.mode ? ` (${c.mode})` : ''}`, options, correct, explain: `${c.cmd} — ${c.desc}` };
};

export const GENERATORS: { id: string; label: string; domain: Domain; gen: Gen }[] = [
  { id: 'subnet', label: 'Subnetting', domain: '1', gen: subnetQ },
  { id: 'mask', label: 'Masks & wildcards', domain: '1', gen: maskQ },
  { id: 'v6type', label: 'IPv6 address types', domain: '1', gen: v6TypeQ },
  { id: 'v6compress', label: 'IPv6 shortening', domain: '1', gen: v6CompressQ },
  { id: 'eui64', label: 'EUI-64', domain: '1', gen: eui64Q },
  { id: 'stproot', label: 'STP root bridge', domain: '2', gen: stpRootQ },
  { id: 'route', label: 'Routing table reading', domain: '3', gen: routeSelectQ },
  { id: 'ad', label: 'Administrative distance', domain: '3', gen: adQ },
  { id: 'ospfcost', label: 'OSPF cost', domain: '3', gen: ospfCostQ },
  { id: 'ospfdr', label: 'OSPF DR/BDR election', domain: '3', gen: ospfDrQ },
  { id: 'wcmatch', label: 'ACL wildcard matching', domain: '5', gen: wildcardMatchQ },
  { id: 'cmd', label: 'Command recall (vault)', domain: '2', gen: cmdRecallQ },
];

export const VAULT_QUESTIONS = VAULT_Q;
export const EXAM_COMMAND_COUNT = EXAM_CMDS.length;

export function nextQuestion(seed: number, f: { domains: Domain[]; sources: ('generated' | 'vault')[] }, weak: Record<string, number> = {}): Question {
  const r = makeRng(seed);
  const domains = f.domains.length ? f.domains : (['1', '2', '3', '4', '5'] as Domain[]);
  const pickDomain = () => {
    const total = domains.reduce((s, d) => s + DOMAIN_WEIGHT[d] * (1 + (weak[d] ?? 0)), 0);
    let x = r.int(0, Math.max(0, Math.floor(total) - 1));
    for (const d of domains) {
      x -= DOMAIN_WEIGHT[d] * (1 + (weak[d] ?? 0));
      if (x < 0) return d;
    }
    return domains[0];
  };
  for (let tries = 0; tries < 30; tries++) {
    const d = pickDomain();
    const useVault = f.sources.includes('vault') && (!f.sources.includes('generated') || r.chance(0.45));
    if (useVault) {
      if (r.chance(0.3)) return cmdRecallQ(r);
      const pool = VAULT_Q.filter((q) => q.domain === d);
      if (pool.length) return r.pick(pool);
    } else if (f.sources.includes('generated')) {
      const gens = GENERATORS.filter((g) => g.domain === d && g.id !== 'cmd');
      if (gens.length) return r.pick(gens).gen(r);
    }
  }
  return subnetQ(r);
}

export function checkText(q: Question, input: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '');
  const a = norm(input);
  return (q.accept ?? []).some((x) => {
    const b = norm(x);
    if (a === b) return true;
    if (b.includes(':') && a.includes(':') && q.id.startsWith('eui')) {
      const wa = v6Expand(a.split('/')[0]);
      const wb = v6Expand(b.split('/')[0]);
      return !!wa && !!wb && v6Compress(wa) === v6Compress(wb);
    }
    return false;
  });
}

export { maskBits };
