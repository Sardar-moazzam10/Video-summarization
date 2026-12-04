import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import VideoChatPanel from './VideoChatPanel.jsx';
import * as apiModule from '../../config/api.js';

jest.mock('../../config/api.js', () => ({
  API_BASE_URL: 'http://localhost:8000',
  authenticatedFetch: jest.fn(),
}));

describe('VideoChatPanel Component', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('renders header and initial empty state', async () => {
    apiModule.authenticatedFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        job_id: 'job-1',
        suggestions: ['What is gradient descent?'],
      }),
    });

    render(<VideoChatPanel mergeId="job-1" onSeek={() => {}} />);

    expect(screen.getByText('Ask VidFusion')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Ask about this video/i)).toBeInTheDocument();

    // Check suggestions appear
    expect(await screen.findByText('What is gradient descent?')).toBeInTheDocument();
  });

  test('submits question and renders assistant answer with clickable citations', async () => {
    apiModule.authenticatedFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          job_id: 'job-1',
          suggestions: [],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          job_id: 'job-1',
          question: 'What is gradient descent?',
          answer: 'Gradient descent minimizes the error.',
          found: true,
          confidence: 'high',
          citations: [
            {
              video_id: 'vid-123',
              video_title: '3Blue1Brown',
              timestamp_seconds: 124.5,
              timestamp_label: '02:04',
              snippet: 'gradient descent minimizes the cost function',
              score: 0.85,
              highlight_seconds: 40.2,
            },
            {
              video_id: 'vid-123',
              video_title: 'Not in the highlight video',
              timestamp_seconds: 400,
              timestamp_label: '06:40',
              snippet: 'a moment the highlight video left out',
              score: 0.7,
              highlight_seconds: null,
            },
          ],
        }),
      });

    const mockSeek = jest.fn();
    render(<VideoChatPanel mergeId="job-1" onSeek={mockSeek} />);

    const input = screen.getByPlaceholderText(/Ask about this video/i);
    fireEvent.change(input, { target: { value: 'What is gradient descent?' } });

    const sendBtn = screen.getByText('Send');
    fireEvent.click(sendBtn);

    // Verify user message appears
    expect(screen.getByText('What is gradient descent?')).toBeInTheDocument();

    // Verify assistant answer appears
    expect(await screen.findByText('Gradient descent minimizes the error.')).toBeInTheDocument();

    // The jump plays the moment where it sits in the highlight video (0:40),
    // not 2:04 into it; the original time stays on the YouTube link.
    const timestampBtn = screen.getByText('▶ 00:40');
    expect(screen.getByText('3Blue1Brown')).toBeInTheDocument();
    expect(screen.getByText('02:04 on YouTube ↗')).toBeInTheDocument();
    fireEvent.click(timestampBtn);
    expect(mockSeek).toHaveBeenCalledWith(40.2);

    // A moment the highlight video does not contain offers only YouTube.
    expect(screen.queryByText('▶ 06:40')).toBeNull();
    expect(screen.getByText('06:40 on YouTube ↗')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^▶/ })).toHaveLength(1);
  });
});

describe('conversationTurns', () => {
  const { conversationTurns } = require('./VideoChatPanel.jsx');

  test('pairs each question with the moments it was answered with', () => {
    const turns = conversationTurns([
      { sender: 'user', text: 'What is supervised learning?' },
      { sender: 'assistant', text: 'a', citations: [{ timestamp_seconds: 212.5 }, { timestamp_seconds: 167 }] },
      { sender: 'user', text: 'why?' },
      { sender: 'assistant', text: 'error', citations: [] },
      { sender: 'user', text: 'still waiting' },
    ]);
    expect(turns).toEqual([
      { question: 'What is supervised learning?', cited_seconds: [212.5, 167] },
      { question: 'why?', cited_seconds: [] },
      { question: 'still waiting', cited_seconds: [] },
    ]);
  });

  test('keeps only the last six turns', () => {
    const messages = Array.from({ length: 9 }, (_, i) => ({ sender: 'user', text: `q${i}` }));
    expect(conversationTurns(messages).map((t) => t.question)).toEqual(['q3', 'q4', 'q5', 'q6', 'q7', 'q8']);
  });
});
