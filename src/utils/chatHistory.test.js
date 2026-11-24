import { loadChatHistory, saveChatHistory, MAX_STORED_MESSAGES } from './chatHistory';

const msg = (n, sender = 'user') => ({ id: n, sender, text: `m${n}` });

beforeEach(() => localStorage.clear());

test('history round-trips per job', () => {
  saveChatHistory('job1', [msg(1), msg(2, 'assistant')]);
  expect(loadChatHistory('job1').map((m) => m.text)).toEqual(['m1', 'm2']);
  expect(loadChatHistory('job2')).toEqual([]);
});

test("one user's history is not shown to another user on the same browser", () => {
  localStorage.setItem('user', JSON.stringify({ username: 'alice' }));
  saveChatHistory('job1', [msg(1)]);
  localStorage.setItem('user', JSON.stringify({ username: 'bob' }));
  expect(loadChatHistory('job1')).toEqual([]);
});

test('only the most recent messages are kept', () => {
  saveChatHistory('job1', Array.from({ length: MAX_STORED_MESSAGES + 15 }, (_, i) => msg(i)));
  const stored = loadChatHistory('job1');
  expect(stored).toHaveLength(MAX_STORED_MESSAGES);
  expect(stored[stored.length - 1].text).toBe(`m${MAX_STORED_MESSAGES + 14}`);
});

test('corrupt or foreign data is ignored, not thrown', () => {
  localStorage.setItem('vf_chat:anonymous:job1', '{not json');
  expect(loadChatHistory('job1')).toEqual([]);
  localStorage.setItem('vf_chat:anonymous:job1', JSON.stringify([{ sender: 'x', text: 1 }, msg(1)]));
  expect(loadChatHistory('job1').map((m) => m.text)).toEqual(['m1']);
});

test('an empty conversation removes the stored entry', () => {
  saveChatHistory('job1', [msg(1)]);
  saveChatHistory('job1', []);
  expect(localStorage.getItem('vf_chat:anonymous:job1')).toBeNull();
});

test('storage failures never throw', () => {
  const spy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  expect(() => saveChatHistory('job1', [msg(1)])).not.toThrow();
  spy.mockRestore();
});
