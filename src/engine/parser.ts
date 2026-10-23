// IOS-style command parser.
//
// How real IOS processes a line (and what this file reproduces):
//  1. The line is split on whitespace and walked ONE WORD AT A TIME through the current
//     mode's command tree.
//  2. Each word may be abbreviated to any prefix that is unique among ALL keywords valid at
//     that point — including real keywords this drill doesn't simulate (see ioskw.ts). An
//     exactly-typed keyword always wins over longer ones it prefixes ("ip" vs "ipv6").
//  3. Errors: a word that fits nothing → "% Invalid input detected at '^' marker." (caret
//     under the word); a prefix matching 2+ keywords → "% Ambiguous command"; a valid
//     prefix needing more words → "% Incomplete command.".
//  4. In a config SUBMODE, a line the submode can't parse is retried as a global config
//     command; if it parses there, IOS drops back to (config)# and runs it.
//  5. In EXEC mode, an unknown single word is treated as a host to telnet to
//     ("Translating ..."), which is why labs configure `no ip domain-lookup`.
//  6. Valid syntax can still be rejected by the command itself (bad mask, overlapping
//     subnet, …) — those messages come from the command handlers in specs.ts.

import type { Ctx, Mode, Session, Spec, Tok } from './types';
import { SPECS } from './specs';
import { SHOW_SPECS } from './shows';
import { decorateSpecs } from './exam';
import { phantomsAt } from './ioskw';
import { IFACE_TYPE_NAMES } from './net';
import { handlePending, postCommand, preCommand } from './session';

export const ALL: Spec[] = [...SPECS, ...SHOW_SPECS];
decorateSpecs(ALL);
/** every keyword the drill simulates somewhere — a phantom that is one of these is "invalid here", not "unsimulated" */
const SIMULATED_KW = new Set(ALL.flatMap((s) => s.toks.filter((t) => t.kind === 'kw').map((t) => t.word)));

const EXEC_MODES: Mode[] = ['user', 'priv', 'pc'];
const NACL: Mode[] = ['config-std-nacl', 'config-ext-nacl'];
const isConfigMode = (m: Mode) => !EXEC_MODES.includes(m);
const isSubmode = (m: Mode) => isConfigMode(m) && m !== 'config';

/** Specs usable in a mode for this device/interface context (subif mode inherits config-if). */
export function specsFor(mode: Mode, ctx: Ctx): Spec[] {
  return ALL.filter(
    (s) =>
      (s.modes.includes(mode) || (mode === 'config-subif' && s.modes.includes('config-if'))) &&
      (!s.avail || s.avail(ctx)),
  );
}

interface State {
  spec: Spec;
  j: number;
  args: Record<string, string>;
  kw: number;
  exact: number;
  rest: boolean;
}

type Match =
  | { kind: 'ok'; spec: Spec; args: Record<string, string> }
  | { kind: 'incomplete' }
  | { kind: 'ambiguous'; at: number }
  | { kind: 'invalid'; at: number }
  | { kind: 'phantom'; word: string; at: number };

function tokenize(line: string): { toks: string[]; offsets: number[] } {
  const toks: string[] = [];
  const offsets: number[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    toks.push(m[0]);
    offsets.push(m.index);
  }
  return { toks, offsets };
}

const tokMatches = (st: Tok, t: string, exactWord: string | null) =>
  st.kind === 'kw'
    ? exactWord
      ? st.word === exactWord
      : st.word.startsWith(t.toLowerCase())
    : st.kind === 'rest' || !st.validate || st.validate(t);

/** keyword path of the surviving specs before position i (only if all keywords) */
function pathBefore(states: State[], i: number): string | null {
  const s = states.find((x) => !x.rest);
  if (!s) return null;
  const words: string[] = [];
  for (let k = 0; k < i; k++) {
    const t = s.spec.toks[k];
    if (!t || t.kind !== 'kw') return null;
    words.push(t.word);
  }
  return words.join(' ');
}

/**
 * Walk tokens through the candidate specs one word at a time.
 * `prefixOnly` stops after the tokens (used by ? help / Tab) and returns live states.
 */
