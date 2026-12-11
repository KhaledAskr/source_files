import jwt from 'jsonwebtoken';
import { config } from '../config.js';

/**
 * Sign a short-lived access token (carried in Authorization header).
 */
export function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, username: user.username },
    config.jwt.accessSecret,
    { expiresIn: config.jwt.accessExpires }
  );
}

/**
 * Sign a long-lived refresh token (stored in httpOnly cookie).
 */
export function signRefreshToken(user) {
  return jwt.sign(
    { sub: user.id, type: 'refresh', ver: user.refreshTokenVersion ?? 0 }, // v123 — إصدار الجلسة للإبطال عند استعادة/تغيير كلمة المرور
    config.jwt.refreshSecret,
    { expiresIn: config.jwt.refreshExpires }
  );
}

/**
 * Verify access token. Throws on invalid/expired.
 */
export function verifyAccessToken(token) {
  return jwt.verify(token, config.jwt.accessSecret);
}

/**
 * Verify refresh token. Throws on invalid/expired.
 */
export function verifyRefreshToken(token) {
  return jwt.verify(token, config.jwt.refreshSecret);
}
