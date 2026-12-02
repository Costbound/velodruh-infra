import type { Construct } from "constructs";
import { CfnOutput, Stack, type StackProps } from "aws-cdk-lib";
import type { ISecurityGroup, IVpc } from "aws-cdk-lib/aws-ec2";
import type { ICluster } from "aws-cdk-lib/aws-ecs";
import type { ApplicationListener } from "aws-cdk-lib/aws-elasticloadbalancingv2";
import type { IDatabaseInstance } from "aws-cdk-lib/aws-rds";
import type { ISecret } from "aws-cdk-lib/aws-secretsmanager";

import { ApiFargateService } from "./fargate-service";
import { API_CONTAINER_NAME } from "./task-definition";
import { AlbRoute } from "../common/alb-route";

export interface ApiStackProps extends StackProps {
  vpc: IVpc;
  ecsCluster: ICluster;
  /** Availability zone the ECS task runs in (single-AZ, cheapest setup). */
  availabilityZone: string;
  database: IDatabaseInstance;
  /** Dedicated (non-master) Postgres role's credentials the API connects with. */
  appSecret: ISecret;
  databaseName: string;
  ecrRepositoryArn: string;
  imageTag: string;
  containerPort: number;
  cpu: number;
  memoryMiB: number;
  desiredCount: number;
  corsOrigins: string[];
  catalogSource: "memory" | "postgres";

  /**
   * The API's dedicated listener on the shared ALB, owned by CoreStack. The
   * API has no subdomain of its own — it's reached at the same domain as
   * the frontend, just on this different port.
   */
  albListener: ApplicationListener;
  albSecurityGroup: ISecurityGroup;
  /** Public URL the API is reachable at, printed as a stack output after deploy. */
  url: string;
}

export class ApiStack extends Stack {
  readonly fargateService: ApiFargateService;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);

    this.fargateService = new ApiFargateService(this, "ApiFargateService", {
      vpc: props.vpc,
      availabilityZone: props.availabilityZone,
      ecsCluster: props.ecsCluster,
      desiredCount: props.desiredCount,
      taskDefinitionProps: {
        database: props.database,
        appSecret: props.appSecret,
        databaseName: props.databaseName,
        ecrRepositoryArn: props.ecrRepositoryArn,
        imageTag: props.imageTag,
        containerPort: props.containerPort,
        cpu: props.cpu,
        memoryMiB: props.memoryMiB,
        corsOrigins: props.corsOrigins,
        catalogSource: props.catalogSource,
      },
    });

    new AlbRoute(this, "AlbRoute", {
      routeId: "Api",
      listener: props.albListener,
      albSecurityGroup: props.albSecurityGroup,
      // No `dns`: the API has no hostname of its own, just a dedicated port
      // on the same domain the frontend already has Route 53 records for.
      targetSecurityGroup: this.fargateService.securityGroup,
      containerPort: props.containerPort,
      targets: [
        this.fargateService.fargateService.loadBalancerTarget({
          containerName: API_CONTAINER_NAME,
          containerPort: props.containerPort,
        }),
      ],
      healthCheckPath: "/health",
    });

    // No explicit security-group rule is added from here to the database:
    // the Postgres security group (in DatabaseStack) already allows access
    // from the whole VPC CIDR — see PostgresDatabase — which also avoids a
    // cross-stack dependency cycle between ApiStack and DatabaseStack.

    new CfnOutput(this, "ApiUrl", {
      value: props.url,
      description: "Public URL of the velodruh API",
    });
  }
}
