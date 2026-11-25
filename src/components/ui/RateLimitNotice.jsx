import { useEffect } from 'react';
import { useToast } from '../../context/ToastContext.jsx';

/** One place that turns "too many requests" from any API call into a clear wait time. */
export default function RateLimitNotice() {
  const { showToast } = useToast();
  useEffect(() => {
    const onLimited = (event) => {
      const seconds = event.detail?.retryAfter || 60;
      const wait = seconds >= 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`;
      showToast(`You're going a little fast. Please try again in ${wait}.`, 'error', 6000);
    };
    window.addEventListener('vf:rate-limited', onLimited);
    return () => window.removeEventListener('vf:rate-limited', onLimited);
  }, [showToast]);
  return null;
}
