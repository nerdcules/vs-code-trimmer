'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { buildAdvisories, memoryStatus, MB } = require('../extension/advisories.cjs');

const GB = 1024 * MB;
const thresholds = { warnMB: 3000, criticalMB: 5000, extensionProcessMB: 500 };
const roomy = { totalBytes: 32 * GB, freeBytes: 16 * GB };
const sampleOf = (totalMB, byExtension = {}) => ({
  running: true,
  totalBytes: totalMB * MB,
  count: 20,
  byKind: { window: { count: 2, bytes: totalMB * MB * 0.6 }, gpu: { count: 1, bytes: totalMB * MB * 0.4 } },
  byExtension,
});

test('memoryStatus follows the thresholds', () => {
  assert.equal(memoryStatus(2999 * MB, thresholds), 'good');
  assert.equal(memoryStatus(3000 * MB, thresholds), 'warning');
  assert.equal(memoryStatus(5000 * MB, thresholds), 'critical');
});

test('no advisories when everything is within limits', () => {
  assert.deepEqual(buildAdvisories({ sample: sampleOf(1500), sys: roomy, thresholds }), []);
});

test('memory above a threshold names the largest group', () => {
  const [a] = buildAdvisories({ sample: sampleOf(3500), sys: roomy, thresholds });
  assert.equal(a.id, 'memory-warning');
  assert.equal(a.severity, 'warning');
  assert.match(a.title, /3\.42 GB/);
  assert.match(a.detail, /3,000 MB.*Windows \(2\.05 GB\)/);
  assert.equal(buildAdvisories({ sample: sampleOf(6000), sys: roomy, thresholds })[0].id, 'memory-critical');
});

test('a heavy extension process tree gets its own advisory', () => {
  const out = buildAdvisories({
    sample: sampleOf(2000, { 'acme.big': { count: 3, bytes: 700 * MB }, 'acme.small': { count: 1, bytes: 100 * MB } }),
    sys: roomy,
    thresholds,
  });
  assert.deepEqual(out.map((a) => a.id), ['extension-process:acme.big']);
  assert.equal(out[0].extensionId, 'acme.big');
});

test('low system memory escalates from warning to critical', () => {
  const at = (free) => buildAdvisories({ sample: null, sys: { totalBytes: 16 * GB, freeBytes: free }, thresholds })[0];
  assert.equal(at(4 * GB), undefined);
  assert.equal(at(1 * GB).severity, 'warning');
  assert.equal(at(0.5 * GB).severity, 'critical');
});

test('sustained growth is flagged, short spikes and old baselines are not', () => {
  const now = 1_000_000_000_000;
  const min = 60_000;
  const grow = (history) => buildAdvisories({ sample: sampleOf(2400), history, sys: roomy, thresholds, now }).map((a) => a.id);
  assert.deepEqual(grow([{ t: now - 45 * min, totalBytes: 1500 * MB }]), ['memory-growth']);
  assert.deepEqual(grow([{ t: now - 10 * min, totalBytes: 1500 * MB }]), [], 'too recent to call a trend');
  assert.deepEqual(grow([{ t: now - 45 * min, totalBytes: 2300 * MB }]), [], 'growth too small');
  assert.deepEqual(grow([{ t: now - 300 * min, totalBytes: 1000 * MB }]), [], 'baseline too old to compare');
});

test('analysis findings and notable extensions become notes, sorted after warnings', () => {
  const analysis = {
    settings: { error: null },
    findings: ['4 windows are open. Each has its own renderer.', 'The system has only 1 GB of 16 GB free, so it competes.'],
    suggestions: [
      { id: 'ext:acme.eager', category: 'extensions', title: 'Review extension: Eager (acme.eager)', impact: { level: 'medium', kind: 'startup' }, evidence: ['Loads at startup.', 'Installed size 1 MB.'] },
      { id: 'ext:acme.unused', category: 'extensions', title: 'Review extension: Unused', impact: { level: 'low', kind: 'startup' }, evidence: ['Never activated.', 'Installed size 1 MB.'] },
      { id: 'set:x', category: 'settings', title: 'A setting', impact: { level: 'medium', kind: 'memory' }, evidence: [] },
    ],
  };
  const out = buildAdvisories({ sample: sampleOf(3500), sys: roomy, thresholds, analysis });
  assert.deepEqual(out.map((a) => [a.severity, a.id]), [
    ['warning', 'memory-warning'],
    ['info', 'observation:0'],
    ['info', 'review:ext:acme.eager'],
  ]);
  assert.equal(out[1].title, '4 windows are open.');
  assert.equal(out[2].detail, 'Loads at startup.');
  assert.equal(out[2].extensionId, 'acme.eager');
});
