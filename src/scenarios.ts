// Lab registry. Generators live in src/labs/:
//   exam.ts         — configure-and-verify topics of CCNA 200-301 v1.1 (graded on outcome)
//   troubleshoot.ts — broken networks with randomly injected faults
//   extra.ts        — describe-level topics + beyond-CCNA practice
import type { ScenarioDef, ScenarioInstance } from './engine/types';
import { EXAM_LABS } from './labs/exam';
import { TS_LABS } from './labs/troubleshoot';
import { DESCRIBE_LABS, BEYOND_LABS } from './labs/extra';

export const SCENARIO_DEFS: ScenarioDef[] = [...EXAM_LABS, ...TS_LABS, ...DESCRIBE_LABS, ...BEYOND_LABS];

export function generateScenario(defId: string, seed?: number): ScenarioInstance {
  const def = SCENARIO_DEFS.find((d) => d.id === defId) ?? SCENARIO_DEFS[0];
  return def.generate(seed ?? Math.floor(Math.random() * 2 ** 31));
}

/** device whose console an objective's hint commands run on */
export function objectiveDevice(inst: ScenarioInstance, k: number): string {
  const o = inst.objectives[k];
  if (o.dev) return o.dev;
  const m = o.text.match(/^([A-Za-z0-9-]+):/);
  if (m && inst.devices.some((d) => d.id === m[1])) return m[1];
  return inst.devices[0].id;
}
