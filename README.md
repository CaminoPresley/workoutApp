# Workout app

A shared workout plan for two people. It does what a notes app does, but it's easier to read and edit at the gym.

- **Structure:** routine, week, day, exercise, set. Each set has its own numbers for each person: reps, minutes or seconds, plus pounds, a notch, inches of extension, or nothing.
- **Notes** at every level, down to one person's set.
- **AI import:** download the docs, give the folder to your AI, and upload the `.md` file it writes. The folder holds the format guide and a verifier that the AI can run on its own work.
- **Editing together:** both people can edit at the same time. If both change the same number, the second person is told instead of overwriting it. Edits made while offline are kept on the device and sent when the connection is back.

It is only a plan. It doesn't log what you did.

## Run it on your computer

You need Node 22.18 or newer.

```sh
npm ci --ignore-scripts
npm run dev
```

Open http://localhost:8787. This uses a local database and a fake login that only works on this computer.

| Command | What it does |
|---|---|
| `npm run typecheck` | Checks the types |
| `npm test` | Tests the rules, the edits, the docs download, the login and the API |
| `npm run test:browser` | Tests the site in a phone and a desktop browser. Run `npx playwright install chromium` once first |
| `npm run check:bundle` | Builds the production Worker without deploying it, and checks that the fake login isn't in it |

## How it fits together

| Path | What it is |
|---|---|
| `shared/verifier.ts` | Every rule for a routine. The browser, the server and the docs download all use this one file |
| `shared/ops.ts` | The small edits that the browser and the server both apply |
| `backEnd/` | The server: a Cloudflare Worker with a D1 database |
| `frontEnd/` | The site: plain TypeScript, compiled to `dist/js` |
| `docs/ROUTINE_FORMAT.md` | The format guide for the AI |

If you change the file format, change `verifier.ts` and `ROUTINE_FORMAT.md` together, and raise `FORMAT_VERSION` if old files stop working.

## Security

Cloudflare Access sits in front, but the app doesn't rely on it.

- The Worker checks the signature, issuer, audience and expiry of the Access token on every request, static files included. Then it checks the email against its own list. If a setting is missing, everyone is refused.
- Everything typed or uploaded is checked again on the server. Unknown fields, hidden characters and out-of-range numbers are refused. Sizes and counts are capped.
- Database values are always bound, never put into the SQL text.
- The page never turns text into HTML. The Content Security Policy also makes the browser block it.
- Changes are only accepted from the app's own pages.

## Deploy

Pushing to GitHub doesn't deploy. To put a new version online, run `npm run build`, then `npx wrangler deploy`. If there is a new file in `backEnd/migrations`, run `npx wrangler d1 migrations apply DB --remote` first.

To set up your own copy:

1. Run `npx wrangler d1 create workout-app` and put the id it prints into `wrangler.jsonc`.
2. Run `npx wrangler d1 migrations apply DB --remote`.
3. Run `npm run build`, then `npx wrangler deploy`. The app refuses everyone until step 5 is done.
4. In the Cloudflare dashboard, open the Worker's Access tab, protect the Worker, and allow only the emails that may use it.
5. Set the three settings with `npx wrangler secret put NAME`:

   | Name | Value |
   |---|---|
   | `ACCESS_TEAM_DOMAIN` | Such as `my-team.cloudflareaccess.com`, without `https://` |
   | `ACCESS_AUD` | The Application Audience tag of the Access application |
   | `ALLOWED_EMAILS` | The same emails, separated by commas |

To let someone in or keep them out, change both the Access policy and `ALLOWED_EMAILS`.

The free Workers plan allows 10 ms of processor time per request. That should be enough for normal routines, but it hasn't been measured on Cloudflare. If editing a very long routine keeps saying the site can't be reached, check the Worker's logs for `exceededCpu`.

If you want your own domain, add it to the Worker in the Cloudflare dashboard, not in `wrangler.jsonc`. A domain in that file makes the local server refuse requests.
