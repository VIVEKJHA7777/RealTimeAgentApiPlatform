// CONTROLLER for an API's user-login settings (Phase 9, task 9.2b): HTTP in/out only.
import type { Request, Response } from 'express';
import { validate } from '../../../lib/validate.js';
import { saveUserLoginSchema, testConnectionSchema, tryTokenSchema } from './user-login.schemas.js';
import * as userLogin from './user-login.service.js';

// GET …/apis/:apiSlug/user-login → 200 { userLogin (defaults + version 0 when never saved), memberSources }
export async function get(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  res.json(await userLogin.getUserLogin(req.api!));
}

// PUT …/apis/:apiSlug/user-login { version, enabled, discoveryUrl, issuer, jwksUrl, audience, requiredScope,
//   allowedClients, userClaim, memberProfileSourceId, memberOffersSourceId } → 200 (as GET, version + 1)
//   · 400 VALIDATION_ERROR / USER_LOGIN_INVALID (member files) · 409 USER_LOGIN_CHANGED
export async function save(req: Request, res: Response) {
  const input = validate(saveUserLoginSchema, req.body ?? {});
  res.set('Cache-Control', 'no-store');
  res.json(await userLogin.saveUserLogin(req.api!, input, req.user!.email));
}

// POST …/apis/:apiSlug/user-login/test-connection { discoveryUrl, requiredScope? }
//   → 200 { ok, steps, problems, warnings, found } (a failed test is still 200: the result IS the answer)
//   · 400 VALIDATION_ERROR · 429 TOO_MANY_CONNECTION_TESTS (20 per minute per user)
export async function testConnection(req: Request, res: Response) {
  const input = validate(testConnectionSchema, req.body ?? {});
  res.set('Cache-Control', 'no-store');
  res.json(await userLogin.testConnection(req.user!.id, input.discoveryUrl, input.requiredScope));
}

// POST …/apis/:apiSlug/user-login/try-token { token } (9.7b) → 200 { ok, status, code, message, loginEnabled, user,
//   expiresAt, check (claims, no token), members } (a refused token is still 200: the result IS the answer)
//   · 400 VALIDATION_ERROR · 409 USER_LOGIN_NOT_SET · 429 TOO_MANY_TOKEN_TRIES
export async function tryToken(req: Request, res: Response) {
  const input = validate(tryTokenSchema, req.body ?? {});
  res.set('Cache-Control', 'no-store');
  res.json(await userLogin.tryToken(req.api!, req.user!.id, input.token));
}
