import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import RightsPanel from './RightsPanel';
import { authenticatedFetch } from '../../config/api.js';

jest.mock('../../config/api.js', () => ({
  API_BASE_URL: 'http://localhost:8000',
  authenticatedFetch: jest.fn(),
}));

describe('RightsPanel hardening', () => {
  beforeEach(() => {
    authenticatedFetch.mockReset();
  });

  test('fetches once and renders frozen source-level backend truth', async () => {
    authenticatedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        snapshot_origin: 'job_evaluation',
        policy_version: 'rights-v1-fail-closed',
        publication_gate_status: 'manual_review_required',
        gate_warnings: ['Ownership declaration requires review.'],
        sources: [{
          source_id: 'source-a',
          title: 'Source A',
          verification_status: 'user_attested',
          publication_gate_status: 'manual_review_required',
        }],
        attribution_block: null,
      }),
    });

    render(<RightsPanel jobId="job-1" />);
    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalledTimes(1));
    expect(authenticatedFetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/rights/job/job-1/manifest'
    );

    fireEvent.click(screen.getByRole('button', { name: /details/i }));

    expect(await screen.findByText('Source A')).toBeInTheDocument();
    expect(screen.getByText('Declared by you')).toBeInTheDocument();
    expect(screen.getByText('Needs review before publishing')).toBeInTheDocument();
    expect(screen.getByText('Check rights before publishing')).toBeInTheDocument();
    expect(screen.getByText('Needs a check before publishing.')).toBeInTheDocument();
    // Internal record details are never shown.
    expect(screen.queryByText(/rights-v1-fail-closed|job evaluation|snapshot/i)).not.toBeInTheDocument();
  });

  test('each video is one card: its rights, its own notes and its usage, by title', async () => {
    authenticatedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        snapshot_origin: 'job_evaluation',
        publication_gate_status: 'restricted_by_product_policy',
        gate_warnings: [
          'Source vid-a is under Standard YouTube License; redistribution is restricted by product policy.',
          'Applies to the whole summary.',
        ],
        sources: [{ source_id: 'vid-a', title: 'Talk A', verification_status: 'verified_metadata',
          publication_gate_status: 'restricted_by_product_policy' }],
        source_reuse_report: {
          total_output_seconds: 550,
          sources: { 'vid-a': { video_id: 'vid-a', source_media_seconds: 573, used_seconds: 266,
            usage_ratio: 0.464, clip_count: 4, max_continuous_interval_seconds: 90 } },
        },
      }),
    });

    render(<RightsPanel jobId="job-1" />);
    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /details/i }));

    expect(await screen.findAllByText('Talk A')).toHaveLength(1);
    expect(screen.queryByText('vid-a')).not.toBeInTheDocument();
    expect(screen.getByText('Standard YouTube license: the owner has not allowed reuse.')).toBeInTheDocument();
    expect(screen.getByText('For private use only')).toBeInTheDocument();
    expect(screen.getByText('Applies to the whole summary.')).toBeInTheDocument();
    expect(screen.getByText('Private use only')).toBeInTheDocument();
    expect(screen.getByText('4m 26s (46%)')).toBeInTheDocument();
    expect(screen.getByText('9m 10s')).toBeInTheDocument();
  });
});

