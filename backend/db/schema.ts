import { relations } from 'drizzle-orm';
import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  varchar,
} from 'drizzle-orm/pg-core';

export interface GeoJsonPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

export const userRoleEnum = pgEnum('user_role', ['CITIZEN', 'OFFICER', 'ADMIN']);
export const officerRequestStatusEnum = pgEnum('officer_request_status', [
  'NONE',
  'PENDING',
  'APPROVED',
  'REJECTED',
]);
export const riskLevelEnum = pgEnum('risk_level', ['LOW', 'MEDIUM', 'HIGH']);
export const facilityTypeEnum = pgEnum('facility_type', [
  'SCHOOL',
  'WORSHIP_PLACE',
  'GOV_BUILDING',
  'FIELD',
  'OTHER',
]);
export const reportStatusEnum = pgEnum('report_status', [
  'PENDING',
  'VERIFIED',
  'REJECTED',
  'RESOLVED',
]);

export const users = pgTable('users', {
  userId: serial('user_id').primaryKey(),
  uid: text('uid').notNull().unique(),
  fullName: varchar('full_name', { length: 100 }).notNull(),
  email: varchar('email', { length: 254 }).notNull().unique(),
  phoneNumber: varchar('phone_number', { length: 30 }),
  role: userRoleEnum('role').notNull().default('CITIZEN'),
  officerRequestStatus: officerRequestStatusEnum('officer_request_status').notNull().default('NONE'),
  officerRequestNote: varchar('officer_request_note', { length: 200 }),
  officerRequestedAt: timestamp('officer_requested_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const districts = pgTable('districts', {
  districtId: serial('district_id').primaryKey(),
  districtName: varchar('district_name', { length: 100 }).notNull().unique(),
  boundary: jsonb('boundary').$type<GeoJsonPolygon>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const floodZones = pgTable(
  'flood_zones',
  {
    zoneId: serial('zone_id').primaryKey(),
    districtId: integer('district_id')
      .notNull()
      .references(() => districts.districtId, { onDelete: 'restrict' }),
    zoneName: varchar('zone_name', { length: 100 }).notNull(),
    riskLevel: riskLevelEnum('risk_level').notNull().default('MEDIUM'),
    avgDepthCm: integer('avg_depth_cm').notNull().default(0),
    boundary: jsonb('boundary').$type<GeoJsonPolygon>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_zones_district_id').on(table.districtId)],
);

export const evacuationPoints = pgTable(
  'evacuation_points',
  {
    pointId: serial('point_id').primaryKey(),
    districtId: integer('district_id')
      .notNull()
      .references(() => districts.districtId, { onDelete: 'restrict' }),
    pointName: varchar('point_name', { length: 100 }).notNull(),
    facilityType: facilityTypeEnum('facility_type').notNull().default('OTHER'),
    capacity: integer('capacity').notNull().default(0),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_evacuation_district_id').on(table.districtId)],
);

export const floodReports = pgTable(
  'flood_reports',
  {
    reportId: serial('report_id').primaryKey(),
    userId: integer('user_id').references(() => users.userId, { onDelete: 'set null' }),
    districtId: integer('district_id').references(() => districts.districtId, {
      onDelete: 'set null',
    }),
    zoneId: integer('zone_id').references(() => floodZones.zoneId, { onDelete: 'set null' }),
    waterLevelCm: integer('water_level_cm').notNull(),
    description: varchar('description', { length: 255 }).notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    status: reportStatusEnum('status').notNull().default('PENDING'),
    reportedAt: timestamp('reported_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_reports_status_reported_at').on(table.status, table.reportedAt),
    index('idx_reports_user_id').on(table.userId),
    index('idx_reports_district_id').on(table.districtId),
  ],
);

export const usersRelations = relations(users, ({ many }) => ({
  reports: many(floodReports),
}));

export const districtsRelations = relations(districts, ({ many }) => ({
  zones: many(floodZones),
  evacuationPoints: many(evacuationPoints),
  reports: many(floodReports),
}));

export const floodZonesRelations = relations(floodZones, ({ one, many }) => ({
  district: one(districts, {
    fields: [floodZones.districtId],
    references: [districts.districtId],
  }),
  reports: many(floodReports),
}));

export const evacuationPointsRelations = relations(evacuationPoints, ({ one }) => ({
  district: one(districts, {
    fields: [evacuationPoints.districtId],
    references: [districts.districtId],
  }),
}));

export const floodReportsRelations = relations(floodReports, ({ one }) => ({
  reporter: one(users, {
    fields: [floodReports.userId],
    references: [users.userId],
  }),
  district: one(districts, {
    fields: [floodReports.districtId],
    references: [districts.districtId],
  }),
  zone: one(floodZones, {
    fields: [floodReports.zoneId],
    references: [floodZones.zoneId],
  }),
}));
