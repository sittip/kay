// File: frontend/src/pages/dashboard/dashboard.test.ts
import { describe, expect, it } from 'vitest';
import { barPath, niceMax } from '@/components/charts/charts';
import { changePercent, monthLabel } from './DashboardPage';

describe('chart helpers', () => {
  it('rounds the axis maximum up to a nice number', () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(7)).toBe(10);
    expect(niceMax(180)).toBe(200);
    expect(niceMax(2210)).toBe(2500);
    expect(niceMax(4100)).toBe(5000);
    expect(niceMax(1000)).toBe(1000);
  });

  it('draws bars with rounded tops anchored to the baseline', () => {
    expect(barPath(0, 0, 10, 0)).toBe('');
    const d = barPath(10, 20, 12, 30);
    expect(d.startsWith('M10,50V24')).toBe(true);
    expect(d.endsWith('V50Z')).toBe(true);
    // A bar shorter than the radius keeps its height.
    expect(barPath(0, 98, 12, 2)).toContain('V100');
  });
});

describe('dashboard helpers', () => {
  it('labels months in the Buddhist calendar for Thai', () => {
    expect(monthLabel('2026-12', 'th', true)).toContain('2569');
    expect(monthLabel('2026-12', 'en')).toBe('Dec 26');
  });

  it('computes the change since the start of the month', () => {
    expect(changePercent('110', '100')).toBeCloseTo(10);
    expect(changePercent('90.00', '100.00')).toBeCloseTo(-10);
    expect(changePercent('100', '0')).toBeNull();
  });
});
