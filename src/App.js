import React, { Suspense, lazy, useEffect, useRef } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import './App.css';
import PublicHeader from './components/site/PublicHeader.jsx';
import SiteFooter from './components/site/SiteFooter.jsx';
import LandingPage from './landing/LandingPage.jsx';
import LoginPage from './pages/LoginPage.js';
import SignupPage from './pages/SignupPage.js';

import AppShell from './shell/AppShell.jsx';
import { isInfoPath, isPlatformPath, readStoredUser } from './shell/shellConfig.js';
import ProtectedRoute from './ProtectedRoute.js';
import AssistantWidget from './AssistantWidget.js';
import { MotionConfig } from 'framer-motion';
import { ToastProvider } from './context/ToastContext.jsx';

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

// Signed-in app pages get the sidebar shell, About and Contact included. The landing
// page, auth pages and signed-out visitors keep the public top bar and footer. ProtectedRoute still owns the real access check.
const AppFrame = ({ children }) => {
  const { pathname } = useLocation();
  const content = <main id="main-content" tabIndex={-1}>{children}</main>;
  if ((isPlatformPath(pathname) || isInfoPath(pathname)) && readStoredUser()) {
    return <AppShell>{content}<SiteFooter /></AppShell>;
  }
  // The landing page ships its own top bar and footer.
  if (pathname === '/') return content;
  return (
    <div className="vf-pub">
      <PublicHeader />
      {content}
      <SiteFooter />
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
        <Route path="/reels" element={<ProtectedRoute allowedRoles={['user', 'admin']}><ReelsPage /></ProtectedRoute>} />
        <Route path="/reels/:jobId" element={<ProtectedRoute allowedRoles={['user', 'admin']}><ReelStudioPage /></ProtectedRoute>} />
        <Route path="/video-player" element={<ProtectedRoute allowedRoles={['user', 'admin']}><VideoPlayerPage /></ProtectedRoute>} />
        <Route path="/video-player/:videoId" element={<ProtectedRoute allowedRoles={['user', 'admin']}><VideoPlayerPage /></ProtectedRoute>} />
        <Route path="/merged-player/:mergeId" element={<ProtectedRoute allowedRoles={['user', 'admin']}><MergedPodcastPlayer /></ProtectedRoute>} />



        {/* AUTH */}
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/verify-code" element={<VerifyCodePage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />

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
