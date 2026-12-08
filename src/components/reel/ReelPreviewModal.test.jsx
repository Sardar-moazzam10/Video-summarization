import React from 'react';
import { render, screen } from '@testing-library/react';
import ReelPreviewModal from './ReelPreviewModal.jsx';

const reelData = {
  video_url: '/api/v1/reel/x/video',
  media_token: 't',
  candidate: { title: 'Key Clip 1' },
  safe_to_export: false,
};

describe('ReelPreviewModal', () => {
  test('renders nothing when closed', () => {
    render(<ReelPreviewModal isOpen={false} onClose={() => {}} reelData={reelData} API_BASE_URL="http://x" />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Rendered inside the page it was drawn under the fixed navbar; it must sit
  // directly under <body>, and its overlay must scroll on short windows.
  test('mounts under document.body with a scrollable overlay', () => {
    const { container } = render(
      <ReelPreviewModal isOpen onClose={() => {}} reelData={reelData} API_BASE_URL="http://x" />
    );
    const dialog = screen.getByRole('dialog', { name: 'Short preview' });
    expect(container.contains(dialog)).toBe(false);
    const overlay = dialog.parentElement;
    expect(overlay.parentElement).toBe(document.body);
    expect(overlay.style.overflowY).toBe('auto');
  });
});
