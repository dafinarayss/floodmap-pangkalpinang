import crypto from 'node:crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { getMysqlPool } from './mysql-index.ts';
import {
  DomainError,
  type FacilityType,
  type OfficerRequestStatus,
  type ReportStatus,
  type RiskLevel,
  type UserRole,
} from './repository.ts';
import type { GeoJsonPolygon } from './schema.ts';
import { isPointInPolygon } from '../lib/geo.ts';
import { hashPassword, verifyPassword } from '../lib/local-auth.ts';

function getMysqlErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const err = error as { code?: unknown };
  return typeof err.code === 'string' ? err.code : undefined;
}

function handleMysqlError(error: unknown, fallbackMessage: string): never {
  if (error instanceof DomainError) throw error;
  const code = getMysqlErrorCode(error);
  if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'ENOTFOUND') {
    throw new DomainError(
      503,
      'Tidak dapat terhubung ke MySQL Laragon. Pastikan Laragon sudah klik "Start All".',
      { cause: error },
    );
  }
  if (code === 'ER_ACCESS_DENIED_ERROR') {
    throw new DomainError(
      503,
      'Login MySQL Laragon ditolak. Periksa MYSQL_USER dan MYSQL_PASSWORD di file .env Anda.',
      { cause: error },
    );
  }
  if (code === 'ER_BAD_DB_ERROR') {
    throw new DomainError(
      503,
      'Database floodmap_pangkalpinang belum ada di phpMyAdmin. Import file floodmap_pangkalpinang_phpmyadmin.sql terlebih dahulu.',
      { cause: error },
    );
  }
  if (code === 'ER_NO_SUCH_TABLE') {
    throw new DomainError(
      503,
      'Tabel database belum lengkap di phpMyAdmin. Import ulang file floodmap_pangkalpinang_phpmyadmin.sql terbaru.',
      { cause: error },
    );
  }
  if (code === 'ER_BAD_FIELD_ERROR') {
    throw new DomainError(
      503,
      'Struktur tabel di phpMyAdmin masih versi lama. Import ulang file floodmap_pangkalpinang_phpmyadmin.sql terbaru.',
      { cause: error },
    );
  }
  if (code === 'ER_DUP_ENTRY') {
    throw new DomainError(409, 'Data dengan nama atau email tersebut sudah terdaftar.', { cause: error });
  }
  if (code === 'ER_ROW_IS_REFERENCED_2' || code === 'ER_NO_REFERENCED_ROW_2') {
    throw new DomainError(
      409,
      'Data tidak dapat diubah atau dihapus karena masih digunakan relasi terkait.',
      { cause: error },
    );
  }
  console.error('MySQL query failed:', error);
  throw new DomainError(500, fallbackMessage, { cause: error });
}

function parsePolygon(raw: unknown): GeoJsonPolygon {
  if (typeof raw === 'string') {
    return JSON.parse(raw) as GeoJsonPolygon;
  }
  return raw as GeoJsonPolygon;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
  }
  return new Date().toISOString();
}

