import * as path from "node:path";
import { Construct } from "constructs";
import { CustomResource, Duration } from "aws-cdk-lib";
import { SubnetType, type IVpc } from "aws-cdk-lib/aws-ec2";
import { Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { Provider } from "aws-cdk-lib/custom-resources";
import type { IDatabaseInstance } from "aws-cdk-lib/aws-rds";
import type { ISecret } from "aws-cdk-lib/aws-secretsmanager";

export interface AppDatabaseUserProps {
  vpc: IVpc;
  database: IDatabaseInstance;
  /** RDS master-user secret, used only to provision/update the app role below. */
  masterSecret: ISecret;
  /** Secret holding the dedicated app role's username/password. */
  appSecret: ISecret;
  databaseName: string;
}

/**
 * Provisions a dedicated, non-superuser Postgres role (credentials in
 * `appSecret`) for application traffic, so the API service never connects
 * using the RDS master ("postgres") account. Implemented as a Lambda-backed
 * CloudFormation custom resource because RDS/CloudFormation have no native
 * resource for creating a SQL-level role inside the database itself.
 */
export class AppDatabaseUser extends Construct {
  constructor(scope: Construct, id: string, props: AppDatabaseUserProps) {
    super(scope, id);

    const handlerFn = new NodejsFunction(this, "Handler", {
      entry: path.join(__dirname, "handler.ts"),
      runtime: Runtime.NODEJS_22_X,
      timeout: Duration.seconds(30),
      // Needs to reach the RDS instance (in an isolated subnet, but the
      // Postgres security group allows the whole VPC CIDR) and also needs
      // outbound internet access to call the Secrets Manager API and to
      // report back to CloudFormation — the private subnet's NAT Gateway
      // provides that.
      vpc: props.vpc,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
    });

    props.masterSecret.grantRead(handlerFn);
    props.appSecret.grantRead(handlerFn);

    const provider = new Provider(this, "Provider", {
      onEventHandler: handlerFn,
    });

    const resource = new CustomResource(this, "Resource", {
      serviceToken: provider.serviceToken,
      properties: {
        MasterSecretArn: props.masterSecret.secretArn,
        AppSecretArn: props.appSecret.secretArn,
        DatabaseName: props.databaseName,
        DbHost: props.database.instanceEndpoint.hostname,
        DbPort: props.database.instanceEndpoint.port.toString(),
      },
    });
    resource.node.addDependency(props.database);
  }
}
