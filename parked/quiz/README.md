# Parked: exam-question drill (not in the build)

Shelved on 2026-10-22 so the app stays focused on hands-on IOS labs. Kept here in case it's wanted later.

What it is: a quiz view with endlessly generated interpretation questions (subnetting, masks and
wildcards, ACL wildcard matching, reading a real-format `show ip route`, administrative distance,
STP root election, IPv6 types/shortening/EUI-64, OSPF cost and DR/BDR) plus questions imported
from the CCNA vault (`study/ccna/**/*-quiz.md`, 269 items) and "which command does X?" items
from the vault's `commands.md`.

## Files
- `questions.ts` → `src/quiz/questions.ts`
- `Quiz.tsx` → `src/components/Quiz.tsx` (UI is a minimal stub — restyle before shipping)
- `vault-quiz.json`, `vault-commands.json` → `src/quiz/`
- `scripts/import-vault-quiz.py`, `scripts/import-vault-commands.py` regenerate the JSON from the vault

## To turn it back on
1. Move the files above into place.
2. In `src/engine/shows.ts`, export `renderRoutes` and `ROUTE_CODES` again.
3. In `src/App.tsx`: add `'quiz'` to the `View` type and `parseHash`, add a nav button, and render `<Quiz />`.
