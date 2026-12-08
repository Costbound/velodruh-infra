import "dotenv/config";
import { RemovalPolicy } from "aws-cdk-lib";

import { Environment } from "./enums";
import { envSchema } from "./env-schema";

export interface Config {
  /** AWS account ID to deploy into. */
  account: string;
  /** AWS region to deploy into. */
  region: string;
  /** Deployment environment. */
  environment: Environment;

  core: CoreConfig;
  database: DatabaseConfig;
  edge: EdgeConfig;
  api: ApiConfig;
  frontend: FrontendConfig;
}

interface CoreConfig {
  /** Primary availability zone; hosts the NAT Gateway, ECS task, and RDS instance. */
  availabilityZone: string;
  /**
   * Secondary availability zone. Only used for the ALB's second public
   * subnet (AWS requires at least two AZs for an ALB); no other resource is
   * placed here.
   */
  secondaryAvailabilityZone: string;
  /** CIDR block for the VPC. */
  vpcCidr: string;
}

interface DatabaseConfig {
  /** Name of the default database created on the RDS instance. Fixed — not configurable. */
  dbName: string;
  /** RDS instance class, e.g. "db.t4g.micro". Fixed to the cheapest option — not configurable. */
  instanceClass: string;
  /** PostgreSQL engine version, e.g. "17.9". */
  engineVersion: string;
  /** Allocated storage, in GiB. */
  allocatedStorageGb: number;
  /** Storage autoscaling ceiling, in GiB. */
  maxAllocatedStorageGb?: number;
  /** Automated backup retention, in days. Fixed to 0 (disables automated backups entirely — cheapest). */
  backupRetentionDays: number;
  /** Whether to enable RDS deletion protection. */
  deletionProtection: boolean;
  /** Removal policy applied to the RDS instance when the stack is destroyed. */
  removalPolicy: RemovalPolicy;
  /** Existing RDS snapshot (name or ARN) to restore the instance from, instead of creating a new, empty database. */
  snapshotIdentifier?: string;
}

interface EdgeConfig {
  /** Root/apex domain, e.g. "velodruh.ua". Also the Route 53 hosted zone's name. Falls back to the ALB's own DNS name when unset. */
  domainName?: string;
  /** Bring-your-own ACM certificate ARN. Optional and normally unnecessary — whenever `domainName` is set, a certificate is requested and DNS-validated automatically instead. Falls back to plain HTTP when neither is set. */
  tlsCertificateArn?: string;
  /** Full hostname(s) the frontend is routed to, e.g. ["velodruh.ua", "www.velodruh.ua"]. Undefined when `domainName` is unset (no Route 53 records needed — the ALB's own DNS name just works). */
  frontendDomainNames?: string[];
}

interface ApiConfig {
  /** ARN of the ECR repository containing the API image. */
  ecrRepositoryArn: string;
  /** Tag of the API image to deploy. */
  imageTag: string;
  /** Port the API is reached on — both the ALB's dedicated listener port and the port its container listens on. */
  port: number;
  /** Fargate task CPU units. */
  cpu: number;
  /** Fargate task memory, in MiB. */
  memoryMiB: number;
  /** Desired number of running tasks. */
  desiredCount: number;
  /** Allowed CORS origins passed through to the API container. Undefined when unset — see bin/velodruh-infra.ts for the fallback (the frontend's own origin). */
  corsOrigins?: string[];
  /** Catalog read backend used by the API. */
  catalogSource: "memory" | "postgres";
}

interface FrontendConfig {
  /** ARN of the ECR repository containing the frontend image. */
  ecrRepositoryArn: string;
  /** Tag of the frontend image to deploy. */
  imageTag: string;
  /** Port the frontend container listens on. */
  containerPort: number;
  /** Fargate task CPU units. */
  cpu: number;
  /** Fargate task memory, in MiB. */
  memoryMiB: number;
  /** Desired number of running tasks. */
  desiredCount: number;
}

let cachedConfig: Config | null = null;

// Fixed deployment choices (not exposed via .env): always the cheapest
// option, so there's nothing meaningful to configure.
const FIXED_DATABASE_NAME = "velodruh";
/** Cheapest Graviton RDS instance class. */
const FIXED_DATABASE_INSTANCE_CLASS = "db.t4g.micro";
/** 0 disables automated backups entirely — the cheapest option. */
const FIXED_DATABASE_BACKUP_RETENTION_DAYS = 0;