function toDateOrNull(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function getInitialAdminEmail(): string {
  return (process.env.ADMIN_EMAIL || 'dafinarayssa@gmail.com').trim().toLowerCase();
}

function getOfficerEmails(): Set<string> {
  const raw = process.env.OFFICER_EMAILS || '';
  return new Set(
    raw
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );
}

export interface LocalUserRecord {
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

interface UserRow extends RowDataPacket {
  user_id: number;
  uid: string;
  full_name: string;
  email: string;
  phone_number: string | null;
  password_hash: string | null;
  role: UserRole;
  officer_request_status: OfficerRequestStatus;
  officer_request_note: string | null;
  officer_requested_at: Date | string | null;
  created_at: Date | string;
}

function mapUserRow(row: UserRow): LocalUserRecord {
  return {
    userId: Number(row.user_id),
    uid: String(row.uid),
    fullName: String(row.full_name),
    email: String(row.email),
    phoneNumber: row.phone_number ? String(row.phone_number) : null,
    role: row.role,
    officerRequestStatus: row.officer_request_status || 'NONE',
    officerRequestNote: row.officer_request_note ? String(row.officer_request_note) : null,
    officerRequestedAt: toDateOrNull(row.officer_requested_at),
  };
}

export async function hasAnyAdminMysql(): Promise<boolean> {
  try {
    const pool = getMysqlPool();
    const [rows] = await pool.execute<RowDataPacket[]>(
      "SELECT 1 AS found FROM `users` WHERE `role` = 'ADMIN' LIMIT 1",
    );
    return rows.length > 0;
  } catch {
    return false;
  }
}

export async function getLocalUserByIdMysql(userId: number): Promise<LocalUserRecord | null> {
  try {
    const pool = getMysqlPool();
    const [rows] = await pool.execute<UserRow[]>(
      'SELECT `user_id`, `uid`, `full_name`, `email`, `phone_number`, `role`, `officer_request_status`, `officer_request_note`, `officer_requested_at`, `created_at` FROM `users` WHERE `user_id` = ? LIMIT 1',
      [userId],
    );
    if (!rows[0]) return null;
    return mapUserRow(rows[0]);
  } catch (error) {
    handleMysqlError(error, 'Gagal memuat profil pengguna.');
  }
}

export async function registerLocalUserMysql(params: {
  fullName: string;
  email: string;
  password: string;
  phoneNumber?: string | null;
}): Promise<LocalUserRecord> {
  const pool = getMysqlPool();
  const normalizedEmail = params.email.trim().toLowerCase();
  const cleanName = params.fullName.trim().slice(0, 100);
  const cleanPhone = params.phoneNumber ? params.phoneNumber.trim().slice(0, 30) : null;
  const passwordHash = await hashPassword(params.password);
  const uid = `local_${crypto.randomUUID()}`;

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [dupRows] = await connection.execute<RowDataPacket[]>(
      'SELECT `user_id` FROM `users` WHERE LOWER(`email`) = ? LIMIT 1',
      [normalizedEmail],
    );
    if (dupRows.length > 0) {
      throw new DomainError(409, 'Email tersebut sudah terdaftar. Silakan masuk.');
    }

    const [countRows] = await connection.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total_users, SUM(CASE WHEN `role` = 'ADMIN' THEN 1 ELSE 0 END) AS total_admins FROM `users` FOR UPDATE",
    );
    const totalUsers = Number(countRows[0]?.total_users ?? 0);
    const totalAdmins = Number(countRows[0]?.total_admins ?? 0);

    const isInitialAdmin =
      totalAdmins === 0 &&
      (normalizedEmail === getInitialAdminEmail() || totalUsers === 0);
    const isEnvOfficer = !isInitialAdmin && getOfficerEmails().has(normalizedEmail);

    const role: UserRole = isInitialAdmin ? 'ADMIN' : isEnvOfficer ? 'OFFICER' : 'CITIZEN';
    const requestStatus: OfficerRequestStatus = role === 'OFFICER' ? 'APPROVED' : 'NONE';

    const [insertResult] = await connection.execute<ResultSetHeader>(
      'INSERT INTO `users` (`uid`, `full_name`, `email`, `phone_number`, `password_hash`, `role`, `officer_request_status`) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [uid, cleanName, normalizedEmail, cleanPhone, passwordHash, role, requestStatus],
    );

    const [createdRows] = await connection.execute<UserRow[]>(
      'SELECT `user_id`, `uid`, `full_name`, `email`, `phone_number`, `role`, `officer_request_status`, `officer_request_note`, `officer_requested_at`, `created_at` FROM `users` WHERE `user_id` = ? LIMIT 1',
      [insertResult.insertId],
    );

    await connection.commit();
    return mapUserRow(createdRows[0]);
  } catch (error) {
    if (connection) {
      await connection.rollback().catch(() => {});
    }
    throw handleMysqlError(error, 'Gagal mendaftarkan akun.');
  } finally {
    if (connection) connection.release();
  }
}

