import React from 'react';
import ReactDOM from 'react-dom/client';
// Bundled with the app (not loaded from Google) so the font is there with no internet.
import '@fontsource/inter/300.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/800.css';
import './index.css';
import App from './App.js'; // Add .js extension
import reportWebVitals from './reportWebVitals.js'; // Add .js extension
import axios from 'axios';
import { installAxiosAuth } from './utils/axiosAuth.js';
import { clearSession, clearTabWorkingState } from './utils/session.js';
import { ensureSession, startSessionKeepAlive } from './utils/sessionRefresh.js';

// Every axios call carries the current token, refreshes it once on a 401 and reports 429s.
installAxiosAuth(axios);

const root = ReactDOM.createRoot(document.getElementById('root'));
const render = () => root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// A tab reopened after sleep has an expired access token but a live refresh token:
// renew it before the first render so the route guard does not treat the user as signed out.
ensureSession().catch(() => {}).finally(() => {
  render();
  startSessionKeepAlive(() => {
    clearSession();
    if (!window.location.pathname.startsWith('/login')) window.location.href = '/login?expired=1';
  }, {
    onSignedOutElsewhere: () => {
      clearSession();
      if (!window.location.pathname.startsWith('/login')) window.location.href = '/login';
    },
    // The new account is already signed in; only this tab's leftovers go.
    onUserChanged: () => {
      clearTabWorkingState();
      window.location.reload();
    },
  });
});

reportWebVitals();
