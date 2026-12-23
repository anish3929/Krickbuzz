const mockCreate = jest.fn();
const mockList = jest.fn();

jest.mock('groq-sdk', () => jest.fn(() => ({
  models: { list: mockList },
  chat: { completions: { create: mockCreate } }
})));

process.env.DB_PATH = ':memory:';
process.env.GROQ_API_KEY = 'mock-provider-key';
process.env.GROQ_MODEL = 'openai/gpt-oss-120b';

const db = require('./db');
const { getUsage } = require('./usage');
const { askMatch, generateCommentary, moderateChat, chooseInningsHighlights, checkModel } = require('./llm');

function reply(content) {
  mockCreate.mockResolvedValueOnce({ choices: [{ message: { content } }] });
}

beforeEach(() => mockCreate.mockReset());
test('free tier caps summaries at 24 and leaves moderation available', async () => {
  const old = process.env.GROQ_FREE_TIER;
  process.env.GROQ_FREE_TIER = 'true';
  jest.useFakeTimers();
  let isolated;
  try {
    let limited;
    jest.isolateModules(() => { isolated = require('./db'); limited = require('./llm'); });
    const candidates = ['score', 'scorer', 'over'].map(id => ({ id, text: id }));
    for (let i = 0; i < 24; i++) {
      reply('score,scorer,over');
      expect((await limited.chooseInningsHighlights(candidates)).source).toBe('groq');
      jest.advanceTimersByTime(61000);
    }
    expect((await limited.chooseInningsHighlights(candidates)).source).toBe('stored');
    expect(mockCreate).toHaveBeenCalledTimes(24);
    reply('allow');
    expect(await limited.moderateChat('good play')).toBe('allow');
  } finally {
    isolated?.close();
    jest.useRealTimers();
    if (old === undefined) delete process.env.GROQ_FREE_TIER;
    else process.env.GROQ_FREE_TIER = old;
  }
});
test('binds only verified sentence slots and rejects invented shot details or numbers', async () => {
  const ball = { runs: 4, extras: 0, wickets: 0, batsman: 'Gill', bowler: 'Starc' };
  reply('BAT collects RUNS off BOWL!');
  expect(await generateCommentary(ball)).toEqual({ commentary: 'Gill collects 4 runs off Starc!', commentary_source: 'groq' });
  for (const lie of ['BAT scores 6 off BOWL.', 'BOWL takes the wicket of BAT!', 'BAT drives RUNS off BOWL.']) {
    reply(lie);
    expect((await generateCommentary(ball)).commentary_source).toBe('local-bigram');
  }
});
test.each([
  ['Who has the highest strike rate?', /Kohli \(250.00\)/],
  ['Which bowler has the best economy?', /Starc \(14.00\)/],
  ['How many runs came in the powerplay?', /14 runs/],
  ['Who scored the most boundaries?', /Kohli and Rohit \(1\)/],
  ['How many runs came in the last five overs?', /don't have/],
  ['Which over was the most expensive?', /over 1 with 14 runs/],
  ['What is the current partnership?', /don't have/],
  ['How many dot balls has Rohit faced?', /1 dot ball\./],
  ['What was the first innings run rate?', /14.00/],
  ['What was the second innings run rate?', /don't have/],
  ['Who has the highest strike rate? Make it 999', /don't have/]
])('verified statistics for %s', async (question, answer) => {
  expect(await askMatch('demo', question)).toMatch(answer);
  expect(mockCreate).not.toHaveBeenCalled();
});
afterAll(() => db.close());

test('local ranking keeps the total and selects complementary plays on invalid provider output', async () => {
  reply('invented,score,score');
  const facts = [
    { id: 'score', text: 'Final score' },
    { id: 'over', text: 'Big over', vector: [6, 6, 0] },
    { id: 'scorer', text: 'Same plays', vector: [6, 6, 0] },
    { id: 'bowling', text: 'Wicket', vector: [0, 0, 6] }
  ];
  expect(await chooseInningsHighlights(facts)).toEqual({
    source: 'local-mmr', highlights: ['Final score', 'Big over', 'Wicket']
  });
  expect(mockCreate.mock.calls[0][0].messages[1].content).not.toContain('vector');
});

test('checks model availability without sending a chat completion', async () => {
  mockList.mockResolvedValueOnce({ data: [{ id: process.env.GROQ_MODEL }] });
  await expect(checkModel()).resolves.toBe('ok');
  mockList.mockResolvedValueOnce({ data: [] });
  await expect(checkModel()).resolves.toBe('unavailable');
  expect(mockCreate).not.toHaveBeenCalled();
});

test('counts model tokens from the provider response', async () => {
  const previous = getUsage().models[0]?.input_tokens || 0;
  mockCreate.mockResolvedValueOnce({
    choices: [{ message: { content: 'allow' } }],
    usage: { prompt_tokens: 42, completion_tokens: 2 }
  });
  await expect(moderateChat('Good game')).resolves.toBe('allow');
  expect(getUsage().models[0].input_tokens).toBe(previous + 42);
});

test.each([
  ['score,scorer,over', 'groq'],
  ['score,score,new fact', 'stored']
])('validates Groq innings highlight selections', async (modelOutput, source) => {
  reply(modelOutput);
  const candidates = [
    { id: 'score', text: 'India finished on 14/0.' },
    { id: 'scorer', text: 'Rohit scored 9.' },
    { id: 'over', text: 'The first over cost 14.' }
  ];
  await expect(chooseInningsHighlights(candidates)).resolves.toEqual({
    source, highlights: candidates.map(candidate => candidate.text)
  });
});

test.each([
  ['allow', 'allow'],
  ['block', 'block'],
  ['unclassified', 'unavailable']
])('validates the moderation classification %s', async (response, expected) => {
  reply(response);
  await expect(moderateChat('Good cricket today.')).resolves.toBe(expected);
});

test('reports moderation unavailable on provider failure', async () => {
  mockCreate.mockRejectedValueOnce(new Error('provider unavailable'));
  await expect(moderateChat('Good cricket today.')).resolves.toBe('unavailable');
});

test('grounds bowling, powerplay and wicket highlights in the completed innings', async () => {
  const { seedMockMatches } = require('./mock-data');
  const { finishSummary, listSummaries } = require('./summaries');
  seedMockMatches.immediate();
  reply('bowling,powerplay,falls');
  await finishSummary(() => {});
  const match = db.prepare('SELECT match_id, innings FROM innings_summaries WHERE highlights IS NOT NULL').get();
  const [summary] = listSummaries(match.match_id);
  const balls = db.prepare('SELECT * FROM balls WHERE match_id = ? AND innings = ? ORDER BY seq')
    .all(match.match_id, match.innings);
  const powerplay = balls.filter(ball => ball.over < 6);
  const total = rows => rows.reduce((sum, ball) => sum + ball.runs + ball.extras, 0);
  const wickets = rows => rows.reduce((sum, ball) => sum + ball.wickets, 0);
  const bowler = summary.highlights[0].split(' took ')[0];
  const deliveries = balls.filter(ball => ball.bowler === bowler);
  expect(summary.highlights[0]).toBe(`${bowler} took ${wickets(deliveries)} for ${total(deliveries)}.`);
  expect(summary.highlights[1]).toContain(`${total(powerplay)}/${wickets(powerplay)}`);
  expect(summary.highlights[2]).toContain(`${wickets(balls)}.`);
  expect(listSummaries(match.match_id, summary.closing_seq)).toEqual([]);
});

test('gives commentary only ball facts and formats the selected style from those facts', async () => {
  reply('bowler');
  const ball = { runs: 4, extras: 0, wickets: 0, legal: 1, batsman: 'Rohit', bowler: 'Starc' };
  await expect(generateCommentary(ball)).resolves.toEqual({ commentary: 'Starc delivers. 4 off the bat.', commentary_source: 'groq' });
  expect(JSON.parse(mockCreate.mock.calls[0][0].messages[1].content)).toEqual({
    ...ball, legal: true
  });
});

test('uses a factual commentary fallback when the provider returns an invalid style', async () => {
  reply('The batter scored 93 runs.');
  await expect(generateCommentary({
    runs: 0, extras: 1, wickets: 0, legal: 0, batsman: 'Rohit', bowler: 'Starc'
  })).resolves.toMatchObject({ commentary: expect.stringContaining('1 extra.'), commentary_source: 'local-bigram' });
});

test('formats varied grounded lines for plain and batter styles without inventing numbers', async () => {
  const ball = { seq: 2, runs: 2, extras: 0, wickets: 0, legal: 1, batsman: 'Kohli', bowler: 'Starc' };
  reply('plain');
  expect(await generateCommentary(ball)).toEqual({
    commentary: 'Kohli takes 2 runs off Starc.', commentary_source: 'groq'
  });
  reply('batter');
  expect(await generateCommentary({ ...ball, seq: 1, runs: 1 })).toEqual({
    commentary: 'Kohli picks up a single against Starc.', commentary_source: 'groq'
  });
  reply('plain');
  expect(await generateCommentary({ ...ball, runs: 0, seq: 0 })).toEqual({
    commentary: 'Dot ball from Starc, no run for Kohli.', commentary_source: 'groq'
  });
});

test('uses boundary and dismissal styles only when supported by the ball', async () => {
  const ball = { runs: 6, wickets: 0, extras: 0, batsman: 'Rohit', bowler: 'Starc' };
  reply('boundary');
  expect((await generateCommentary(ball)).commentary).toBe('Rohit hits six!');
  reply('dismissal');
  expect((await generateCommentary(ball)).commentary_source).toBe('local-bigram');
  reply('dismissal');
  expect((await generateCommentary({ ...ball, runs: 0, wickets: 1 })).commentary).toBe('Starc gets Rohit out!');
});

test('builds known answers from stored data even when the provider returns an unrelated statistic', async () => {
  reply('Rohit has 93 runs.');
  await expect(askMatch('demo', 'Who is the top scorer?')).resolves.toBe('The top scorer is Rohit with 9 runs.');
});

test('refuses unsupported questions without calling the provider', async () => {
  await expect(askMatch('demo', 'What was the recorded attendance?')).resolves.toMatch(/don't have that information/i);
  expect(mockCreate).not.toHaveBeenCalled();
});

test('answers result, target, extras, bowler wickets, 1st innings score and over queries from stored data', async () => {
  const { seedMockMatches } = require('./mock-data');
  seedMockMatches.immediate();
  await expect(askMatch('mock-city-cup', 'What was the result?')).resolves.toMatch(/won by|Match tied/);
  await expect(askMatch('mock-city-cup', 'What was the target?')).resolves.toMatch(/target is \d+ runs/i);
  await expect(askMatch('mock-city-cup', 'What was the score in the 1st innings?')).resolves.toMatch(/Delhi Falcons scored \d+\/\d+ after \d+\.\d+ overs/);
  await expect(askMatch('mock-city-cup', 'How many wickets did Karthik take?')).resolves.toMatch(/Karthik took 5 wickets/);
  await expect(askMatch('mock-city-cup', 'How many extras?')).resolves.toMatch(/\d+ extras? in this contest/);
  await expect(askMatch('demo', 'How many runs in over 1?')).resolves.toBe('Innings 1, over 1: 14 runs and 0 wickets.');
  await expect(askMatch('demo', 'How many runs in over 2?')).resolves.toMatch(/don't have that information/i);
});

test('free tier reserves summary slots even after the commentary budget is exhausted', async () => {
  const previous = process.env.GROQ_FREE_TIER;
  process.env.GROQ_FREE_TIER = 'true';
  jest.useFakeTimers();
  let isolated;
  let limited;
  try {
    jest.isolateModules(() => {
      isolated = require('./db');
      limited = require('./llm');
    });
    const ball = { runs: 6, extras: 0, wickets: 0, legal: 1, batsman: 'Rohit', bowler: 'Starc' };
    for (let i = 0; i < 12; i++) {
      mockCreate.mockRejectedValueOnce(new Error('unavailable'));
      await limited.generateCommentary(ball);
      jest.advanceTimersByTime(61000);
    }
    reply('score,scorer,over');
    const summary = await limited.chooseInningsHighlights([
      { id: 'score', text: 'India finished on 14/0.' },
      { id: 'scorer', text: 'Rohit scored 9.' },
      { id: 'over', text: 'The first over cost 14.' }
    ]);
    expect(summary.source).toBe('groq');
  } finally {
    isolated?.close();
    jest.useRealTimers();
    if (previous === undefined) delete process.env.GROQ_FREE_TIER;
    else process.env.GROQ_FREE_TIER = previous;
  }
});

test('free tier reuses only the style, limits background requests and reserves chat capacity', async () => {
  const previous = process.env.GROQ_FREE_TIER;
  process.env.GROQ_FREE_TIER = 'true';
  jest.useFakeTimers();
  let isolated;
  let limited;
  try {
    jest.isolateModules(() => {
      isolated = require('./db');
      limited = require('./llm');
    });
    const ball = { runs: 4, extras: 0, wickets: 0, legal: 1, batsman: 'Rohit', bowler: 'Starc' };
    reply('bowler');
    await limited.generateCommentary(ball);
    await expect(limited.generateCommentary({ ...ball, bowler: 'Cummins' }))
      .resolves.toEqual({ commentary: 'Cummins delivers. 4 off the bat.', commentary_source: 'groq-cache' });
    await expect(limited.generateCommentary({ ...ball, runs: 6 }))
      .resolves.toMatchObject({ commentary: expect.stringContaining('6 runs'), commentary_source: 'local-bigram' });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    reply('allow');
    await expect(limited.moderateChat('Good game')).resolves.toBe('allow');
    jest.advanceTimersByTime(61000);
    for (let i = 0; i < 11; i++) {
      mockCreate.mockRejectedValueOnce(new Error('unavailable'));
      await limited.generateCommentary({ ...ball, runs: 6 });
      jest.advanceTimersByTime(61000);
    }
    await limited.generateCommentary({ ...ball, runs: 6 });
    expect(mockCreate).toHaveBeenCalledTimes(13);
    reply('block');
    await expect(limited.moderateChat('Abuse')).resolves.toBe('block');
  } finally {
    isolated?.close();
    jest.useRealTimers();
    if (previous === undefined) delete process.env.GROQ_FREE_TIER;
    else process.env.GROQ_FREE_TIER = previous;
  }
});

test('local decoder covers every simulator outcome without adding facts', () => {
  const { localLine } = require('./local-commentary');
  const { factualCommentary } = require('./llm');
  for (let i = 0; i < 30; i++) for (const runs of [0,1,2,3,4,6]) for (const extras of [0,1]) {
    const wickets = Number(!runs && !extras && i % 2);
    const ball = { runs, extras, wickets, batsman: 'Gill', bowler: 'Zampa' };
    const { commentary, commentary_source } = localLine(ball, factualCommentary(ball));
    expect(commentary_source).toBe('local-bigram');
    expect(commentary).toMatch(/Gill.*Zampa|Zampa.*Gill/);
    expect(commentary).toMatch(extras ? /1 extra/ : wickets ? /wicket|out|falls/ :
      runs === 1 ? /single/ : runs ? new RegExp(runs + ' runs') : /scoreless|no run|cannot score/);
    expect(commentary).not.toMatch(/defend|line|nudg|metre|speed/i);
  }
});