export async function authenticateLocalUserMysql(
  email: string,
  password: string,
): Promise<LocalUserRecord> {
  try {
    const pool = getMysqlPool();
    const normalizedEmail = email.trim().toLowerCase();
    const [rows] = await pool.execute<UserRow[]>(
      'SELECT `user_id`, `uid`, `full_name`, `email`, `phone_number`, `password_hash`, `role`, `officer_request_status`, `officer_request_note`, `officer_requested_at`, `created_at` FROM `users` WHERE LOWER(`email`) = ? LIMIT 1',
      [normalizedEmail],
    );

    const userRow = rows[0];
    const valid = await verifyPassword(password, userRow?.password_hash ?? null);
    if (!userRow || !valid) {
      throw new DomainError(401, 'Email atau password salah.');
    }
    return mapUserRow(userRow);
  } catch (error) {
    handleMysqlError(error, 'Gagal memverifikasi login.');
  }
}

export async function getPublicMapDataMysql() {
  try {
    const pool = getMysqlPool();
    const [[districtRows], [zoneRows], [pointRows], [reportRows]] = await Promise.all([
      pool.execute<RowDataPacket[]>(
        'SELECT `district_id`, `district_name`, `boundary` FROM `districts` ORDER BY `district_name` ASC',
      ),
      pool.execute<RowDataPacket[]>(
        'SELECT z.`zone_id`, z.`district_id`, d.`district_name`, z.`zone_name`, z.`risk_level`, z.`avg_depth_cm`, z.`boundary` FROM `flood_zones` z INNER JOIN `districts` d ON z.`district_id` = d.`district_id` ORDER BY z.`zone_name` ASC',
      ),
      pool.execute<RowDataPacket[]>(
        'SELECT e.`point_id`, e.`district_id`, d.`district_name`, e.`point_name`, e.`facility_type`, e.`capacity`, e.`lat`, e.`lng` FROM `evacuation_points` e INNER JOIN `districts` d ON e.`district_id` = d.`district_id` ORDER BY e.`point_name` ASC',
      ),
      pool.execute<RowDataPacket[]>(
        "SELECT r.`report_id`, r.`water_level_cm`, r.`description`, r.`status`, r.`reported_at`, r.`lat`, r.`lng`, d.`district_name` FROM `flood_reports` r LEFT JOIN `districts` d ON r.`district_id` = d.`district_id` WHERE r.`status` = 'VERIFIED' ORDER BY r.`reported_at` DESC",
      ),
    ]);

    return {
      districts: {
        type: 'FeatureCollection',
        features: districtRows.map((row) => ({
          type: 'Feature',
          geometry: parsePolygon(row.boundary),
          properties: {
            district_id: Number(row.district_id),
            district_name: String(row.district_name),
          },
        })),
      },
      zones: {
        type: 'FeatureCollection',
        features: zoneRows.map((row) => ({
          type: 'Feature',
          geometry: parsePolygon(row.boundary),
          properties: {
            zone_id: Number(row.zone_id),
            district_id: Number(row.district_id),
            district_name: String(row.district_name),
            zone_name: String(row.zone_name),
            risk_level: row.risk_level as RiskLevel,
            avg_depth_cm: Number(row.avg_depth_cm),
          },
        })),
      },
      evacuationPoints: {
        type: 'FeatureCollection',
        features: pointRows.map((row) => ({
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [Number(row.lng), Number(row.lat)],
          },
          properties: {
            point_id: Number(row.point_id),
            district_id: Number(row.district_id),
            district_name: String(row.district_name),
            point_name: String(row.point_name),
            facility_type: row.facility_type as FacilityType,
            capacity: Number(row.capacity),
          },
        })),
      },
      reports: {
        type: 'FeatureCollection',
        features: reportRows.map((row) => ({
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [Number(row.lng), Number(row.lat)],
          },
          properties: {
            report_id: Number(row.report_id),
            water_level_cm: Number(row.water_level_cm),
            description: String(row.description),
            status: row.status as ReportStatus,
            reported_at: toIso(row.reported_at),
            district_name: row.district_name ? String(row.district_name) : null,
          },
        })),
      },
    };
  } catch (error) {
    handleMysqlError(error, 'Data peta gagal dimuat dari MySQL Laragon.');
  }
}

