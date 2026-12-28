// Runs the production entry itself. Only the network is replaced, to serve our own public keys.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { exportJWK, exportSPKI, generateKeyPair, SignJWT, UnsecuredJWT, type JWTPayload } from "jose";
import dev from "../src/worker/dev.ts";
import app from "../src/worker/index.ts";
import type { AccessEnv } from "../src/worker/access.ts";

const SITE = "https://workout.example";
const TEAM = "test-team.cloudflareaccess.com";
const AUD = "a".repeat(64);
const EMAIL = "one@example.com";
const GOOD: JWTPayload = { email: EMAIL };

const real = await generateKeyPair("RS256", { extractable: true });
const attacker = await generateKeyPair("RS256");
const realFetch = globalThis.fetch;
const realError = console.error;
let fetched: string[] = [];
let logged = "";
let keyServerIsDown = false;
let served = 0;

before(async () => {
  const keys = [{ ...(await exportJWK(real.publicKey)), kid: "k1", alg: "RS256", use: "sig" }];
  globalThis.fetch = async (input) => {
    fetched.push(String(input));
    return keyServerIsDown ? new Response("down", { status: 503 }) : Response.json({ keys });
  };
  console.error = (...args: unknown[]) => void (logged += `${args.join(" ")}\n`);
});
after(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});
beforeEach(() => {
  fetched = [];
  logged = "";
  served = 0;
  keyServerIsDown = false;
});

/** The database throws when touched, which proves refused requests never get that far. */
const env = (changes: Partial<Record<keyof AccessEnv, unknown>> = {}): AccessEnv =>
  ({
    DB: new Proxy({}, { get: () => assert.fail("The database was used") }),
    ASSETS: { fetch: async () => (served++, new Response("page")) },
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    ALLOWED_EMAILS: `${EMAIL}, Two@Example.com`,
    ...changes,
  }) as AccessEnv;

type TokenOptions = { issuer?: string; audience?: string; expires?: number | null; kid?: string; key?: CryptoKey };
async function token(payload: JWTPayload = GOOD, { issuer = `https://${TEAM}`, audience = AUD, expires = 60, kid = "k1", key = real.privateKey }: TokenOptions = {}) {
  const now = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT(payload).setProtectedHeader({ alg: "RS256", kid }).setIssuer(issuer).setAudience(audience).setIssuedAt(now - 120);
  if (expires !== null) jwt.setExpirationTime(now + expires);
  return jwt.sign(key);
}

const ask = (jwt: string | null, path = "/", settings = env()): Promise<Response> =>
  app.fetch(new Request(SITE + path, { headers: jwt === null ? {} : { "Cf-Access-Jwt-Assertion": jwt } }), settings);

