import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import type {BuildSummary, CrashReport} from './AthomApi';
import {fetchBuildCrashes} from './builds';

function build(id: number, crashes = 0): BuildSummary {
  return {id, crashes, installs: 0, version: `1.0.${id}`, state: 'test', createdAt: '', stateChangedAt: '', platforms: []};
}

function entry(stack: string): CrashReport {
  return {count: 1, stack, createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z'};
}

test('fetchBuildCrashes loads builds whose crash counter is 0', async () => {
  const {crashes} = await fetchBuildCrashes([build(8)], async () => [entry('report')]);
  assert.deepEqual(crashes, [{...entry('report'), buildId: 8, version: '1.0.8'}]);
});

test('fetchBuildCrashes keeps the other builds when one fails, and says which', async () => {
  const result = await fetchBuildCrashes([build(3), build(2), build(1)], async (id) => {
    if (id === 2) throw new Error('status 500');
    return [entry(`build ${id}`)];
  });
  assert.deepEqual(result.crashes.map((crash) => crash.buildId), [3, 1]);
  assert.deepEqual(result.searchedBuilds, [3, 1]);
  assert.deepEqual(result.failures, [{build: 2, error: 'status 500'}]);
});

test('fetchBuildCrashes fails when no build could be loaded', async () => {
  await assert.rejects(
      fetchBuildCrashes([build(2), build(1)], async () => {
        throw new Error('status 401');
      }),
      /Could not load any of 2 builds. Build 2: status 401/,
  );
});

test('fetchBuildCrashes limits concurrent requests and keeps build order', async () => {
  let running = 0;
  let peak = 0;
  const builds = Array.from({length: 20}, (_, i) => build(20 - i));
  const {crashes} = await fetchBuildCrashes(builds, async (id) => {
    peak = Math.max(peak, ++running);
    for (let i = 0; i < id % 3; i++) await setImmediate();
    running--;
    return [entry(`build ${id}`)];
  });
  assert.equal(peak, 5);
  assert.deepEqual(crashes.map((crash) => crash.buildId), builds.map((b) => b.id));
});

test('fetchBuildCrashes accepts an app without builds', async () => {
  assert.deepEqual(await fetchBuildCrashes([], async () => []), {crashes: [], searchedBuilds: [], failures: []});
});