export async function getSpatialExportDataMysql() {
  try {
    const pool = getMysqlPool();
    const [[districtRows], [zoneRows], [pointRows]] = await Promise.all([
      pool.execute<RowDataPacket[]>(
        'SELECT `district_id`, `district_name`, `boundary` FROM `districts` ORDER BY `district_id` ASC',
      ),
      pool.execute<RowDataPacket[]>(
        'SELECT `zone_id`, `district_id`, `zone_name`, `risk_level`, `avg_depth_cm`, `boundary` FROM `flood_zones` ORDER BY `zone_id` ASC',
      ),
      pool.execute<RowDataPacket[]>(
        'SELECT `point_id`, `district_id`, `point_name`, `facility_type`, `capacity`, `lat`, `lng` FROM `evacuation_points` ORDER BY `point_id` ASC',
      ),
    ]);

    return {
      districts: districtRows.map((row) => ({
        districtId: Number(row.district_id),
        districtName: String(row.district_name),
        boundary: parsePolygon(row.boundary),
      })),
      zones: zoneRows.map((row) => ({
        zoneId: Number(row.zone_id),
        districtId: Number(row.district_id),
        zoneName: String(row.zone_name),
        riskLevel: row.risk_level as RiskLevel,
        avgDepthCm: Number(row.avg_depth_cm),
        boundary: parsePolygon(row.boundary),
      })),
      evacuationPoints: pointRows.map((row) => ({
        pointId: Number(row.point_id),
        districtId: Number(row.district_id),
        pointName: String(row.point_name),
        facilityType: row.facility_type as FacilityType,
        capacity: Number(row.capacity),
        lat: Number(row.lat),
        lng: Number(row.lng),
      })),
    };
  } catch (error) {
    handleMysqlError(error, 'Gagal mengambil data geospasial untuk ekspor SQL.');
  }
}

export async function listReportsForUserMysql(userId: number, isStaff: boolean) {
  try {
    const pool = getMysqlPool();
    const [rows] = isStaff
      ? await pool.execute<RowDataPacket[]>(
          'SELECT r.`report_id`, r.`user_id`, r.`water_level_cm`, r.`description`, r.`status`, r.`reported_at`, r.`lat`, r.`lng`, u.`full_name` AS reporter_name, d.`district_name` FROM `flood_reports` r LEFT JOIN `users` u ON r.`user_id` = u.`user_id` LEFT JOIN `districts` d ON r.`district_id` = d.`district_id` ORDER BY r.`reported_at` DESC',
        )
      : await pool.execute<RowDataPacket[]>(
          'SELECT r.`report_id`, r.`user_id`, r.`water_level_cm`, r.`description`, r.`status`, r.`reported_at`, r.`lat`, r.`lng`, u.`full_name` AS reporter_name, d.`district_name` FROM `flood_reports` r LEFT JOIN `users` u ON r.`user_id` = u.`user_id` LEFT JOIN `districts` d ON r.`district_id` = d.`district_id` WHERE r.`user_id` = ? ORDER BY r.`reported_at` DESC',
          [userId],
        );

    return rows.map((row) => ({
      report_id: Number(row.report_id),
      is_mine: row.user_id !== null && Number(row.user_id) === userId,
      reporter: row.reporter_name ? String(row.reporter_name) : 'Warga',
      district_name: row.district_name ? String(row.district_name) : null,
      water_level_cm: Number(row.water_level_cm),
      description: String(row.description),
      status: row.status as ReportStatus,
      reported_at: toIso(row.reported_at),
      lat: Number(row.lat),
      lng: Number(row.lng),
    }));
  } catch (error) {
    handleMysqlError(error, 'Gagal memuat daftar laporan.');
  }
}

