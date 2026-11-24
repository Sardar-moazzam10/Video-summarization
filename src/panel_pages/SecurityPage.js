import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import SettingsTabs from '../components/settings/SettingsTabs.jsx';
import ShellIcon from '../shell/ShellIcon.jsx';
import '../components/settings/settings.css';
import { API_BASE_URL, authenticatedFetch } from '../config/api.js';

const MIN_PASSWORD_LENGTH = 6;

const SecurityPage = () => {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showOld, setShowOld] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [msgType, setMsgType] = useState('success');
  const navigate = useNavigate();
  const username = JSON.parse(localStorage.getItem('user'))?.username;

  const longEnough = newPassword.length >= MIN_PASSWORD_LENGTH;
  const matches = confirmPassword.length > 0 && newPassword === confirmPassword;

  const handleUpdate = (event) => {
    event.preventDefault();
    if (!oldPassword || !newPassword) {
      setMessage('Please fill in both fields.');
      setMsgType('error');
      return;
    }
    if (!longEnough) {
      setMessage(`New password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      setMsgType('error');
      return;
    }
    if (newPassword !== confirmPassword) {
      setMessage('New passwords do not match.');
      setMsgType('error');
      return;
    }

    setSaving(true);
    authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user/update-password/${username}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword, newPassword }),
    })
      .then(res => res.json())
      .then(data => {
        setMessage(data.message || 'Password updated successfully');
        setMsgType(data.success === false ? 'error' : 'success');
        if (data.success !== false) {
          setOldPassword('');
          setNewPassword('');
          setConfirmPassword('');
        }
      })
      .catch(() => { setMessage('Password update failed.'); setMsgType('error'); })
      .finally(() => setSaving(false));
  };

  return (
    <div className="vf-set">
      <SettingsTabs />

      <div className="vf-set-grid vf-set-grid--wide-first">
        <section className="vf-set-card" aria-labelledby="vf-set-pw-h">
          <h2 id="vf-set-pw-h">Change password</h2>
          <p>Enter your current password, then choose a new one.</p>

          <form className="vf-set-form vf-set-form--stack" onSubmit={handleUpdate} noValidate>
            <div className="vf-set-field">
              <label htmlFor="vf-set-old">Current password</label>
              <div className="vf-set-input vf-set-input--reveal">
                <input id="vf-set-old" type={showOld ? 'text' : 'password'} autoComplete="current-password"
                  value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} />
                <button type="button" className="vf-set-reveal" aria-label={showOld ? 'Hide current password' : 'Show current password'}
                  onClick={() => setShowOld(!showOld)}>{showOld ? 'Hide' : 'Show'}</button>
              </div>
            </div>

            <div className="vf-set-field">
              <label htmlFor="vf-set-new">New password</label>
              <div className="vf-set-input vf-set-input--reveal">
                <input id="vf-set-new" type={showNew ? 'text' : 'password'} autoComplete="new-password"
                  value={newPassword} onChange={(e) => setNewPassword(e.target.value)} aria-describedby="vf-set-new-hint" />
                <button type="button" className="vf-set-reveal" aria-label={showNew ? 'Hide new password' : 'Show new password'}
                  onClick={() => setShowNew(!showNew)}>{showNew ? 'Hide' : 'Show'}</button>
              </div>
              <small id="vf-set-new-hint" className={newPassword ? (longEnough ? 'is-good' : 'is-bad') : ''}>
                {newPassword && longEnough ? 'Long enough' : `At least ${MIN_PASSWORD_LENGTH} characters`}
              </small>
            </div>

            <div className="vf-set-field">
              <label htmlFor="vf-set-confirm">Confirm new password</label>
              <div className="vf-set-input">
                <input id="vf-set-confirm" type={showNew ? 'text' : 'password'} autoComplete="new-password"
                  value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} aria-describedby="vf-set-confirm-hint" />
              </div>
              <small id="vf-set-confirm-hint" className={confirmPassword ? (matches ? 'is-good' : 'is-bad') : ''}>
                {confirmPassword ? (matches ? 'Passwords match' : 'Passwords do not match yet') : 'Type the new password again'}
              </small>
            </div>

            <div className="vf-set-actions" style={{ marginTop: 6 }}>
              <button type="submit" className="vf-set-btn" disabled={saving}>Update Password</button>
            </div>
          </form>

          {message && (
            <p className={`vf-set-msg ${msgType === 'error' ? 'is-error' : 'is-ok'}`} role={msgType === 'error' ? 'alert' : 'status'}>
              {message}
            </p>
          )}
        </section>

        <div className="vf-set-col">
          <section className="vf-set-card" aria-labelledby="vf-set-reset-h">
            <h2 id="vf-set-reset-h">Forgot your password?</h2>
            <p>If you can’t remember the current one, reset it with a code sent to your email.</p>
            <button type="button" className="vf-set-btn vf-set-btn--ghost" onClick={() => navigate('/forgot-password')}>
              Reset via Email
            </button>
          </section>

          <section className="vf-set-card" aria-labelledby="vf-set-tips-h">
            <h2 id="vf-set-tips-h">Keep your account safe</h2>
            <p>Three habits that matter most.</p>
            <ul className="vf-set-tips">
              <li><ShellIcon name="lock" size={16} /><span>Use a password you don’t use anywhere else.</span></li>
              <li><ShellIcon name="shield" size={16} /><span>Longer is stronger: a short phrase beats a short word.</span></li>
              <li><ShellIcon name="out" size={16} /><span>Log out when you finish on a shared computer.</span></li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
};

export default SecurityPage;
