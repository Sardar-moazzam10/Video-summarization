// Kept apart from api.js so session code can use it without a circular import.
export const API_BASE_URL = process.env.REACT_APP_API_URL || 'http://localhost:8000';
