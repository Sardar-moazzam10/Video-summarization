import React, { useState, useEffect } from 'react';
import SettingsTabs from '../components/settings/SettingsTabs.jsx';
import { useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import './AdminPanelStyles.css';
import { API_BASE_URL, authenticatedFetch } from '../config/api.js';
import { extractErrorMessage } from '../utils/apiError.js';
import { clearSession } from '../utils/session.js';

const sidebarLinks = [
  { path: '/admin-account-info', label: 'Account Info', icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg> },
  { path: '/admin-security', label: 'Security', icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg> },
  { path: '/admin-history', label: 'History', icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg> },
  { path: '/admin-stats', label: 'Platform Stats', icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg> },
  { path: '/admin-users', label: 'Manage Users', icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg> },
];

const AdminAccountInfoPage = () => {
  const [userData, setUserData] = useState({});
  const [savedEmail, setSavedEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [msgType, setMsgType] = useState('success');
  const username = JSON.parse(localStorage.getItem('user'))?.username;
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (username) {
      authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user/${username}`)
        .then(res => res.json())
        .then(data => { setUserData(data); setSavedEmail(data.email || ''); })
        .catch(() => { setMessage('Failed to load user data.'); setMsgType('error'); });
    }
  }, [username]);

  // The server refuses an email change without the current password (resets go there).
  const emailChanged = (userData.email || '').trim().toLowerCase() !== savedEmail.trim().toLowerCase();

  const handleUpdate = () => {
    authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user/update/${username}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(emailChanged ? { ...userData, currentPassword: emailPassword } : userData)
    })
      .then(async (res) => {
        // A rejected update (e.g. 409 username taken) must not read as success.
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(extractErrorMessage(data, 'Update failed.'));
        return data;
      })
      .then(data => {
        setMessage(data.message || 'Updated successfully');
        setMsgType('success');
        setSavedEmail(userData.email || '');
        setEmailPassword('');
        if (data.newUsername && data.newUsername !== username) {
          const currentUser = JSON.parse(localStorage.getItem('user'));
          currentUser.username = data.newUsername;
          localStorage.setItem('user', JSON.stringify(currentUser));
          window.location.reload();
        }
      })
      .catch((err) => { setMessage(err.message || 'Update failed.'); setMsgType('error'); });
  };

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');

  const handleDelete = () => {
    authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user/delete/${username}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: deletePassword }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        // Only a confirmed delete may end the session; a refused one (wrong password,
        // last admin) must leave the admin signed in and say why.
        if (!res.ok) throw new Error(extractErrorMessage(data, 'Account deletion failed.'));
        clearSession();
        window.location.href = '/login';
      })
      .catch((err) => { setMessage(err.message || 'Account deletion failed.'); setMsgType('error'); setShowDeleteConfirm(false); setDeletePassword(''); });
  };

  return (
    <div className="admin-page">
      <div className="admin-bg-gradient" />

      <div className="admin-layout">
        <aside className="admin-sidebar">
          <div className="admin-sidebar-header">
            <div className="admin-sidebar-avatar">
              {(userData.firstName || 'A').charAt(0).toUpperCase()}
            </div>
            <div className="admin-sidebar-info">
              <p className="admin-sidebar-name">{userData.firstName} {userData.lastName}</p>
              <p className="admin-sidebar-role">Admin</p>
            </div>
          </div>

          <nav className="admin-sidebar-nav">
            {sidebarLinks.map((link) => (
              <button
                key={link.path}
                className={`admin-sidebar-link ${location.pathname === link.path ? 'admin-sidebar-link-active' : ''}`}
                onClick={() => navigate(link.path)}
              >
                {link.icon}
                {link.label}
              </button>
            ))}
          </nav>
        </aside>

        <div className="admin-main">
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3 }}
          >
            <SettingsTabs admin />
            <h2 className="admin-heading">Account information</h2>
            <p className="admin-subheading">Update your admin profile details</p>

            <div className="admin-card">
              <div className="admin-form-grid">
                <div className="admin-field">
                  <label className="admin-label">First Name</label>
                  <input
                    className="admin-input"
                    value={userData.firstName || ''}
                    onChange={(e) => setUserData({ ...userData, firstName: e.target.value })}
                    placeholder="First Name"
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label">Last Name</label>
                  <input
                    className="admin-input"
                    value={userData.lastName || ''}
                    onChange={(e) => setUserData({ ...userData, lastName: e.target.value })}
                    placeholder="Last Name"
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label">Username</label>
                  <input
                    className="admin-input"
                    value={userData.username || ''}
                    onChange={(e) => setUserData({ ...userData, username: e.target.value })}
                    placeholder="Username"
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label">Email</label>
                  <input
                    className="admin-input"
                    value={userData.email || ''}
                    onChange={(e) => setUserData({ ...userData, email: e.target.value })}
                    placeholder="Email"
                  />
                </div>
                {emailChanged && (
                  <div className="admin-field">
                    <label className="admin-label" htmlFor="admin-email-pw">Current password (needed to change your email)</label>
                    <input
                      id="admin-email-pw"
                      className="admin-input"
                      type="password"
                      autoComplete="current-password"
                      value={emailPassword}
                      onChange={(e) => setEmailPassword(e.target.value)}
                    />
                  </div>
                )}
              </div>

              <button className="admin-btn-primary" onClick={handleUpdate} disabled={emailChanged && !emailPassword}>
                Save Changes
              </button>

              {message && (
                <div className={`admin-message ${msgType === 'error' ? 'admin-message-error' : 'admin-message-success'}`}>
                  {message}
                </div>
              )}
            </div>

            <div className="admin-card admin-card-danger">
              <h3 className="admin-danger-title">Danger Zone</h3>
              <p className="admin-danger-desc">Once you delete your account, there is no going back.</p>

              <select
                aria-label="Reason for deleting account"
                className="admin-select"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                style={{ marginBottom: '16px' }}
              >
                <option value="">Reason for leaving (optional)</option>
                <option value="privacy">Privacy concerns</option>
                <option value="not-useful">Not useful for me</option>
                <option value="temporary">Temporary account</option>
                <option value="other">Other</option>
              </select>

              <AnimatePresence mode="wait">
                {showDeleteConfirm ? (
                  <motion.div
                    key="confirm"
                    className="admin-confirm-box"
                    initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}>
                    <p className="admin-confirm-text">
                      This will permanently delete your account and all data. This cannot be undone.
                    </p>
                    <input className="admin-input" style={{ marginBottom: 12 }} type="password" autoComplete="current-password" placeholder="Confirm with your password"
                      aria-label="Confirm with your password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} />
                    <div className="admin-confirm-actions">
                      <button className="admin-btn-danger" onClick={handleDelete} disabled={!deletePassword}>
                        Yes, Delete My Account
                      </button>
                      <button className="admin-btn-secondary" onClick={() => { setShowDeleteConfirm(false); setDeletePassword(''); }}>
                        Cancel
                      </button>
                    </div>
                  </motion.div>
                ) : (
                  <button key="delete" className="admin-btn-danger" onClick={() => setShowDeleteConfirm(true)} style={{ width: '100%' }}>
                    Delete My Account
                  </button>
                )}
              </AnimatePresence>
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  );
};

export default AdminAccountInfoPage;
