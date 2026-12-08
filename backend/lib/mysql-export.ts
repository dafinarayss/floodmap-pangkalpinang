import type { FacilityType, RiskLevel } from '../db/repository.ts';
import type { GeoJsonPolygon } from '../db/schema.ts';

export interface ExportDistrictRow {
  districtId: number;
  districtName: string;
  boundary: GeoJsonPolygon;
}

export interface ExportZoneRow {
  zoneId: number;
  districtId: number;
  zoneName: string;
  riskLevel: RiskLevel;
  avgDepthCm: number;
  boundary: GeoJsonPolygon;
}

export interface ExportEvacuationRow {
  pointId: number;
  districtId: number;
  pointName: string;
  facilityType: FacilityType;
  capacity: number;
  lat: number;
  lng: number;
}

export interface SpatialExportPayload {
  districts: ExportDistrictRow[];
  zones: ExportZoneRow[];
  evacuationPoints: ExportEvacuationRow[];
}

function escapeSqlString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\0/g, '\\0')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\x1a/g, '\\Z');
}

function sqlStr(value: string): string {
  return `'${escapeSqlString(value)}'`;
}

function sqlNum(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(value);
}

export function buildPhpMyAdminSql(data: SpatialExportPayload, generatedAtIso = new Date().toISOString()): string {
  const lines: string[] = [
    '-- ============================================================================',
    '-- FloodMap Pangkalpinang - MySQL / MariaDB Schema & Spatial Seed (Laragon)',
    `-- Generated at : ${generatedAtIso}`,
    '-- Compatible   : Laragon (MySQL 8.0+ / MariaDB 10.2+), phpMyAdmin & HeidiSQL',
    '-- Panduan      : Buka phpMyAdmin -> tab Import -> pilih file ini -> Import/Go',
    '--                Lihat ERD: klik database -> More -> Designer',
    '-- ============================================================================',
    '',
    'SET NAMES utf8mb4;',
    "SET TIME_ZONE = '+00:00';",
    'SET FOREIGN_KEY_CHECKS = 0;',
    '',
    'CREATE DATABASE IF NOT EXISTS `floodmap_pangkalpinang`',
    '  DEFAULT CHARACTER SET utf8mb4',
    '  DEFAULT COLLATE utf8mb4_unicode_ci;',
    'USE `floodmap_pangkalpinang`;',
    '',
    '-- Hapus tabel lama (urutan child -> parent) agar aman di-import ulang',
    'DROP TABLE IF EXISTS `flood_reports`;',
    'DROP TABLE IF EXISTS `evacuation_points`;',
    'DROP TABLE IF EXISTS `flood_zones`;',
    'DROP TABLE IF EXISTS `districts`;',
    'DROP TABLE IF EXISTS `users`;',
    '',
    '-- ----------------------------------------------------------------------------',
    '-- 1. Tabel users (3 peran: CITIZEN / User, OFFICER / Petugas, ADMIN)',
    '-- ----------------------------------------------------------------------------',
    'CREATE TABLE `users` (',
    '  `user_id` INT NOT NULL AUTO_INCREMENT,',
    '  `uid` VARCHAR(128) NOT NULL,',
    '  `full_name` VARCHAR(100) NOT NULL,',
    '  `email` VARCHAR(254) NOT NULL,',
    '  `phone_number` VARCHAR(30) DEFAULT NULL,',
    '  `password_hash` VARCHAR(255) DEFAULT NULL,',
    "  `role` ENUM('CITIZEN', 'OFFICER', 'ADMIN') NOT NULL DEFAULT 'CITIZEN',",
    "  `officer_request_status` ENUM('NONE', 'PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'NONE',",
    '  `officer_request_note` VARCHAR(200) DEFAULT NULL,',
    '  `officer_requested_at` DATETIME DEFAULT NULL,',
    '  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  PRIMARY KEY (`user_id`),',
    '  UNIQUE KEY `uq_users_uid` (`uid`),',
    '  UNIQUE KEY `uq_users_email` (`email`)',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;',
    '',
    '-- ----------------------------------------------------------------------------',
    '-- 2. Tabel districts (7 Kecamatan Kota Pangkalpinang)',
    '-- ----------------------------------------------------------------------------',
    'CREATE TABLE `districts` (',
    '  `district_id` INT NOT NULL AUTO_INCREMENT,',
    '  `district_name` VARCHAR(100) NOT NULL,',
    '  `boundary` JSON NOT NULL,',
    '  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  PRIMARY KEY (`district_id`),',
    '  UNIQUE KEY `uq_districts_name` (`district_name`)',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;',
    '',
    '-- ----------------------------------------------------------------------------',
    '-- 3. Tabel flood_zones (Zona Rawan Banjir per Kecamatan)',
    '-- ----------------------------------------------------------------------------',
    'CREATE TABLE `flood_zones` (',
    '  `zone_id` INT NOT NULL AUTO_INCREMENT,',
    '  `district_id` INT NOT NULL,',
    '  `zone_name` VARCHAR(100) NOT NULL,',
    "  `risk_level` ENUM('LOW', 'MEDIUM', 'HIGH') NOT NULL DEFAULT 'MEDIUM',",
    '  `avg_depth_cm` INT NOT NULL DEFAULT 0,',
    '  `boundary` JSON NOT NULL,',
    '  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  PRIMARY KEY (`zone_id`),',
    '  KEY `idx_zones_district_id` (`district_id`),',
    '  CONSTRAINT `fk_zones_district`',
    '    FOREIGN KEY (`district_id`) REFERENCES `districts` (`district_id`)',
    '    ON DELETE RESTRICT ON UPDATE CASCADE',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;',
    '',
    '-- ----------------------------------------------------------------------------',
    '-- 4. Tabel evacuation_points (Titik Evakuasi / Posko Banjir)',
    '-- ----------------------------------------------------------------------------',
    'CREATE TABLE `evacuation_points` (',
    '  `point_id` INT NOT NULL AUTO_INCREMENT,',
    '  `district_id` INT NOT NULL,',
    '  `point_name` VARCHAR(100) NOT NULL,',
    "  `facility_type` ENUM('SCHOOL', 'WORSHIP_PLACE', 'GOV_BUILDING', 'FIELD', 'OTHER') NOT NULL DEFAULT 'OTHER',",
    '  `capacity` INT NOT NULL DEFAULT 0,',
    '  `lat` DOUBLE NOT NULL,',
    '  `lng` DOUBLE NOT NULL,',
    '  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  PRIMARY KEY (`point_id`),',
    '  KEY `idx_evacuation_district_id` (`district_id`),',
    '  CONSTRAINT `fk_evacuation_district`',
    '    FOREIGN KEY (`district_id`) REFERENCES `districts` (`district_id`)',
    '    ON DELETE RESTRICT ON UPDATE CASCADE',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;',
    '',
    '-- ----------------------------------------------------------------------------',
    '-- 5. Tabel flood_reports (Laporan Genangan dari Warga)',
    '-- ----------------------------------------------------------------------------',
    'CREATE TABLE `flood_reports` (',
    '  `report_id` INT NOT NULL AUTO_INCREMENT,',
    '  `user_id` INT DEFAULT NULL,',
    '  `district_id` INT DEFAULT NULL,',
    '  `zone_id` INT DEFAULT NULL,',
    '  `water_level_cm` INT NOT NULL,',
    '  `description` VARCHAR(255) NOT NULL,',
    '  `lat` DOUBLE NOT NULL,',
    '  `lng` DOUBLE NOT NULL,',
    "  `status` ENUM('PENDING', 'VERIFIED', 'REJECTED', 'RESOLVED') NOT NULL DEFAULT 'PENDING',",
    '  `reported_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  PRIMARY KEY (`report_id`),',
    '  KEY `idx_reports_status_reported_at` (`status`, `reported_at`),',
    '  KEY `idx_reports_user_id` (`user_id`),',
    '  KEY `idx_reports_district_id` (`district_id`),',
    '  KEY `idx_reports_zone_id` (`zone_id`),',
    '  CONSTRAINT `fk_reports_user`',
    '    FOREIGN KEY (`user_id`) REFERENCES `users` (`user_id`)',
    '    ON DELETE SET NULL ON UPDATE CASCADE,',
    '  CONSTRAINT `fk_reports_district`',
    '    FOREIGN KEY (`district_id`) REFERENCES `districts` (`district_id`)',
    '    ON DELETE SET NULL ON UPDATE CASCADE,',
    '  CONSTRAINT `fk_reports_zone`',
    '    FOREIGN KEY (`zone_id`) REFERENCES `flood_zones` (`zone_id`)',
    '    ON DELETE SET NULL ON UPDATE CASCADE',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;',
    '',
  ];

  if (data.districts.length > 0) {
    lines.push('-- ----------------------------------------------------------------------------');
    lines.push(`-- Data Awal: ${data.districts.length} Kecamatan Kota Pangkalpinang`);
    lines.push('-- ----------------------------------------------------------------------------');
    lines.push('INSERT INTO `districts` (`district_id`, `district_name`, `boundary`) VALUES');
    lines.push(
      data.districts
        .map(
          (row) =>
            `  (${sqlNum(row.districtId)}, ${sqlStr(row.districtName)}, ${sqlStr(JSON.stringify(row.boundary))})`,
        )
        .join(',\n') + ';',
    );
    lines.push('');
  }

  if (data.zones.length > 0) {
    lines.push('-- ----------------------------------------------------------------------------');
    lines.push(`-- Data Awal: ${data.zones.length} Zona Rawan Banjir`);
    lines.push('-- ----------------------------------------------------------------------------');
    lines.push('INSERT INTO `flood_zones` (`zone_id`, `district_id`, `zone_name`, `risk_level`, `avg_depth_cm`, `boundary`) VALUES');
    lines.push(
      data.zones
        .map(
          (row) =>
            `  (${sqlNum(row.zoneId)}, ${sqlNum(row.districtId)}, ${sqlStr(row.zoneName)}, ${sqlStr(row.riskLevel)}, ${sqlNum(row.avgDepthCm)}, ${sqlStr(JSON.stringify(row.boundary))})`,
        )
        .join(',\n') + ';',
    );
    lines.push('');
  }

  if (data.evacuationPoints.length > 0) {
    lines.push('-- ----------------------------------------------------------------------------');
    lines.push(`-- Data Awal: ${data.evacuationPoints.length} Titik Evakuasi / Posko`);
    lines.push('-- ----------------------------------------------------------------------------');
    lines.push('INSERT INTO `evacuation_points` (`point_id`, `district_id`, `point_name`, `facility_type`, `capacity`, `lat`, `lng`) VALUES');
    lines.push(
      data.evacuationPoints
        .map(
          (row) =>
            `  (${sqlNum(row.pointId)}, ${sqlNum(row.districtId)}, ${sqlStr(row.pointName)}, ${sqlStr(row.facilityType)}, ${sqlNum(row.capacity)}, ${sqlNum(row.lat)}, ${sqlNum(row.lng)})`,
        )
        .join(',\n') + ';',
    );
    lines.push('');
  }

  lines.push('-- Catatan privasi: tabel `users` dan `flood_reports` sengaja dibiarkan kosong');
  lines.push('-- agar data email/UID pribadi pengguna tidak ikut tersebar di GitHub.');
  lines.push('');
  lines.push('SET FOREIGN_KEY_CHECKS = 1;');
  lines.push('');

  return lines.join('\n');
}
