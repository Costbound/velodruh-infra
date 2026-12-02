import type { Construct } from "constructs";
import { Duration } from "aws-cdk-lib";
import {
  AppProtocol,
  ContainerImage,
  CpuArchitecture,
  FargateTaskDefinition,
  LogDrivers,
  OperatingSystemFamily,
  Protocol,
  Secret as EcsSecret,
} from "aws-cdk-lib/aws-ecs";
import { Repository } from "aws-cdk-lib/aws-ecr";
import type { IDatabaseInstance } from "aws-cdk-lib/aws-rds";
import type { ISecret } from "aws-cdk-lib/aws-secretsmanager";

/** Name of the API container, referenced by the ALB target group. */
export const API_CONTAINER_NAME = "ApiContainer";

export interface ApiTaskDefinitionProps {
  database: IDatabaseInstance;
  /** Dedicated (non-master) Postgres role's credentials the API connects with. */
  appSecret: ISecret;
  databaseName: string;
  ecrRepositoryArn: string;
  imageTag: string;
  containerPort: number;
  cpu: number;
  memoryMiB: number;
  corsOrigins?: string[];
  catalogSource: "memory" | "postgres";
}

export class ApiTaskDefinition extends FargateTaskDefinition {
  constructor(scope: Construct, id: string, props: ApiTaskDefinitionProps) {
    super(scope, id, {
      cpu: props.cpu,
      memoryLimitMiB: props.memoryMiB,
      runtimePlatform: {
        cpuArchitecture: CpuArchitecture.X86_64,
        operatingSystemFamily: OperatingSystemFamily.LINUX,
      },
    });

    this.addContainer(API_CONTAINER_NAME, {
      image: ContainerImage.fromEcrRepository(
        Repository.fromRepositoryArn(
          scope,
          "ApiRepository",
          props.ecrRepositoryArn,
        ),
        props.imageTag,
      ),
      logging: LogDrivers.awsLogs({ streamPrefix: "velodruh-api" }),
      portMappings: [
        {
          name: "http",
          containerPort: props.containerPort,
          protocol: Protocol.TCP,
          appProtocol: AppProtocol.http,
        },
      ],
      // This override assembles `DATABASE_URL` from the discrete DB_* values
      // at container start so the connection string (and the credentials
      // inside it) never appear in plaintext in the task definition itself —
      // only the ECS agent, at runtime, resolves the `secrets` entries below.
      // Before starting the HTTP server, `dist/prisma/migrate.js` applies any
      // pending Prisma 8 migrations (initializing an empty DB automatically)
      // and seeds the catalog once if the `Bike` table is empty.
      // `sslmode=require` is necessary because RDS Postgres only accepts
      // encrypted connections (pg_hba.conf has no plaintext "host" entries,
      // only "hostssl" ones). `uselibpqcompat=true` is required alongside it:
      // current pg/pg-connection-string versions otherwise silently upgrade
      // `require` to full certificate-chain + hostname verification, which
      // fails against RDS's own CA (not in Node's default trust store) with
      // SELF_SIGNED_CERT_IN_CHAIN. With this flag, `require` reverts to its
      // standard libpq meaning: encrypt, don't verify the certificate.
      entryPoint: ["sh", "-c"],
      command: [
        'export DATABASE_URL="postgresql://$DB_USER:$DB_PASSWORD@$DB_HOST:$DB_PORT/$DB_NAME?sslmode=require&uselibpqcompat=true" && node dist/prisma/migrate.js && exec node dist/server.js',
      ],
      healthCheck: {
        command: [
          "CMD-SHELL",
          `node -e "fetch('http://localhost:${props.containerPort}/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"`,
        ],
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
        retries: 3,
        // Generous grace period so first-time migration + empty-DB catalog
        // seed can complete on db.t4g.micro without failing health checks;
        // healthy responses still pass immediately once the server listens.
        startPeriod: Duration.seconds(120),
      },
      environment: {
        NODE_ENV: "production",
        PORT: props.containerPort.toString(),
        DB_HOST: props.database.instanceEndpoint.hostname,
        DB_PORT: props.database.instanceEndpoint.port.toString(),
        DB_NAME: props.databaseName,
        CATALOG_SOURCE: props.catalogSource,
        ...(props.corsOrigins
          ? { CORS_ORIGINS: props.corsOrigins.join(",") }
          : {}),
      },
      secrets: {
        // The dedicated app role (not the RDS master user) — see
        // DatabaseStack's AppDatabaseUser custom resource.
        DB_USER: EcsSecret.fromSecretsManager(props.appSecret, "username"),
        DB_PASSWORD: EcsSecret.fromSecretsManager(props.appSecret, "password"),
      },
    });
  }
}
