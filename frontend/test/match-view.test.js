import test from 'node:test';
import assert from 'node:assert/strict';
import { ballOutcome, filterDeliveries, nextTab, recentInningsBalls } from '../src/match-view.js';

test('distinguishes wickets, boundaries, extras and singles in the feed', () => {
  assert.equal(ballOutcome({ legal: 1, runs: 4, extras: 0, wickets: 0 }).tone, 'boundary');
  assert.equal(ballOutcome({ legal: 0, runs: 4, extras: 1, wickets: 0 }).tone, 'extra');
  assert.equal(ballOutcome({ legal: 1, runs: 0, extras: 0, wickets: 1 }).short, 'W');
  assert.equal(ballOutcome({ legal: 1, runs: 1, extras: 0, wickets: 0 }).label, '1 run');
});

test('filters without mutating the arrival order and scopes recent balls to the active innings', () => {
  const balls = [
    { seq: 1, contest_id: 1, innings: 2, legal: 1, runs: 6 },
    { seq: 2, contest_id: 2, innings: 1, legal: 1, runs: 2 },
    { seq: 3, contest_id: 2, innings: 1, legal: 1, runs: 4 }
  ];
  assert.deepEqual(filterDeliveries(balls, 'all').map(ball => ball.seq), [3, 2, 1]);
  assert.deepEqual(filterDeliveries(balls, 'boundary').map(ball => ball.seq), [3, 1]);
  assert.deepEqual(recentInningsBalls(balls, { contest_id: 2, innings: 1 }).map(ball => ball.seq), [2, 3]);
  assert.deepEqual(balls.map(ball => ball.seq), [1, 2, 3]);
});

test('keyboard tabs wrap and support first and last shortcuts', () => {
  const tabs = ['feed', 'scorecard', 'summaries'];
  assert.equal(nextTab(tabs, 'feed', 'ArrowLeft'), 'summaries');
  assert.equal(nextTab(tabs, 'summaries', 'ArrowRight'), 'feed');
  assert.equal(nextTab(tabs, 'scorecard', 'Home'), 'feed');
  assert.equal(nextTab(tabs, 'feed', 'End'), 'summaries');
  assert.equal(nextTab(tabs, 'feed', 'Enter'), null);
});
