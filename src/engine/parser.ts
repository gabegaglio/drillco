import type { Ctx, Mode, Spec, Tok } from './types';
import { SPECS } from './specs';
import { SHOW_SPECS } from './shows';

const ALL: Spec[] = [...SPECS, ...SHOW_SPECS];

interface EvalResult {
  status: 'full' | 'partial' | 'fail';
  failAt: number; // input token index where matching failed
  args: Record<string, string>;
  kwCount: number; // matched keyword tokens (specificity)
  exact: number; // exactly-typed keywords
  lastTok?: Tok; // spec token matched by the final input token
}

function evalSpec(spec: Spec, toks: string[]): EvalResult {
  const args: Record<string, string> = {};
  let kwCount = 0;
  let exact = 0;
  let lastTok: Tok | undefined;
  let j = 0;
  for (let i = 0; i < toks.length; i++) {
    const st = spec.toks[j];
    if (!st) return { status: 'fail', failAt: i, args, kwCount, exact };
    if (st.kind === 'rest') {
      args[st.word] = toks.slice(i).join(' ');
      lastTok = st;
      j++;
      const remaining = spec.toks.slice(j);
      return {
        status: remaining.every((t) => t.optional) ? 'full' : 'partial',
        failAt: -1,
        args,
        kwCount,
        exact,
        lastTok,
      };
    }
    const t = toks[i];
    if (st.kind === 'kw') {
      if (!st.word.startsWith(t.toLowerCase()))
        return { status: 'fail', failAt: i, args, kwCount, exact };
      args['_kw' + st.word] = '1';
      kwCount++;
      if (st.word === t.toLowerCase()) exact++;
    } else {
      if (st.validate && !st.validate(t))
        return { status: 'fail', failAt: i, args, kwCount, exact };
      args[st.word] = t;
    }
    lastTok = st;
    j++;
  }
  const remaining = spec.toks.slice(j);
  return {
    status: remaining.every((t) => t.optional) ? 'full' : 'partial',
    failAt: -1,
    args,
    kwCount,
    exact,
    lastTok,
  };
}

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

/** Execute one command line. Returns output lines. Mutates ctx.dev / ctx.ses. */
export function execute(rawLine: string, ctx: Ctx, promptLen: number): string[] {
  const line = rawLine.trimEnd();
  if (!line.trim()) return [];
  let { toks, offsets } = tokenize(line);
  let mode: Mode = ctx.ses.mode;

  // `do <exec command>` from any config mode
  if (mode !== 'user' && mode !== 'priv' && mode !== 'pc' && toks[0].toLowerCase() === 'do') {
    mode = 'priv';
    toks = toks.slice(1);
    offsets = offsets.slice(1);
    if (!toks.length) return ['% Incomplete command.'];
  }

  const candidates = ALL.filter((s) => s.modes.includes(mode));
  const results = candidates.map((s) => ({ spec: s, r: evalSpec(s, toks) }));
  let fulls = results.filter((x) => x.r.status === 'full');
  let partials = results.filter((x) => x.r.status === 'partial');

  // IOS behavior: a global config command typed in a submode (config-if, config-line, ...)
  // implicitly drops back to (config)# and executes there.
  const isSubmode = mode !== 'user' && mode !== 'priv' && mode !== 'config' && mode !== 'pc';
  let fellBack = false;
  if (isSubmode && !fulls.length && !partials.length) {
    const gCandidates = ALL.filter((s) => s.modes.includes('config') && !s.modes.includes(mode));
    const gResults = gCandidates.map((s) => ({ spec: s, r: evalSpec(s, toks) }));
    const gFulls = gResults.filter((x) => x.r.status === 'full');
    const gPartials = gResults.filter((x) => x.r.status === 'partial');
    if (gFulls.length || gPartials.length) {
      fellBack = true;
      fulls = gFulls;
      partials = gPartials;
    }
  }

  // Ambiguity: distinct keywords matched by the final input token across survivors.
  // An exactly-typed keyword always wins over longer keywords it prefixes ("ip" vs "ipv6").
  const lastWords = new Set(
    [...fulls, ...partials]
      .map((x) => x.r.lastTok)
      .filter((t): t is Tok => !!t && t.kind === 'kw')
      .map((t) => t.word),
  );
  const lastTyped = toks[toks.length - 1].toLowerCase();
  if (lastWords.size > 1 && lastWords.has(lastTyped)) {
    const keep = (x: { r: EvalResult }) =>
      x.r.lastTok?.kind !== 'kw' || x.r.lastTok.word === lastTyped;
    fulls = fulls.filter(keep);
    partials = partials.filter(keep);
  } else if (lastWords.size > 1) {
    return [`% Ambiguous command:  "${line.trim()}"`];
  }

  if (fulls.length) {
    fulls.sort(
      (a, b) => b.r.kwCount * 10 + b.r.exact - (a.r.kwCount * 10 + a.r.exact),
    );
    if (fellBack) {
      // leaving the submode before running the global command, like real IOS
      ctx.ses.mode = 'config';
      ctx.ses.ifaces = [];
      ctx.ses.vlanId = undefined;
      ctx.ses.line = undefined;
      ctx.ses.acl = undefined;
    }
    const { spec, r } = fulls[0];
    const out = spec.apply(ctx, r.args);
    return out ?? [];
  }
  if (partials.length) return ['% Incomplete command.'];

  const failAt = Math.max(...results.map((x) => x.r.failAt), 0);
  const col = promptLen + (offsets[Math.min(failAt, offsets.length - 1)] ?? 0);
  return [' '.repeat(col) + '^', "% Invalid input detected at '^' marker.", ''];
}