export async function createFloodReportMysql(params: {
  userId: number;
  waterLevelCm: number;
  description: string;
  lat: number;
  lng: number;
}) {
  try {
    const pool = getMysqlPool();
    const [[districtRows], [zoneRows]] = await Promise.all([
      pool.execute<RowDataPacket[]>('SELECT `district_id`, `district_name`, `boundary` FROM `districts`'),
      pool.execute<RowDataPacket[]>('SELECT `zone_id`, `district_id`, `boundary` FROM `flood_zones`'),
    ]);

    const matchedZone = zoneRows.find((zone) =>
      isPointInPolygon(params.lat, params.lng, parsePolygon(zone.boundary)),
    );
    const matchedDistrict =
      districtRows.find((district) =>
        isPointInPolygon(params.lat, params.lng, parsePolygon(district.boundary)),
      ) ||
      (matchedZone
        ? districtRows.find((d) => Number(d.district_id) === Number(matchedZone.district_id))
        : undefined);

    const [insertResult] = await pool.execute<ResultSetHeader>(
      "INSERT INTO `flood_reports` (`user_id`, `district_id`, `zone_id`, `water_level_cm`, `description`, `lat`, `lng`, `status`) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING')",
      [
        params.userId,
        matchedDistrict ? Number(matchedDistrict.district_id) : null,
        matchedZone ? Number(matchedZone.zone_id) : null,
        params.waterLevelCm,
        params.description,
        params.lat,
        params.lng,
      ],
    );

    const [createdRows] = await pool.execute<RowDataPacket[]>(
      'SELECT `report_id`, `status`, `reported_at` FROM `flood_reports` WHERE `report_id` = ? LIMIT 1',
      [insertResult.insertId],
    );

    return {
      report_id: Number(createdRows[0].report_id),
      status: createdRows[0].status as ReportStatus,
      reported_at: toIso(createdRows[0].reported_at),
      district_name: matchedDistrict ? String(matchedDistrict.district_name) : null,
    };
  } catch (error) {
    handleMysqlError(error, 'Laporan gagal disimpan.');
  }
}

export async function updateFloodReportStatusMysql(reportId: number, status: ReportStatus) {
  try {
    const pool = getMysqlPool();
    const [result] = await pool.execute<ResultSetHeader>(
      'UPDATE `flood_reports` SET `status` = ? WHERE `report_id` = ?',
      [status, reportId],
    );
    if (result.affectedRows === 0) {
      throw new DomainError(404, 'Laporan tidak ditemukan.');
    }
    return { report_id: reportId, status };
  } catch (error) {
    handleMysqlError(error, 'Gagal memperbarui status laporan.');
  }
}

export async function getStaffDashboardSummaryMysql() {
  try {
    const pool = getMysqlPool();
    const [[allDistricts], [allReports]] = await Promise.all([
      pool.execute<RowDataPacket[]>(
        'SELECT `district_id`, `district_name` FROM `districts` ORDER BY `district_name` ASC',
      ),
      pool.execute<RowDataPacket[]>('SELECT `status`, `district_id` FROM `flood_reports`'),
    ]);

    let pending = 0;
    let verified = 0;
    let rejected = 0;
    let resolved = 0;
    const countsByDistrict = new Map<number, number>();
    let unassignedCount = 0;

    for (const report of allReports) {
      if (report.status === 'PENDING') pending += 1;
      if (report.status === 'VERIFIED') verified += 1;
      if (report.status === 'REJECTED') rejected += 1;
      if (report.status === 'RESOLVED') resolved += 1;
      if (report.district_id === null || report.district_id === undefined) {
        unassignedCount += 1;
      } else {
        const dId = Number(report.district_id);
        countsByDistrict.set(dId, (countsByDistrict.get(dId) ?? 0) + 1);
      }
    }

    const byDistrict = allDistricts
      .map((district) => ({
        district_name: String(district.district_name),
        total_reports: countsByDistrict.get(Number(district.district_id)) ?? 0,
      }))
      .sort((a, b) => b.total_reports - a.total_reports || a.district_name.localeCompare(b.district_name));

    if (unassignedCount > 0) {
      byDistrict.push({
        district_name: 'Di luar batas kecamatan',
        total_reports: unassignedCount,
      });
    }

    return {
      total: allReports.length,
      pending,
      verified,
      rejected,
      resolved,
      byDistrict,
    };
  } catch (error) {
    handleMysqlError(error, 'Gagal memuat ringkasan dashboard.');
  }
}

