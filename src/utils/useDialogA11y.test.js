import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import useDialogA11y from './useDialogA11y.js';

function Harness() {
  const [open, setOpen] = useState(false);
  const ref = useDialogA11y(open, () => setOpen(false));
  return (
    <>
      <button onClick={() => setOpen(true)}>opener</button>
      {open && (
        <div role="dialog" aria-modal="true" ref={ref} tabIndex={-1}>
          <button>first</button>
          <button>last</button>
        </div>
      )}
    </>
  );
}

test('focuses in, traps Tab, closes on Escape and restores focus', () => {
  render(<Harness />);
  const opener = screen.getByText('opener');
  opener.focus();
  fireEvent.click(opener);
  expect(screen.getByText('first')).toHaveFocus();
  expect(document.body.style.overflow).toBe('hidden');

  screen.getByText('last').focus();
  fireEvent.keyDown(document, { key: 'Tab' });
  expect(screen.getByText('first')).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
  expect(screen.getByText('last')).toHaveFocus();

  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(opener).toHaveFocus();
  expect(document.body.style.overflow).toBe('');
});
