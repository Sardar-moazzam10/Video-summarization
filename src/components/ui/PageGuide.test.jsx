import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import PageGuide from './PageGuide.jsx';

const STEPS = [
  { icon: 'search', title: 'Find a video', text: 'Paste a link.' },
  { icon: 'doc', title: 'Read it', text: 'Every line.' },
];

beforeEach(() => localStorage.clear());

test('shows numbered steps and what the user ends up with', () => {
  render(<PageGuide id="t" steps={STEPS} outcome="a transcript." />);
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.getByText('Step 2')).toBeInTheDocument();
  expect(screen.getByText('a transcript.', { exact: false })).toBeInTheDocument();
});

test('hiding is remembered per page', () => {
  const first = render(<PageGuide id="a" steps={STEPS} />);
  fireEvent.click(screen.getByRole('button', { name: 'Hide guide' }));
  expect(screen.queryByRole('listitem')).toBeNull();
  first.unmount();

  const again = render(<PageGuide id="a" steps={STEPS} />);
  expect(screen.getByRole('button', { name: 'Show guide' })).toHaveAttribute('aria-expanded', 'false');
  again.unmount();

  render(<PageGuide id="b" steps={STEPS} />);
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
});

test('cards that are not a sequence can drop the step numbers', () => {
  render(<PageGuide id="t" steps={STEPS} numbered={false} />);
  expect(screen.queryByText('Step 1')).toBeNull();
});
