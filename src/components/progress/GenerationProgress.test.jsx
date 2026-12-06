import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import GenerationProgress from './GenerationProgress.jsx';

const steps = () => screen.getAllByRole('listitem').map((li) => li.className.replace('vf-gen-step is-', ''));

test('shows the current step once and the percent', () => {
  render(<GenerationProgress percent={60} stepIndex={2} message="Extracting key concepts" topic="" onBack={() => {}} />);
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '60');
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Selecting the best moments');
  expect(screen.queryByText('Extracting key concepts')).toBeNull();
  expect(steps()).toEqual(['done', 'done', 'now', 'todo']);
});

test('a queued job has no active step and explains the wait', () => {
  render(<GenerationProgress percent={0} stepIndex={-1} queued message="ignored" onBack={() => {}} />);
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Waiting to start');
  expect(screen.queryByText('ignored')).toBeNull();
  expect(steps()).toEqual(['todo', 'todo', 'todo', 'todo']);
});

test('shows the topic and the back button works', () => {
  const onBack = jest.fn();
  render(<GenerationProgress percent={5} stepIndex={0} message="m" topic="deep work" onBack={onBack} />);
  expect(screen.getByText('“deep work”')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Back to search' }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

test('tells the user they can leave, since the job keeps running without the page', () => {
  render(<GenerationProgress percent={5} stepIndex={0} message="m" topic="" onBack={() => {}} />);
  expect(screen.getByText(/You can leave this page/)).toBeInTheDocument();
  expect(screen.queryByText(/Keep this tab open/)).toBeNull();
});

test('the usual wait for this length is shown once the backend knows it', () => {
  render(<GenerationProgress percent={40} stepIndex={1} message="" onBack={() => {}} typicalSecondsRange={[523, 640]} />);
  expect(screen.getByText('Usually takes 9–11 min')).toBeInTheDocument();
});

test('no wait is shown before enough summaries of this length have finished', () => {
  render(<GenerationProgress percent={40} stepIndex={1} message="" onBack={() => {}} typicalSecondsRange={null} />);
  expect(screen.queryByText(/Usually takes/)).not.toBeInTheDocument();
});