/** Loads and validates infra configuration from environment variables (`.env` in local use). */
export function getConfig(): Config {
  if (cachedConfig) {
    return cachedConfig;
  }

  const env = envSchema.parse(process.env);

  const removalPolicy = env.DB_REMOVAL_POLICY
    ? removalPolicyFromString(env.DB_REMOVAL_POLICY)
    : env.ENVIRONMENT === Environment.PRODUCTION
      ? RemovalPolicy.SNAPSHOT
      : RemovalPolicy.DESTROY;

  const frontendDomainNames = env.DOMAIN_NAME
    ? env.FRONTEND_INCLUDE_WWW
      ? [env.DOMAIN_NAME, `www.${env.DOMAIN_NAME}`]
      : [env.DOMAIN_NAME]
    : undefined;
  cachedConfig = {
    account: env.AWS_ACCOUNT_ID,
    region: env.AWS_REGION,
    environment: env.ENVIRONMENT,

    core: {
      availabilityZone: env.AVAILABILITY_ZONE,
      secondaryAvailabilityZone:
        env.SECONDARY_AVAILABILITY_ZONE ??
        deriveSecondaryAvailabilityZone(env.AVAILABILITY_ZONE),
      vpcCidr: env.VPC_CIDR,
    },

    database: {
      dbName: FIXED_DATABASE_NAME,
      instanceClass: FIXED_DATABASE_INSTANCE_CLASS,
      engineVersion: env.DB_ENGINE_VERSION,
      allocatedStorageGb: env.DB_ALLOCATED_STORAGE_GB,
      maxAllocatedStorageGb: env.DB_MAX_ALLOCATED_STORAGE_GB,
      backupRetentionDays: FIXED_DATABASE_BACKUP_RETENTION_DAYS,
      deletionProtection: env.DB_DELETION_PROTECTION,
      removalPolicy,
      snapshotIdentifier: env.DB_SNAPSHOT_IDENTIFIER,
    },

    edge: {
      domainName: env.DOMAIN_NAME,
      tlsCertificateArn: env.TLS_CERTIFICATE_ARN,
      frontendDomainNames,
    },

    api: {
      ecrRepositoryArn: env.API_ECR_REPOSITORY_ARN,
      imageTag: env.API_IMAGE_TAG,
      port: env.API_PORT,
      cpu: env.API_CPU,
      memoryMiB: env.API_MEMORY_MIB,
      desiredCount: env.API_DESIRED_COUNT,
      corsOrigins: env.API_CORS_ORIGINS,
      catalogSource: env.API_CATALOG_SOURCE,
    },

    frontend: {
      ecrRepositoryArn: env.FRONTEND_ECR_REPOSITORY_ARN,
      imageTag: env.FRONTEND_IMAGE_TAG,
      containerPort: env.FRONTEND_CONTAINER_PORT,
      cpu: env.FRONTEND_CPU,
      memoryMiB: env.FRONTEND_MEMORY_MIB,
      desiredCount: env.FRONTEND_DESIRED_COUNT,
    },
  };

  return cachedConfig;
}

function removalPolicyFromString(
  value: "destroy" | "snapshot" | "retain",
): RemovalPolicy {
  switch (value) {
    case "destroy":
      return RemovalPolicy.DESTROY;
    case "snapshot":
      return RemovalPolicy.SNAPSHOT;
    case "retain":
      return RemovalPolicy.RETAIN;
  }
}

function deriveSecondaryAvailabilityZone(availabilityZone: string): string {
  const match = /^(.*?)([a-z])$/.exec(availabilityZone);
  if (!match) {
    throw new Error(
      `Cannot derive a secondary availability zone from "${availabilityZone}"; set SECONDARY_AVAILABILITY_ZONE explicitly.`,
    );
  }
  const [, prefix, letter] = match;
  const sequence = "abc";
  const nextLetter = sequence[(sequence.indexOf(letter) + 1) % sequence.length];
  return `${prefix}${nextLetter}`;
}
