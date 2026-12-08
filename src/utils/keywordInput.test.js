import { keywordInputProblem, keywordsFromInput } from './keywordInput';

test('keywords are split on commas, trimmed and de-duplicated ignoring case', () => {
  expect(keywordsFromInput('  Left   Join , left join,Right join,, ')).toEqual(['Left Join', 'Right join']);
});

test('the same inputs the server refuses are refused here, with the same words', () => {
  expect(keywordInputProblem('left join')).toBe('');
  expect(keywordInputProblem('جوائن')).toBe('');
  expect(keywordInputProblem('?!?')).toBe('“?!?” has no letters or numbers. Please type a word.');
  expect(keywordInputProblem('x'.repeat(81))).toMatch(/^Each keyword can be at most 80 characters\./);
  expect(keywordInputProblem(Array.from({ length: 31 }, (_, i) => `k${i}`).join(','))).toBe(
    'Please use at most 30 keywords (you typed 31).',
  );
});
