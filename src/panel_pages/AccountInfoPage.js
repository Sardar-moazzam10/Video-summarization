import React, { useState, useEffect } from 'react';
import SettingsTabs from '../components/settings/SettingsTabs.jsx';
import '../components/settings/settings.css';
import { API_BASE_URL, authenticatedFetch } from '../config/api.js';
import { extractErrorMessage } from '../utils/apiError.js';
import { clearSession } from '../utils/session.js';

// Parse a response and throw the server's own message on any non-2xx, so a
// rejected request can never be reported (or acted on) as a success.
const readOrThrow = async (res, fallback) => {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(extractErrorMessage(data, fallback));
  return data;
};

const FIELDS = [
  { key: 'firstName', label: 'First name', autoComplete: 'given-name' },
  { key: 'lastName', label: 'Last name', autoComplete: 'family-name' },
  { key: 'username', label: 'Username', autoComplete: 'username', hint: 'Shown in the app and used to sign in.' },
  { key: 'email', label: 'Email', autoComplete: 'email', type: 'email', hint: 'Used for password resets.' },
];

const AccountInfoPage = () => {
  const [userData, setUserData] = useState({});
  const [saved, setSaved] = useState({});
  const [saving, setSaving] = useState(false);
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [msgType, setMsgType] = useState('success');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const stored = JSON.parse(localStorage.getItem('user')) || {};
  const username = stored.username;

  useEffect(() => {
    if (username) {
      authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user/${username}`)
        .then(res => res.json())
        .then(data => { setUserData(data); setSaved(data); })
        .catch(() => { setMessage('Failed to load user data.'); setMsgType('error'); });
    }
  }, [username]);

  const dirty = FIELDS.some(({ key }) => (userData[key] || '') !== (saved[key] || ''));
  // The server refuses an email change without the current password (resets go there).
  const emailChanged = (userData.email || '').trim().toLowerCase() !== (saved.email || '').trim().toLowerCase();

  const handleUpdate = () => {
    setSaving(true);
    authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user/update/${username}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(emailChanged ? { ...userData, currentPassword: emailPassword } : userData)
    })
      .then(res => readOrThrow(res, 'Update failed.'))
      .then(data => {
        setMessage(data.message || 'Updated successfully');
        setMsgType('success');
        setSaved(userData);
        setEmailPassword('');
        // Only adopt the username the server confirms it saved.
        if (data.newUsername && data.newUsername !== username) {
          const currentUser = JSON.parse(localStorage.getItem('user'));
          currentUser.username = data.newUsername;
          localStorage.setItem('user', JSON.stringify(currentUser));
          window.location.reload();
        }
      })
      .catch((err) => { setMessage(err.message || 'Update failed.'); setMsgType('error'); })
      .finally(() => setSaving(false));
  };

  const handleDelete = () => {
    authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user/delete/${username}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: deletePassword }),
    })
      .then(res => readOrThrow(res, 'Account deletion failed.'))
      .then(() => {
        clearSession();
        window.location.href = '/login';
      })
      .catch((err) => { setMessage(err.message || 'Account deletion failed.'); setMsgType('error'); setShowDeleteConfirm(false); setDeletePassword(''); });
  };

  const fullName = [saved.firstName, saved.lastName].filter(Boolean).join(' ') || saved.username || username || 'Your account';

  return (
    <div className="vf-set">
      <SettingsTabs />

      <div className="vf-set-grid">
        <aside className="vf-set-card vf-set-profile" aria-label="Profile summary">
          <div className="vf-set-avatar" aria-hidden="true">{fullName.charAt(0).toUpperCase()}</div>
          <p className="vf-set-name">{fullName}</p>
          {/* Username and email are in the form beside this card; they are not repeated here. */}
          <p className="vf-set-handle">{stored.role === 'admin' ? 'Administrator' : 'Creator account'}</p>
        </aside>

        <div className="vf-set-col">
          <section className="vf-set-card" aria-labelledby="vf-set-profile-h">
            <h2 id="vf-set-profile-h">Profile</h2>
            <p>Your name and how you sign in.</p>

            <div className="vf-set-form">
              {FIELDS.map(({ key, label, hint, type = 'text', autoComplete }) => (
                <div className="vf-set-field" key={key}>
                  <label htmlFor={`vf-set-${key}`}>{label}</label>
                  <div className="vf-set-input">
                    <input
                      id={`vf-set-${key}`}
                      type={type}
                      autoComplete={autoComplete}
                      value={userData[key] || ''}
                      onChange={(e) => setUserData({ ...userData, [key]: e.target.value })}
                      aria-describedby={hint ? `vf-set-${key}-hint` : undefined}
                    />
                  </div>
                  {hint && <small id={`vf-set-${key}-hint`}>{hint}</small>}
                </div>
              ))}
              {emailChanged && (
                <div className="vf-set-field">
                  <label htmlFor="vf-set-email-pw">Current password</label>
                  <div className="vf-set-input">
                    <input id="vf-set-email-pw" type="password" autoComplete="current-password"
                      value={emailPassword} onChange={(e) => setEmailPassword(e.target.value)}
                      aria-describedby="vf-set-email-pw-hint" />
                  </div>
                  <small id="vf-set-email-pw-hint">Needed to change your email.</small>
                </div>
              )}
            </div>

            <div className="vf-set-actions">
              <button type="button" className="vf-set-btn" onClick={handleUpdate} disabled={!dirty || saving || (emailChanged && !emailPassword)}>
                Save Changes
              </button>
              {dirty && !saving && (
                <button type="button" className="vf-set-btn vf-set-btn--ghost" onClick={() => { setUserData(saved); setEmailPassword(''); setMessage(''); }}>
                  Discard
                </button>
              )}
              {!dirty && <span className="vf-set-hint">No unsaved changes</span>}
            </div>

            {message && (
              <p className={`vf-set-msg ${msgType === 'error' ? 'is-error' : 'is-ok'}`} role={msgType === 'error' ? 'alert' : 'status'}>
                {message}
              </p>
            )}
          </section>

          <section className="vf-set-card vf-set-danger" aria-labelledby="vf-set-danger-h">
            <div className="vf-set-row">
              <div>
                <h2 id="vf-set-danger-h">Delete account</h2>
                <p>Removes your account, summaries and history for good. This cannot be undone.</p>
              </div>
              {!showDeleteConfirm && (
                <button type="button" className="vf-set-btn vf-set-btn--danger" onClick={() => setShowDeleteConfirm(true)}>
                  Delete My Account
                </button>
              )}
            </div>

            {showDeleteConfirm && (
              <div className="vf-set-confirm">
                <p>This will permanently delete your account and all data. This cannot be undone.</p>
                <div className="vf-set-field">
                  <label htmlFor="vf-set-reason">Why are you leaving? (optional)</label>
                  <select id="vf-set-reason" className="vf-set-select" value={reason} onChange={(e) => setReason(e.target.value)}>
                    <option value="">Prefer not to say</option>
                    <option value="privacy">Privacy concerns</option>
                    <option value="not-useful">Not useful for me</option>
                    <option value="temporary">Temporary account</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div className="vf-set-field">
                  <label htmlFor="vf-set-delete-pw">Confirm with your password</label>
                  <div className="vf-set-input">
                    <input id="vf-set-delete-pw" type="password" autoComplete="current-password"
                      value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} />
                  </div>
                </div>
                <div className="vf-set-actions" style={{ marginTop: 0 }}>
                  <button type="button" className="vf-set-btn vf-set-btn--danger" onClick={handleDelete} disabled={!deletePassword}>
                    Yes, Delete My Account
                  </button>
                  <button type="button" className="vf-set-btn vf-set-btn--ghost" onClick={() => { setShowDeleteConfirm(false); setDeletePassword(''); }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};

export default AccountInfoPage;
