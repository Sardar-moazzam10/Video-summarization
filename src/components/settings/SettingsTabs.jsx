import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import ShellIcon from '../../shell/ShellIcon.jsx';
import './settings-tabs.css';

const TABS = {
  user: [
    { to: '/account-info', label: 'Account', icon: 'user' },
    { to: '/security', label: 'Security', icon: 'lock' },
  ],
  admin: [
    { to: '/admin-account-info', label: 'Account', icon: 'user' },
    { to: '/admin-security', label: 'Security', icon: 'lock' },
  ],
};

/** Settings header with a horizontal tab strip. Each tab is still its own route, so deep links keep working. */
export default function SettingsTabs({ admin = false }) {
  const { pathname } = useLocation();
  return (
    <header className="vf-set-head">
      <h1>Settings</h1>
      <p>Manage your profile and keep your account secure.</p>
      <nav className="vf-set-tabs" aria-label="Settings sections">
        {TABS[admin ? 'admin' : 'user'].map((tab) => {
          const on = pathname === tab.to;
          return (
            <Link key={tab.to} to={tab.to} className={`vf-set-tab${on ? ' is-on' : ''}`} aria-current={on ? 'page' : undefined}>
              <ShellIcon name={tab.icon} size={16} />{tab.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
