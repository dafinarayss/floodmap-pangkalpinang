import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  authenticateLocalUser,
  createDistrict,
  createEvacuationPoint,
  createFloodReport,
  createFloodZone,
  deleteDistrict,
  deleteEvacuationPoint,
  deleteFloodZone,
  DomainError,
  type FacilityType,
  getPublicMapData,
  getSpatialExportData,
  getStaffDashboardSummary,
  hasAnyAdminLocal,
  listAllUsers,
  listReportsForUser,
  registerLocalUser,
  type ReportStatus,
  reviewOfficerRequest,
  type RiskLevel,
  submitOfficerRequest,
  syncFirebaseUser,
  updateDistrict,
  updateEvacuationPoint,
  updateFloodReportStatus,
  updateFloodZone,
  updateUserRole,
  type UserRole,
} from './db/data-store.ts';
import { isValidCoordinate, validateGeoJsonPolygon } from './lib/geo.ts';
import { signLocalSessionToken } from './lib/local-auth.ts';
import { buildPhpMyAdminSql } from './lib/mysql-export.ts';
import { getAuthMode, getDbClientMode, getMysqlConfig } from './lib/runtime-mode.ts';
import { type AuthRequest, requireAuth, requireRole } from './middleware/auth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_ROLES = new Set<UserRole>(['CITIZEN', 'OFFICER', 'ADMIN']);
const ALLOWED_RISK_LEVELS = new Set<RiskLevel>(['LOW', 'MEDIUM', 'HIGH']);
const ALLOWED_FACILITY_TYPES = new Set<FacilityType>([
  'SCHOOL',
  'WORSHIP_PLACE',
  'GOV_BUILDING',
  'FIELD',
  'OTHER',
]);
const ALLOWED_REPORT_STATUSES = new Set<ReportStatus>([
  'PENDING',
  'VERIFIED',
  'REJECTED',
  'RESOLVED',
]);

function parsePositiveInt(raw: unknown): number | null {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0 || num > 2_147_483_647) {
    return null;
  }
  return num;
}

function sendError(res: Response, error: unknown, fallback = 'Terjadi kesalahan pada server.') {
  if (error instanceof DomainError) {
    res.status(error.statusCode).json({ message: error.message });
    return;
  }
  console.error('Unhandled API error:', error);
  res.status(500).json({ message: fallback });
}

