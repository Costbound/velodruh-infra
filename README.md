# velodruh-infra

AWS CDK (TypeScript) infrastructure for velodruh, built as a single-AZ,
cost-optimized deployment of the full app (frontend + API + database):

- **CoreStack** — a VPC with public, private (egress), and private isolated
  subnets, an ECS cluster, and **one shared Application Load Balancer** used
  by both the API and frontend — told apart by port, not hostname (see
  below). Everything that runs continuously (NAT Gateway, ECS tasks, RDS
  instance) lives in a single availability zone to minimize cost. A second
  availability zone only exists to give the ALB the two public subnets AWS
  requires it to span.
- **DatabaseStack** — a single, non-Multi-AZ RDS PostgreSQL instance
  (`db.t4g.micro`, fixed) in the isolated subnet, with auto-generated master
  credentials in Secrets Manager. A Lambda-backed custom resource then
  provisions a dedicated, non-superuser Postgres role (`velodruh_app`,
  credentials in a separate Secrets Manager secret) that the API actually
  connects with at runtime — the RDS master user is used only to create
  this role and is never passed to the application. By default the
  instance is created empty; setting `DB_SNAPSHOT_IDENTIFIER` instead
  restores it from an existing RDS snapshot, so `DatabaseStack` can be
  destroyed and redeployed (e.g. after a `DB_REMOVAL_POLICY=snapshot`
  removal) without losing data.
- **ApiStack** — an ECS Fargate (Spot) service running the velodruh-backend
  API, reached at `<scheme>://<host>:<API_PORT>` — its own dedicated
  listener on the shared ALB, no subdomain needed. `DATABASE_URL` is
  assembled inside the container from secrets injected by ECS at runtime
  (the dedicated `velodruh_app` role above, not the RDS master user), so it's
  never written in plaintext to the task definition. The connection string
  includes `sslmode=require&uselibpqcompat=true`, since RDS Postgres only
  accepts encrypted connections but the pg driver's default `require`
  behavior (full certificate-chain verification) fails against RDS's own
  CA, which isn't in Node's default trust store. On container startup,
  `dist/prisma/migrate.js` automatically applies pending Prisma 8 migrations
  (initializing an empty DB) and seeds the catalog once if the `Bike` table
  is empty before handing off to `dist/server.js`, so no manual bastion
  initialization is required.
- **FrontendStack** — an ECS Fargate (Spot) service running the
  velodruh-frontend SSR server, routed via `Host: <DOMAIN_NAME>` (and
  `www.<DOMAIN_NAME>` by default) on the shared ALB's standard HTTPS (443)
  listener. `VELODRUH_API_BASE_URL` is passed to the container as a runtime
  env var (derived from `DOMAIN_NAME`/`API_PORT`), never baked into the image.

A single ALB (instead of one per service) keeps its fixed monthly cost to
one; each stack gets its own dedicated listener (the frontend's is the
standard 443, the API's is `API_PORT`) and sets that listener's default
action to forward to its own target group — see
[`lib/common/alb-route.ts`](./lib/common/alb-route.ts).

Each of `ApiStack`/`FrontendStack` prints its public URL as a CloudFormation
output (`ApiUrl`/`FrontendUrl`) once `cdk deploy` finishes.

## Configuration

Infra configuration is read from environment variables (see
[`.env.example`](./.env.example)), loaded via `dotenv` at synth/deploy time.
Copy it to `.env` and fill in real values:

```sh
cp .env.example .env
```

`DOMAIN_NAME` and `TLS_CERTIFICATE_ARN` are optional. Set both for a real
deployment (HTTPS, Route 53 records for `DOMAIN_NAME` and `www.DOMAIN_NAME`).
Leave them unset to try things out cheaply: the ALB falls back to plain HTTP
on its own default DNS name — no cert, no hosted zone lookup, no DNS records.

`config/config.ts` validates and parses these variables (via
`config/env-schema.ts`) and exposes a typed `getConfig()` used by
[`bin/velodruh-infra.ts`](./bin/velodruh-infra.ts) to build each stack's props.

## Useful commands

* `npm run build`   type-check the project
* `npm run watch`   watch for changes and type-check
* `npm run lint`    eslint + knip
* `npx cdk synth`   emit the synthesized CloudFormation templates
* `npx cdk diff`    compare deployed stacks with current state
* `npx cdk deploy --all`  deploy all stacks to the configured AWS account/region
