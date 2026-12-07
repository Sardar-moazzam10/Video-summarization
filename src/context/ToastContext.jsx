import React, { createContext, useContext, useState, useCallback, useEffect } from 'react';
import { ToastContainer } from '../components/ui/Toast';

const ToastContext = createContext(null);

let _id = 0;

export const ToastProvider = ({ children }) => {
  const [toasts, setToasts] = useState([]);

  const removeToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Queue: only the head is shown; the next one appears after it closes.
  // An identical message already waiting or showing is dropped, not repeated.
  const showToast = useCallback((message, type = 'info', duration = 4000) => {
    const id = ++_id;
    setToasts((prev) =>
      prev.some((t) => t.message === message && t.type === type)
        ? prev
        : [...prev, { id, message, type, duration }]
    );
    return id;
  }, []);

  const current = toasts[0];
  const currentId = current?.id;
  const currentDuration = current?.duration;
  useEffect(() => {
    if (currentId == null || !(currentDuration > 0)) return undefined;
    const timer = setTimeout(() => removeToast(currentId), currentDuration);
    return () => clearTimeout(timer);
  }, [currentId, currentDuration, removeToast]);

  return (
    <ToastContext.Provider value={{ showToast, removeToast }}>
      {children}
      <ToastContainer toasts={current ? [current] : []} onRemove={removeToast} />
    </ToastContext.Provider>
  );
};

export const useToast = () => {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be inside ToastProvider');
  return ctx;
};
