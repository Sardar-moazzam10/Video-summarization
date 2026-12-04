import { parseIntent, readPicks } from './parseIntent';

const ctx = { resultCount: 5 };

describe('parseIntent', () => {
  test.each([
    ['search neural networks', 'neural networks'],
    ['Find videos about machine learning', 'machine learning'],
    ['please look up "react hooks"', 'react hooks'],
    ['show me videos on python decorators.', 'python decorators'],
  ])('search: %s', (text, query) => {
    expect(parseIntent(text)).toEqual({ type: 'search', query });
  });

  test.each([
    ['keyword search python, decorators', 'python, decorators'],
    ['search by keywords: ai, ethics', 'ai, ethics'],
    ['keywords for sleep', 'sleep'],
  ])('keywords: %s', (text, query) => {
    expect(parseIntent(text)).toEqual({ type: 'keywords', query });
  });

  test('keyword with no term asks for one', () => {
    expect(parseIntent('keyword search').type).toBe('clarify');
  });

  test('summarize picks and minutes', () => {
    expect(parseIntent('summarize 1 and 3 in 15 min', ctx)).toEqual({ type: 'summarize', picks: [1, 3], minutes: 15 });
    expect(parseIntent('summarise the first two', ctx)).toEqual({ type: 'summarize', picks: [1, 2], minutes: null });
    expect(parseIntent('give me a summary of all', { ...ctx, maxSources: 5 })).toMatchObject({ type: 'summarize', picks: [1, 2, 3, 4, 5] });
  });

  test('minutes are not mistaken for a video number', () => {
    expect(parseIntent('summarize 2 in 10 minutes', ctx)).toEqual({ type: 'summarize', picks: [2], minutes: 10 });
  });

  test('rejects an unsupported length', () => {
    expect(parseIntent('summarize 1 in 12 min', ctx).type).toBe('clarify');
  });

  test('rejects a result that is not on screen', () => {
    expect(parseIntent('summarize 9', ctx).type).toBe('clarify');
    expect(parseIntent('summarize 0', ctx).type).toBe('clarify');
  });

  test('needs search results before summarizing or making a reel', () => {
    expect(parseIntent('summarize 1').type).toBe('clarify');
    expect(parseIntent('make a reel from 1').type).toBe('clarify');
  });

  test('a reel comes from exactly one video', () => {
    expect(parseIntent('make a reel from 2', ctx)).toEqual({ type: 'reel', picks: [2], minutes: null });
    expect(parseIntent('make a reel from 1 and 2', ctx).type).toBe('clarify');
  });

  test('more than five videos is refused', () => {
    expect(parseIntent('summarize all', { resultCount: 8 }).type).toBe('clarify');
  });

  test('asks which video when none is named', () => {
    expect(parseIntent('summarize', ctx).type).toBe('clarify');
  });

  test('text it does not understand is unknown, never guessed', () => {
    expect(parseIntent('what is the weather').type).toBe('unknown');
    expect(parseIntent('delete my account').type).toBe('unknown');
    expect(parseIntent('').type).toBe('clarify');
  });

  test('help', () => {
    expect(parseIntent('help').type).toBe('help');
  });
});

describe('readPicks', () => {
  test('single result can be called "it"', () => {
    expect(readPicks('summarize it', 1)).toEqual({ picks: [1] });
  });
  test('top N is capped at the number of results', () => {
    expect(readPicks('top 3', 2)).toEqual({ picks: [1, 2] });
  });
});

describe('questions about the open video', () => {
  const job = { resultCount: 0, hasJob: true };

  test.each([
    ['what does he say about gradients?', 'what does he say about gradients?'],
    ['Is the model overfitting', 'Is the model overfitting'],
    ['explain the second point', 'explain the second point'],
    ['ask: why is the loss falling', 'why is the loss falling'],
    ['ask the video what is a neuron', 'what is a neuron'],
  ])('ask: %s', (text, question) => {
    expect(parseIntent(text, job)).toEqual({ type: 'ask', question });
  });

  test('"what is the summary" on an open summary is a question, not a new job', () => {
    expect(parseIntent('what is the main summary of this video?', job).type).toBe('ask');
    expect(parseIntent('summarize it', job)).toEqual({ type: 'ask', question: 'summarize it' });
  });

  test('with search results on screen, summarize still means summarize', () => {
    expect(parseIntent('summarize 1', { resultCount: 3, hasJob: true }).type).toBe('summarize');
  });

  test('commands still win over the question shape', () => {
    expect(parseIntent('search neural networks?', job).type).toBe('search');
    expect(parseIntent('keyword search sleep', job).type).toBe('keywords');
  });

  test('without an open summary an explicit ask is refused, a plain question is unknown', () => {
    expect(parseIntent('ask: what is x', { resultCount: 0, hasJob: false }).type).toBe('clarify');
    expect(parseIntent('what is the weather?', { resultCount: 0, hasJob: false }).type).toBe('unknown');
  });

  test('a question over the backend limit is refused before any request', () => {
    expect(parseIntent(`what ${'x'.repeat(600)}?`, job).type).toBe('clarify');
  });
});

describe('topics that contain command words are still plain searches', () => {
  test.each([
    ['search short videos about python', 'short videos about python'],
    ['find podcast summary of the election', 'podcast summary of the election'],
    ['show me shorts', 'shorts'],
    ['look up digest', 'digest'],
    ['search keyword research tools', 'keyword research tools'],
    ['search videos about keywords in SEO', 'keywords in SEO'],
  ])('%s', (text, query) => {
    expect(parseIntent(text, { resultCount: 3 })).toEqual({ type: 'search', query });
    expect(parseIntent(text)).toEqual({ type: 'search', query });
  });
});

describe('length and pick edge cases', () => {
  test('a bare number after "in" is the length', () => {
    expect(parseIntent('summarize 2 in 10', ctx)).toEqual({ type: 'summarize', picks: [2], minutes: 10 });
  });
  test('"all" inside a name does not select everything', () => {
    expect(parseIntent('summarize 3 from the all-in podcast', ctx)).toEqual({ type: 'summarize', picks: [3], minutes: null });
  });
});

describe('picks that name nothing real', () => {
  test('"top 0" and "first 0" are refused, not an empty selection', () => {
    expect(parseIntent('summarize top 0', ctx).type).toBe('clarify');
    expect(parseIntent('make a reel from first 0', ctx).type).toBe('clarify');
  });

  test('the refusal messages say what is wrong', () => {
    expect(parseIntent('summarize 9', ctx).message).toMatch(/only 5 results/);
    expect(parseIntent('summarize 1 in 12 min', ctx).message).toMatch(/5, 10, 15, 20 or 30/);
    expect(parseIntent('summarize', ctx).message).toMatch(/Which video/);
  });
});

describe('review findings', () => {
  test('"get me a reel from 3" is a reel, not a search for that sentence', () => {
    expect(parseIntent('get me a reel from 3', ctx)).toEqual({ type: 'reel', picks: [3], minutes: null });
    expect(parseIntent('give me a summary of 1 and 2', ctx)).toMatchObject({ type: 'summarize', picks: [1, 2] });
    expect(parseIntent('get me videos about sleep')).toEqual({ type: 'search', query: 'sleep' });
  });

  test('"summarize all" with more results than the limit says which to pick', () => {
    const out = parseIntent('summarize all', { resultCount: 8, maxSources: 3 });
    expect(out.type).toBe('clarify');
    expect(out.message).toMatch(/8 results.*up to 3/);
  });

  test('a one-letter question is not sent', () => {
    expect(parseIntent('ask: a', { resultCount: 0, hasJob: true }).type).toBe('clarify');
  });
});