export async function listAllUsersMysql() {
  try {
    const pool = getMysqlPool();
    const [rows] = await pool.execute<UserRow[]>(
      'SELECT `user_id`, `full_name`, `phone_number`, `email`, `role`, `officer_request_status`, `officer_request_note`, `officer_requested_at`, `created_at` FROM `users` ORDER BY `created_at` DESC',
    );
    return rows.map((row) => ({
      user_id: Number(row.user_id),
      full_name: String(row.full_name),
      phone_number: row.phone_number ? String(row.phone_number) : String(row.email),
      email: String(row.email),
      role: row.role,
      officer_request_status: row.officer_request_status || 'NONE',
      officer_request_note: row.officer_request_note ? String(row.officer_request_note) : null,
      officer_requested_at: row.officer_requested_at ? toIso(row.officer_requested_at) : null,
      created_at: toIso(row.created_at),
    }));
  } catch (error) {
    handleMysqlError(error, 'Gagal memuat daftar pengguna.');
  }
}

export async function updateUserRoleMysql(userId: number, role: UserRole) {
  try {
    const pool = getMysqlPool();
    const [rows] = await pool.execute<RowDataPacket[]>(
      'SELECT `user_id`, `officer_request_status` FROM `users` WHERE `user_id` = ? LIMIT 1',
      [userId],
    );
    if (!rows[0]) {
      throw new DomainError(404, 'Pengguna tidak ditemukan.');
    }
    const currentStatus = (rows[0].officer_request_status || 'NONE') as OfficerRequestStatus;
    const nextRequestStatus: OfficerRequestStatus =
      role === 'OFFICER' || role === 'ADMIN'
        ? currentStatus === 'PENDING'
          ? 'APPROVED'
          : currentStatus
        : currentStatus === 'APPROVED'
          ? 'NONE'
          : currentStatus;

    await pool.execute<ResultSetHeader>(
      'UPDATE `users` SET `role` = ?, `officer_request_status` = ? WHERE `user_id` = ?',
      [role, nextRequestStatus, userId],
    );
    return {
      user_id: userId,
      role,
      officer_request_status: nextRequestStatus,
    };
  } catch (error) {
    handleMysqlError(error, 'Gagal memperbarui hak akses pengguna.');
  }
}

export async function submitOfficerRequestMysql(userId: number, note: string | null) {
  try {
    const pool = getMysqlPool();
    const [rows] = await pool.execute<RowDataPacket[]>(
      'SELECT `user_id`, `role`, `officer_request_status` FROM `users` WHERE `user_id` = ? LIMIT 1',
      [userId],
    );
    if (!rows[0]) {
      throw new DomainError(404, 'Pengguna tidak ditemukan.');
    }
    if (rows[0].role !== 'CITIZEN') {
      throw new DomainError(400, 'Akun Anda sudah memiliki akses Officer atau Admin.');
    }
    if (rows[0].officer_request_status === 'PENDING') {
      throw new DomainError(
        409,
        'Pengajuan Officer Anda sudah terkirim dan sedang menunggu persetujuan Admin.',
      );
    }

    const cleanNote = note ? note.trim().slice(0, 200) : null;
    const now = new Date();
    await pool.execute<ResultSetHeader>(
      "UPDATE `users` SET `officer_request_status` = 'PENDING', `officer_request_note` = ?, `officer_requested_at` = ? WHERE `user_id` = ?",
      [cleanNote || null, now, userId],
    );
    return {
      officerRequestStatus: 'PENDING' as OfficerRequestStatus,
      officerRequestNote: cleanNote || null,
      officerRequestedAt: now.toISOString(),
    };
  } catch (error) {
    handleMysqlError(error, 'Gagal mengirim pengajuan Officer.');
  }
}

