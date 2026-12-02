import type { Construct } from "constructs";
import { Stack, type StackProps } from "aws-cdk-lib";
import type { IVpc } from "aws-cdk-lib/aws-ec2";
import type { RemovalPolicy } from "aws-cdk-lib";
import { Secret, type ISecret } from "aws-cdk-lib/aws-secretsmanager";

import { PostgresDatabase } from "./postgres-database";
import { AppDatabaseUser } from "./app-user/app-database-user";

/** Fixed username of the dedicated (non-master) role the API connects as. */
const APP_DB_USERNAME = "velodruh_app";

export interface DatabaseStackProps extends StackProps {
  vpc: IVpc;
  availabilityZone: string;
  databaseName: string;
  instanceClass: string;
  engineVersion: string;
  allocatedStorageGb: number;
  maxAllocatedStorageGb?: number;
  backupRetentionDays: number;
  deletionProtection: boolean;
  removalPolicy: RemovalPolicy;
  /** Existing RDS snapshot (name or ARN) to restore the instance from, instead of creating a new, empty database. */
  snapshotIdentifier?: string;
}

export class DatabaseStack extends Stack {
  readonly database: PostgresDatabase;
  /** Dedicated (non-master) Postgres role's credentials, for the API to connect with. */
  readonly appSecret: ISecret;

  constructor(scope: Construct, id: string, props: DatabaseStackProps) {
    super(scope, id, props);

    this.database = new PostgresDatabase(this, "PostgresDatabase", {
      vpc: props.vpc,
      availabilityZone: props.availabilityZone,
      databaseName: props.databaseName,
      instanceClass: props.instanceClass,
      engineVersion: props.engineVersion,
      allocatedStorageGb: props.allocatedStorageGb,
      maxAllocatedStorageGb: props.maxAllocatedStorageGb,
      backupRetentionDays: props.backupRetentionDays,
      deletionProtection: props.deletionProtection,
      removalPolicy: props.removalPolicy,
      snapshotIdentifier: props.snapshotIdentifier,
    });

    const masterSecret = this.database.instance.secret;
    if (!masterSecret) {
      throw new Error(
        "Database instance has no attached credentials secret (expected Credentials.fromGeneratedSecret)",
      );
    }

    // Separate from the RDS master user: the API connects as this
    // dedicated role so the master ("postgres") credentials never leave
    // DatabaseStack / this provisioning step.
    this.appSecret = new Secret(this, "AppUserSecret", {
      description:
        "Application-level Postgres credentials for the API service (not the RDS master user)",
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username: APP_DB_USERNAME }),
        generateStringKey: "password",
        excludePunctuation: true,
        passwordLength: 32,
      },
    });

    new AppDatabaseUser(this, "AppDatabaseUser", {
      vpc: props.vpc,
      database: this.database.instance,
      masterSecret,
      appSecret: this.appSecret,
      databaseName: props.databaseName,
    });
  }
}
