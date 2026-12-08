import { isMysqlMode } from '../lib/runtime-mode.ts';
import * as pgRepo from './repository.ts';
import * as mysqlRepo from './mysql-repository.ts';
import type { GeoJsonPolygon } from './schema.ts';

export {
  DomainError,
  type FacilityType,
  type OfficerRequestStatus,
  type ReportStatus,
  type RiskLevel,
  type UserRole,
  syncFirebaseUser,
} from './repository.ts';

export {
  authenticateLocalUserMysql as authenticateLocalUser,
  getLocalUserByIdMysql as getLocalUserById,
  hasAnyAdminMysql as hasAnyAdminLocal,
  registerLocalUserMysql as registerLocalUser,
} from './mysql-repository.ts';

export function getPublicMapData() {
  return isMysqlMode() ? mysqlRepo.getPublicMapDataMysql() : pgRepo.getPublicMapData();
}

export function getSpatialExportData() {
  return isMysqlMode() ? mysqlRepo.getSpatialExportDataMysql() : pgRepo.getSpatialExportData();
}

export function listReportsForUser(userId: number, isStaff: boolean) {
  return isMysqlMode()
    ? mysqlRepo.listReportsForUserMysql(userId, isStaff)
    : pgRepo.listReportsForUser(userId, isStaff);
}

export function createFloodReport(params: {
  userId: number;
  waterLevelCm: number;
  description: string;
  lat: number;
  lng: number;
}) {
  return isMysqlMode() ? mysqlRepo.createFloodReportMysql(params) : pgRepo.createFloodReport(params);
}

export function updateFloodReportStatus(reportId: number, status: pgRepo.ReportStatus) {
  return isMysqlMode()
    ? mysqlRepo.updateFloodReportStatusMysql(reportId, status)
    : pgRepo.updateFloodReportStatus(reportId, status);
}

export function getStaffDashboardSummary() {
  return isMysqlMode()
    ? mysqlRepo.getStaffDashboardSummaryMysql()
    : pgRepo.getStaffDashboardSummary();
}

export function listAllUsers() {
  return isMysqlMode() ? mysqlRepo.listAllUsersMysql() : pgRepo.listAllUsers();
}

export function updateUserRole(userId: number, role: pgRepo.UserRole) {
  return isMysqlMode() ? mysqlRepo.updateUserRoleMysql(userId, role) : pgRepo.updateUserRole(userId, role);
}

export function submitOfficerRequest(userId: number, note: string | null) {
  return isMysqlMode()
    ? mysqlRepo.submitOfficerRequestMysql(userId, note)
    : pgRepo.submitOfficerRequest(userId, note);
}

export function reviewOfficerRequest(userId: number, action: 'APPROVE' | 'REJECT') {
  return isMysqlMode()
    ? mysqlRepo.reviewOfficerRequestMysql(userId, action)
    : pgRepo.reviewOfficerRequest(userId, action);
}

export function createDistrict(districtName: string, boundary: GeoJsonPolygon) {
  return isMysqlMode()
    ? mysqlRepo.createDistrictMysql(districtName, boundary)
    : pgRepo.createDistrict(districtName, boundary);
}

export function updateDistrict(districtId: number, districtName: string, boundary: GeoJsonPolygon) {
  return isMysqlMode()
    ? mysqlRepo.updateDistrictMysql(districtId, districtName, boundary)
    : pgRepo.updateDistrict(districtId, districtName, boundary);
}

export function deleteDistrict(districtId: number) {
  return isMysqlMode() ? mysqlRepo.deleteDistrictMysql(districtId) : pgRepo.deleteDistrict(districtId);
}

export function createFloodZone(params: {
  districtId: number;
  zoneName: string;
  riskLevel: pgRepo.RiskLevel;
  avgDepthCm: number;
  boundary: GeoJsonPolygon;
}) {
  return isMysqlMode() ? mysqlRepo.createFloodZoneMysql(params) : pgRepo.createFloodZone(params);
}

export function updateFloodZone(
  zoneId: number,
  params: {
    districtId: number;
    zoneName: string;
    riskLevel: pgRepo.RiskLevel;
    avgDepthCm: number;
    boundary: GeoJsonPolygon;
  },
) {
  return isMysqlMode()
    ? mysqlRepo.updateFloodZoneMysql(zoneId, params)
    : pgRepo.updateFloodZone(zoneId, params);
}

export function deleteFloodZone(zoneId: number) {
  return isMysqlMode() ? mysqlRepo.deleteFloodZoneMysql(zoneId) : pgRepo.deleteFloodZone(zoneId);
}

export function createEvacuationPoint(params: {
  districtId: number;
  pointName: string;
  facilityType: pgRepo.FacilityType;
  capacity: number;
  lat: number;
  lng: number;
}) {
  return isMysqlMode()
    ? mysqlRepo.createEvacuationPointMysql(params)
    : pgRepo.createEvacuationPoint(params);
}

export function updateEvacuationPoint(
  pointId: number,
  params: {
    districtId: number;
    pointName: string;
    facilityType: pgRepo.FacilityType;
    capacity: number;
    lat: number;
    lng: number;
  },
) {
  return isMysqlMode()
    ? mysqlRepo.updateEvacuationPointMysql(pointId, params)
    : pgRepo.updateEvacuationPoint(pointId, params);
}

export function deleteEvacuationPoint(pointId: number) {
  return isMysqlMode()
    ? mysqlRepo.deleteEvacuationPointMysql(pointId)
    : pgRepo.deleteEvacuationPoint(pointId);
}
