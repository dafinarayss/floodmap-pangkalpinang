import { asc, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  districts,
  evacuationPoints,
  floodReports,
  floodZones,
  type GeoJsonPolygon,
  users,
} from './schema.ts';
import { isPointInPolygon } from '../lib/geo.ts';

export type UserRole = 'CITIZEN' | 'OFFICER' | 'ADMIN';
export type OfficerRequestStatus = 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export type FacilityType = 'SCHOOL' | 'WORSHIP_PLACE' | 'GOV_BUILDING' | 'FIELD' | 'OTHER';
export type ReportStatus = 'PENDING' | 'VERIFIED' | 'REJECTED' | 'RESOLVED';

export class DomainError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.statusCode = statusCode;
  }
}

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const err = error as { code?: unknown; cause?: { code?: unknown } };
  if (typeof err.code === 'string') return err.code;
  if (err.cause && typeof err.cause.code === 'string') return err.cause.code;
  return undefined;
}

function handleDbError(error: unknown, fallbackMessage: string): never {
  if (error instanceof DomainError) throw error;
  const code = getPgErrorCode(error);
  if (code === '23505') {
    throw new DomainError(409, 'Data dengan nama atau identitas tersebut sudah ada.', { cause: error });
  }
  if (code === '23503') {
    throw new DomainError(409, 'Data tidak dapat diubah atau dihapus karena masih digunakan relasi terkait.', {
      cause: error,
    });
  }
  if (code === '22P02') {
    throw new DomainError(400, 'Format parameter tidak valid.', { cause: error });
  }
  console.error('Database query failed:', error);
  throw new DomainError(500, fallbackMessage, { cause: error });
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

export async function syncFirebaseUser(params: {
  uid: string;
  email: string;
  emailVerified: boolean;
  fullName: string;
  phoneNumber?: string | null;
}) {
  try {
    const normalizedEmail = params.email.trim().toLowerCase();
    const shouldBeAdmin = params.emailVerified && normalizedEmail === getInitialAdminEmail();
    const shouldBeOfficer = !shouldBeAdmin && params.emailVerified && getOfficerEmails().has(normalizedEmail);
    const cleanName = params.fullName.trim().slice(0, 100) || normalizedEmail.split('@')[0] || 'Pengguna';
    const cleanPhone = params.phoneNumber ? params.phoneNumber.trim().slice(0, 30) : null;

    const existing = await db
      .select()
      .from(users)
      .where(eq(users.uid, params.uid))
      .limit(1);

    const existingRole = existing[0]?.role;
    const targetRole: UserRole = shouldBeAdmin
      ? 'ADMIN'
      : shouldBeOfficer
        ? (existingRole === 'ADMIN' ? 'ADMIN' : 'OFFICER')
        : (existingRole ?? 'CITIZEN');

    const updateSet: {
      email: string;
      fullName: string;
      role?: UserRole;
      phoneNumber?: string | null;
    } = {
      email: normalizedEmail,
      fullName: cleanName,
    };

    if (shouldBeAdmin && existingRole !== 'ADMIN') {
      updateSet.role = 'ADMIN';
    } else if (shouldBeOfficer && existingRole === 'CITIZEN') {
      updateSet.role = 'OFFICER';
    }
    if (cleanPhone !== null) {
      updateSet.phoneNumber = cleanPhone;
    }

    const [saved] = await db
      .insert(users)
      .values({
        uid: params.uid,
        email: normalizedEmail,
        fullName: cleanName,
        phoneNumber: cleanPhone,
        role: targetRole,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: updateSet,
      })
      .returning();

    return saved;
  } catch (error) {
    handleDbError(error, 'Gagal menyinkronkan data pengguna.');
  }
}

export async function getPublicMapData() {
  try {
    const [districtRows, zoneRows, pointRows, verifiedReportRows] = await Promise.all([
      db.select().from(districts).orderBy(asc(districts.districtName)),
      db
        .select({
          zoneId: floodZones.zoneId,
          districtId: floodZones.districtId,
          districtName: districts.districtName,
          zoneName: floodZones.zoneName,
          riskLevel: floodZones.riskLevel,
          avgDepthCm: floodZones.avgDepthCm,
          boundary: floodZones.boundary,
        })
        .from(floodZones)
        .innerJoin(districts, eq(floodZones.districtId, districts.districtId))
        .orderBy(asc(floodZones.zoneName)),
      db
        .select({
          pointId: evacuationPoints.pointId,
          districtId: evacuationPoints.districtId,
          districtName: districts.districtName,
          pointName: evacuationPoints.pointName,
          facilityType: evacuationPoints.facilityType,
          capacity: evacuationPoints.capacity,
          lat: evacuationPoints.lat,
          lng: evacuationPoints.lng,
        })
        .from(evacuationPoints)
        .innerJoin(districts, eq(evacuationPoints.districtId, districts.districtId))
        .orderBy(asc(evacuationPoints.pointName)),
      db
        .select({
          reportId: floodReports.reportId,
          waterLevelCm: floodReports.waterLevelCm,
          description: floodReports.description,
          status: floodReports.status,
          reportedAt: floodReports.reportedAt,
          lat: floodReports.lat,
          lng: floodReports.lng,
          districtName: districts.districtName,
        })
        .from(floodReports)
        .leftJoin(districts, eq(floodReports.districtId, districts.districtId))
        .where(eq(floodReports.status, 'VERIFIED'))
        .orderBy(desc(floodReports.reportedAt)),
    ]);

    return {
      districts: {
        type: 'FeatureCollection',
        features: districtRows.map((row) => ({
          type: 'Feature',
          geometry: row.boundary,
          properties: {
            district_id: row.districtId,
            district_name: row.districtName,
          },
        })),
      },
      zones: {
        type: 'FeatureCollection',
        features: zoneRows.map((row) => ({
          type: 'Feature',
          geometry: row.boundary,
          properties: {
            zone_id: row.zoneId,
            district_id: row.districtId,
            district_name: row.districtName,
            zone_name: row.zoneName,
            risk_level: row.riskLevel,
            avg_depth_cm: row.avgDepthCm,
          },
        })),
      },
      evacuationPoints: {
        type: 'FeatureCollection',
        features: pointRows.map((row) => ({
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [row.lng, row.lat],
          },
          properties: {
            point_id: row.pointId,
            district_id: row.districtId,
            district_name: row.districtName,
            point_name: row.pointName,
            facility_type: row.facilityType,
            capacity: row.capacity,
          },
        })),
      },
      reports: {
        type: 'FeatureCollection',
        features: verifiedReportRows.map((row) => ({
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [row.lng, row.lat],
          },
          properties: {
            report_id: row.reportId,
            water_level_cm: row.waterLevelCm,
            description: row.description,
            status: row.status,
            reported_at: row.reportedAt.toISOString(),
            district_name: row.districtName,
          },
        })),
      },
    };
  } catch (error) {
    handleDbError(error, 'Data peta gagal dimuat dari database.');
  }
}

