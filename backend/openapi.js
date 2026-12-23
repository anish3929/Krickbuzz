const string = { type: 'string' };
const integer = { type: 'integer' };
const boolean = { type: 'boolean' };
const nullable = schema => ({ ...schema, nullable: true });
const array = items => ({ type: 'array', items });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const ref = name => ({ $ref: '#/components/schemas/' + name });
const json = schema => ({ content: { 'application/json': { schema } } });

const credentials = { email: { type: 'string', format: 'email' }, password: { ...string, writeOnly: true } };
const prediction = { innings: { ...integer, enum: [1, 2] }, over: { ...integer, minimum: 0, maximum: 19 }, contest_id: integer };
const schemas = {
  Error: object({ error: string }),
  Login: object(credentials),
  Signup: object({ ...credentials, name: string, password: {
    ...credentials.password, minLength: 8,
    description: 'Use upper and lower case, a digit and punctuation or a symbol. Maximum 72 UTF-8 bytes.'
  } }),
  Session: object({ token: string, user: object({ id: integer, email: string, name: string, role: { ...string, enum: ['fan', 'admin'] } }) }),
  Match: object({ id: string, team1: string, team2: string, status: string }),
  Ball: object({ match_id: string, seq: integer, contest_id: integer, innings: integer, over: integer, ball: integer,
    runs: integer, extras: integer, wickets: integer, legal: { ...integer, enum: [0, 1] },
    batsman: nullable(string), bowler: nullable(string), commentary: nullable(string),
    commentary_source: { ...string, enum: ['stored', 'groq', 'groq-cache', 'local-bigram'] } }),
  Prediction: object({ ...prediction, bucket: { ...string, enum: ['0-5', '6-10', '11+'] } }, ['innings', 'over', 'bucket']),
  Rank: object({ name: string, total_score: integer }),
  Chat: object({ id: integer, name: string, text: string, created_at: string }),
  Summary: object({ contest_id: integer, innings: integer, closing_seq: integer, source: string,
    highlights: { ...array(string), minItems: 3, maxItems: 3 } }),
  Scorecard: object({ seq: integer, innings: integer, contest_id: integer, battingTeam: string, bowlingTeam: string,
    runs: integer, wickets: integer, legalBalls: integer, overs: string, runRate: nullable(string),
    target: nullable(integer), result: nullable(string), complete: boolean,
    inningsScores: array(object({ team: string, innings: integer, runs: integer, wickets: integer, overs: string, complete: boolean })),
    battingPair: nullable(array(string)),
    players: array(object({ innings: integer, team: string,
      batting: array(object({ innings: integer, name: string, runs: integer, balls: integer, fours: integer, sixes: integer, wickets: integer })),
      bowling: array(object({ innings: integer, name: string, runs: integer, balls: integer, wickets: integer, overs: string, economy: nullable(string) }))
    })),
    prediction: object({ ...prediction, open: boolean }), balls: array(ref('Ball')),
    leaderboard: array(ref('Rank')), summaries: array(ref('Summary')) }),
  Ready: object({ status: string, dependencies: object({ database: string, llm: string, redis: string }) }),
  Usage: object({ day: string, alerted: boolean, thresholdUsd: nullable({ type: 'number' }),
    models: array(object({ day: string, model: string, calls: integer, input_tokens: integer,
      output_tokens: integer, estimated_usd: { type: 'number' }, unpriced_calls: integer })) })
};

const spec = {
  openapi: '3.0.3',
  info: { title: 'Krikbuzz Live', version: '1.0.0', description: 'Over indexes start at zero. Read the prediction window from the scorecard.' },
  servers: [{ url: '/api' }], paths: {},
  components: { schemas, securitySchemes: {
    bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    refreshCookie: { type: 'apiKey', in: 'cookie', name: 'krikbuzz_refresh' }
  } },
  'x-websocket': {
    url: '/ws?matchId=demo&since=0',
    description: 'Pass the last applied seq. Ordered ball replay precedes sync and live events.',
    events: ['ball', 'sync', 'commentary', 'chat', 'leaderboard', 'innings-summary']
  }
};

function operation(method, path, summary, result, { body, auth, errors = [] } = {}) {
  const responses = { 200: { description: 'Success', ...json(result) } };
  const op = { summary, responses };
  if (body) op.requestBody = { required: true, ...json(body) };
  if (auth) op.security = [{ [auth]: [] }];
  if (path.includes('{id}')) op.parameters = [{ name: 'id', in: 'path', required: true, schema: string }];
  if (path.endsWith('/balls')) op.parameters.push({
    name: 'since', in: 'query', required: false, schema: { ...integer, minimum: 0, default: 0 }
  });
  for (const code of [...errors, ...(auth ? [401] : []), ...(path.includes('{id}') ? [404] : []), 429]) {
    responses[code] = { description: code === 429 ? 'Rate limited or account locked' : 'Request failed', ...json(ref('Error')) };
  }
  (spec.paths[path] ??= {})[method] = op;
  return op;
}

