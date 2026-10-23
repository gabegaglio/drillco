#!/usr/bin/env python3
"""Import the vault's central command dictionary (commands.md) into vault-commands.json.
Each row: command, mode, description, section. The quiz filters these to exam commands.
Usage: python3 parked/quiz/scripts/import-vault-commands.py /data/vault/study/ccna/commands.md > parked/quiz/vault-commands.json
"""
import json, re, sys

path = sys.argv[1] if len(sys.argv) > 1 else '/data/vault/study/ccna/commands.md'
section = ''
rows = []
for line in open(path, encoding='utf-8'):
    if line.startswith('## '):
        section = line[3:].strip()
        continue
    if not line.startswith('| `'):
        continue
    cols = [c.strip() for c in line.strip().strip('|').split('|')]
    if len(cols) < 3:
        continue
    cmds = re.findall(r'`([^`]+)`', cols[0])
    desc = re.sub(r'`([^`]+)`', r'\1', cols[2]).replace('**', '').strip()
    if not desc or not cmds:
        continue
    rows.append({'cmd': cmds[0], 'mode': cols[1], 'desc': desc, 'section': section})
json.dump(rows, sys.stdout, ensure_ascii=False, indent=0)
print(f'{len(rows)} commands', file=sys.stderr)
