import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { verifyLocalSessionToken } from '../lib/local-auth.ts';
import { getAuthMode } from '../lib/runtime-mode.ts';
import {
  DomainError,
  getLocalUserById,
  type OfficerRequestStatus,
  syncFirebaseUser,
  type UserRole,
} from '../db/data-store.ts';

export interface DbUserProfile {
  userId: number;
  uid: string;
  fullName: string;
  email: string;
  phoneNumber: string | null;
  role: UserRole;
  officerRequestStatus: OfficerRequestStatus;
  officerRequestNote: string | null;
  officerRequestedAt: Date | null;
}

export interface AuthRequest extends Request {
  firebaseUser?: DecodedIdToken;
  dbUser?: DbUserProfile;
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ message: 'Sesi tidak ditemukan. Silakan masuk terlebih dahulu.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ message: 'Token autentikasi kosong.' });
    return;
  }

  if (getAuthMode() === 'local') {
    const payload = verifyLocalSessionToken(token);
    if (!payload) {
      res.status(401).json({ message: 'Sesi masuk tidak valid atau sudah berakhir. Silakan masuk ulang.' });
      return;
    }
    try {
      const savedUser = await getLocalUserById(payload.sub);
      if (!savedUser) {
        res.status(401).json({ message: 'Akun tidak ditemukan. Silakan masuk ulang.' });
        return;
      }
      req.dbUser = savedUser;
      next();
    } catch (error) {
      if (error instanceof DomainError) {
        res.status(error.statusCode).json({ message: error.message });
        return;
      }
      console.error('Local auth lookup failed:', error);
      res.status(500).json({ message: 'Gagal memverifikasi sesi masuk.' });
    }
    return;
  }

  if (!adminAuth) {
    res.status(503).json({ message: 'Konfigurasi autentikasi Google belum tersedia di server ini.' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email) {
      res.status(401).json({ message: 'Akun Google tidak memiliki alamat email.' });
      return;
    }

    const savedUser = await syncFirebaseUser({
      uid: decoded.uid,
      email: decoded.email,
      emailVerified: Boolean(decoded.email_verified),
      fullName: typeof decoded.name === 'string' && decoded.name.trim() ? decoded.name : decoded.email,
      phoneNumber: typeof decoded.phone_number === 'string' ? decoded.phone_number : null,
    });

    req.firebaseUser = decoded;
    req.dbUser = {
      userId: savedUser.userId,
      uid: savedUser.uid,
      fullName: savedUser.fullName,
      email: savedUser.email,
      phoneNumber: savedUser.phoneNumber,
      role: savedUser.role,
      officerRequestStatus: savedUser.officerRequestStatus,
      officerRequestNote: savedUser.officerRequestNote,
      officerRequestedAt: savedUser.officerRequestedAt,
    };
    next();
  } catch (error) {
    if (error instanceof DomainError) {
      res.status(error.statusCode).json({ message: error.message });
      return;
    }
    console.error('Firebase token verification failed:', error);
    res.status(401).json({ message: 'Sesi masuk tidak valid atau sudah berakhir. Silakan masuk ulang.' });
  }
}

export function requireRole(allowedRoles: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.dbUser) {
      res.status(401).json({ message: 'Autentikasi diperlukan.' });
      return;
    }
    if (!allowedRoles.includes(req.dbUser.role)) {
      res.status(403).json({ message: 'Anda tidak memiliki hak akses untuk tindakan ini.' });
      return;
    }
    next();
  };
}
