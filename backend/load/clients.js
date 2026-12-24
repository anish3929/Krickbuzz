import { WebSocket } from 'k6/websockets';
import { Counter, Trend } from 'k6/metrics';
import { setTimeout, clearTimeout } from 'k6/timers';

const clients = new Counter('connected_clients');
const deliveries = new Counter('deliveries');
const gaps = new Counter('gaps');
const errors = new Counter('connection_errors');
const delay = new Trend('delivery_ms', true);
const socketsPerUser = __ENV.KRIKBUZZ_RATE_ONLY === '1' ? 2 : 51;
const total = 20 * socketsPerUser;

export const options = {
  scenarios: { local: { executor: 'per-vu-iterations', vus: 20, iterations: 1, maxDuration: '30s' } },
  thresholds: { connected_clients: ['count==' + total], deliveries: ['count==' + total * 100],
    gaps: ['count==0'], connection_errors: ['count==0'], delivery_ms: ['max<1000'] },
  summaryTrendStats: ['avg', 'p(95)', 'max']
};

function connect() {
    const ws = new WebSocket('ws://127.0.0.1:' + __ENV.KRIKBUZZ_LOAD_PORT + '/ws?matchId=demo&since=6');
    let last = 6;
    const timeout = setTimeout(() => ws.close(), 20_000);
    ws.onopen = () => { clients.add(1); gaps.add(0); errors.add(0); };
    ws.onerror = event => {
      errors.add(1);
      if (__VU === 1) console.error(event.error || 'WebSocket connection failed');
    };
    ws.onmessage = ({ data }) => {
      const event = JSON.parse(data);
      if (event.type !== 'ball') return;
      if (event.seq !== last + 1) gaps.add(1);
      last = event.seq;
      deliveries.add(1);
      delay.add(Date.now() - event.committedAt);
      if (last === 106) ws.close();
    };
    ws.onclose = () => clearTimeout(timeout);
}

export default function () {
  for (let i = 0; i < socketsPerUser; i++) setTimeout(connect, i * 65 + __VU * 3);
}