/** Contextual help for `?`. buffer is the input line WITHOUT the question mark. */
export function help(buffer: string, ctx: Ctx): string[] {
  let mode: Mode = ctx.ses.mode;
  const endsInSpace = buffer === '' || /\s$/.test(buffer);
  let { toks } = tokenize(buffer);
  if (mode !== 'user' && mode !== 'priv' && mode !== 'pc' && toks[0]?.toLowerCase() === 'do') {
    mode = 'priv';
    toks = toks.slice(1);
  }
  const candidates = ALL.filter((s) => s.modes.includes(mode));

  const prior = endsInSpace ? toks : toks.slice(0, -1);
  const partial = endsInSpace ? null : toks[toks.length - 1].toLowerCase();

  const options = new Map<string, string>();
  let anyFull = false;
  for (const spec of candidates) {
    const r = evalSpec(spec, prior);
    if (r.status === 'fail') continue;
    if (r.status === 'full' && endsInSpace) anyFull = true;
    const next = spec.toks[countConsumed(spec, prior)];
    if (!next) continue;
    if (next.kind === 'kw') {
      if (partial && !next.word.startsWith(partial)) continue;
      if (!options.has(next.word)) options.set(next.word, next.help);
    } else if (!partial) {
      const label = `<${next.placeholder ?? next.word}>`;
      if (!options.has(label)) options.set(label, next.help);
    }
  }
  if (!options.size && !anyFull) return ['% Unrecognized command'];
  const lines = [...options.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([w, h]) => `  ${w.padEnd(24)}${h}`);
  if (anyFull) lines.push('  <cr>');
  return lines;
}

function countConsumed(spec: Spec, toks: string[]): number {
  // how many spec tokens the given input tokens consumed (rest consumes to end)
  let j = 0;
  for (let i = 0; i < toks.length; i++) {
    const st = spec.toks[j];
    if (!st) return j;
    if (st.kind === 'rest') return spec.toks.length; // rest swallows the remainder
    j++;
  }
  return j;
}

/** Tab completion: returns the completed buffer, or null if not uniquely completable. */
export function complete(buffer: string, ctx: Ctx): string | null {
  if (buffer === '' || /\s$/.test(buffer)) return null;
  let mode: Mode = ctx.ses.mode;
  let { toks } = tokenize(buffer);
  if (mode !== 'user' && mode !== 'priv' && mode !== 'pc' && toks[0]?.toLowerCase() === 'do') {
    mode = 'priv';
    toks = toks.slice(1);
  }
  const prior = toks.slice(0, -1);
  const partial = toks[toks.length - 1].toLowerCase();
  const words = new Set<string>();
  for (const spec of ALL.filter((s) => s.modes.includes(mode))) {
    const r = evalSpec(spec, prior);
    if (r.status === 'fail') continue;
    const next = spec.toks[countConsumed(spec, prior)];
    if (next?.kind === 'kw' && next.word.startsWith(partial)) words.add(next.word);
  }
  if (words.size !== 1) return null;
  const word = [...words][0];
  return buffer.slice(0, buffer.length - partial.length) + word + ' ';
}