export async function reviewOfficerRequestMysql(userId: number, action: 'APPROVE' | 'REJECT') {
  try {
    const pool = getMysqlPool();
    const [rows] = await pool.execute<RowDataPacket[]>(
      'SELECT `user_id`, `role` FROM `users` WHERE `user_id` = ? LIMIT 1',
      [userId],
    );
    if (!rows[0]) {
      throw new DomainError(404, 'Pengguna tidak ditemukan.');
    }
    if (rows[0].role === 'ADMIN') {
      throw new DomainError(400, 'Tidak dapat mengubah status pengajuan akun Admin.');
    }

    if (action === 'APPROVE') {
      await pool.execute<ResultSetHeader>(
        "UPDATE `users` SET `role` = 'OFFICER', `officer_request_status` = 'APPROVED' WHERE `user_id` = ?",
        [userId],
      );
      return {
        user_id: userId,
        role: 'OFFICER' as UserRole,
        officer_request_status: 'APPROVED' as OfficerRequestStatus,
      };
    }

    await pool.execute<ResultSetHeader>(
      "UPDATE `users` SET `officer_request_status` = 'REJECTED' WHERE `user_id` = ?",
      [userId],
    );
    return {
      user_id: userId,
      role: rows[0].role as UserRole,
      officer_request_status: 'REJECTED' as OfficerRequestStatus,
    };
  } catch (error) {
    handleMysqlError(error, 'Gagal memproses pengajuan Officer.');
  }
}

async function ensureDistrictExists(districtId: number) {
  const pool = getMysqlPool();
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT `district_id` FROM `districts` WHERE `district_id` = ? LIMIT 1',
    [districtId],
  );
  if (!rows[0]) {
    throw new DomainError(400, 'Kecamatan tidak ditemukan.');
  }
}

export async function createDistrictMysql(districtName: string, boundary: GeoJsonPolygon) {
  try {
    const pool = getMysqlPool();
    const [result] = await pool.execute<ResultSetHeader>(
      'INSERT INTO `districts` (`district_name`, `boundary`) VALUES (?, ?)',
      [districtName, JSON.stringify(boundary)],
    );
    return { district_id: Number(result.insertId), district_name: districtName };
  } catch (error) {
    handleMysqlError(error, 'Gagal menambahkan wilayah kecamatan.');
  }
}

export async function updateDistrictMysql(
  districtId: number,
  districtName: string,
  boundary: GeoJsonPolygon,
) {
  try {
    const pool = getMysqlPool();
    const [result] = await pool.execute<ResultSetHeader>(
      'UPDATE `districts` SET `district_name` = ?, `boundary` = ? WHERE `district_id` = ?',
      [districtName, JSON.stringify(boundary), districtId],
    );
    if (result.affectedRows === 0) {
      throw new DomainError(404, 'Wilayah kecamatan tidak ditemukan.');
    }
    return { district_id: districtId, district_name: districtName };
  } catch (error) {
    handleMysqlError(error, 'Gagal memperbarui wilayah kecamatan.');
  }
}

export async function deleteDistrictMysql(districtId: number) {
  try {
    const pool = getMysqlPool();
    const [result] = await pool.execute<ResultSetHeader>(
      'DELETE FROM `districts` WHERE `district_id` = ?',
      [districtId],
    );
    if (result.affectedRows === 0) {
      throw new DomainError(404, 'Wilayah kecamatan tidak ditemukan.');
    }
    return { deleted: true };
  } catch (error) {
    handleMysqlError(
      error,
      'Gagal menghapus wilayah kecamatan. Periksa zona atau titik evakuasi terkait.',
    );
  }
}

export async function createFloodZoneMysql(params: {
  districtId: number;
  zoneName: string;
  riskLevel: RiskLevel;
  avgDepthCm: number;
  boundary: GeoJsonPolygon;
}) {
  try {
    await ensureDistrictExists(params.districtId);
    const pool = getMysqlPool();
    const [result] = await pool.execute<ResultSetHeader>(
      'INSERT INTO `flood_zones` (`district_id`, `zone_name`, `risk_level`, `avg_depth_cm`, `boundary`) VALUES (?, ?, ?, ?, ?)',
      [
        params.districtId,
        params.zoneName,
        params.riskLevel,
        params.avgDepthCm,
        JSON.stringify(params.boundary),
      ],
    );
    return { zone_id: Number(result.insertId), zone_name: params.zoneName };
  } catch (error) {
    handleMysqlError(error, 'Gagal menambahkan zona rawan banjir.');
  }
}

