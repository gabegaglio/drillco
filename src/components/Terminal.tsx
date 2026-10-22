import { useEffect, useRef, useState } from 'react';
import type { Ctx } from '../engine/types';
import { prompt as mkPrompt } from '../engine/device';
import { execute, help, complete } from '../engine/parser';

interface Props {
  ctx: Ctx;
  onChange: () => void;
}

export default function Terminal({ ctx, onChange }: Props) {
  const [value, setValue] = useState('');
  const histIdx = useRef(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const promptStr = mkPrompt(ctx.dev, ctx.ses);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  });

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      const cmd = value;
      ctx.ses.buffer.push(promptStr + cmd);
      const out = execute(cmd, ctx, promptStr.length);
      ctx.ses.buffer.push(...out);
      if (cmd.trim()) {
        ctx.ses.history.push(cmd);
        if (ctx.ses.history.length > 100) ctx.ses.history.shift();
      }
      histIdx.current = -1;
      setValue('');
      onChange();
    } else if (e.key === '?') {
      e.preventDefault();
      ctx.ses.buffer.push(promptStr + value + '?');
      ctx.ses.buffer.push(...help(value, ctx));
      onChange();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const c = complete(value, ctx);
      if (c) setValue(c);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const h = ctx.ses.history;
      if (!h.length) return;
      if (histIdx.current === -1) histIdx.current = h.length - 1;
      else if (histIdx.current > 0) histIdx.current--;
      setValue(h[histIdx.current]);
    } else if (e.key === 'ArrowDown') {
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

  return (
    <div className="terminal" ref={scrollRef} onClick={() => inputRef.current?.focus()}>
      <pre className="term-buffer">{ctx.ses.buffer.join('\n')}</pre>
      <div className="term-line">
        <span className="term-prompt">{promptStr}</span>
        <input
          ref={inputRef}
          className="term-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoFocus
        />
      </div>
    </div>
  );
}
