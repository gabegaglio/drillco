#!/usr/bin/env python3
"""Import the CCNA vault's *-quiz.md files into vault-quiz.json.

The vault mixes several quiz formats; this importer normalizes them:
  questions: "### N. Title" blocks, "**QN.** text" paragraphs, or "N. text" list items
  options:   lines like "**a)** x", "a. x", "- B) x", "A. x"
  answers:   "### N" blocks, "**AN.** **C** — why", or "N. answer" list items;
             correct letters are read from bold markers (**c)**, **C**, **C, D**, **b. text**)
Image embeds (![[...]]) are stripped. A question becomes multiple-choice when it has options
and the answer names letters; otherwise it's an open question with a model answer.
Usage: python3 parked/quiz/scripts/import-vault-quiz.py /data/vault/study/ccna > parked/quiz/vault-quiz.json
"""
import json, re, sys, pathlib

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else '/data/vault/study/ccna')
IMG = re.compile(r'!\[\[[^\]]+\]\]')
OPT = re.compile(r'^\s*(?:[-*]\s*)?(?:\*\*)?\(?([a-hA-H])[\.\)](?:\*\*)?\s+(.+?)\s*$')


def clean(s: str) -> str:
    s = IMG.sub('', s)
    s = re.sub(r'\[\[([^\]|]+)\|([^\]]+)\]\]', r'\2', s)
    s = re.sub(r'\[\[([^\]]+)\]\]', r'\1', s)
    s = re.sub(r'\$([^$]+)\$', r'\1', s)
    s = s.replace('**', '').replace('\\', '')
    return re.sub(r'[ \t]+', ' ', s).strip()


def split_numbered(text: str):
    """Split a section into {num: body} using whichever numbering style it uses."""
    for pat in (r'^#{2,4}\s*(?:Q(?:uestion)?\s*)?(\d+)\b[.:)]?[^\n]*$', r'^\*\*[QA](\d+)\.?\*\*', r'^(\d+)\.\s'):
        parts = re.split(pat, text, flags=re.M)
        if len(parts) > 2:
            out = {}
            for num, body in zip(parts[1::2], parts[2::2]):
                out.setdefault(num, body)
            titles = dict(re.findall(r'^#{2,4}\s*(?:Q(?:uestion)?\s*)?(\d+)\b[.:)]?\s*([^\n]*)$', text, flags=re.M))
            return out, titles
    return {}, {}


def answer_letters(ans: str, options: dict):
    head = ans.strip().split('\n\n')[0]
    letters = []
    for m in re.finditer(r'\*\*\s*([A-Ha-h](?:\s*,\s*[A-Ha-h])*)\s*(?:[\.\)]|\*\*|\s—|\s-)', head):
        letters += [x.strip().lower() for x in m.group(1).split(',')]
    for m in re.finditer(r'^- \*\*([a-hA-H])[\.\)]', head, re.M):
        letters.append(m.group(1).lower())
    return [l for l in dict.fromkeys(letters) if l in options]


out = []
for f in sorted(root.glob('**/*-quiz.md')):
    day_m = re.search(r'day-(\d+)', str(f))
    day = int(day_m.group(1)) if day_m else 0
    text = f.read_text(encoding='utf-8')
    if not re.search(r'^## Answers?\b', text, re.M):
        continue
    first = next((l for l in text.splitlines() if l.startswith('# ')), f.stem)
    lesson = clean(re.sub(r'\s*[—-]\s*Quiz.*$|\s*\(Quiz\)$|\s+Quiz$', '', first.lstrip('# ')))
    qpart, apart = re.split(r'^## Answers?\b.*$', text, maxsplit=1, flags=re.M)
    qpart = qpart.split('## Questions', 1)[-1]
    apart = re.split(r'^## (?:Related|Sources|See also)', apart, flags=re.M)[0]
    note = str(f.relative_to(root.parent.parent)).replace('-quiz.md', '').replace('_quiz.md', '')
    qs, titles = split_numbered(qpart)
    ans, _ = split_numbered(apart)
    for num, body in qs.items():
        if num not in ans:
            continue
        body = IMG.sub('', body).split('\n---')[0]
        options, stem_lines = {}, []
        for l in body.strip().splitlines():
            m = OPT.match(l)
            if m and (options or len(m.group(2)) < 220):
                options[m.group(1).lower()] = clean(m.group(2))
            elif not options:
                stem_lines.append(l)
        stem = clean(' '.join(x for x in stem_lines if x.strip() and not x.startswith('```')))
        code = re.findall(r'```[a-z]*\n(.*?)```', body, re.S)
        a = IMG.sub('', ans[num]).split('\n---')[0].strip()
        letters = answer_letters(a, options) if len(options) >= 2 else []
        title = clean(titles.get(num, ''))
        if not stem and title:
            stem, title = title, ''
        if len(stem) < 8:
            continue
        item = {'day': day, 'lesson': lesson, 'note': note, 'title': title, 'q': stem}
        if code:
            item['code'] = code[0].rstrip()
        why_lines = [clean(l.lstrip('- ')) for l in a.splitlines()[1:] if l.strip() and not l.startswith('```')]
        if letters:
            item['options'] = [{'k': k, 't': t} for k, t in options.items()]
            item['answer'] = letters
            item['why'] = ' '.join(why_lines)[:600]
            first_line = clean(a.splitlines()[0])
            if len(first_line) > 6 and not why_lines:
                item['why'] = first_line[:600]
        else:
            item['answerText'] = clean(' '.join(l for l in a.splitlines() if l.strip() and not l.startswith('```')))[:700]
            if len(item['answerText']) < 2:
                continue
        out.append(item)

json.dump(out, sys.stdout, ensure_ascii=False, indent=0)
mc = sum(1 for x in out if 'options' in x)
print(f'{len(out)} questions ({mc} multiple-choice, {len(out) - mc} open)', file=sys.stderr)
