// Checks the login token that Cloudflare Access adds to each request. The token is verified here
// from scratch, so reaching the Worker without going through Access gets you nothing.
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { AppEnv } from "./app.ts";
import { HttpError } from "./http.ts";

export type AccessEnv = AppEnv & {
  /** Such as "my-team.cloudflareaccess.com", with no https:// in front. */
  ACCESS_TEAM_DOMAIN?: string;
  /** The Application Audience (AUD) tag of the Access application: 64 hex characters. */
  ACCESS_AUD?: string;
  /** Separated by commas. */
  ALLOWED_EMAILS?: string;
};

/** Plain ASCII only, so no look-alike letter can turn into an allowed address when lowercased. */
const EMAIL = /^[!-~]+@[!-~]+$/;

/** Throws, which refuses the request, unless every setting is present and well formed. */
function readConfig(env: AccessEnv): { team: string; audience: string; emails: string[] } {
  const team = env.ACCESS_TEAM_DOMAIN ?? "";
  const audience = env.ACCESS_AUD ?? "";
  const emails = (env.ALLOWED_EMAILS ?? "").split(",").map((email) => email.trim().toLowerCase());
  const bad = [
    /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) ? "" : "ACCESS_TEAM_DOMAIN",
    /^[0-9a-f]{64}$/.test(audience) ? "" : "ACCESS_AUD",
    emails.every((email) => EMAIL.test(email)) ? "" : "ALLOWED_EMAILS",
  ].filter(Boolean);
  if (bad.length) {
    console.error(`Refusing every request. Missing or malformed: ${bad.join(", ")}`);
    throw new HttpError(500, "The app is not set up yet.");
  }
  return { team, audience, emails };
}

// Kept between requests so the public keys aren't downloaded every time. jose refreshes them.
let cached: { team: string; keys: JWTVerifyGetKey } | null = null;

function keysOf(team: string): JWTVerifyGetKey {
  if (cached?.team !== team) cached = { team, keys: createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`)) };
  return cached.keys;
}

export async function authenticateWithAccess(request: Request, env: AccessEnv): Promise<true> {
  const { team, audience, emails } = readConfig(env);
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) throw new HttpError(401, "You're not signed in.");
  let email: unknown;
  try {
    const { payload } = await jwtVerify(token, keysOf(team), {
      algorithms: ["RS256"],
      issuer: `https://${team}`,
      audience,
      requiredClaims: ["exp"],
    });
    email = payload["email"];
  } catch (error) {
    if (couldNotCheck(error)) throw error;
    throw new HttpError(401, "Your sign-in is not valid. Reload the page to sign in again.");
  }
  if (typeof email !== "string" || !EMAIL.test(email) || !emails.includes(email.toLowerCase())) {
    throw new HttpError(403, "This account can't use this app.");
  }
  return true;
}

/** True when the keys couldn't be fetched. That still refuses the request, but as a 500, not "signed out". */
function couldNotCheck(error: unknown): boolean {
  return !(error instanceof errors.JOSEError) || error.code === "ERR_JOSE_GENERIC" || error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid;
}