export async function getSpatialExportData() {
  try {
    const [districtRows, zoneRows, pointRows] = await Promise.all([
      db
        .select({
          districtId: districts.districtId,
          districtName: districts.districtName,
          boundary: districts.boundary,
        })
        .from(districts)
        .orderBy(asc(districts.districtId)),
      db
        .select({
          zoneId: floodZones.zoneId,
          districtId: floodZones.districtId,
          zoneName: floodZones.zoneName,
          riskLevel: floodZones.riskLevel,
          avgDepthCm: floodZones.avgDepthCm,
          boundary: floodZones.boundary,
        })
        .from(floodZones)
        .orderBy(asc(floodZones.zoneId)),
      db
        .select({
          pointId: evacuationPoints.pointId,
          districtId: evacuationPoints.districtId,
          pointName: evacuationPoints.pointName,
          facilityType: evacuationPoints.facilityType,
          capacity: evacuationPoints.capacity,
          lat: evacuationPoints.lat,
          lng: evacuationPoints.lng,
        })
        .from(evacuationPoints)
        .orderBy(asc(evacuationPoints.pointId)),
    ]);

    return {
      districts: districtRows,
      zones: zoneRows,
      evacuationPoints: pointRows,
    };
  } catch (error) {
    handleDbError(error, 'Gagal mengambil data geospasial untuk ekspor SQL.');
  }
}

export async function listReportsForUser(userId: number, isStaff: boolean) {
  try {
    const baseQuery = db
      .select({
        reportId: floodReports.reportId,
        userId: floodReports.userId,
        waterLevelCm: floodReports.waterLevelCm,
        description: floodReports.description,
        status: floodReports.status,
        reportedAt: floodReports.reportedAt,
        lat: floodReports.lat,
        lng: floodReports.lng,
        reporterName: users.fullName,
        districtName: districts.districtName,
      })
      .from(floodReports)
      .leftJoin(users, eq(floodReports.userId, users.userId))
      .leftJoin(districts, eq(floodReports.districtId, districts.districtId));

    const rows = isStaff
      ? await baseQuery.orderBy(desc(floodReports.reportedAt))
      : await baseQuery
          .where(eq(floodReports.userId, userId))
          .orderBy(desc(floodReports.reportedAt));

    return rows.map((row) => ({
      report_id: row.reportId,
      is_mine: row.userId === userId,
      reporter: row.reporterName || 'Warga',
      district_name: row.districtName,
      water_level_cm: row.waterLevelCm,
      description: row.description,
      status: row.status,
      reported_at: row.reportedAt.toISOString(),
      lat: row.lat,
      lng: row.lng,
    }));
  } catch (error) {
    handleDbError(error, 'Gagal memuat daftar laporan.');
  }
}

