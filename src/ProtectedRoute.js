import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { clearSession, currentUser } from './utils/session.js';

const ProtectedRoute = ({ children, allowedRoles }) => {
  const location = useLocation();
  const user = currentUser();

  if (!user) {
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
