import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chartData } from '../js/draw.js';

test('velocity charts use time from each rep start and mark its sampled sticking point', () => {
  const first = { start: 5, end: 7, velocity: {
    profile: [{ t: 6, value: .42 }, { t: 6.25, value: .12 }, { t: 6.5, value: .45 }],
    sticking: { time: 6.25, value: .12 },
  } };
  const second = { start: 10, end: 12, velocity: { reason: 'limited-tracking' } };
  const analysis = { reps: [first, second] };
  const full = chartData([], analysis, null, 'velocity');
  assert.equal(full.unit, ' m/s');
  assert.equal(full.series.length, 1);
  assert.deepEqual(full.series[0].points.map(point => point.x), [1, 1.25, 1.5]);
  assert.deepEqual(full.series[0].markers, [{ x: 1.25, y: .12 }]);
  assert.deepEqual(chartData([], analysis, second, 'velocity').series, []);
});