function walk(cands: Spec[], toks: string[], mode: Mode): { match: Match; states: State[] } {
  let states: State[] = cands.map((spec) => ({ spec, j: 0, args: {}, kw: 0, exact: 0, rest: false }));
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const tl = t.toLowerCase();
    // optional tokens that don't match can be skipped
    for (const s of states) {
      while (!s.rest && s.spec.toks[s.j]?.optional && !tokMatches(s.spec.toks[s.j], t, null)) s.j++;
    }
    const kwHits = new Set<string>();
    for (const s of states) {
      const st = s.spec.toks[s.j];
      if (!s.rest && st?.kind === 'kw' && st.word.startsWith(tl)) kwHits.add(st.word);
    }
    const path = pathBefore(states, i);
    const ph = path === null ? [] : phantomsAt(mode, path).filter((w) => w.startsWith(tl) && !kwHits.has(w));
    const all = new Set([...kwHits, ...ph]);
    const exactWord = all.has(tl) ? tl : null;
    const paramFits = states.some((s) => {
      const st = s.spec.toks[s.j];
      return s.rest || (st && st.kind !== 'kw' && tokMatches(st, t, null));
    });
    if (all.size > 1 && !exactWord && kwHits.size > 0) return { match: { kind: 'ambiguous', at: i }, states: [] };
    if (all.size > 1 && !exactWord && !paramFits) return { match: { kind: 'ambiguous', at: i }, states: [] };
    if (kwHits.size === 0 && !paramFits && ph.length === 1 && !SIMULATED_KW.has(ph[0])) {
      return { match: { kind: 'phantom', word: ph[0], at: i }, states: [] };
    }
    if (exactWord && !kwHits.has(exactWord) && !paramFits && !SIMULATED_KW.has(exactWord)) {
      return { match: { kind: 'phantom', word: exactWord, at: i }, states: [] };
    }

    const next: State[] = [];
    for (const s of states) {
      if (s.rest) {
        next.push(s);
        continue;
      }
      const st = s.spec.toks[s.j];
      if (!st) continue;
      if (st.kind === 'rest') {
        s.args[st.word] = toks.slice(i).join(' ');
        s.rest = true;
        s.j++;
        next.push(s);
        continue;
      }
      if (st.kind === 'kw') {
        if (!(exactWord && kwHits.has(exactWord) ? st.word === exactWord : st.word.startsWith(tl))) continue;
        s.args['_kw' + st.word] = '1';
        s.kw++;
        if (st.word === tl) s.exact++;
      } else {
        if (st.validate && !st.validate(t)) continue;
        s.args[st.word] = t;
      }
      s.j++;
      next.push(s);
    }
    if (!next.length) return { match: { kind: 'invalid', at: i }, states: [] };
    states = next;
  }
  const done = states.filter((s) => s.rest || s.spec.toks.slice(s.j).every((t) => t.optional));
  if (done.length) {
    done.sort((a, b) => b.kw * 10 + b.exact - (a.kw * 10 + a.exact));
    return { match: { kind: 'ok', spec: done[0].spec, args: done[0].args }, states };
  }
  return { match: { kind: 'incomplete' }, states };
}

/** Parse in the current mode, falling back to global config from a submode like IOS. */
function parse(toks: string[], mode: Mode, ctx: Ctx): { match: Match; fellBack: boolean } {
  const r = walk(specsFor(mode, ctx), toks, mode).match;
  if (r.kind !== 'invalid' || !isSubmode(mode)) return { match: r, fellBack: false };
  const own = new Set(specsFor(mode, ctx));
  const g = walk(specsFor('config', ctx).filter((s) => !own.has(s)), toks, 'config').match;
  if (g.kind === 'ok' || g.kind === 'incomplete' || g.kind === 'ambiguous') return { match: g, fellBack: true };
  if (g.kind === 'invalid' && g.at > r.at) return { match: g, fellBack: false };
  return { match: r, fellBack: false };
}

function caret(promptLen: number, offsets: number[], at: number): string[] {
  const col = promptLen + (offsets[Math.min(at, offsets.length - 1)] ?? 0);
  return [' '.repeat(col) + '^', "% Invalid input detected at '^' marker.", ''];
}

// ---------- output modifiers: | include / exclude / begin / section / count ----------

const MODIFIERS = ['begin', 'count', 'exclude', 'include', 'section'];

function applyFilter(out: string[], spec: string): string[] {
  const m = spec.trim().match(/^(\S+)\s*(.*)$/);
  if (!m) return ['% Incomplete command.'];
  const hits = MODIFIERS.filter((w) => w.startsWith(m[1].toLowerCase()));
  if (hits.length !== 1) return hits.length ? [`% Ambiguous command:  "| ${spec.trim()}"`] : ["% Invalid input detected at '^' marker."];
  const pat = m[2];
  if (!pat) return ['% Incomplete command.'];
  let re: RegExp;
  try {
    re = new RegExp(pat, 'i');
  } catch {
    re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
  switch (hits[0]) {
    case 'include':
      return out.filter((l) => re.test(l));
    case 'exclude':
      return out.filter((l) => !re.test(l));
    case 'begin': {
      const k = out.findIndex((l) => re.test(l));
      return k < 0 ? [] : out.slice(k);
    }
    case 'count':
      return [`Number of lines which match regexp = ${out.filter((l) => re.test(l)).length}`];
    case 'section': {
      const res: string[] = [];
      for (let k = 0; k < out.length; k++) {
        if (!/^\s/.test(out[k]) && re.test(out[k])) {
          res.push(out[k]);
          while (k + 1 < out.length && /^\s/.test(out[k + 1])) res.push(out[++k]);
        }
      }
      return res;
    }
  }
  return out;
}

function leaveSubmode(ses: Session) {
  ses.mode = 'config';
  ses.ifaces = [];
  ses.ifRange = false;
  ses.vlanId = undefined;
  ses.line = undefined;
  ses.acl = undefined;
}

/** Execute one command line. Returns output lines. Mutates ctx.dev / ctx.ses. */
export function execute(rawLine: string, ctx: Ctx, promptLen: number): string[] {
  if (ctx.ses.pending) return handlePending(rawLine, ctx);
  const line = rawLine.trimEnd();
  if (!line.trim() || line.trim().startsWith('!')) return [];
  const snap = preCommand(ctx);
  const out = run(line, ctx, promptLen);
  return [...out, ...postCommand(ctx, snap)];
}

function run(line: string, ctx: Ctx, promptLen: number): string[] {
  let { toks, offsets } = tokenize(line);
  let mode: Mode = ctx.ses.mode;
  let viaDo = false;

  if (isConfigMode(mode) && toks[0].toLowerCase() === 'do') {
    mode = 'priv';
    viaDo = true;
    toks = toks.slice(1);
    offsets = offsets.slice(1);
    if (!toks.length) return ['% Incomplete command.', ''];
  }

  // output modifier (EXEC commands only): "show run | include hostname"
  let filter: string | null = null;
  if (EXEC_MODES.includes(mode) && mode !== 'pc') {
    const k = toks.indexOf('|');
    if (k > 0) {
      filter = toks.slice(k + 1).join(' ');
      toks = toks.slice(0, k);
      offsets = offsets.slice(0, k);
    }
  }

  // ACL sequence numbers / per-entry negation inside named ACL mode
  ctx.ses.aclSeq = undefined;
  ctx.ses.aclNegate = false;
  if (NACL.includes(mode)) {
    if (/^\d+$/.test(toks[0]) && toks.length > 1) {
      ctx.ses.aclSeq = +toks[0];
      toks = toks.slice(1);
      offsets = offsets.slice(1);
    } else if ('no'.startsWith(toks[0].toLowerCase()) && toks[0].length >= 2 && toks.length > 2 && /^(p|d)/i.test(toks[1])) {
      ctx.ses.aclNegate = true;
      toks = toks.slice(1);
      offsets = offsets.slice(1);
    }
  }

  const { match, fellBack } = parse(toks, mode, ctx);
  switch (match.kind) {
    case 'ok': {
      if (fellBack) leaveSubmode(ctx.ses);
      const saved = ctx.ses.mode;
      if (viaDo) ctx.ses.mode = 'priv';
      let out = match.spec.apply(ctx, match.args) ?? [];
      if (viaDo && ctx.ses.mode === 'priv') ctx.ses.mode = saved;
      if (filter !== null) out = applyFilter(out, filter);
      return out;
    }
    case 'incomplete':
      return ['% Incomplete command.', ''];
    case 'ambiguous':
      return [`% Ambiguous command:  "${line.trim()}"`];
    case 'phantom':
      return [
        `% "${match.word}" is a real IOS command, but this drill doesn't simulate it.`,
        '  (Type ? to see what is available here — ★ marks commands on the CCNA exam.)',
      ];
    case 'invalid': {
      if ((mode === 'user' || mode === 'priv') && !viaDo && match.at === 0 && toks.length === 1) {
        return unknownExecWord(ctx, toks[0]);
      }
      if (mode === 'pc') {
        return [`'${toks[0]}' is not recognized as an internal or external command,`, 'operable program or batch file.'];
      }
      return caret(promptLen, offsets, match.at);
    }
  }
}

/** IOS treats an unknown EXEC word as a hostname and tries to telnet to it. */
function unknownExecWord(ctx: Ctx, word: string): string[] {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(word)) {
    return [`Trying ${word} ...`, '% Connection timed out; remote host not responding'];
  }
  const lookup = ctx.dev.dns.lookup;
  return [
    lookup ? `Translating "${word}"...domain server (255.255.255.255)` : `Translating "${word}"`,
    ...(lookup ? ['% Name lookup aborted'] : []),
    '% Unknown command or computer name, or unable to find computer address',
  ];
}

