import { useEffect, useRef, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { clearSession, currentUser } from './utils/session.js';
import { REFRESH_OK, REFRESH_REJECTED, refreshSession } from './utils/sessionRefresh.js';

const ProtectedRoute = ({ children, allowedRoles }) => {
  const location = useLocation();
  const user = currentUser();
  // idle -> renewing -> idle (renewed) | offline (server unreachable) | rejected (session over)
  const [renewal, setRenewal] = useState('idle');

  // The access token can lapse while a page is open (laptop asleep, throttled background tab).
  // With a refresh token still in storage that is a renewal, not a sign-out: clearing the
  // session here would destroy the very token that could have renewed it.
  const canRenew = !user && Boolean(localStorage.getItem('user') && localStorage.getItem('refresh_token'));

  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  useEffect(() => {
    if (!canRenew || renewal !== 'idle' || inFlight.current) return;
    inFlight.current = true;
    setRenewal('renewing');
    refreshSession().then((outcome) => {
      inFlight.current = false;
      if (!mounted.current) return;
      // A renewed token that still reads as expired (badly skewed clock) must not loop.
      if (outcome === REFRESH_OK) setRenewal(currentUser() ? 'idle' : 'rejected');
      else setRenewal(outcome === REFRESH_REJECTED ? 'rejected' : 'offline');
    });
  }, [canRenew, renewal]);

  if (!user) {
    if (canRenew && (renewal === 'idle' || renewal === 'renewing')) {
      return <div className="route-fallback" role="status" aria-live="polite">Reconnecting…</div>;
    }
    if (canRenew && renewal === 'offline') {
      return (
        <div className="route-fallback" role="status" aria-live="polite">
          Can&apos;t reach the server. Your session is kept.{' '}
          <button type="button" onClick={() => setRenewal('idle')}>Try again</button>
        </div>
      );
    }
    // "Expired" is only true for someone who had a session; a first-time visitor just needs to log in.
    const hadSession = Boolean(localStorage.getItem('user') || localStorage.getItem('access_token'));
    clearSession();
    return (
      <Navigate
        to="/login"
        state={{ from: `${location.pathname}${location.search}`, sessionExpired: hadSession }}
        replace
      />
    );
  }

  if (!allowedRoles.includes(user.role)) {
    return <Navigate to="/" replace />;
  }

  return children;
};

export default ProtectedRoute;
