import { searchKeywordInTranscript } from './youtubeTranscript.mjs';

jest.mock('./config/api.js', () => ({ API_BASE_URL: '', authenticatedFetch: jest.fn() }));

const seg = (start, text) => ({ start, duration: 3, text });

// "because the Panic Monster gets involved" showed in two neighbouring results:
// each match carried its neighbours as context, so close matches repeated lines.
test('matches in neighbouring captions become one passage without repeated lines', () => {
  const transcript = [
    seg(0, 'it starts slowly'),
    seg(3, 'the procrastination waits'),
    seg(6, 'because the Panic Monster gets involved'),
    seg(9, 'and procrastination wins again'),
    seg(12, 'until the deadline'),
    seg(30, 'much later'),
    seg(33, 'procrastination comes back'),
    seg(36, 'the end'),
  ];
  const matches = searchKeywordInTranscript(transcript, 'procrastination');
  matches.forEach((m) => {
    const lines = transcript.filter((s) => (m.contextText || m.text).includes(s.text));
    expect(new Set(lines).size).toBe(lines.length);
  });
  const shown = matches.map((m) => m.contextText).join(' | ');
  expect(shown.split('because the Panic Monster gets involved').length - 1).toBe(1);
  expect(matches.map((m) => m.timestamp)).toEqual([3, 33]);
});