// ---------- ? help ----------

export function help(buffer: string, ctx: Ctx): string[] {
  if (ctx.ses.pending) return [];
  let mode: Mode = ctx.ses.mode;
  const endsInSpace = buffer === '' || /\s$/.test(buffer);
  let { toks } = tokenize(buffer);
  if (isConfigMode(mode) && toks[0]?.toLowerCase() === 'do' && (toks.length > 1 || endsInSpace)) {
    mode = 'priv';
    toks = toks.slice(1);
  }
  if (NACL.includes(mode) && /^\d+$/.test(toks[0] ?? '') && (toks.length > 1 || endsInSpace)) toks = toks.slice(1);
  const prior = endsInSpace ? toks : toks.slice(0, -1);
  const partial = endsInSpace ? '' : toks[toks.length - 1].toLowerCase();

  const { match, states } = walk(specsFor(mode, ctx), prior, mode);
  if (match.kind === 'ambiguous') return [`% Ambiguous command:  "${buffer.trim()}"`];
  if (match.kind === 'invalid' || match.kind === 'phantom') return prior.length ? ["% Invalid input detected at '^' marker."] : ['% Unrecognized command'];

  const options = new Map<string, { help: string; exam: boolean }>();
  let cr = false;
  for (const s of states) {
    if (s.rest) {
      const last = s.spec.toks[s.j - 1];
      if (!partial && last) options.set(`${last.placeholder ?? last.word}`, { help: last.help, exam: !!s.spec.exam });
      if (!partial) cr = true;
      continue;
    }
    for (let j = s.j; j < s.spec.toks.length; j++) {
      const st = s.spec.toks[j];
      if (st.kind === 'kw') {
        if (st.word.startsWith(partial)) {
          const prev = options.get(st.word);
          options.set(st.word, { help: prev?.help || st.help, exam: (prev?.exam ?? false) || !!s.spec.exam });
        }
      } else if (!partial || (st.validate ? st.validate(toks[toks.length - 1]) : true)) {
        const label = st.placeholder ?? st.word;
        if (partial && /IFACE/.test(label)) continue;
        options.set(label, { help: st.help, exam: (options.get(label)?.exam ?? false) || !!s.spec.exam });
      } else if (partial && st.placeholder && /IFACE/.test(st.placeholder)) {
        for (const tn of IFACE_TYPE_NAMES) {
          if (tn.toLowerCase().startsWith(partial)) options.set(tn, { help: `${tn} interface`, exam: !!s.spec.exam });
        }
      }
      if (!st.optional) break;
    }
    if (!partial && s.spec.toks.slice(s.j).every((t) => t.optional)) cr = true;
  }
  const path = pathBefore(states, prior.length);
  if (path !== null) {
    for (const w of phantomsAt(mode, path)) {
      if (w.startsWith(partial) && !options.has(w)) options.set(w, { help: '(real IOS — not simulated in this drill)', exam: false });
    }
  }
  if (!options.size && !cr) return ['% Unrecognized command'];
  const lines = [...options.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([w, o]) => `${o.exam ? '★' : ' '} ${w.padEnd(24)}${o.help}`);
  if (cr) lines.push('  <cr>');
  return lines;
}

