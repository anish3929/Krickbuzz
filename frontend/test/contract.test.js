import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const spec = require('../../backend/openapi.js');

const srcDir = new URL('../src/', import.meta.url);
const swPath = new URL('../public/sw.js', import.meta.url);

function normalizePath(raw) {
  return raw
    .split('?')[0]
    .replace(/\$\{encodeURIComponent\([^)]+\)\}/g, '{id}')
    .replace(/\/matches\/demo(?=\/|$)/g, '/matches/{id}');
}

test('OpenAPI spec exposes all frontend API calls with matching methods', () => {
  const expectedCalls = [
    ['get', '/matches'],
    ['post', '/matches'],
    ['get', '/matches/{id}/scorecard'],
    ['get', '/matches/{id}/balls'],
    ['get', '/matches/{id}/chat'],
    ['post', '/matches/{id}/chat'],
    ['get', '/matches/{id}/innings-summaries'],
    ['get', '/matches/{id}/predictions'],
    ['post', '/matches/{id}/predictions'],
    ['post', '/matches/{id}/ask'],
    ['post', '/matches/{id}/simulate'],
    ['post', '/matches/{id}/simulate/stop'],
    ['get', '/admin/llm-usage'],
    ['get', '/push/config'],
    ['post', '/push/receipt'],
    ['post', '/matches/{id}/wicket-alerts'],
    ['post', '/matches/{id}/wicket-alerts/status'],
    ['post', '/matches/{id}/wicket-alerts/test'],
    ['post', '/matches/{id}/wicket-alerts/unsubscribe'],
    ['post', '/auth/signup'],
    ['post', '/auth/login'],
    ['post', '/auth/refresh'],
    ['post', '/auth/logout'],
    ['post', '/auth/password-reset/request'],
    ['post', '/auth/password-reset/confirm']
  ];

  for (const [method, path] of expectedCalls) {
    assert.ok(spec.paths[path], `Missing OpenAPI path: ${path}`);
    assert.ok(spec.paths[path][method], `Missing OpenAPI method: ${method.toUpperCase()} ${path}`);
  }

  // Scan frontend sources for literal api('/...') and fetch('/api/...') paths.
  const files = readdirSync(srcDir).filter(name => /\.(?:js|jsx)$/.test(name));
  const sources = files.map(name => readFileSync(join(srcDir.pathname.replace(/^\/([A-Za-z]:)/, '$1'), name), 'utf8'));
  sources.push(readFileSync(swPath, 'utf8'));

  const pathPattern = /(?:api\(\s*['"`]|fetch\(\s*['"`]\/api)(\/[a-z0-9/{}$()._-]+)/gi;
  for (const content of sources) {
    for (const match of content.matchAll(pathPattern)) {
      const candidate = normalizePath(match[1]);
      if (candidate.startsWith('/auth/${') || candidate.endsWith('${') || candidate === '/matches/{id}${path}') continue;
      if (candidate.startsWith('/matches/{id}/wicket-alerts')) {
        assert.ok(spec.paths[candidate], `Undeclared wicket-alerts path in frontend: ${candidate}`);
        continue;
      }
      assert.ok(spec.paths[candidate], `Frontend calls undeclared OpenAPI path: ${candidate}`);
    }
  }
});

test('WebSocket events handled by the frontend match OpenAPI x-websocket contract', () => {
  const liveSource = readFileSync(new URL('../src/live.js', import.meta.url), 'utf8');
  const declared = new Set(spec['x-websocket'].events);
  const handled = [...liveSource.matchAll(/event\.type === '([^']+)'/g)].map(match => match[1]);
  assert.ok(handled.length >= 5, 'Expected live.js to handle core WebSocket event types');
  for (const type of handled) {
    assert.ok(declared.has(type), `Frontend handles undeclared WebSocket event: ${type}`);
  }
});

test('Scorecard and Ball schemas include all fields rendered by the UI', () => {
  const scorecardProps = spec.components.schemas.Scorecard.properties;
  for (const field of ['seq', 'contest_id', 'innings', 'battingTeam', 'bowlingTeam', 'runs', 'wickets', 'legalBalls', 'overs', 'runRate', 'target', 'result', 'complete', 'inningsScores', 'battingPair', 'players', 'prediction', 'balls', 'leaderboard', 'summaries']) {
    assert.ok(scorecardProps[field], `Scorecard schema missing field: ${field}`);
  }
  const ballProps = spec.components.schemas.Ball.properties;
  for (const field of ['seq', 'contest_id', 'innings', 'over', 'ball', 'runs', 'extras', 'wickets', 'legal', 'batsman', 'bowler', 'commentary', 'commentary_source']) {
    assert.ok(ballProps[field], `Ball schema missing field: ${field}`);
  }
});
