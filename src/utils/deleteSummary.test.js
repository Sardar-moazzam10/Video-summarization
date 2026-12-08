import * as api from '../config/api.js';
import { deleteSummary } from './deleteSummary.js';

const reply = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('deleteSummary', () => {
  let spy;
  afterEach(() => spy.mockRestore());

  test('asks the server to delete that job', async () => {
    spy = jest.spyOn(api, 'authenticatedFetch').mockResolvedValue(reply(200, { success: true }));
    await deleteSummary('job-1');
    expect(spy.mock.calls[0][0]).toMatch(/\/api\/v1\/merge\/job-1$/);
    expect(spy.mock.calls[0][1].method).toBe('DELETE');
  });

  test('a summary already gone counts as deleted', async () => {
    spy = jest.spyOn(api, 'authenticatedFetch').mockResolvedValue(reply(404));
    await expect(deleteSummary('job-1')).resolves.toBeUndefined();
  });

  test('a summary still being made says so', async () => {
    spy = jest.spyOn(api, 'authenticatedFetch').mockResolvedValue(reply(409));
    await expect(deleteSummary('job-1')).rejects.toThrow('still being made');
  });

  test('any other failure is reported, not hidden', async () => {
    spy = jest.spyOn(api, 'authenticatedFetch').mockResolvedValue(reply(500));
    await expect(deleteSummary('job-1')).rejects.toThrow();
  });
});