const get = (path, summary, result, options) => operation('get', path, summary, result, options);
const post = (path, summary, result, body, errors, auth = 'bearer') => operation('post', path, summary, result, { body, auth, errors });
const match = '/matches/{id}';
get('/health', 'Liveness', object({ status: { ...string, enum: ['ok'] } }));
const ready = get('/health/ready', 'Check SQLite, configured Redis and Groq', ref('Ready'));
ready.responses[503] = { description: 'Dependency unavailable', ...json(ref('Ready')) };
get('/openapi.json', 'Get this document', { type: 'object' });
get('/admin/llm-usage', 'Admin only, current UTC day usage and estimated cost', ref('Usage'), { auth: 'bearer', errors: [403] });
get('/push/config', 'Get the public VAPID key', object({ publicKey: nullable(string) }));
post('/push/receipt', 'Confirm a displayed test notification with its single-use receipt', object({ confirmed: boolean }),
  object({ receipt: string }), [400], null);
for (const [path, name, data] of [['signup', 'Register a fan', 'Signup'], ['login', 'Log in', 'Login'], ['refresh', 'Rotate the cookie', null]]) {
  const op = post('/auth/' + path, name, ref('Session'), data && ref(data), [400, 401, 403, 409], data ? null : 'refreshCookie');
  op.responses[200].headers = { 'Set-Cookie': { description: 'HttpOnly session refresh cookie', schema: string } };
}
post('/auth/logout', 'Revoke the current session', object({ success: boolean }), null, [403], 'refreshCookie');
post('/auth/password-reset/request', 'Request a password reset email (generic response)',
  object({ accepted: boolean, message: string }), object({ email: { type: 'string', format: 'email' } }), [400], null);
post('/auth/password-reset/confirm', 'Confirm a password reset token and revoke existing sessions',
  object({ success: boolean, message: string }),
  object({ token: string, password: { ...string, minLength: 8 } }), [400], null);
get('/matches', 'List matches', array(ref('Match')));
const createMatch = post('/matches', 'Create a custom live match as admin', ref('Match'),
  object({ id: string, team1: string, team2: string }), [400, 403, 409]);
createMatch.responses[201] = createMatch.responses[200];
delete createMatch.responses[200];
get(match + '/scorecard', 'Current scorecard and recent deliveries', ref('Scorecard'));
const deliveries = get(match + '/balls', 'Replay after since or page before a sequence in a contest',
  object({ balls: array(ref('Ball')), hasMore: boolean }, ['balls']), { errors: [400, 503] });
for (const name of ['before', 'contest_id']) deliveries.parameters.push({
  name, in: 'query', required: false, schema: { ...integer, minimum: 1 }
});
const recordBall = post(match + '/balls', 'Record a delivery on a custom live match as admin',
  object({ ball: ref('Ball'), score: ref('Scorecard') }),
  object({ runs: { ...integer, minimum: 0, maximum: 6 }, extras: { ...integer, minimum: 0, maximum: 5 },
    wickets: { ...integer, minimum: 0, maximum: 1 }, legal: boolean, batsman: string, bowler: string },
    ['runs', 'batsman', 'bowler']), [400, 403, 409]);
recordBall.responses[201] = recordBall.responses[200];
delete recordBall.responses[200];
get(match + '/leaderboard', 'Current contest rankings', array(ref('Rank')));
const chatHistory = get(match + '/chat', 'Latest 100 messages or page before an id',
  object({ messages: array(ref('Chat')), hasMore: boolean }, ['messages']), { errors: [400] });
chatHistory.parameters.push({ name: 'before', in: 'query', required: false, schema: { ...integer, minimum: 1 } });
const highlights = get(match + '/innings-summaries', 'Latest innings highlights', object({ summaries: array(ref('Summary')) }), { errors: [400] });
highlights.parameters.push({ name: 'before', in: 'query', required: false, schema: { ...integer, minimum: 0 } });
get(match + '/predictions', 'Your latest 40 predictions and current contest rank', object({
  predictions: array(object({ ...schemas.Prediction.properties, score: nullable(integer) })),
  personalRank: nullable(object({ contest_id: integer, rank: integer, total_score: integer }))
}), { auth: 'bearer' });
post(match + '/predictions', 'Predict the next over', object({ success: boolean }), ref('Prediction'), [400, 403, 409]);
post(match + '/chat', 'Send a moderated message', object({ success: boolean, message: ref('Chat') }),
  object({ text: { ...string, maxLength: 500 } }), [400, 422, 503]);
post(match + '/ask', 'Ask about stored match data', object({ answer: string }),
  object({ question: { ...string, maxLength: 300 } }), [400, 503]);
post(match + '/simulate', 'Start the demo as admin', object({ success: boolean, message: string }), null, [400, 403]);
post(match + '/simulate/stop', 'Pause the demo as admin', object({ success: boolean, message: string }), null, [400, 403]);
const subscription = object({ endpoint: string, keys: object({ p256dh: string, auth: string }) });
const testPush = post(match + '/wicket-alerts/test', 'Send a test to this fan’s subscribed device', object({ accepted: boolean }),
  object({ endpoint: string }), [400, 410, 503]);
testPush.responses[202] = testPush.responses[200];
delete testPush.responses[200];
for (const [suffix, action] of [['', 'Enable'], ['/status', 'Check'], ['/unsubscribe', 'Disable']]) {
  const result = suffix === '/status' ? object({ subscribed: boolean, test: nullable(object({
    sentAt: integer, confirmedAt: nullable(integer)
  })) }) : object({ subscribed: boolean });
  post(match + '/wicket-alerts' + suffix, action + ' wicket alerts', result,
    suffix ? object({ endpoint: string }) : subscription, [400, 409, 503]);
}

module.exports = spec;