/** Tab completion: returns the completed buffer, or null if not uniquely completable. */
export function complete(buffer: string, ctx: Ctx): string | null {
  if (ctx.ses.pending || buffer === '' || /\s$/.test(buffer)) return null;
  let mode: Mode = ctx.ses.mode;
  let { toks } = tokenize(buffer);
  if (isConfigMode(mode) && toks[0]?.toLowerCase() === 'do' && toks.length > 1) {
    mode = 'priv';
    toks = toks.slice(1);
  }
  const prior = toks.slice(0, -1);
  const partial = toks[toks.length - 1].toLowerCase();
  const { match, states } = walk(specsFor(mode, ctx), prior, mode);
  if (match.kind === 'invalid' || match.kind === 'ambiguous' || match.kind === 'phantom') return null;
  const words = new Set<string>();
  let ifaceParam = false;
  for (const s of states) {
    if (s.rest) {
      const last = s.spec.toks[s.j - 1];
      if (last?.placeholder && /IFACE/.test(last.placeholder) && toks.length - 1 === prior.length) ifaceParam = true;
      continue;
    }
    for (let j = s.j; j < s.spec.toks.length; j++) {
      const st = s.spec.toks[j];
      if (st.kind === 'kw' && st.word.startsWith(partial)) words.add(st.word);
      if (st.kind !== 'kw' && st.placeholder && /IFACE/.test(st.placeholder)) ifaceParam = true;
      if (!st.optional) break;
    }
  }
  const path = pathBefore(states, prior.length);
  if (path !== null) for (const w of phantomsAt(mode, path)) if (w.startsWith(partial)) words.add(w);
  if (ifaceParam && /^[a-z-]+$/.test(partial)) {
    const hits = IFACE_TYPE_NAMES.filter((n) => n.toLowerCase().startsWith(partial));
    if (hits.length === 1 && !words.size) return buffer.slice(0, buffer.length - partial.length) + hits[0];
  }
  if (words.size !== 1) return null;
  const word = [...words][0];
  return buffer.slice(0, buffer.length - partial.length) + word + ' ';
}

/** Which spec a line would run (without running it) — used to audit that exam labs only use exam commands. */
export function matchSpec(line: string, ctx: Ctx): Spec | null {
  let { toks } = tokenize(line.trim());
  if (!toks.length) return null;
  let mode: Mode = ctx.ses.mode;
  if (isConfigMode(mode) && toks[0].toLowerCase() === 'do') {
    mode = 'priv';
    toks = toks.slice(1);
  }
  const k = toks.indexOf('|');
  if (k > 0) toks = toks.slice(0, k);
  if (NACL.includes(mode) && /^\d+$/.test(toks[0]) && toks.length > 1) toks = toks.slice(1);
  else if (NACL.includes(mode) && /^no$/i.test(toks[0]) && /^(p|d)/i.test(toks[1] ?? '')) toks = toks.slice(1);
  const { match } = parse(toks, mode, ctx);
  return match.kind === 'ok' ? match.spec : null;
}
