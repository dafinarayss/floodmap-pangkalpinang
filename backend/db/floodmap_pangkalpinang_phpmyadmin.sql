-- ============================================================================
-- FloodMap Pangkalpinang - MySQL / MariaDB Schema & Spatial Seed (Laragon)
-- Generated at : 2026-12-07T07:19:15.873Z
-- Compatible   : Laragon (MySQL 8.0+ / MariaDB 10.2+), phpMyAdmin & HeidiSQL
-- Panduan      : Buka phpMyAdmin -> tab Import -> pilih file ini -> Import/Go
--                Lihat ERD: klik database -> More -> Designer
-- ============================================================================

SET NAMES utf8mb4;
SET TIME_ZONE = '+00:00';
SET FOREIGN_KEY_CHECKS = 0;

CREATE DATABASE IF NOT EXISTS `floodmap_pangkalpinang`
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;
USE `floodmap_pangkalpinang`;

-- Hapus tabel lama (urutan child -> parent) agar aman di-import ulang
DROP TABLE IF EXISTS `flood_reports`;
DROP TABLE IF EXISTS `evacuation_points`;
DROP TABLE IF EXISTS `flood_zones`;
DROP TABLE IF EXISTS `districts`;
DROP TABLE IF EXISTS `users`;

-- ----------------------------------------------------------------------------
-- 1. Tabel users (3 peran: CITIZEN / User, OFFICER / Petugas, ADMIN)
-- ----------------------------------------------------------------------------
CREATE TABLE `users` (
  `user_id` INT NOT NULL AUTO_INCREMENT,
  `uid` VARCHAR(128) NOT NULL,
  `full_name` VARCHAR(100) NOT NULL,
  `email` VARCHAR(254) NOT NULL,
  `phone_number` VARCHAR(30) DEFAULT NULL,
  `password_hash` VARCHAR(255) DEFAULT NULL,
  `role` ENUM('CITIZEN', 'OFFICER', 'ADMIN') NOT NULL DEFAULT 'CITIZEN',
  `officer_request_status` ENUM('NONE', 'PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'NONE',
  `officer_request_note` VARCHAR(200) DEFAULT NULL,
  `officer_requested_at` DATETIME DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`),
  UNIQUE KEY `uq_users_uid` (`uid`),
  UNIQUE KEY `uq_users_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 2. Tabel districts (7 Kecamatan Kota Pangkalpinang)
-- ----------------------------------------------------------------------------
CREATE TABLE `districts` (
  `district_id` INT NOT NULL AUTO_INCREMENT,
  `district_name` VARCHAR(100) NOT NULL,
  `boundary` JSON NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`district_id`),
  UNIQUE KEY `uq_districts_name` (`district_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 3. Tabel flood_zones (Zona Rawan Banjir per Kecamatan)
-- ----------------------------------------------------------------------------
CREATE TABLE `flood_zones` (
  `zone_id` INT NOT NULL AUTO_INCREMENT,
  `district_id` INT NOT NULL,
  `zone_name` VARCHAR(100) NOT NULL,
  `risk_level` ENUM('LOW', 'MEDIUM', 'HIGH') NOT NULL DEFAULT 'MEDIUM',
  `avg_depth_cm` INT NOT NULL DEFAULT 0,
  `boundary` JSON NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`zone_id`),
  KEY `idx_zones_district_id` (`district_id`),
  CONSTRAINT `fk_zones_district`
    FOREIGN KEY (`district_id`) REFERENCES `districts` (`district_id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 4. Tabel evacuation_points (Titik Evakuasi / Posko Banjir)
-- ----------------------------------------------------------------------------
CREATE TABLE `evacuation_points` (
  `point_id` INT NOT NULL AUTO_INCREMENT,
  `district_id` INT NOT NULL,
  `point_name` VARCHAR(100) NOT NULL,
  `facility_type` ENUM('SCHOOL', 'WORSHIP_PLACE', 'GOV_BUILDING', 'FIELD', 'OTHER') NOT NULL DEFAULT 'OTHER',
  `capacity` INT NOT NULL DEFAULT 0,
  `lat` DOUBLE NOT NULL,
  `lng` DOUBLE NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`point_id`),
  KEY `idx_evacuation_district_id` (`district_id`),
  CONSTRAINT `fk_evacuation_district`
    FOREIGN KEY (`district_id`) REFERENCES `districts` (`district_id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 5. Tabel flood_reports (Laporan Genangan dari Warga)
-- ----------------------------------------------------------------------------
CREATE TABLE `flood_reports` (
  `report_id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT DEFAULT NULL,
  `district_id` INT DEFAULT NULL,
  `zone_id` INT DEFAULT NULL,
  `water_level_cm` INT NOT NULL,
  `description` VARCHAR(255) NOT NULL,
  `lat` DOUBLE NOT NULL,
  `lng` DOUBLE NOT NULL,
  `status` ENUM('PENDING', 'VERIFIED', 'REJECTED', 'RESOLVED') NOT NULL DEFAULT 'PENDING',
  `reported_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`report_id`),
  KEY `idx_reports_status_reported_at` (`status`, `reported_at`),
  KEY `idx_reports_user_id` (`user_id`),
  KEY `idx_reports_district_id` (`district_id`),
  KEY `idx_reports_zone_id` (`zone_id`),
  CONSTRAINT `fk_reports_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`user_id`)
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_reports_district`
    FOREIGN KEY (`district_id`) REFERENCES `districts` (`district_id`)
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_reports_zone`
    FOREIGN KEY (`zone_id`) REFERENCES `flood_zones` (`zone_id`)
    ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- Data Awal: 7 Kecamatan Kota Pangkalpinang
-- ----------------------------------------------------------------------------
INSERT INTO `districts` (`district_id`, `district_name`, `boundary`) VALUES
  (1, 'Bukit Intan', '{"type":"Polygon","coordinates":[[[106.126,-2.126],[106.168,-2.126],[106.168,-2.168],[106.136,-2.168],[106.136,-2.132],[106.126,-2.132],[106.126,-2.126]]]}'),
  (2, 'Gabek', '{"type":"Polygon","coordinates":[[[106.105,-2.075],[106.134,-2.075],[106.134,-2.104],[106.126,-2.118],[106.105,-2.118],[106.105,-2.075]]]}'),
  (3, 'Gerunggang', '{"type":"Polygon","coordinates":[[[106.065,-2.085],[106.105,-2.085],[106.105,-2.118],[106.108,-2.126],[106.108,-2.138],[106.065,-2.138],[106.065,-2.085]]]}'),
  (4, 'Girimaya', '{"type":"Polygon","coordinates":[[[106.118,-2.132],[106.136,-2.132],[106.136,-2.158],[106.118,-2.158],[106.118,-2.132]]]}'),
  (5, 'Pangkal Balam', '{"type":"Polygon","coordinates":[[[106.134,-2.088],[106.158,-2.088],[106.16,-2.126],[106.126,-2.126],[106.126,-2.118],[106.134,-2.104],[106.134,-2.088]]]}'),
  (6, 'Rangkui', '{"type":"Polygon","coordinates":[[[106.085,-2.138],[106.108,-2.138],[106.108,-2.132],[106.118,-2.132],[106.118,-2.156],[106.085,-2.156],[106.085,-2.138]]]}'),
  (7, 'Taman Sari', '{"type":"Polygon","coordinates":[[[106.105,-2.118],[106.126,-2.118],[106.126,-2.132],[106.108,-2.132],[106.108,-2.126],[106.105,-2.118]]]}');

-- ----------------------------------------------------------------------------
-- Data Awal: 7 Zona Rawan Banjir
-- ----------------------------------------------------------------------------
INSERT INTO `flood_zones` (`zone_id`, `district_id`, `zone_name`, `risk_level`, `avg_depth_cm`, `boundary`) VALUES
  (1, 1, 'Cekungan Air Itam & Pasir Putih', 'MEDIUM', 35, '{"type":"Polygon","coordinates":[[[106.139,-2.139],[106.152,-2.139],[106.152,-2.15],[106.139,-2.15],[106.139,-2.139]]]}'),
  (2, 2, 'Alur Sungai Selindung', 'MEDIUM', 30, '{"type":"Polygon","coordinates":[[[106.112,-2.094],[106.124,-2.094],[106.124,-2.106],[106.112,-2.106],[106.112,-2.094]]]}'),
  (3, 3, 'Genangan Drainase Kacang Pedang', 'LOW', 20, '{"type":"Polygon","coordinates":[[[106.09,-2.117],[106.103,-2.117],[106.103,-2.128],[106.09,-2.128],[106.09,-2.117]]]}'),
  (4, 4, 'Kawasan Pasar Padi', 'HIGH', 50, '{"type":"Polygon","coordinates":[[[106.12,-2.134],[106.131,-2.134],[106.131,-2.144],[106.12,-2.144],[106.12,-2.134]]]}'),
  (5, 5, 'Pesisir & Muara Pangkal Balam', 'HIGH', 55, '{"type":"Polygon","coordinates":[[[106.135,-2.106],[106.149,-2.106],[106.149,-2.119],[106.135,-2.119],[106.135,-2.106]]]}'),
  (6, 6, 'Sempadan Sungai Rangkui', 'HIGH', 60, '{"type":"Polygon","coordinates":[[[106.104,-2.135],[106.116,-2.135],[106.116,-2.145],[106.104,-2.145],[106.104,-2.135]]]}'),
  (7, 7, 'Kampung Opas / Opas Indah', 'MEDIUM', 30, '{"type":"Polygon","coordinates":[[[106.113,-2.121],[106.123,-2.121],[106.123,-2.129],[106.113,-2.129],[106.113,-2.121]]]}');

-- ----------------------------------------------------------------------------
-- Data Awal: 7 Titik Evakuasi / Posko
-- ----------------------------------------------------------------------------
INSERT INTO `evacuation_points` (`point_id`, `district_id`, `point_name`, `facility_type`, `capacity`, `lat`, `lng`) VALUES
  (1, 1, 'Kompleks Perkantoran Air Itam', 'GOV_BUILDING', 450, -2.1528, 106.1495),
  (2, 2, 'Lapangan Gabek', 'FIELD', 300, -2.0985, 106.1162),
  (3, 3, 'SD Negeri Kawasan Bukit Merapin', 'SCHOOL', 250, -2.1145, 106.0945),
  (4, 4, 'Masjid Kawasan Girimaya', 'WORSHIP_PLACE', 280, -2.1462, 106.1268),
  (5, 5, 'Gedung Balai Kecamatan Pangkal Balam', 'GOV_BUILDING', 220, -2.1155, 106.1342),
  (6, 6, 'Masjid Jamik Pangkalpinang', 'WORSHIP_PLACE', 400, -2.1346, 106.1112),
  (7, 7, 'Alun-Alun Taman Merdeka', 'FIELD', 600, -2.1279, 106.1127);

-- Catatan privasi: tabel `users` dan `flood_reports` sengaja dibiarkan kosong
-- agar data email/UID pribadi pengguna tidak ikut tersebar di GitHub.

SET FOREIGN_KEY_CHECKS = 1;
