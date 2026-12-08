import axios from 'axios';
import { auth } from './firebase.ts';

let memoryToken = '';
let currentAuthMode = 'firebase';

export function setMemoryAuthToken(token) {
  memoryToken = token || '';
}

export function setApiAuthMode(mode) {
  currentAuthMode = mode === 'local' ? 'local' : 'firebase';
}

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
});

api.interceptors.request.use(async (config) => {
  const token =
    currentAuthMode === 'local'
      ? memoryToken
      : auth?.currentUser
        ? await auth.currentUser.getIdToken()
        : memoryToken;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export default api;
