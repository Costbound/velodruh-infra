import z from "zod";

import { Environment } from "./enums";

/**
 * `"true"` / `"false"` string from a `.env` file, parsed to a boolean.
 * Any other value (including unset) falls back to `defaultValue`.
 */
function booleanEnv(defaultValue: boolean) {
  return z
    .enum(["true", "false"])
    .optional()
    .transform((value) =>
      value === undefined ? defaultValue : value === "true",
    );
}

/** Comma-separated `.env` value, parsed to a trimmed, non-empty string array. */
function listEnv() {
  return z
    .string()
    .optional()
    .transform((value) =>
      value
        ? value
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean)
        : undefined,
    );
}

export const envSchema = z
  .object({
    AWS_ACCOUNT_ID: z.string().min(1),
    AWS_REGION: z.string().min(1),
    ENVIRONMENT: z.enum(Environment).default(Environment.PRODUCTION),

    // Core stack (VPC + ECS cluster). A single availability zone keeps this
    // the cheapest possible setup: a single NAT Gateway, no cross-AZ data
    // transfer charges, a single RDS instance, a single ECS task.
    AVAILABILITY_ZONE: z.string().min(1),
    // AWS requires an Application Load Balancer to span at least two
    // availability zones. This second AZ only ever hosts a free public
    // subnet for the ALB — no NAT Gateway, no RDS instance, no ECS task is
    // placed there. Defaults to the next letter after AVAILABILITY_ZONE
    // (e.g. "...-1a" -> "...-1b") if unset.
    SECONDARY_AVAILABILITY_ZONE: z.string().min(1).optional(),
    VPC_CIDR: z.cidrv4().default("10.0.0.0/16"),

    // Database stack (single RDS Postgres instance). Name, instance class,
    // and backup retention are fixed (cheapest option) rather than
    // configurable — see config.ts.
    DB_ENGINE_VERSION: z.string().min(1).default("17.9"),
    DB_ALLOCATED_STORAGE_GB: z.coerce.number().int().positive().default(20),
    DB_MAX_ALLOCATED_STORAGE_GB: z.coerce.number().int().positive().optional(),
    DB_DELETION_PROTECTION: booleanEnv(false),
    DB_REMOVAL_POLICY: z.enum(["destroy", "snapshot", "retain"]).optional(),
    // When set, the instance is restored from this existing RDS snapshot
    // (name or ARN) instead of creating a new, empty database — lets the
    // database stack be destroyed/redeployed without losing data, paired
    // with DB_REMOVAL_POLICY=snapshot (or a manual snapshot) on the way out.
    DB_SNAPSHOT_IDENTIFIER: z.string().min(1).optional(),

    // Shared ingress: one ALB for both the frontend (standard HTTPS port,
    // 443) and the API (its own dedicated port below) — they're told apart
    // by port, not by hostname, so the API has no subdomain of its own.
    // DOMAIN_NAME is optional: without it, the ALB falls back to plain HTTP
    // on its own default DNS name (no Route 53 records, no cert) — fine for
    // trying things out. Setting it is enough for production: a certificate
    // covering DOMAIN_NAME and its `www` alias is requested from ACM and
    // DNS-validated automatically against the looked-up hosted zone (see
    // SharedAlb) — TLS_CERTIFICATE_ARN only matters if you want to bring
    // your own certificate instead.
    DOMAIN_NAME: z.hostname().optional(),
    TLS_CERTIFICATE_ARN: z.string().min(1).optional(),
    FRONTEND_INCLUDE_WWW: booleanEnv(true),

    // API stack (ECS Fargate service). API_PORT is both the ALB's dedicated
    // listener port for the API and the port its container listens on — the
    // API is reached at `https://<DOMAIN_NAME>:<API_PORT>`.
    API_ECR_REPOSITORY_ARN: z.string().min(1),
    API_IMAGE_TAG: z.string().min(1).default("latest"),
    API_PORT: z.coerce.number().int().positive().default(8443),
    API_CPU: z.coerce.number().int().positive().default(256),
    API_MEMORY_MIB: z.coerce.number().int().positive().default(512),
    API_DESIRED_COUNT: z.coerce.number().int().positive().default(1),
    // Defaults to the frontend's own origin(s) when unset — see bin/velodruh-infra.ts.
    API_CORS_ORIGINS: listEnv(),
    API_CATALOG_SOURCE: z.enum(["memory", "postgres"]).default("postgres"),

    // Frontend stack (ECS Fargate service, routed via Host: DOMAIN_NAME [+ www]
    // on the ALB's standard HTTPS/HTTP port). VELODRUH_API_BASE_URL is derived
    // from DOMAIN_NAME/API_PORT (or the ALB's own DNS name, if no domain is
    // configured) and passed to the container as a runtime env var — see
    // bin/velodruh-infra.ts.
    FRONTEND_ECR_REPOSITORY_ARN: z.string().min(1),
    FRONTEND_IMAGE_TAG: z.string().min(1).default("latest"),
    FRONTEND_CONTAINER_PORT: z.coerce.number().int().positive().default(3000),
    FRONTEND_CPU: z.coerce.number().int().positive().default(256),
    FRONTEND_MEMORY_MIB: z.coerce.number().int().positive().default(512),
    FRONTEND_DESIRED_COUNT: z.coerce.number().int().positive().default(1),
  })
  .refine((data) => data.API_PORT !== 443, {
    error:
      "API_PORT must not be 443 — that port is reserved for the frontend's listener.",
    path: ["API_PORT"],
  });
