# Fossil Beans

Sharable NBA box scores.

## Stack

- [TanStack Start](https://tanstack.com/start) (React, Vite)
- [Cloudflare Workers](https://developers.cloudflare.com/workers/) + [D1](https://developers.cloudflare.com/d1/)
- [Drizzle ORM](https://orm.drizzle.team)
- [Tailwind CSS](https://tailwindcss.com) + shadcn/ui

## Local development

1. Install deps:

   ```sh
   pnpm install
   ```

   Then create your local secrets file:

   ```sh
   cp .dev.vars.example .dev.vars
   ```

2. Create a local D1 database and apply migrations:

   ```sh
   pnpm db:migrate:local
   ```

   This uses the `DB` binding in `cloudflare.config.ts` and stores data under
   `.cloudflare/state/`. Existing local data under `.wrangler/` stays there.
   These steps initialize a fresh local database.

3. Seed teams:

   ```sh
   pnpm seed:teams:local
   ```

4. Run the dev server:

   ```sh
   pnpm dev
   ```

   Open http://localhost:3000.

5. Seed today's games through the running Worker:

   ```sh
   pnpm seed:games:local
   # or a specific PST date:
   ./scripts/insert-games.sh --local 2025-01-15
   ```

Copy `.env.example` to `.env` to configure Vite's PostHog integration. An
empty `VITE_POSTHOG_KEY` disables analytics. The Cloudflare account ID, D1
database ID, and D1 API token are only needed to run `pnpm db:studio` against
remote D1.

### Checks

```sh
pnpm format:check
pnpm build
pnpm check
pnpm exec tsx --test tests/cache-purge.test.ts
```

CI reads the Node version from `.node-version` and pnpm from the
`packageManager` field in `package.json`. The install hook generates
`.cloudflare/types/index.d.ts`. Build before running `pnpm check` in a fresh
checkout so TanStack Start generates `src/routeTree.gen.ts`. The check
regenerates Worker types, runs TypeScript, and runs type-aware Oxlint.

The [Cloudflare Oxlint preset](https://github.com/cloudflare/oxlint-config)
supplies the shared rules. The TanStack Router plugin still checks route
property order and parameter names. The preset keeps the hooks dependency
check and adds the rules-of-hooks check. It drops the former blanket React
and JSX accessibility correctness coverage, including
`react/void-use-memo`, `jsx-a11y/anchor-is-valid`, and the ARIA correctness
rules. It still checks image alt text.

Local lint settings allow short guard clauses and square-bracket array
types. The game ID script uses stderr for usage errors, and the Worker
uses console logging for imports and cache operations. Drizzle Studio
validates its remote connection settings when used, so the Drizzle config
can also load for local schema generation without those credentials. The
D1 initializer passes the full Drizzle schema as a namespace, and the
root route uses `utf-8` in its HTML metadata.

The dependency release-age policy requires a 24-hour delay. The exact
version exceptions in `pnpm-workspace.yaml` were added for the TanStack
Start stable release.

## Deploying to Cloudflare

This app deploys as a Cloudflare Worker with static assets and a D1 database.
The Cloudflare CLI creates the Worker on the first deployment.
The Worker's compatibility date enables Node.js compatibility without
explicit `nodejs_compat` or `nodejs_compat_v2` flags.

### One-time setup

1. Authenticate the Cloudflare CLI and create a D1 database for a new
   deployment.

   ```sh
   pnpm exec cf auth login
   pnpm exec cf d1 create --name fossil-beans
   ```

   Set `worker.env.DB`'s database ID in `cloudflare.config.ts` to the returned
   ID. The existing Fossil Beans deployment already has a database.

2. Initialize the production database.

   ```sh
   pnpm db:migrate:remote
   pnpm seed:teams:remote
   ```

3. For the first deployment, create an untracked secrets file such as
   `.env.production.local` containing a random `PURGE_SECRET`, then deploy
   with that file.

   ```sh
   pnpm run deploy --secrets-file .env.production.local
   ```

   Keep the value available for remote seed commands.

### Deploy a release

Run checks, apply pending migrations, then deploy:

```sh
pnpm build
pnpm check
pnpm db:migrate:remote
pnpm run deploy
```

To verify a build without publishing it, run `pnpm run deploy --dry-run`.
Use the explicit `run` form when passing deployment flags, since pnpm's
`deploy` command can consume them.

`pnpm run deploy` builds the Worker and client assets, then uploads both with
`cf deploy`. If PostHog is enabled, provide `VITE_POSTHOG_KEY` in `.env` during the
build; Vite embeds it in the client bundle.

Every deployed Worker version starts with a fresh HTML cache. Browsers must
revalidate HTML on each visit, so they receive the deployed version's page and
matching client assets. The first request fills the new version's edge cache;
no post-deploy purge command or extra deployment secret is needed. This also
applies to deployments run through Cloudflare Builds.

The Cloudflare CLI prints the deployed Worker URL. Seed games through that Worker so the
home-page cache is purged after the database update:

```sh
PURGE_URL=https://fossil-beans.<your-subdomain>.workers.dev \
PURGE_SECRET=<same-secret-you-put-in-cloudflare> \
pnpm seed:games:remote
```

To seed a specific date:

```sh
PURGE_URL=https://fossil-beans.<your-subdomain>.workers.dev \
PURGE_SECRET=<same-secret-you-put-in-cloudflare> \
./scripts/insert-games.sh --remote 2026-04-12
```

## Scripts

| Script                   | What it does                                         |
| ------------------------ | ---------------------------------------------------- |
| `pnpm dev`               | Run the local Worker and Vite dev server             |
| `pnpm build`             | Build the Worker and client bundle                   |
| `pnpm run deploy`        | Build and push to Cloudflare                         |
| `pnpm db:migrate:local`  | Apply migrations to local D1                         |
| `pnpm db:migrate:remote` | Apply migrations to remote D1                        |
| `pnpm db:generate`       | Generate a new drizzle migration from schema changes |
| `pnpm seed:teams:local`  | Insert the 30 NBA teams into local D1                |
| `pnpm seed:teams:remote` | Insert the 30 NBA teams into remote D1               |
| `pnpm seed:games:local`  | Fetch and insert NBA games for today (local D1)      |
| `pnpm seed:games:remote` | Fetch and insert NBA games for today (remote D1)     |
| `pnpm check`             | Generate Worker types, type-check, and lint          |

## Implementation notes

- When adding a TanStack page route, update the path allowlist in
  `src/server/request-routing.ts` so the Worker forwards the request to the
  router.
- The Worker import job and `scripts/get-game-ids.ts` share the league game
  log lookup. It uses Pacific Standard Time dates and treats October as the
  start of the NBA season when deriving labels such as `2025-26`.
- PostHog initializes through the mount-only `useMountEffect` hook. Its
  pinned defaults track initial pageviews, History API navigation, and
  page leaves. They also strip URL fragments, load external scripts in the
  document head to avoid interfering with hydration, and prefer the shared
  cookie over stale localStorage identity. The Worker forwards
  `CF-Connecting-IP` as `X-Forwarded-For` so PostHog uses the visitor's IP
  for geolocation.
- Dark-mode team colors increase lightness and reduce chroma for OKLCH hues
  between 240 and 300 degrees to make dark blues and purples more legible.
  The `smooth-shadow-ring-lg` CSS utility comes from
  [shadow.floriankiem.com](https://shadow.floriankiem.com).

## Data retention

A nightly cron at 10:00 UTC (2:00am PST, after the last scheduled import)
deletes games more than 7 days older than the latest game date in the database.
Their `player_stats` rows are removed by the foreign key cascade; `players` and
`teams` are kept. The cutoff is relative to the latest game rather than today,
so the most recent day of games survives breaks and the offseason.

- The schedule in `cloudflare.config.ts` must match `DELETE_OLD_GAMES_CRON` in
  `src/server/jobs/delete-old-games.ts`. The Worker uses it to tell the cleanup
  apart from imports, and any unmatched schedule runs an import.
- The cleanup does not purge the edge cache because the home page only shows the
  latest day, which is never deleted.
- Games older than the cutoff that are imported manually are deleted on the next
  nightly run.

## Caching

The home route is server-rendered and cached at the Cloudflare edge by the
native [Workers Cache](https://blog.cloudflare.com/workers-cache/), enabled with
`worker.cache.enabled` in `cloudflare.config.ts`. The flow:

1. A request for `/` hits Cloudflare's cache _in front of_ the worker.
2. On a hit, Cloudflare returns the cached HTML **without running the worker**
   (no D1 query, no render).
3. On a miss, the worker runs the TanStack Start handler, which returns the HTML
   with separate browser and edge policies:
   - `Cache-Control: no-cache` permits browser storage but requires revalidation
     before reuse, including after a deployment.
   - `Cloudflare-CDN-Cache-Control: public, max-age=1800, must-revalidate, stale-if-error=0`
     caches at Cloudflare's edge for at most 30 minutes before foreground
     revalidation. It does not serve stale HTML during refreshes or errors.
     A failed purge therefore cannot keep an old score cached for days.

`worker.cache.crossVersionCache` is explicitly `false`: Cloudflare includes the
Worker version in its cache key, so stale HTML from a previous deployment is
never reused by a new version. The edge TTL applies only within
that version. See [Cloudflare's cross-version caching documentation](https://developers.cloudflare.com/workers/cache/configuration/#cross-version-caching).
Hashed static assets keep their one-year immutable cache policy in
`public/_headers`.

The PostHog proxy, operational API responses, framework errors, and framework
responses without an intentional cache policy send `no-store` policies for both
browsers and Cloudflare. This prevents Workers Cache from assigning heuristic
TTLs to them.

### Invalidation

The `seed:games` script (`scripts/insert-games.sh`) calls
`POST /api/insert-games`, which upserts new game data through Drizzle and then
purges the edge cache so the next request re-renders. The endpoint is
auth-gated by the `PURGE_SECRET` secret.

Purging uses the default handler’s execution context:
`ctx.cache.purge({ purgeEverything: true })`. Cloudflare scopes this to the
calling Worker entrypoint; both the home-page fetch and cron use the default
entrypoint. Because the home page is the only cacheable response,
this invalidates it. The purge is global and needs no origin, so the cron, the
manual endpoint, and local dev all target the same cache.

A job succeeds only after the purge is accepted. Rejected purges and transport
errors are retried three times with short backoff, with each failure logged.
Exhausted retries fail the cron and return an error from manual requests. The
data write is already committed at that point; the error explicitly says so,
and rerunning the idempotent import or authenticated purge can retry invalidation.
A purge acceptance confirms Cloudflare accepted the request, not a subsequent
cache read at every location; inspect production responses and logs to confirm
propagation.

Purges provide immediate freshness when successful; the 30-minute edge TTL is
the fallback if a purge fails. This bounds caching after database updates, not
the age of upstream scores: the scheduled import runs every 10 minutes from
3:00pm through 1:30am PST (23:00–09:30 UTC). The cron uses fixed UTC hours, so
it runs one hour later on the local clock during daylight saving time.

- Local dev: `PURGE_URL` and `PURGE_SECRET` default to
  `http://localhost:3000` and `local-dev-purge-secret` (the value in
  `.dev.vars.example`). Copy it to `.dev.vars` and run `pnpm dev` before
  `pnpm seed:games:local`. (The local miniflare runtime may not implement
  `ctx.cache.purge`; imports then write data but return an invalidation error
  rather than claiming success.)
- Production uses the deployed `PURGE_SECRET`. To update it on an existing
  Worker, pipe the new value to
  `pnpm exec cf workers secrets update PURGE_SECRET --worker fossil-beans --type secret_text`.
  Use the deployed value when running
  the seed script with `PURGE_URL=https://your-host PURGE_SECRET=...`.

You can also manually purge from anywhere:

```sh
curl -X POST -H "Authorization: Bearer $PURGE_SECRET" \
  "$PURGE_URL/api/purge-cache"
```
