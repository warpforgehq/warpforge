// One OAuth owner: RS256 access tokens with the expected issuer, subject,
// audience, authorized party and expiry.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Config } from './config.ts';

export type Verifier = (token: string) => Promise<ReadonlySet<string> | null>;

export function createVerifier(config: Config, keys?: JWTVerifyGetKey): Verifier {
  const jwks = keys ?? createRemoteJWKSet(new URL(config.jwks), { timeoutDuration: 8_000 });
  return async (token) => {
    if (token.length > 8192) return null;
    try {
      const { payload } = await jwtVerify(token, jwks, {
        algorithms: ['RS256'],
        issuer: config.issuer,
        audience: config.audience,
        subject: config.owner_subject,
        requiredClaims: ['exp', 'iss', 'sub', 'aud', 'azp'],
      });
      if (payload.azp !== config.oauth_client_id) return null;
      return new Set(typeof payload.scope === 'string' ? payload.scope.split(/\s+/).filter(Boolean) : []);
    } catch {
      return null;
    }
  };
}