async function refused(status: number, jwt: string | null, settings = env()): Promise<void> {
  for (const path of ["/", "/js/web/main.js", "/api/state", "/api/nothing"]) {
    const response = await ask(jwt, path, settings);
    assert.equal(response.status, status, path);
    assert.match(response.headers.get("Content-Security-Policy") ?? "", /default-src 'none'/);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  assert.equal(served, 0);
}

describe("a valid login", () => {
  test("gets in, whatever the letter case, with keys from the team's own address", async () => {
    for (const email of [EMAIL, "ONE@example.com", "two@example.com"]) {
      const response = await ask(await token({ email }));
      assert.equal(response.status, 200);
      assert.equal(await response.text(), "page");
    }
    assert.deepEqual(fetched, [`https://${TEAM}/cdn-cgi/access/certs`]);
  });
});

describe("a bad login is refused everywhere, static files included", () => {
  test("no token", () => refused(401, null));
  test("not a token", () => refused(401, "nonsense"));
  test("a token only in the cookie or in other Access headers", async () => {
    const headers = { Cookie: `CF_Authorization=${await token()}`, "Cf-Access-Authenticated-User-Email": EMAIL };
    assert.equal((await app.fetch(new Request(SITE, { headers }), env())).status, 401);
  });
  test("signed with another key that claims the same id", async () => refused(401, await token(GOOD, { key: attacker.privateKey })));
  test("an unknown key id", async () => refused(401, await token(GOOD, { kid: "other" })));
  test("a changed payload", async () => {
    const [header, , signature] = (await token({ email: "stranger@example.com" })).split(".");
    const [, payload] = (await token()).split(".");
    await refused(401, `${header}.${payload}.${signature}`);
  });
  test("expired", async () => refused(401, await token(GOOD, { expires: -5 })));
  test("no expiry", async () => refused(401, await token(GOOD, { expires: null })));
  test("another application's audience", async () => refused(401, await token(GOOD, { audience: "b".repeat(64) })));
  test("another team's issuer", async () => refused(401, await token(GOOD, { issuer: "https://evil.cloudflareaccess.com" })));
  test("alg none", async () => {
    const jwt = new UnsecuredJWT(GOOD).setIssuer(`https://${TEAM}`).setAudience(AUD).setIssuedAt().setExpirationTime("1h").encode();
    await refused(401, jwt);
  });
  test("HS256 using the public key as the secret", async () => {
    const secret = new TextEncoder().encode(await exportSPKI(real.publicKey));
    const jwt = await new SignJWT(GOOD).setProtectedHeader({ alg: "HS256", kid: "k1" }).setIssuer(`https://${TEAM}`).setAudience(AUD).setExpirationTime("1h").sign(secret);
    await refused(401, jwt);
  });
});

describe("a real login that isn't on the list", () => {
  const strangers: [string, JWTPayload][] = [
    ["another address", { email: "stranger@example.com" }],
    ["an address that contains an allowed one", { email: `x${EMAIL}` }],
    ["an address that starts like an allowed one", { email: `${EMAIL}.evil.com` }],
    ["the whole list as one address", { email: `${EMAIL}, Two@Example.com` }],
    ["spaces around it", { email: ` ${EMAIL} ` }],
    ["no address, like a service token", { common_name: "bot" }],
    ["a list instead of text", { email: [EMAIL] }],
  ];
  for (const [name, payload] of strangers) test(name, async () => refused(403, await token(payload)));
  test("a look-alike letter that lowercases to an allowed one", async () => {
    const settings = env({ ALLOWED_EMAILS: "kim@example.com" });
    assert.equal("\u212Aim@example.com".toLowerCase(), "kim@example.com");
    await refused(403, await token({ email: "\u212Aim@example.com" }), settings);
  });
});

describe("missing or malformed settings refuse everyone", () => {
  const broken: [keyof AccessEnv, unknown[]][] = [
    ["ACCESS_TEAM_DOMAIN", [undefined, "", `https://${TEAM}`, "evil.com", `evil.com/${TEAM}`, `${TEAM}\n`]],
    ["ACCESS_AUD", [undefined, "", "short", `${AUD},${AUD}`]],
    ["ALLOWED_EMAILS", [undefined, "", ",", "*", `${EMAIL},`, "@", "k\u0131m@example.com"]],
  ];
  for (const [name, values] of broken) {
    test(name, async () => {
      for (const value of values) {
        logged = "";
        await refused(500, await token(), env({ [name]: value }));
        assert.match(logged, new RegExp(name));
        assert.ok(!logged.includes("@"), "addresses must not be logged");
      }
    });
  }
});

test("when the keys can't be fetched, nobody gets in", async () => {
  keyServerIsDown = true;
  const team = "offline-team.cloudflareaccess.com";
  await refused(500, await token(GOOD, { issuer: `https://${team}` }), env({ ACCESS_TEAM_DOMAIN: team }));
  assert.ok(!logged.includes("@"));
});

test("the development entry only works on this computer", async () => {
  const get = async (url: string) => (await dev.fetch(new Request(url), env())).status;
  assert.equal(await get("http://localhost:8787/"), 200);
  assert.equal(await get("http://127.0.0.1:8787/"), 200);
  for (const host of ["workout.example", "localhost.evil.com", "127.0.0.1.evil.com", "192.168.1.5"]) {
    assert.equal(await get(`http://${host}/`), 403, host);
  }
});

test("the production entry has no trace of the development login", async () => {
  const response = await app.fetch(new Request("http://localhost:8787/"), env());
  assert.equal(response.status, 401);
});