export async function createFloodReport(params: {
  userId: number;
  waterLevelCm: number;
  description: string;
  lat: number;
  lng: number;
}) {
  try {
    const [districtRows, zoneRows] = await Promise.all([
      db.select().from(districts),
      db.select().from(floodZones),
    ]);

    const matchedZone = zoneRows.find((zone) => isPointInPolygon(params.lat, params.lng, zone.boundary));
    const matchedDistrict =
      districtRows.find((district) => isPointInPolygon(params.lat, params.lng, district.boundary)) ||
      (matchedZone ? districtRows.find((d) => d.districtId === matchedZone.districtId) : undefined);

    const [created] = await db
      .insert(floodReports)
      .values({
        userId: params.userId,
        districtId: matchedDistrict?.districtId ?? null,
        zoneId: matchedZone?.zoneId ?? null,
        waterLevelCm: params.waterLevelCm,
        description: params.description,
        lat: params.lat,
        lng: params.lng,
        status: 'PENDING',
      })
      .returning();

    return {
      report_id: created.reportId,
      status: created.status,
      reported_at: created.reportedAt.toISOString(),
      district_name: matchedDistrict?.districtName ?? null,
    };
  } catch (error) {
    handleDbError(error, 'Laporan gagal disimpan.');
  }
}

export async function updateFloodReportStatus(reportId: number, status: ReportStatus) {
  try {
    const [updated] = await db
      .update(floodReports)
      .set({ status })
      .where(eq(floodReports.reportId, reportId))
      .returning();

    if (!updated) {
      throw new DomainError(404, 'Laporan tidak ditemukan.');
    }

    return {
      report_id: updated.reportId,
      status: updated.status,
    };
  } catch (error) {
    handleDbError(error, 'Gagal memperbarui status laporan.');
  }
}

