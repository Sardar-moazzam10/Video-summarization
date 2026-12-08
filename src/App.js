import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import './App.css';
import PublicHeader from './components/site/PublicHeader.jsx';
import LandingPage from './landing/LandingPage.jsx';
import LoginPage from './pages/LoginPage.js';
import SignupPage from './pages/SignupPage.js';

import AppShell from './shell/AppShell.jsx';
import { isInfoPath, isPlatformPath } from './shell/shellConfig.js';
import ProtectedRoute from './ProtectedRoute.js';
import { currentUser, homeFor } from './utils/session.js';
import AssistantWidget from './AssistantWidget.js';
import { MotionConfig } from 'framer-motion';
import { ToastProvider } from './context/ToastContext.jsx';
import RateLimitNotice from './components/ui/RateLimitNotice.jsx';

// Routes outside the landing/auth path load on demand to keep the first bundle small.
const SearchPage = lazy(() => import('./SearchPage.js'));
const SearchByKeywordsPage = lazy(() => import('./SearchByKeywordsPage.js'));
const TranscriptViewer = lazy(() => import('./TranscriptViewer.js'));
const SuggestedPodcastsPage = lazy(() => import('./SuggestedPodcastsPage.js'));
const ReelsPage = lazy(() => import('./ReelsPage.jsx'));
const ReelStudioPage = lazy(() => import('./ReelStudioPage.jsx'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage.js'));
const VerifyCodePage = lazy(() => import('./pages/VerifyCodePage.js'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage.js'));
const VideoPlayerPage = lazy(() => import('./VideoPlayerPage.js'));
const MergedPodcastPlayer = lazy(() => import('./MergedPodcastPlayer.js'));
const AccountInfoPage = lazy(() => import('./panel_pages/AccountInfoPage.js'));
const SecurityPage = lazy(() => import('./panel_pages/SecurityPage.js'));
const HistoryPage = lazy(() => import('./panel_pages/HistoryPage.js'));
const AdminAccountInfoPage = lazy(() => import('./admin_pages/AdminAccountInfoPage.js'));
const AdminSecurityPage = lazy(() => import('./admin_pages/AdminSecurityPage.js'));
const AdminHistoryPage = lazy(() => import('./admin_pages/AdminHistoryPage.js'));
const AdminStatsPage = lazy(() => import('./admin_pages/AdminStatsPage.js'));
const AdminUserListPage = lazy(() => import('./admin_pages/AdminUserListPage.js'));
const ContactPage = lazy(() => import('./ContactPage.js'));
const AboutPage = lazy(() => import('./AboutPage.js'));


// Redirect user/admin to their correct dashboard
const ReelsRedirect = () => <Navigate to={`/shorts/${encodeURIComponent(useParams().jobId || '')}`} replace />;

const RoleRedirect = () => {
  const navigate = useNavigate();
  useEffect(() => {
    const user = JSON.parse(localStorage.getItem('user'));
    if (user?.role === 'admin') {
      navigate('/admin-account-info');
    } else {
      navigate('/account-info');
    }
  }, [navigate]);
  return null;
};

const AUTH_PATHS = ['/login', '/signup', '/forgot-password', '/verify-code', '/reset-password'];

// Sign-in pages are for visitors: someone already signed in goes straight to the app.
const GuestRoute = ({ children }) => {
  const user = currentUser();
  return user ? <Navigate to={homeFor(user)} replace /> : children;
};

// Signed-in app pages get the sidebar shell, About and Contact included. Signed-out
// visitors get a slim top bar on About and Contact. Only the landing
// page has a footer, and it brings its own. ProtectedRoute still owns the real access check.
const AppFrame = ({ children }) => {
  const { pathname } = useLocation();
  // A token renewed in place (laptop woke up, tab was asleep) changes who is signed in
  // without a navigation, so look again when it happens.
  const [, setSessionVersion] = useState(0);
  useEffect(() => {
    const onRenewed = () => setSessionVersion((n) => n + 1);
    window.addEventListener('vf:session-renewed', onRenewed);
    return () => window.removeEventListener('vf:session-renewed', onRenewed);
  }, []);
  const content = <main id="main-content" tabIndex={-1}>{children}</main>;
  if ((isPlatformPath(pathname) || isInfoPath(pathname)) && currentUser()) {
    return <AppShell>{content}</AppShell>;
  }
  // The landing page ships its own top bar and footer. The sign-in pages show only
  // their card: nothing to click away to in the middle of signing in.
  if (pathname === '/' || AUTH_PATHS.includes(pathname)) return content;
  return (
    <div className="vf-pub">
      <PublicHeader />
      {content}
    </div>
  );
};

const App = () => {
  const glowRef = useRef(null);

  // Written straight to the DOM so mouse movement never re-renders the app tree.
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    let frame = 0;
    const handleMouse = (e) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        glowRef.current?.style.setProperty('--glow-x', `${e.clientX}px`);
        glowRef.current?.style.setProperty('--glow-y', `${e.clientY}px`);
      });
    };
    window.addEventListener('mousemove', handleMouse, { passive: true });
    return () => {
      window.removeEventListener('mousemove', handleMouse);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <ToastProvider>
    <RateLimitNotice />
    <MotionConfig reducedMotion="user">
    <Router>
      <div className="ambient-glow" ref={glowRef} aria-hidden="true" />
      <a className="skip-link" href="#main-content">Skip to content</a>
      <AppFrame>
      <Suspense fallback={<div className="route-fallback" role="status" aria-live="polite">Loading…</div>}>
      <Routes>
        {/* PUBLIC PAGES — accessible without login */}
        <Route path="/" element={<LandingPage />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route path="/about" element={<AboutPage />} />

        {/* PROTECTED PAGES — login required */}
        <Route path="/search-by-title" element={<ProtectedRoute allowedRoles={['user', 'admin']}><SearchPage /></ProtectedRoute>} />
        <Route path="/search-by-keywords" element={<ProtectedRoute allowedRoles={['user', 'admin']}><SearchByKeywordsPage /></ProtectedRoute>} />
        <Route path="/keyword" element={<Navigate to="/search-by-keywords" replace />} />
        <Route path="/search/:query" element={<ProtectedRoute allowedRoles={['user', 'admin']}><SearchByKeywordsPage /></ProtectedRoute>} />
        <Route path="/transcript-viewer" element={<ProtectedRoute allowedRoles={['user', 'admin']}><TranscriptViewer /></ProtectedRoute>} />
        <Route path="/transcript-viewer/:videoId" element={<ProtectedRoute allowedRoles={['user', 'admin']}><TranscriptViewer /></ProtectedRoute>} />
        <Route path="/suggested-podcasts" element={<ProtectedRoute allowedRoles={['user', 'admin']}><SuggestedPodcastsPage /></ProtectedRoute>} />
        <Route path="/shorts" element={<ProtectedRoute allowedRoles={['user', 'admin']}><ReelsPage /></ProtectedRoute>} />
        <Route path="/shorts/:jobId" element={<ProtectedRoute allowedRoles={['user', 'admin']}><ReelStudioPage /></ProtectedRoute>} />
        {/* The page was called Reels; saved links keep working. */}
        <Route path="/reels" element={<Navigate to="/shorts" replace />} />
        <Route path="/reels/:jobId" element={<ReelsRedirect />} />
        <Route path="/video-player" element={<ProtectedRoute allowedRoles={['user', 'admin']}><VideoPlayerPage /></ProtectedRoute>} />
        <Route path="/video-player/:videoId" element={<ProtectedRoute allowedRoles={['user', 'admin']}><VideoPlayerPage /></ProtectedRoute>} />
        <Route path="/merged-player/:mergeId" element={<ProtectedRoute allowedRoles={['user', 'admin']}><MergedPodcastPlayer /></ProtectedRoute>} />



        {/* AUTH */}
        <Route path="/login" element={<GuestRoute><LoginPage /></GuestRoute>} />
        <Route path="/signup" element={<GuestRoute><SignupPage /></GuestRoute>} />
        <Route path="/forgot-password" element={<GuestRoute><ForgotPasswordPage /></GuestRoute>} />
        <Route path="/verify-code" element={<GuestRoute><VerifyCodePage /></GuestRoute>} />
        <Route path="/reset-password" element={<GuestRoute><ResetPasswordPage /></GuestRoute>} />

        {/* UNIVERSAL POST-LOGIN REDIRECT */}
        <Route path="/manage-account" element={<RoleRedirect />} />

        {/* USER PANEL ROUTES */}
        <Route path="/account-info" element={
          <ProtectedRoute allowedRoles={['user', 'admin']}>
            <AccountInfoPage />
          </ProtectedRoute>
        } />
        <Route path="/security" element={
          <ProtectedRoute allowedRoles={['user', 'admin']}>
            <SecurityPage />
          </ProtectedRoute>
        } />
        <Route path="/history" element={
          <ProtectedRoute allowedRoles={['user', 'admin']}>
            <HistoryPage />
          </ProtectedRoute>
        } />

        {/* ADMIN PANEL ROUTES */}
        <Route path="/admin-account-info" element={
          <ProtectedRoute allowedRoles={['admin']}>
            <AdminAccountInfoPage />
          </ProtectedRoute>
        } />
        <Route path="/admin-security" element={
          <ProtectedRoute allowedRoles={['admin']}>
            <AdminSecurityPage />
          </ProtectedRoute>
        } />
        <Route path="/admin-history" element={
          <ProtectedRoute allowedRoles={['admin']}>
            <AdminHistoryPage />
          </ProtectedRoute>
        } />
        <Route path="/admin-stats" element={
          <ProtectedRoute allowedRoles={['admin']}>
            <AdminStatsPage />
          </ProtectedRoute>
        } />
        <Route path="/admin-users" element={
          <ProtectedRoute allowedRoles={['admin']}>
            <AdminUserListPage />
          </ProtectedRoute>
        } />

        {/* UNKNOWN ROUTES */}
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
      </Suspense>
      </AppFrame>
      <AssistantWidget />
    </Router>
    </MotionConfig>
    </ToastProvider>
  );
};

export default App;
