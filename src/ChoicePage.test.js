import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ChoicePage from './ChoicePage.js';

test('landing page names no model providers and shows only checkable claims', () => {
  const { container } = render(<MemoryRouter><ChoicePage /></MemoryRouter>);
  expect(container.textContent).not.toMatch(/gemini|ollama|faiss|bge|tf-idf/i);
  expect(container.textContent).not.toMatch(/100%|50\+ languages|no limits|15\+/);
  expect(screen.getByText('1–5')).toBeInTheDocument();
});
