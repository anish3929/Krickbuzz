import http from 'k6/http';
import { check, fail } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const base = 'http://127.0.0.1:' + __ENV.KRIKBUZZ_LOAD_PORT + '/api';
const accepted = new Counter('scorecard_accepted');
const limited = new Counter('scorecard_limited');
const reads = new Trend('scorecard_http_ms', true);
const expected = http.expectedStatuses(200, 429);

export const options = {
  scenarios: { local: { executor: 'per-vu-iterations', vus: 10, iterations: 155, maxDuration: '30s' } },
  thresholds: {
    checks: ['rate==1'], http_req_failed: ['rate==0'],
    scorecard_accepted: ['count==1482'], scorecard_limited: ['count==68'],
    scorecard_http_ms: ['p(95)<1000']
  },
  summaryTrendStats: ['avg', 'p(95)', 'max']
};

export function setup() {
  const headers = { 'Content-Type': 'application/json' };
  const signup = http.post(base + '/auth/signup', JSON.stringify({
    email: 'benchmark@example.invalid', name: 'Benchmark Fan', password: 'LocalBenchmark!42'
  }), { headers });
  if (signup.status !== 200) fail('Could not create the isolated fixture account');
  headers.Authorization = 'Bearer ' + signup.json('token');
  const post = (path, data) => http.post(base + '/matches/demo/' + path, JSON.stringify(data), {
    headers, responseCallback: expected
  });
  for (let i = 1; i <= 6; i++) {
    const response = post('chat', { text: 'Good delivery ' + i });
    check(response, { 'chat quota stops the sixth message': r => r.status === (i === 6 ? 429 : 200) });
  }
  for (let i = 1; i <= 11; i++) {
    const response = post('ask', { question: 'What is the score?' });
    check(response, { 'Ask quota stops the eleventh request': r => r.status === (i === 11 ? 429 : 200) });
  }
}

export default function () {
  const response = http.get(base + '/matches/demo/scorecard', { responseCallback: expected });
  if (response.status === 200) {
    accepted.add(1);
    reads.add(response.timings.duration);
    check(response, { 'consistent scorecard': r => r.json('seq') === 6 && r.json('runs') === 14 });
  } else {
    limited.add(1);
    check(response, { 'rate limit returns 429': r => r.status === 429 && Boolean(r.headers['Retry-After']) });
  }
}