export async function updateFloodZoneMysql(
  zoneId: number,
  params: {
    districtId: number;
    zoneName: string;
    riskLevel: RiskLevel;
    avgDepthCm: number;
    boundary: GeoJsonPolygon;
  },
) {
  try {
    await ensureDistrictExists(params.districtId);
    const pool = getMysqlPool();
    const [result] = await pool.execute<ResultSetHeader>(
      'UPDATE `flood_zones` SET `district_id` = ?, `zone_name` = ?, `risk_level` = ?, `avg_depth_cm` = ?, `boundary` = ? WHERE `zone_id` = ?',
      [
        params.districtId,
        params.zoneName,
        params.riskLevel,
        params.avgDepthCm,
        JSON.stringify(params.boundary),
        zoneId,
      ],
    );
    if (result.affectedRows === 0) {
      throw new DomainError(404, 'Zona rawan tidak ditemukan.');
    }
    return { zone_id: zoneId, zone_name: params.zoneName };
  } catch (error) {
    handleMysqlError(error, 'Gagal memperbarui zona rawan banjir.');
  }
}

export async function deleteFloodZoneMysql(zoneId: number) {
  try {
    const pool = getMysqlPool();
    const [result] = await pool.execute<ResultSetHeader>(
      'DELETE FROM `flood_zones` WHERE `zone_id` = ?',
      [zoneId],
    );
    if (result.affectedRows === 0) {
      throw new DomainError(404, 'Zona rawan tidak ditemukan.');
    }
    return { deleted: true };
  } catch (error) {
    handleMysqlError(error, 'Gagal menghapus zona rawan banjir.');
  }
}

export async function createEvacuationPointMysql(params: {
  districtId: number;
  pointName: string;
  facilityType: FacilityType;
  capacity: number;
  lat: number;
  lng: number;
}) {
  try {
    await ensureDistrictExists(params.districtId);
    const pool = getMysqlPool();
    const [result] = await pool.execute<ResultSetHeader>(
      'INSERT INTO `evacuation_points` (`district_id`, `point_name`, `facility_type`, `capacity`, `lat`, `lng`) VALUES (?, ?, ?, ?, ?, ?)',
      [
        params.districtId,
        params.pointName,
        params.facilityType,
        params.capacity,
        params.lat,
        params.lng,
      ],
    );
    return { point_id: Number(result.insertId), point_name: params.pointName };
  } catch (error) {
    handleMysqlError(error, 'Gagal menambahkan titik evakuasi.');
  }
}

export async function updateEvacuationPointMysql(
  pointId: number,
  params: {
    districtId: number;
    pointName: string;
    facilityType: FacilityType;
    capacity: number;
    lat: number;
    lng: number;
  },
) {
  try {
    await ensureDistrictExists(params.districtId);
    const pool = getMysqlPool();
    const [result] = await pool.execute<ResultSetHeader>(
      'UPDATE `evacuation_points` SET `district_id` = ?, `point_name` = ?, `facility_type` = ?, `capacity` = ?, `lat` = ?, `lng` = ? WHERE `point_id` = ?',
      [
        params.districtId,
        params.pointName,
        params.facilityType,
        params.capacity,
        params.lat,
        params.lng,
        pointId,
      ],
    );
    if (result.affectedRows === 0) {
      throw new DomainError(404, 'Titik evakuasi tidak ditemukan.');
    }
    return { point_id: pointId, point_name: params.pointName };
  } catch (error) {
    handleMysqlError(error, 'Gagal memperbarui titik evakuasi.');
  }
}

export async function deleteEvacuationPointMysql(pointId: number) {
  try {
    const pool = getMysqlPool();
    const [result] = await pool.execute<ResultSetHeader>(
      'DELETE FROM `evacuation_points` WHERE `point_id` = ?',
      [pointId],
    );
    if (result.affectedRows === 0) {
      throw new DomainError(404, 'Titik evakuasi tidak ditemukan.');
    }
    return { deleted: true };
  } catch (error) {
    handleMysqlError(error, 'Gagal menghapus titik evakuasi.');
  }
}
