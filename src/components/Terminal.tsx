import { useEffect, useRef, useState } from 'react';
import type { Ctx } from '../engine/types';
import { prompt as mkPrompt } from '../engine/device';
import { execute, help, complete } from '../engine/parser';

interface Props {
  ctx: Ctx;
  onChange: () => void;
}

const CONFIG = (m: string) => m.startsWith('config');
const LOG = /^(\d{6}: )?(\*?\w{3}\s+\d+ [\d:.]+: |\d\d:\d\d:\d\d: )?%[A-Z0-9_]+-\d-[A-Z0-9_]+:/;
const ERR = /^(% ?(Invalid|Incomplete|Ambiguous|Unknown|Bad|Unrecognized|Interface|Please|Access|No |Login|Translating|Name|Connection)|Bad mask|Command rejected|%Error|%Inconsistent|%No |Default VLAN|Translating|'.*' is not recognized)/;

const PROMPT = /^([\w.-]+(\([\w-]+\))?[>#]|C:\\>)/;

function lineClass(l: string): string {
  if (PROMPT.test(l)) return 'tl-cmd';
  if (LOG.test(l)) return 'tl-log';
  if (/^\s*\^$/.test(l) || ERR.test(l)) return 'tl-err';
  if (l.startsWith('% ') && l.includes('not simulate')) return 'tl-note';
  return '';
}

/** An IOS-style console: Enter, ?, Tab, history, Ctrl+Z/C/A/E/U/W/L, masked password prompts. */
export default function Terminal({ ctx, onChange }: Props) {
  const [value, setValue] = useState('');
  const histIdx = useRef(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const promptStr = mkPrompt(ctx.dev, ctx.ses);
  const masked = !!ctx.ses.pending?.mask;

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  });
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, [ctx.dev.id]);

  function runLine(cmd: string) {
    const p = mkPrompt(ctx.dev, ctx.ses);
    const wasMasked = !!ctx.ses.pending?.mask;
    ctx.ses.buffer.push(p + (wasMasked ? '' : cmd));
    const out = execute(cmd, ctx, p.length);
    ctx.ses.buffer.push(...out);
    if (cmd.trim() && !wasMasked && !ctx.ses.pending) {
      ctx.ses.history.push(cmd);
      if (ctx.ses.history.length > 200) ctx.ses.history.shift();
    }
    if (ctx.ses.buffer.length > 3000) ctx.ses.buffer.splice(0, ctx.ses.buffer.length - 2500);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    if (e.ctrlKey && !e.altKey && !e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'z') {
        e.preventDefault();
        ctx.ses.buffer.push(promptStr + value + '^Z');
        if (CONFIG(ctx.ses.mode)) ctx.ses.buffer.push(...execute('end', ctx, promptStr.length));
        setValue('');
        onChange();
        return;
      }
      if (k === 'c') {
        e.preventDefault();
        ctx.ses.buffer.push(promptStr + value + '^C');
        if (ctx.ses.pending && ctx.ses.pending.kind !== 'press-return') ctx.ses.pending = undefined;
        setValue('');
        onChange();
        return;
      }
      if (k === 'a') {
        e.preventDefault();
        input.setSelectionRange(0, 0);
        return;
      }
      if (k === 'e') {
        e.preventDefault();
        input.setSelectionRange(value.length, value.length);
        return;
      }
      if (k === 'u') {
        e.preventDefault();
        setValue('');
        return;
      }
      if (k === 'w') {
        e.preventDefault();
        setValue(value.replace(/\S+\s*$/, ''));
        return;
      }
      if (k === 'l') {
        e.preventDefault();
        ctx.ses.buffer.length = 0;
        onChange();
        return;
      }
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      runLine(value);
      histIdx.current = -1;
      setValue('');
      onChange();
      // keep the prompt on screen when the page itself scrolls (stacked layout on narrow windows)
      requestAnimationFrame(() => inputRef.current?.scrollIntoView({ block: 'nearest' }));
    } else if (e.key === '?' && !masked) {
      e.preventDefault();
      ctx.ses.buffer.push(promptStr + value + '?');
      ctx.ses.buffer.push(...help(value, ctx));
      onChange();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const c = complete(value, ctx);
      if (c) setValue(c);
    } else if (e.key === 'ArrowUp' && !masked) {
      e.preventDefault();
      const h = ctx.ses.history;
      if (!h.length) return;
      if (histIdx.current === -1) histIdx.current = h.length - 1;
      else if (histIdx.current > 0) histIdx.current--;
      setValue(h[histIdx.current]);
    } else if (e.key === 'ArrowDown' && !masked) {
      e.preventDefault();
      const h = ctx.ses.history;
      if (histIdx.current === -1) return;
      if (histIdx.current < h.length - 1) {
        histIdx.current++;
        setValue(h[histIdx.current]);
      } else {
        histIdx.current = -1;
        setValue('');
      }
    }
  }

  function onPaste(e: React.ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData('text');
    if (!text.includes('\n')) return;
    e.preventDefault();
    const lines = (value + text).replace(/\r/g, '').split('\n');
    const last = lines.pop() ?? '';
    for (const l of lines) runLine(l);
    setValue(last);
    onChange();
  }

  const buf = ctx.ses.buffer;
  return (
    <div
      className="terminal"
      ref={scrollRef}
      onMouseUp={() => {
        if (!window.getSelection()?.toString()) inputRef.current?.focus({ preventScroll: true });
      }}
    >
      <div className="term-buffer">
        {buf.map((l, k) => (
          <div key={k} className={`tl ${lineClass(l)}`}>
            {l || '\u00a0'}
          </div>
        ))}
      </div>
      <div className="term-line">
        <span className="term-prompt">{promptStr}</span>
        <input
          ref={inputRef}
          className={`term-input ${masked ? 'masked' : ''}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          aria-label={`${ctx.dev.name} console input`}
        />
      </div>
    </div>
  );
}
