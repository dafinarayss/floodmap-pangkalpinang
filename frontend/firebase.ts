import { initializeApp } from 'firebase/app';
import { type Auth, getAuth, GoogleAuthProvider } from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';

function isConfigured(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('remixed-project-id');
}

let authInstance: Auth | null = null;

if (isConfigured(firebaseConfig?.apiKey) && isConfigured(firebaseConfig?.projectId)) {
  try {
    const app = initializeApp(firebaseConfig);
    authInstance = getAuth(app);
  } catch (error) {
    console.error('Failed to initialize Firebase Auth client:', error);
    authInstance = null;
  }
}

export const auth = authInstance;
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });
