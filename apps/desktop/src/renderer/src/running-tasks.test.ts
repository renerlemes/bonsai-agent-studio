import { describe, expect, it } from 'vitest';
import { activityAfterReset, distinctActivities } from './running-tasks';

const resetAt = '2026-10-26T17:55:14.370Z';

describe('distinctActivities', () => {
  it('mostra cada status em execução uma vez e omite o concluído', () => {
    expect(distinctActivities(['running', 'running', 'approval', 'success', 'error'])).toEqual(['error', 'approval', 'running']);
    expect(distinctActivities(['success'])).toEqual([]);
  });
});

describe('activityAfterReset', () => {
  it('mostra a execução que a mudança de coluna acabou de iniciar', () => {
    expect(activityAfterReset('RUNNING', resetAt, resetAt)).toBe('running');
    expect(activityAfterReset('PENDING', '2026-10-26T17:55:14.369Z', resetAt)).toBe('running');
    expect(activityAfterReset('WAITING_APPROVAL', resetAt, resetAt)).toBe('approval');
  });

  it('esconde o resultado anterior à mudança e mantém o concluído no mesmo instante', () => {
    expect(activityAfterReset('SUCCEEDED', '2026-10-26T17:55:14.369Z', resetAt)).toBeNull();
    expect(activityAfterReset('FAILED', '2026-10-26T17:55:14.369Z', resetAt)).toBeNull();
    expect(activityAfterReset('SUCCEEDED', resetAt, resetAt)).toBe('success');
    expect(activityAfterReset('CANCELLED', '2026-10-26T17:55:15.000Z', resetAt)).toBeNull();
  });
});
