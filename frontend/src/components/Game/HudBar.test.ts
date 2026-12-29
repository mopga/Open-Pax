import { describe, expect, it } from 'vitest';
import { timelineTarget } from './HudBar';

describe('timelineTarget', () => {
  it('зажимает конец месяца вместо переноса 31 января на март', () => {
    expect(timelineTarget('2024-01-31', 1, 'months')).toEqual({
      dateISO: '2024-02-29', days: 29,
    });
  });

  it('сохраняет календарный год после 29 февраля', () => {
    expect(timelineTarget('2024-02-29', 1, 'years')).toEqual({
      dateISO: '2025-02-28', days: 365,
    });
  });
});