async function createServer() {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';

  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
      frameguard: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { message: 'Terlalu banyak permintaan. Coba beberapa saat lagi.' },
  });

  const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { message: 'Terlalu banyak perubahan data. Coba beberapa saat lagi.' },
  });

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Terlalu banyak percobaan masuk. Coba beberapa menit lagi.' },
  });

  const api = express.Router();
  api.use(apiLimiter);

  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function formatAuthUser(user: {
    userId: number;
    uid: string;
    fullName: string;
    email: string;
    phoneNumber: string | null;
    role: UserRole;
    officerRequestStatus: string;
    officerRequestNote: string | null;
    officerRequestedAt: Date | null;
  }) {
    return {
      id: user.userId,
      uid: user.uid,
      name: user.fullName,
      email: user.email,
      phoneNumber: user.phoneNumber,
      role: user.role,
      officerRequestStatus: user.officerRequestStatus,
      officerRequestNote: user.officerRequestNote,
      officerRequestedAt: user.officerRequestedAt ? user.officerRequestedAt.toISOString() : null,
    };
  }

  api.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true, dbClient: getDbClientMode(), authMode: getAuthMode() });
  });

  api.get('/auth/config', async (_req: Request, res: Response) => {
    const authMode = getAuthMode();
    const dbClient = getDbClientMode();
    if (authMode === 'local') {
      try {
        const hasAdmin = await hasAnyAdminLocal();
        res.json({ authMode, dbClient, hasAdmin });
      } catch {
        res.json({ authMode, dbClient, hasAdmin: false });
      }
      return;
    }
    res.json({ authMode, dbClient, hasAdmin: true });
  });

  api.post('/auth/register', authLimiter, async (req: Request, res: Response) => {
    if (getAuthMode() !== 'local') {
      res.status(404).json({ message: 'Pendaftaran email/password hanya aktif di mode lokal Laragon.' });
      return;
    }
    try {
      const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const rawPhone = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber.trim() : '';

      if (fullName.length < 2 || fullName.length > 100) {
        res.status(400).json({ message: 'Nama lengkap wajib diisi (2–100 karakter).' });
        return;
      }
      if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
        res.status(400).json({ message: 'Format alamat email tidak valid.' });
        return;
      }
      if (password.length < 8 || password.length > 128) {
        res.status(400).json({ message: 'Password minimal 8 karakter (maksimal 128 karakter).' });
        return;
      }
      if (rawPhone && !/^[0-9+\-\s()]{6,30}$/.test(rawPhone)) {
        res.status(400).json({ message: 'Format nomor telepon tidak valid.' });
        return;
      }

      const saved = await registerLocalUser({
        fullName,
        email,
        password,
        phoneNumber: rawPhone || null,
      });
      const token = signLocalSessionToken(saved.userId);
      res.status(201).json({ token, user: formatAuthUser(saved) });
    } catch (error) {
      sendError(res, error, 'Gagal mendaftarkan akun.');
    }
  });

  api.post('/auth/login', authLimiter, async (req: Request, res: Response) => {
    if (getAuthMode() !== 'local') {
      res.status(404).json({ message: 'Login email/password hanya aktif di mode lokal Laragon.' });
      return;
    }
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!email || email.length > 254 || !EMAIL_REGEX.test(email) || !password || password.length > 128) {
        res.status(400).json({ message: 'Masukkan email dan password yang valid.' });
        return;
      }

      const saved = await authenticateLocalUser(email, password);
      const token = signLocalSessionToken(saved.userId);
      res.json({ token, user: formatAuthUser(saved) });
    } catch (error) {
      sendError(res, error, 'Email atau password salah.');
    }
  });

  api.get('/map', async (_req: Request, res: Response) => {
    try {
      const payload = await getPublicMapData();
      res.json(payload);
    } catch (error) {
      sendError(res, error, 'Data peta gagal dimuat.');
    }
  });

  api.get('/auth/me', requireAuth, (req: AuthRequest, res: Response) => {
    res.json(formatAuthUser(req.dbUser!));
  });

  api.post('/auth/session', writeLimiter, requireAuth, async (req: AuthRequest, res: Response) => {
    if (getAuthMode() === 'local') {
      res.json({ user: formatAuthUser(req.dbUser!) });
      return;
    }
    try {
      const decoded = req.firebaseUser!;
      const rawPhone = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber.trim() : '';
      if (rawPhone && !/^[0-9+\-\s()]{6,30}$/.test(rawPhone)) {
        res.status(400).json({ message: 'Format nomor telepon tidak valid.' });
        return;
      }

      const saved = await syncFirebaseUser({
        uid: decoded.uid,
        email: decoded.email!,
        emailVerified: Boolean(decoded.email_verified),
        fullName:
          typeof decoded.name === 'string' && decoded.name.trim()
            ? decoded.name
            : req.dbUser!.fullName,
        phoneNumber: rawPhone || null,
      });

      res.json({ user: formatAuthUser(saved) });
    } catch (error) {
      sendError(res, error, 'Gagal memulai sesi masuk.');
    }
  });

  api.post('/officer-requests', writeLimiter, requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const user = req.dbUser!;
      const rawNote = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
      if (rawNote.length > 200) {
        res.status(400).json({ message: 'Catatan pengajuan maksimal 200 karakter.' });
        return;
      }
      const updated = await submitOfficerRequest(user.userId, rawNote || null);
      res.status(201).json(updated);
    } catch (error) {
      sendError(res, error, 'Gagal mengirim pengajuan Officer.');
    }
  });

  api.get('/reports', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const user = req.dbUser!;
      const isStaff = user.role === 'ADMIN' || user.role === 'OFFICER';
      const rows = await listReportsForUser(user.userId, isStaff);
      res.json(rows);
    } catch (error) {
      sendError(res, error, 'Gagal memuat laporan.');
    }
  });

  api.post('/reports', writeLimiter, requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const user = req.dbUser!;
      const waterLevelCm = Number(req.body?.waterLevelCm);
      const description =
        typeof req.body?.description === 'string' ? req.body.description.trim() : '';
      const lat = Number(req.body?.location?.lat);
      const lng = Number(req.body?.location?.lng);

      if (!Number.isInteger(waterLevelCm) || waterLevelCm < 1 || waterLevelCm > 1000) {
        res.status(400).json({ message: 'Ketinggian air harus berupa angka bulat antara 1 hingga 1000 cm.' });
        return;
      }
      if (description.length < 8 || description.length > 255) {
        res.status(400).json({ message: 'Deskripsi kejadian harus berisi 8 hingga 255 karakter.' });
        return;
      }
      if (!isValidCoordinate(lat, lng)) {
        res.status(400).json({ message: 'Koordinat lokasi laporan tidak valid.' });
        return;
      }

      const created = await createFloodReport({
        userId: user.userId,
        waterLevelCm,
        description,
        lat,
        lng,
      });
      res.status(201).json(created);
    } catch (error) {
      sendError(res, error, 'Laporan gagal dikirim.');
    }
  });

  api.patch(
    '/reports/:id/status',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN', 'OFFICER']),
    async (req: AuthRequest, res: Response) => {
      try {
        const reportId = parsePositiveInt(req.params.id);
        const status = req.body?.status as ReportStatus;
        if (!reportId) {
          res.status(400).json({ message: 'ID laporan tidak valid.' });
          return;
        }
        if (!ALLOWED_REPORT_STATUSES.has(status)) {
          res.status(400).json({ message: 'Status laporan tidak valid.' });
          return;
        }
        const updated = await updateFloodReportStatus(reportId, status);
        res.json(updated);
      } catch (error) {
        sendError(res, error, 'Gagal memperbarui status laporan.');
      }
    },
  );

  api.get(
    '/dashboard',
    requireAuth,
    requireRole(['ADMIN', 'OFFICER']),
    async (_req: AuthRequest, res: Response) => {
      try {
        const summary = await getStaffDashboardSummary();
        res.json(summary);
      } catch (error) {
        sendError(res, error, 'Gagal memuat ringkasan dashboard.');
      }
    },
  );

  api.get(
    '/users',
    requireAuth,
    requireRole(['ADMIN']),
    async (_req: AuthRequest, res: Response) => {
      try {
        const rows = await listAllUsers();
        res.json(rows);
      } catch (error) {
        sendError(res, error, 'Gagal memuat daftar pengguna.');
      }
    },
  );

  api.patch(
    '/users/:id/role',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const targetUserId = parsePositiveInt(req.params.id);
        const role = req.body?.role as UserRole;
        if (!targetUserId) {
          res.status(400).json({ message: 'ID pengguna tidak valid.' });
          return;
        }
        if (!ALLOWED_ROLES.has(role)) {
          res.status(400).json({ message: 'Peran pengguna tidak valid.' });
          return;
        }
        if (targetUserId === req.dbUser!.userId) {
          res.status(400).json({ message: 'Anda tidak dapat mengubah hak akses akun sendiri.' });
          return;
        }
        const updated = await updateUserRole(targetUserId, role);
        res.json(updated);
      } catch (error) {
        sendError(res, error, 'Gagal memperbarui hak akses.');
      }
    },
  );

  api.patch(
    '/users/:id/officer-request',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const targetUserId = parsePositiveInt(req.params.id);
        const action = req.body?.action;
        if (!targetUserId) {
          res.status(400).json({ message: 'ID pengguna tidak valid.' });
          return;
        }
        if (action !== 'APPROVE' && action !== 'REJECT') {
          res.status(400).json({ message: 'Tindakan harus APPROVE atau REJECT.' });
          return;
        }
        if (targetUserId === req.dbUser!.userId) {
          res.status(400).json({ message: 'Anda tidak dapat memproses akun sendiri.' });
          return;
        }
        const updated = await reviewOfficerRequest(targetUserId, action);
        res.json(updated);
      } catch (error) {
        sendError(res, error, 'Gagal memproses pengajuan Officer.');
      }
    },
  );

  api.get(
    '/export/phpmyadmin-sql',
    requireAuth,
    requireRole(['ADMIN']),
    async (_req: AuthRequest, res: Response) => {
      try {
        const spatial = await getSpatialExportData();
        const sql = buildPhpMyAdminSql(spatial);
        res.setHeader('Content-Type', 'application/sql; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="floodmap_pangkalpinang_phpmyadmin.sql"',
        );
        res.setHeader('Cache-Control', 'no-store');
        res.send(sql);
      } catch (error) {
        sendError(res, error, 'Gagal mengekspor file SQL phpMyAdmin.');
      }
    },
  );

  api.post(
    '/districts',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const districtName =
          typeof req.body?.districtName === 'string' ? req.body.districtName.trim() : '';
        if (!districtName || districtName.length > 100) {
          res.status(400).json({ message: 'Nama kecamatan wajib diisi (maksimal 100 karakter).' });
          return;
        }
        const geo = validateGeoJsonPolygon(req.body?.boundary);
        if (!geo.valid || !geo.polygon) {
          res.status(400).json({ message: geo.message });
          return;
        }
        const created = await createDistrict(districtName, geo.polygon);
        res.status(201).json(created);
      } catch (error) {
        sendError(res, error, 'Gagal menambahkan kecamatan.');
      }
    },
  );

  api.put(
    '/districts/:id',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const districtId = parsePositiveInt(req.params.id);
        if (!districtId) {
          res.status(400).json({ message: 'ID kecamatan tidak valid.' });
          return;
        }
        const districtName =
          typeof req.body?.districtName === 'string' ? req.body.districtName.trim() : '';
        if (!districtName || districtName.length > 100) {
          res.status(400).json({ message: 'Nama kecamatan wajib diisi (maksimal 100 karakter).' });
          return;
        }
        const geo = validateGeoJsonPolygon(req.body?.boundary);
        if (!geo.valid || !geo.polygon) {
          res.status(400).json({ message: geo.message });
          return;
        }
        const updated = await updateDistrict(districtId, districtName, geo.polygon);
        res.json(updated);
      } catch (error) {
        sendError(res, error, 'Gagal memperbarui kecamatan.');
      }
    },
  );

  api.delete(
    '/districts/:id',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const districtId = parsePositiveInt(req.params.id);
        if (!districtId) {
          res.status(400).json({ message: 'ID kecamatan tidak valid.' });
          return;
        }
        await deleteDistrict(districtId);
        res.json({ deleted: true });
      } catch (error) {
        sendError(res, error, 'Gagal menghapus kecamatan.');
      }
    },
  );

  api.post(
    '/zones',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const districtId = parsePositiveInt(req.body?.districtId);
        const zoneName = typeof req.body?.zoneName === 'string' ? req.body.zoneName.trim() : '';
        const riskLevel = req.body?.riskLevel as RiskLevel;
        const avgDepthRaw = req.body?.averageDepthCm === '' || req.body?.averageDepthCm == null ? 0 : Number(req.body.averageDepthCm);

        if (!districtId) {
          res.status(400).json({ message: 'Kecamatan wajib dipilih.' });
          return;
        }
        if (!zoneName || zoneName.length > 100) {
          res.status(400).json({ message: 'Nama zona wajib diisi (maksimal 100 karakter).' });
          return;
        }
        if (!ALLOWED_RISK_LEVELS.has(riskLevel)) {
          res.status(400).json({ message: 'Tingkat risiko tidak valid.' });
          return;
        }
        if (!Number.isInteger(avgDepthRaw) || avgDepthRaw < 0 || avgDepthRaw > 65535) {
          res.status(400).json({ message: 'Kedalaman rata-rata harus berupa angka 0–65535 cm.' });
          return;
        }
        const geo = validateGeoJsonPolygon(req.body?.boundary);
        if (!geo.valid || !geo.polygon) {
          res.status(400).json({ message: geo.message });
          return;
        }
        const created = await createFloodZone({
          districtId,
          zoneName,
          riskLevel,
          avgDepthCm: avgDepthRaw,
          boundary: geo.polygon,
        });
        res.status(201).json(created);
      } catch (error) {
        sendError(res, error, 'Gagal menambahkan zona rawan.');
      }
    },
  );

  api.put(
    '/zones/:id',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const zoneId = parsePositiveInt(req.params.id);
        const districtId = parsePositiveInt(req.body?.districtId);
        const zoneName = typeof req.body?.zoneName === 'string' ? req.body.zoneName.trim() : '';
        const riskLevel = req.body?.riskLevel as RiskLevel;
        const avgDepthRaw = req.body?.averageDepthCm === '' || req.body?.averageDepthCm == null ? 0 : Number(req.body.averageDepthCm);

        if (!zoneId) {
          res.status(400).json({ message: 'ID zona tidak valid.' });
          return;
        }
        if (!districtId) {
          res.status(400).json({ message: 'Kecamatan wajib dipilih.' });
          return;
        }
        if (!zoneName || zoneName.length > 100) {
          res.status(400).json({ message: 'Nama zona wajib diisi (maksimal 100 karakter).' });
          return;
        }
        if (!ALLOWED_RISK_LEVELS.has(riskLevel)) {
          res.status(400).json({ message: 'Tingkat risiko tidak valid.' });
          return;
        }
        if (!Number.isInteger(avgDepthRaw) || avgDepthRaw < 0 || avgDepthRaw > 65535) {
          res.status(400).json({ message: 'Kedalaman rata-rata harus berupa angka 0–65535 cm.' });
          return;
        }
        const geo = validateGeoJsonPolygon(req.body?.boundary);
        if (!geo.valid || !geo.polygon) {
          res.status(400).json({ message: geo.message });
          return;
        }
        const updated = await updateFloodZone(zoneId, {
          districtId,
          zoneName,
          riskLevel,
          avgDepthCm: avgDepthRaw,
          boundary: geo.polygon,
        });
        res.json(updated);
      } catch (error) {
        sendError(res, error, 'Gagal memperbarui zona rawan.');
      }
    },
  );

  api.delete(
    '/zones/:id',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const zoneId = parsePositiveInt(req.params.id);
        if (!zoneId) {
          res.status(400).json({ message: 'ID zona tidak valid.' });
          return;
        }
        await deleteFloodZone(zoneId);
        res.json({ deleted: true });
      } catch (error) {
        sendError(res, error, 'Gagal menghapus zona rawan.');
      }
    },
  );

  api.post(
    '/evacuation-points',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const districtId = parsePositiveInt(req.body?.districtId);
        const pointName = typeof req.body?.pointName === 'string' ? req.body.pointName.trim() : '';
        const facilityType = (req.body?.facilityType || 'OTHER') as FacilityType;
        const capacity = req.body?.capacity === '' || req.body?.capacity == null ? 0 : Number(req.body.capacity);
        const lat = Number(req.body?.location?.lat);
        const lng = Number(req.body?.location?.lng);

        if (!districtId) {
          res.status(400).json({ message: 'Kecamatan wajib dipilih.' });
          return;
        }
        if (!pointName || pointName.length > 100) {
          res.status(400).json({ message: 'Nama lokasi wajib diisi (maksimal 100 karakter).' });
          return;
        }
        if (!ALLOWED_FACILITY_TYPES.has(facilityType)) {
          res.status(400).json({ message: 'Jenis fasilitas tidak valid.' });
          return;
        }
        if (!Number.isInteger(capacity) || capacity < 0 || capacity > 1_000_000) {
          res.status(400).json({ message: 'Kapasitas harus berupa angka bulat tidak negatif.' });
          return;
        }
        if (!isValidCoordinate(lat, lng)) {
          res.status(400).json({ message: 'Koordinat latitude/longitude tidak valid.' });
          return;
        }
        const created = await createEvacuationPoint({
          districtId,
          pointName,
          facilityType,
          capacity,
          lat,
          lng,
        });
        res.status(201).json(created);
      } catch (error) {
        sendError(res, error, 'Gagal menambahkan titik evakuasi.');
      }
    },
  );

  api.put(
    '/evacuation-points/:id',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const pointId = parsePositiveInt(req.params.id);
        const districtId = parsePositiveInt(req.body?.districtId);
        const pointName = typeof req.body?.pointName === 'string' ? req.body.pointName.trim() : '';
        const facilityType = (req.body?.facilityType || 'OTHER') as FacilityType;
        const capacity = req.body?.capacity === '' || req.body?.capacity == null ? 0 : Number(req.body.capacity);
        const lat = Number(req.body?.location?.lat);
        const lng = Number(req.body?.location?.lng);

        if (!pointId) {
          res.status(400).json({ message: 'ID titik evakuasi tidak valid.' });
          return;
        }
        if (!districtId) {
          res.status(400).json({ message: 'Kecamatan wajib dipilih.' });
          return;
        }
        if (!pointName || pointName.length > 100) {
          res.status(400).json({ message: 'Nama lokasi wajib diisi (maksimal 100 karakter).' });
          return;
        }
        if (!ALLOWED_FACILITY_TYPES.has(facilityType)) {
          res.status(400).json({ message: 'Jenis fasilitas tidak valid.' });
          return;
        }
        if (!Number.isInteger(capacity) || capacity < 0 || capacity > 1_000_000) {
          res.status(400).json({ message: 'Kapasitas harus berupa angka bulat tidak negatif.' });
          return;
        }
        if (!isValidCoordinate(lat, lng)) {
          res.status(400).json({ message: 'Koordinat latitude/longitude tidak valid.' });
          return;
        }
        const updated = await updateEvacuationPoint(pointId, {
          districtId,
          pointName,
          facilityType,
          capacity,
          lat,
          lng,
        });
        res.json(updated);
      } catch (error) {
        sendError(res, error, 'Gagal memperbarui titik evakuasi.');
      }
    },
  );

  api.delete(
    '/evacuation-points/:id',
    writeLimiter,
    requireAuth,
    requireRole(['ADMIN']),
    async (req: AuthRequest, res: Response) => {
      try {
        const pointId = parsePositiveInt(req.params.id);
        if (!pointId) {
          res.status(400).json({ message: 'ID titik evakuasi tidak valid.' });
          return;
        }
        await deleteEvacuationPoint(pointId);
        res.json({ deleted: true });
      } catch (error) {
        sendError(res, error, 'Gagal menghapus titik evakuasi.');
      }
    },
  );

  api.use((_req: Request, res: Response) => {
    res.status(404).json({ message: 'Endpoint API tidak ditemukan.' });
  });

  app.use('/api', api);

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ message: 'Format JSON permintaan tidak valid.' });
      return;
    }
    next(err);
  });

  if (isProd) {
    const distDir = path.resolve(__dirname, '..', 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const allowedHosts = ['.run.app', 'localhost', '127.0.0.1'];
    if (process.env.APP_URL) {
      try {
        const parsedHost = new URL(process.env.APP_URL).hostname;
        if (parsedHost && !allowedHosts.includes(parsedHost)) {
          allowedHosts.push(parsedHost);
        }
      } catch {
        // Ignore invalid APP_URL placeholder
      }
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`FloodMap Pangkalpinang server listening on http://localhost:${port}`);
    if (getDbClientMode() === 'mysql') {
      const cfg = getMysqlConfig();
      console.log(
        `Mode Lokal  : MySQL Laragon (${cfg.database} @ ${cfg.host}:${cfg.port}) · Login Email & Password`,
      );
    } else {
      console.log('Mode Online : PostgreSQL (Cloud SQL) · Login Google');
    }
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      const nextPort = port === 3000 ? 3001 : port + 1;
      console.error(
        `Port ${port} sedang dipakai aplikasi lain.\n` +
          `Tutup aplikasi tersebut, atau jalankan FloodMap di port lain:\n` +
          `  Windows PowerShell : $env:PORT=${nextPort}; npm run dev\n` +
          `  macOS / Linux      : PORT=${nextPort} npm run dev\n` +
          `Lalu buka http://localhost:${nextPort}`,
      );
      process.exit(1);
    }
    throw err;
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
