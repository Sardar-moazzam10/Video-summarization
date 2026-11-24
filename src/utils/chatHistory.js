// Chat answers cost an embedding pass and the conversation is useful context, so it
// survives a reload. Stored per user + job, locally only; capped so it cannot grow
// without bound. Every storage call can throw (private mode, quota), so none may
// break the chat itself.
export const MAX_STORED_MESSAGES = 40;

const currentUser = () => {
  try {
    return JSON.parse(localStorage.getItem('user') || 'null')?.username || 'anonymous';
  } catch {
    return 'anonymous';
  }
};

const keyFor = (jobId) => `vf_chat:${currentUser()}:${jobId}`;

const isMessage = (m) =>
  m && typeof m === 'object' && (m.sender === 'user' || m.sender === 'assistant') && typeof m.text === 'string';

export const loadChatHistory = (jobId) => {
  if (!jobId) return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(keyFor(jobId)) || '[]');
    return Array.isArray(parsed) ? parsed.filter(isMessage).slice(-MAX_STORED_MESSAGES) : [];
  } catch {
    return [];
  }
};

export const saveChatHistory = (jobId, messages) => {
  if (!jobId) return;
  try {
    if (!messages.length) {
      localStorage.removeItem(keyFor(jobId));
      return;
    }
    localStorage.setItem(keyFor(jobId), JSON.stringify(messages.slice(-MAX_STORED_MESSAGES)));
  } catch {
    /* storage unavailable: history just won't persist */
  }
};
