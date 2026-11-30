import { Construct } from "constructs";
import type { IVpc } from "aws-cdk-lib/aws-ec2";
import { SecurityGroup } from "aws-cdk-lib/aws-ec2";
import { FargateService, type ICluster } from "aws-cdk-lib/aws-ecs";

import {
  FrontendTaskDefinition,
  type FrontendTaskDefinitionProps,
} from "./task-definition";

export interface FrontendFargateServiceProps {
  vpc: IVpc;
  /** Single availability zone the service's task runs in. */
  availabilityZone: string;
  ecsCluster: ICluster;
  desiredCount: number;
  taskDefinitionProps: FrontendTaskDefinitionProps;
}

export class FrontendFargateService extends Construct {
  readonly fargateService: FargateService;
  readonly securityGroup: SecurityGroup;
  readonly taskDefinition: FrontendTaskDefinition;

  constructor(
    scope: Construct,
    id: string,
    props: FrontendFargateServiceProps,
  ) {
    super(scope, id);

    this.taskDefinition = new FrontendTaskDefinition(
      this,
      "TaskDefinition",
      props.taskDefinitionProps,
    );

    this.securityGroup = new SecurityGroup(this, "SecurityGroup", {
      vpc: props.vpc,
      description: "Security group for the frontend Fargate service",
    });

    this.fargateService = new FargateService(this, "Service", {
      cluster: props.ecsCluster,
      taskDefinition: this.taskDefinition,
      desiredCount: props.desiredCount,
      assignPublicIp: false,
      vpcSubnets: {
        availabilityZones: [props.availabilityZone],
        subnetGroupName: "Private",
      },
      securityGroups: [this.securityGroup],
      // FARGATE_SPOT is the cheapest Fargate capacity option; an acceptable
      // trade-off (tasks can be interrupted) for this single-task,
      // single-AZ, cost-optimized deployment.
      capacityProviderStrategies: [
        { capacityProvider: "FARGATE_SPOT", weight: 1 },
      ],
      circuitBreaker: { enable: true, rollback: true },
      // With a single desired task, requiring 100% healthy during
      // deployments would force a second task to start before the old one
      // stops; allowing a brief dip to 0 keeps this a single-task,
      // cost-optimized deployment (short downtime during redeploys only).
      minHealthyPercent: 0,
      maxHealthyPercent: 200,
    });
  }
}