export async function getStaffDashboardSummary() {
  try {
    const [allDistricts, allReports] = await Promise.all([
      db
        .select({
          districtId: districts.districtId,
          districtName: districts.districtName,
        })
        .from(districts)
        .orderBy(asc(districts.districtName)),
      db
        .select({
          status: floodReports.status,
          districtId: floodReports.districtId,
        })
        .from(floodReports),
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
      if (report.districtId === null) {
        unassignedCount += 1;
      } else {
        countsByDistrict.set(report.districtId, (countsByDistrict.get(report.districtId) ?? 0) + 1);
      }
    }

    const byDistrict = allDistricts
      .map((district) => ({
        district_name: district.districtName,
        total_reports: countsByDistrict.get(district.districtId) ?? 0,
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
    handleDbError(error, 'Gagal memuat ringkasan dashboard.');
  }
}

export async function listAllUsers() {
  try {
    const rows = await db
      .select({
        userId: users.userId,
        fullName: users.fullName,
        phoneNumber: users.phoneNumber,
        email: users.email,
        role: users.role,
        officerRequestStatus: users.officerRequestStatus,
        officerRequestNote: users.officerRequestNote,
        officerRequestedAt: users.officerRequestedAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(desc(users.createdAt));

    return rows.map((row) => ({
      user_id: row.userId,
      full_name: row.fullName,
      phone_number: row.phoneNumber || row.email,
      email: row.email,
      role: row.role,
      officer_request_status: row.officerRequestStatus,
      officer_request_note: row.officerRequestNote,
      officer_requested_at: row.officerRequestedAt ? row.officerRequestedAt.toISOString() : null,
      created_at: row.createdAt.toISOString(),
    }));
  } catch (error) {
    handleDbError(error, 'Gagal memuat daftar pengguna.');
  }
}

export async function updateUserRole(userId: number, role: UserRole) {
  try {
    const [existing] = await db
      .select({
        userId: users.userId,
        officerRequestStatus: users.officerRequestStatus,
      })
      .from(users)
      .where(eq(users.userId, userId))
      .limit(1);

    if (!existing) {
      throw new DomainError(404, 'Pengguna tidak ditemukan.');
    }

    const nextRequestStatus: OfficerRequestStatus =
      role === 'OFFICER' || role === 'ADMIN'
        ? existing.officerRequestStatus === 'PENDING'
          ? 'APPROVED'
          : existing.officerRequestStatus
        : existing.officerRequestStatus === 'APPROVED'
          ? 'NONE'
          : existing.officerRequestStatus;

    const [updated] = await db
      .update(users)
      .set({ role, officerRequestStatus: nextRequestStatus })
      .where(eq(users.userId, userId))
      .returning({
        userId: users.userId,
        role: users.role,
        officerRequestStatus: users.officerRequestStatus,
      });

    return {
      user_id: updated.userId,
      role: updated.role,
      officer_request_status: updated.officerRequestStatus,
    };
  } catch (error) {
    handleDbError(error, 'Gagal memperbarui hak akses pengguna.');
  }
}

export async function submitOfficerRequest(userId: number, note: string | null) {
  try {
    const [existing] = await db
      .select({
        userId: users.userId,
        role: users.role,
        officerRequestStatus: users.officerRequestStatus,
      })
      .from(users)
      .where(eq(users.userId, userId))
      .limit(1);

    if (!existing) {
      throw new DomainError(404, 'Pengguna tidak ditemukan.');
    }
    if (existing.role !== 'CITIZEN') {
      throw new DomainError(400, 'Akun Anda sudah memiliki akses Officer atau Admin.');
    }
    if (existing.officerRequestStatus === 'PENDING') {
      throw new DomainError(
        409,
        'Pengajuan Officer Anda sudah terkirim dan sedang menunggu persetujuan Admin.',
      );
    }

    const cleanNote = note ? note.trim().slice(0, 200) : null;
    const [updated] = await db
      .update(users)
      .set({
        officerRequestStatus: 'PENDING',
        officerRequestNote: cleanNote || null,
        officerRequestedAt: new Date(),
      })
      .where(eq(users.userId, userId))
      .returning({
        officerRequestStatus: users.officerRequestStatus,
        officerRequestNote: users.officerRequestNote,
        officerRequestedAt: users.officerRequestedAt,
      });

    return {
      officerRequestStatus: updated.officerRequestStatus,
      officerRequestNote: updated.officerRequestNote,
      officerRequestedAt: updated.officerRequestedAt
        ? updated.officerRequestedAt.toISOString()
        : null,
    };
  } catch (error) {
    handleDbError(error, 'Gagal mengirim pengajuan Officer.');
  }
}

export async function reviewOfficerRequest(userId: number, action: 'APPROVE' | 'REJECT') {
  try {
    const [existing] = await db
      .select({
        userId: users.userId,
        role: users.role,
        officerRequestStatus: users.officerRequestStatus,
      })
      .from(users)
      .where(eq(users.userId, userId))
      .limit(1);

    if (!existing) {
      throw new DomainError(404, 'Pengguna tidak ditemukan.');
    }
    if (existing.role === 'ADMIN') {
      throw new DomainError(400, 'Tidak dapat mengubah status pengajuan akun Admin.');
    }

    const updateValues =
      action === 'APPROVE'
        ? { role: 'OFFICER' as UserRole, officerRequestStatus: 'APPROVED' as OfficerRequestStatus }
        : { officerRequestStatus: 'REJECTED' as OfficerRequestStatus };

    const [updated] = await db
      .update(users)
      .set(updateValues)
      .where(eq(users.userId, userId))
      .returning({
        userId: users.userId,
        role: users.role,
        officerRequestStatus: users.officerRequestStatus,
      });

    return {
      user_id: updated.userId,
      role: updated.role,
      officer_request_status: updated.officerRequestStatus,
    };
  } catch (error) {
    handleDbError(error, 'Gagal memproses pengajuan Officer.');
  }
}

export async function createDistrict(districtName: string, boundary: GeoJsonPolygon) {
  try {
    const [created] = await db
      .insert(districts)
      .values({ districtName, boundary })
      .returning();
    return { district_id: created.districtId, district_name: created.districtName };
  } catch (error) {
    handleDbError(error, 'Gagal menambahkan wilayah kecamatan.');
  }
}

export async function updateDistrict(districtId: number, districtName: string, boundary: GeoJsonPolygon) {
  try {
    const [updated] = await db
      .update(districts)
      .set({ districtName, boundary })
      .where(eq(districts.districtId, districtId))
      .returning();
    if (!updated) throw new DomainError(404, 'Wilayah kecamatan tidak ditemukan.');
    return { district_id: updated.districtId, district_name: updated.districtName };
  } catch (error) {
    handleDbError(error, 'Gagal memperbarui wilayah kecamatan.');
  }
}

export async function deleteDistrict(districtId: number) {
  try {
    const [deleted] = await db
      .delete(districts)
      .where(eq(districts.districtId, districtId))
      .returning({ districtId: districts.districtId });
    if (!deleted) throw new DomainError(404, 'Wilayah kecamatan tidak ditemukan.');
    return { deleted: true };
  } catch (error) {
    handleDbError(error, 'Gagal menghapus wilayah kecamatan. Periksa zona atau titik evakuasi terkait.');
  }
}

export async function createFloodZone(params: {
  districtId: number;
  zoneName: string;
  riskLevel: RiskLevel;
  avgDepthCm: number;
  boundary: GeoJsonPolygon;
}) {
  try {
    const [districtExists] = await db
      .select({ districtId: districts.districtId })
      .from(districts)
      .where(eq(districts.districtId, params.districtId))
      .limit(1);
    if (!districtExists) throw new DomainError(400, 'Kecamatan tidak ditemukan.');

    const [created] = await db.insert(floodZones).values(params).returning();
    return { zone_id: created.zoneId, zone_name: created.zoneName };
  } catch (error) {
    handleDbError(error, 'Gagal menambahkan zona rawan banjir.');
  }
}

export async function updateFloodZone(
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
    const [districtExists] = await db
      .select({ districtId: districts.districtId })
      .from(districts)
      .where(eq(districts.districtId, params.districtId))
      .limit(1);
    if (!districtExists) throw new DomainError(400, 'Kecamatan tidak ditemukan.');

    const [updated] = await db
      .update(floodZones)
      .set(params)
      .where(eq(floodZones.zoneId, zoneId))
      .returning();
    if (!updated) throw new DomainError(404, 'Zona rawan tidak ditemukan.');
    return { zone_id: updated.zoneId, zone_name: updated.zoneName };
  } catch (error) {
    handleDbError(error, 'Gagal memperbarui zona rawan banjir.');
  }
}

export async function deleteFloodZone(zoneId: number) {
  try {
    const [deleted] = await db
      .delete(floodZones)
      .where(eq(floodZones.zoneId, zoneId))
      .returning({ zoneId: floodZones.zoneId });
    if (!deleted) throw new DomainError(404, 'Zona rawan tidak ditemukan.');
    return { deleted: true };
  } catch (error) {
    handleDbError(error, 'Gagal menghapus zona rawan banjir.');
  }
}

export async function createEvacuationPoint(params: {
  districtId: number;
  pointName: string;
  facilityType: FacilityType;
  capacity: number;
  lat: number;
  lng: number;
}) {
  try {
    const [districtExists] = await db
      .select({ districtId: districts.districtId })
      .from(districts)
      .where(eq(districts.districtId, params.districtId))
      .limit(1);
    if (!districtExists) throw new DomainError(400, 'Kecamatan tidak ditemukan.');

    const [created] = await db.insert(evacuationPoints).values(params).returning();
    return { point_id: created.pointId, point_name: created.pointName };
  } catch (error) {
    handleDbError(error, 'Gagal menambahkan titik evakuasi.');
  }
}

export async function updateEvacuationPoint(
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
    const [districtExists] = await db
      .select({ districtId: districts.districtId })
      .from(districts)
      .where(eq(districts.districtId, params.districtId))
      .limit(1);
    if (!districtExists) throw new DomainError(400, 'Kecamatan tidak ditemukan.');

    const [updated] = await db
      .update(evacuationPoints)
      .set(params)
      .where(eq(evacuationPoints.pointId, pointId))
      .returning();
    if (!updated) throw new DomainError(404, 'Titik evakuasi tidak ditemukan.');
    return { point_id: updated.pointId, point_name: updated.pointName };
  } catch (error) {
    handleDbError(error, 'Gagal memperbarui titik evakuasi.');
  }
}

export async function deleteEvacuationPoint(pointId: number) {
  try {
    const [deleted] = await db
      .delete(evacuationPoints)
      .where(eq(evacuationPoints.pointId, pointId))
      .returning({ pointId: evacuationPoints.pointId });
    if (!deleted) throw new DomainError(404, 'Titik evakuasi tidak ditemukan.');
    return { deleted: true };
  } catch (error) {
    handleDbError(error, 'Gagal menghapus titik evakuasi.');
  }
}
