import type { GeoJsonPolygon } from '../db/schema.ts';

const MAX_POLYGON_VERTICES = 5000;

export function isValidCoordinate(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function validateGeoJsonPolygon(input: unknown): {
  valid: boolean;
  message?: string;
  polygon?: GeoJsonPolygon;
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, message: 'Batas wilayah harus berupa objek GeoJSON Polygon.' };
  }

  const candidate = input as Record<string, unknown>;
  if (candidate.type !== 'Polygon' || !Array.isArray(candidate.coordinates) || candidate.coordinates.length === 0) {
    return { valid: false, message: 'Format batas harus berupa GeoJSON bertipe Polygon dengan koordinat valid.' };
  }

  let totalVertices = 0;
  const normalizedRings: number[][][] = [];

  for (const ring of candidate.coordinates) {
    if (!Array.isArray(ring) || ring.length < 4) {
      return { valid: false, message: 'Setiap poligon harus memiliki minimal 4 titik koordinat.' };
    }

    const normalizedRing: number[][] = [];
    for (const point of ring) {
      totalVertices += 1;
      if (totalVertices > MAX_POLYGON_VERTICES) {
        return { valid: false, message: 'Jumlah titik koordinat poligon melebihi batas maksimum.' };
      }
      if (!Array.isArray(point) || point.length < 2) {
        return { valid: false, message: 'Setiap koordinat harus berbentuk [longitude, latitude].' };
      }
      const lng = Number(point[0]);
      const lat = Number(point[1]);
      if (!isValidCoordinate(lat, lng)) {
        return { valid: false, message: 'Nilai longitude/latitude berada di luar rentang valid.' };
      }
      normalizedRing.push([lng, lat]);
    }

    const first = normalizedRing[0];
    const last = normalizedRing[normalizedRing.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      return { valid: false, message: 'Poligon harus tertutup (titik awal dan titik akhir harus sama).' };
    }

    normalizedRings.push(normalizedRing);
  }

  return {
    valid: true,
    polygon: {
      type: 'Polygon',
      coordinates: normalizedRings,
    },
  };
}

function isPointInRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];

    const intersects =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function isPointInPolygon(lat: number, lng: number, polygon: GeoJsonPolygon): boolean {
  if (!polygon?.coordinates?.length) return false;
  if (!isPointInRing(lng, lat, polygon.coordinates[0])) return false;
  for (let i = 1; i < polygon.coordinates.length; i += 1) {
    if (isPointInRing(lng, lat, polygon.coordinates[i])) return false;
  }
  return true;
}
