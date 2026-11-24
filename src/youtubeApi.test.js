import axios from 'axios';
import { fetchVideos } from './youtubeApi.js';
import { API_BASE_URL } from './config/api.js';

jest.mock('axios');

describe('fetchVideos', () => {
  beforeEach(() => {
    axios.get.mockReset();
  });

  test('returns YouTube results for a successful search', async () => {
    const items = [{ id: { videoId: 'abc123' }, snippet: { title: 'Podcast' } }];
    axios.get.mockResolvedValue({ data: { items } });
    await expect(fetchVideos('podcast')).resolves.toEqual(items);
    expect(axios.get).toHaveBeenCalledWith(
      `${API_BASE_URL}/api/v1/youtube/search`,
      expect.objectContaining({
        params: expect.objectContaining({ q: 'podcast', duration: 'any', max_results: 20 }),
      })
    );
  });

  test('decodes the HTML entities YouTube puts in titles, channels and descriptions', async () => {
    axios.get.mockResolvedValue({
      data: {
        items: [{
          id: { videoId: 'abc123' },
          snippet: {
            title: '&quot;Stress&quot; &amp; You &#39;24 &#x2764;',
            channelTitle: 'Q&amp;A Show',
            description: 'a &lt;b&gt; c',
          },
        }],
      },
    });
    const [item] = await fetchVideos('stress');
    expect(item.snippet.title).toBe('"Stress" & You \'24 ❤');
    expect(item.snippet.channelTitle).toBe('Q&A Show');
    expect(item.snippet.description).toBe('a <b> c');
    expect(item.id.videoId).toBe('abc123');
  });

  test('does not disguise an API failure as an empty result', async () => {
    axios.get.mockRejectedValue({
      response: {
        data: { error: { message: 'Quota exceeded', errors: [{ reason: 'quotaExceeded' }] } },
      },
    });
    await expect(fetchVideos('podcast')).rejects.toThrow('quota has been reached');
  });

  test('reports network failures', async () => {
    axios.get.mockRejectedValue(new Error('Network Error'));
    await expect(fetchVideos('podcast')).rejects.toThrow('Could not connect to YouTube');
  });
});
