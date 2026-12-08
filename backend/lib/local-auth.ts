import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_KEY_LENGTH = 64;
const TOKEN_TTL_SECONDS = 60 * 60 * 12; // 12 hours

// Dummy hash used to keep login verification timing consistent when an account does not exist.
const DUMMY_SALT = crypto.randomBytes(16).toString('hex');
const DUMMY_DERIVED = crypto.scryptSync('dummy-verification-placeholder', DUMMY_SALT, SCRYPT_KEY_LENGTH).toString('hex');
const DUMMY_HASH = `scrypt$${DUMMY_SALT}$${DUMMY_DERIVED}`;

let ephemeralSecret: Buffer | null = null;

function getSigningSecret(): Buffer {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured.length >= 16) {
    return Buffer.from(configured, 'utf8');
  }
  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(32);
  }
  return ephemeralSecret;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, SCRYPT_KEY_LENGTH)) as Buffer;
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string | null | undefined): Promise<boolean> {
  const target = storedHash && storedHash.startsWith('scrypt$') ? storedHash : DUMMY_HASH;
  const parts = target.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (expectedBuf.length !== SCRYPT_KEY_LENGTH) {
    return false;
  }
  const actualBuf = (await scryptAsync(password, salt, SCRYPT_KEY_LENGTH)) as Buffer;
  const matched = crypto.timingSafeEqual(actualBuf, expectedBuf);
  return Boolean(storedHash && storedHash.startsWith('scrypt$') && matched);
}

export interface LocalTokenPayload {
  sub: number;
  iat: number;
  exp: number;
}

export function signLocalSessionToken(userId: number): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'FM' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, iat: now, exp: now + TOKEN_TTL_SECONDS }),
  ).toString('base64url');
  const data = `${header}.${payload}`;
  const signature = crypto
    .createHmac('sha256', getSigningSecret())
    .update(data)
    .digest('base64url');
  return `${data}.${signature}`;
}

export function verifyLocalSessionToken(token: string): LocalTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  if (!header || !payload || !signature) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`${header}.${payload}`)
    .digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<LocalTokenPayload>;
    const now = Math.floor(Date.now() / 1000);
    if (
      typeof parsed.sub !== 'number' ||
      !Number.isInteger(parsed.sub) ||
      parsed.sub <= 0 ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= now ||
      typeof parsed.iat !== 'number'
    ) {
      return null;
    }
    return { sub: parsed.sub, iat: parsed.iat, exp: parsed.exp };
  } catch {
    return null;
  }
}
