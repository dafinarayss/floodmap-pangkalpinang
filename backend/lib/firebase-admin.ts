import { getApps, initializeApp } from 'firebase-admin/app';
import { type Auth, getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const projectId = typeof firebaseConfig?.projectId === 'string' ? firebaseConfig.projectId.trim() : '';

let authInstance: Auth | null = null;
if (projectId) {
  if (!getApps().length) {
    initializeApp({ projectId });
  }
  authInstance = getAuth();
}

export const adminAuth = authInstance;
