import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cpuFields } from './infra.js';
import { cpuIntervalMin, cpuRows, mergeCpu, cpuUrl, instanceKey, isServiceId, parseCpu, summarizeCpu } from './cpu.js';
import { shapeSeries, withCpu, shapeGroup, isSeriesMetric } from './calls.js';

const ID = '/subscriptions/13862c64-5b62-4179-a650-05692db0821d/resourceGroups/nasuatntx-jae-grp-rec-01/providers/Microsoft.Compute/cloudServices/nasuatntx-jae-cs-bot-01';

/** The shape Azure Monitor really returns (captured from a live bot). */
const body = {
  value: [
    {
      timeseries: [
        {
          metadatavalues: [{ name: { value: 'roleinstanceid' }, value: 'MicrosoftTeams.RecordingService_IN_1' }],
          data: [
            { timeStamp: '2026-12-10T02:32:00Z', average: 2.664, maximum: 2.98, minimum: 2.1 },
            { timeStamp: '2026-12-10T02:27:00Z', average: 2.702, maximum: 3.12, minimum: 2.2 },
            { timeStamp: '2026-12-10T02:37:00Z', average: 16.432, maximum: 67.19, minimum: 3 },
            { timeStamp: '2026-12-10T02:42:00Z' }, // no reading yet: skipped
          ],
        },
        { metadatavalues: [{ name: { value: 'roleinstanceid' }, value: 'MicrosoftTeams.RecordingService_IN_0' }], data: [{ timeStamp: '2026-12-10T02:37:00Z', average: 1, maximum: 1.5 }] },
        { metadatavalues: [], data: [{ timeStamp: 'x', average: 9 }] }, // no instance name: ignored
      ],
    },
  ],
};

test('the Monitor answer becomes readings per bot instance, oldest first, skipping empty slots', () => {
  const m = parseCpu(body);
  assert.deepEqual([...m.keys()], ['MicrosoftTeams.RecordingService_IN_1', 'MicrosoftTeams.RecordingService_IN_0']);
  assert.deepEqual(m.get('MicrosoftTeams.RecordingService_IN_1')!.map((p) => p.t), ['2026-12-10T02:27:00Z', '2026-12-10T02:32:00Z', '2026-12-10T02:37:00Z']);
  assert.equal(parseCpu(null).size, 0);
  assert.equal(parseCpu({ value: [] }).size, 0);
});

test('a bot summary is the newest reading, the average of the readings and the highest peak', () => {
  const s = summarizeCpu(parseCpu(body).get('MicrosoftTeams.RecordingService_IN_1'));
  assert.equal(s.now, 16.4);
  assert.equal(s.avg, 7.3);
  assert.equal(s.peak, 67.2);
  assert.equal(s.at, '2026-12-10T02:37:00Z');
  assert.deepEqual(summarizeCpu(undefined), { now: null, avg: null, peak: null, at: null });
  assert.deepEqual(summarizeCpu([]), { now: null, avg: null, peak: null, at: null });
});

test('cpu columns of an instance are null, not zero, when nothing was read', () => {
  assert.deepEqual(cpuFields(undefined), { cpuPct: null, cpuAvgPct: null, cpuPeakPct: null, cpuAt: null });
  assert.equal(cpuFields(parseCpu(body).get('MicrosoftTeams.RecordingService_IN_0')).cpuPct, 1);
});

test('the window picks a Monitor interval that gives about 70 points', () => {
  assert.deepEqual([1, 6, 24, 72, 168].map(cpuIntervalMin), [1, 5, 15, 60, 60]);
});

test('requests are only built for a real cloud service id, with constant metric and a number window', () => {
  assert.equal(isServiceId(ID), true);
  for (const bad of ['', 'x', `${ID}/../x`, `${ID}?a=b`, `${ID}'; drop`, ID.replace('cloudServices', 'virtualMachines'), undefined, 5]) assert.equal(isServiceId(bad), false, String(bad));
  assert.throws(() => cpuUrl(`${ID}?x=1`, 1));
  const u = cpuUrl(ID, 6, Date.parse('2026-12-10T12:00:00Z'));
  assert.ok(u.includes('metricnames=Percentage%20CPU'));
  assert.ok(u.includes('interval=PT5M'));
  assert.ok(u.includes('timespan=2026-12-10T06:00:00Z/2026-12-10T12:00:00Z'));
  assert.ok(u.includes("RoleInstanceId%20eq%20'*'"));
  assert.ok(cpuUrl(ID, 72).includes('interval=PT1H'));
});

test('bot names from Monitor and from Application Insights match on the IN_n tail', () => {
  assert.equal(instanceKey('MicrosoftTeams.RecordingService_IN_12'), 'in_12');
  assert.equal(instanceKey('RecordingService_IN_12'), 'in_12');
  assert.equal(instanceKey('something-else'), 'something-else');
});

test('CPU rows feed the existing chart shaper: time x bot, choosing max / avg / min', () => {
  const m = parseCpu(body);
  const g = shapeSeries('cs', 'rg', cpuRows(m, 'max'));
  assert.deepEqual([...g.instances].sort(), ['MicrosoftTeams.RecordingService_IN_0', 'MicrosoftTeams.RecordingService_IN_1']);
  assert.equal(g.times.length, 3);
  const peak = g.cells.find(([ti, ii]) => g.times[ti] === '2026-12-10T02:37:00Z' && g.instances[ii]!.endsWith('IN_1'))!;
  assert.equal(peak[2], 67.19);
  const avg = shapeSeries('cs', 'rg', cpuRows(m, 'avg')).cells.find(([, ii]) => ii === 0)!;
  assert.ok(avg[2] < 67);
});

test('CPU is added to the call table by bot name; a bot with no reading keeps null; the group shows its busiest bot', () => {
  const t = '2026-12-10T10:00:00Z';
  const base = shapeGroup('ai', 'rg', [
    { name: 'Concurrent Call Count', cloud_RoleInstance: 'MicrosoftTeams.RecordingService_IN_0', timestamp: t, value: 3, peak: 5, avg: 2 },
    { name: 'Concurrent Call Count', cloud_RoleInstance: 'MicrosoftTeams.RecordingService_IN_1', timestamp: t, value: 2, peak: 4, avg: 2 },
    { name: 'Concurrent Call Count', cloud_RoleInstance: 'MicrosoftTeams.RecordingService_IN_7', timestamp: t, value: 1, peak: 1, avg: 1 },
  ], []);
  assert.equal(base.cpu, null);
  const g = withCpu(base, parseCpu(body));
  const by = Object.fromEntries(g.instances.map((i) => [i.instance.slice(-4), [i.cpu, i.cpuPeak]]));
  assert.deepEqual(by, { IN_0: [1, 1.5], IN_1: [16.4, 67.2], IN_7: [null, null] });
  assert.equal(g.cpu, 16.4);
  assert.equal(withCpu(base, new Map()).cpu, null, 'no CPU data at all is not 0%');
});

test('two bots in one group with the same instance name: the busier reading wins', () => {
  const quiet = new Map([['X.IN_0', [{ t: 'a', avg: 2, max: 3, min: 1 }]]]);
  const busy = new Map([['X.IN_0', [{ t: 'a', avg: 40, max: 90, min: 30 }]], ['X.IN_1', [{ t: 'a', avg: 1, max: 1, min: 1 }]]]);
  const m = mergeCpu(new Map(quiet), busy);
  assert.equal(summarizeCpu(m.get('X.IN_0')).peak, 90);
  assert.ok(m.has('X.IN_1'));
  assert.equal(summarizeCpu(mergeCpu(new Map(busy), quiet).get('X.IN_0')).peak, 90, 'order does not matter');
});

test('the series endpoint accepts the cpu metric and still refuses unknown ones', () => {
  assert.equal(isSeriesMetric('cpu'), true);
  assert.equal(isSeriesMetric('calls'), true);
  for (const bad of ['nope', '__proto__', 'constructor', '']) assert.equal(isSeriesMetric(bad), false);
});
