import { Construct } from "constructs";
import { Duration, type RemovalPolicy } from "aws-cdk-lib";
import {
  InstanceType,
  Peer,
  Port,
  SecurityGroup,
  SubnetType,
  type IVpc,
} from "aws-cdk-lib/aws-ec2";
import {
  Credentials,
  DatabaseInstance,
  DatabaseInstanceEngine,
  DatabaseInstanceFromSnapshot,
  PostgresEngineVersion,
  SnapshotCredentials,
  StorageType,
} from "aws-cdk-lib/aws-rds";

export interface PostgresDatabaseProps {
  vpc: IVpc;
  /** Availability zone the instance is placed in (single-AZ, cheapest setup). */
  availabilityZone: string;
  /** Name of the default database created on the instance. Ignored when `snapshotIdentifier` is set — the snapshot already has its own database(s). */
  databaseName: string;
  /** RDS instance class, e.g. "db.t4g.micro". */
  instanceClass: string;
  /** PostgreSQL engine version, e.g. "17.9". */
  engineVersion: string;
  /** Allocated storage, in GiB. */
  allocatedStorageGb: number;
  /** Storage autoscaling ceiling, in GiB. */
  maxAllocatedStorageGb?: number;
  /** Automated backup retention, in days (0 disables automated backups). */
  backupRetentionDays: number;
  /** Whether to enable RDS deletion protection. */
  deletionProtection: boolean;
  /** Removal policy applied to the instance when the stack is destroyed. */
  removalPolicy: RemovalPolicy;
  /**
   * Name or ARN of an existing RDS snapshot to restore the instance from,
   * instead of creating a new, empty database. Lets the database stack be
   * destroyed and redeployed (e.g. after a RemovalPolicy.SNAPSHOT removal)
   * without losing data: take/keep a snapshot, then redeploy with this set
   * to its identifier to restore from it.
   */
  snapshotIdentifier?: string;
}

export class PostgresDatabase extends Construct {
  readonly instance: DatabaseInstance | DatabaseInstanceFromSnapshot;
  readonly securityGroup: SecurityGroup;

  constructor(scope: Construct, id: string, props: PostgresDatabaseProps) {
    super(scope, id);

    this.securityGroup = new SecurityGroup(this, "SecurityGroup", {
      vpc: props.vpc,
      description: "Security group for the Postgres RDS instance",
    });

    const sharedProps = {
      vpc: props.vpc,
      // Isolated subnets: no route to the internet, reachable only from
      // within the VPC. RDS requires the DB subnet group to span at least
      // two AZs even for a single-AZ instance, so every isolated subnet in
      // the VPC is included here (the secondary AZ's isolated subnet is
      // free — no NAT Gateway/EIP is provisioned for it). The instance
      // itself is still pinned to a single AZ below via `availabilityZone`,
      // so this doesn't add any cost.
      vpcSubnets: {
        subnetType: SubnetType.PRIVATE_ISOLATED,
      },
      securityGroups: [this.securityGroup],
      engine: DatabaseInstanceEngine.postgres({
        version: parsePostgresEngineVersion(props.engineVersion),
      }),
      instanceType: new InstanceType(props.instanceClass.replace(/^db\./, "")),
      allocatedStorage: props.allocatedStorageGb,
      maxAllocatedStorage: props.maxAllocatedStorageGb,
      storageType: StorageType.GP3,
      // Pinned to the primary AZ so the instance itself stays single-AZ
      // (cheapest setup) even though the subnet group above spans two AZs.
      availabilityZone: props.availabilityZone,
      // Single-AZ keeps this the cheapest possible setup (no standby
      // instance, no cross-AZ replication charges).
      multiAz: false,
      publiclyAccessible: false,
      storageEncrypted: true,
      backupRetention: Duration.days(props.backupRetentionDays),
      deletionProtection: props.deletionProtection,
      removalPolicy: props.removalPolicy,
    };

    this.instance = props.snapshotIdentifier
      ? new DatabaseInstanceFromSnapshot(this, "Instance", {
          ...sharedProps,
          snapshotIdentifier: props.snapshotIdentifier,
          // The snapshot already has a master username; CDK can't change
          // it, but can still rotate its password into a fresh Secrets
          // Manager secret, matching the fresh-database path below (so
          // AppDatabaseUser can rely on `this.instance.secret` either way).
          credentials: SnapshotCredentials.fromGeneratedSecret("postgres"),
        })
      : new DatabaseInstance(this, "Instance", {
          ...sharedProps,
          credentials: Credentials.fromGeneratedSecret("postgres"),
          databaseName: props.databaseName,
        });

    // Scoped to the VPC's own CIDR (not reachable from the internet; the
    // isolated subnet has no route out) rather than referencing the API
    // stack's security group directly — a cross-stack security-group
    // reference here would create a dependency cycle with ApiStack, which
    // already depends on DatabaseStack for the instance's endpoint/secret.
    this.securityGroup.addIngressRule(
      Peer.ipv4(props.vpc.vpcCidrBlock),
      Port.tcp(this.instance.instanceEndpoint.port),
      "Allow Postgres access from within the VPC",
    );
  }
}

function parsePostgresEngineVersion(version: string): PostgresEngineVersion {
  // Indexed as a plain record (rather than `keyof typeof PostgresEngineVersion`)
  // so TypeScript/ESLint don't treat this as a potential unbound method
  // reference — every `VER_*` static member is a data property, never a method.
  const versions = PostgresEngineVersion as unknown as Record<
    string,
    PostgresEngineVersion | undefined
  >;
  const engineVersion = versions[`VER_${version.replace(/\./g, "_")}`];
  if (!(engineVersion instanceof PostgresEngineVersion)) {
    throw new Error(`Unsupported Postgres engine version: ${version}`);
  }
  return engineVersion;
}
