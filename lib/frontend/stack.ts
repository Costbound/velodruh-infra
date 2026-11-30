import type { Construct } from "constructs";
import { CfnOutput, Stack, type StackProps } from "aws-cdk-lib";
import type { ISecurityGroup, IVpc } from "aws-cdk-lib/aws-ec2";
import type { ICluster } from "aws-cdk-lib/aws-ecs";
import type {
  ApplicationListener,
  ApplicationLoadBalancer,
} from "aws-cdk-lib/aws-elasticloadbalancingv2";
import type { IHostedZone } from "aws-cdk-lib/aws-route53";

import { FrontendFargateService } from "./fargate-service";
import { FRONTEND_CONTAINER_NAME } from "./task-definition";
import { AlbRoute } from "../common/alb-route";

export interface FrontendStackProps extends StackProps {
  vpc: IVpc;
  ecsCluster: ICluster;
  /** Availability zone the ECS task runs in (single-AZ, cheapest setup). */
  availabilityZone: string;
  ecrRepositoryArn: string;
  imageTag: string;
  containerPort: number;
  cpu: number;
  memoryMiB: number;
  desiredCount: number;
  /** Base URL of the API, e.g. "https://api.velodruh.ua". Passed to the container as a runtime env var. */
  apiBaseUrl: string;
  /** Public URL the frontend is reachable at, printed as a stack output after deploy. */
  url: string;

  /** Shared ALB, owned by CoreStack. */
  alb: ApplicationLoadBalancer;
  albListener: ApplicationListener;
  albSecurityGroup: ISecurityGroup;
  /**
   * Route 53 alias record(s) to create for the frontend's hostname(s), if a
   * custom domain is configured. Omitted when no domain is set — the ALB's
   * own DNS name already works without any records.
   */
  dns?: {
    hostedZone: IHostedZone;
    /** Full hostname(s) the frontend is routed to, e.g. ["velodruh.ua", "www.velodruh.ua"]. */
    domainNames: string[];
  };
}

export class FrontendStack extends Stack {
  readonly fargateService: FrontendFargateService;

  constructor(scope: Construct, id: string, props: FrontendStackProps) {
    super(scope, id, props);

    this.fargateService = new FrontendFargateService(
      this,
      "FrontendFargateService",
      {
        vpc: props.vpc,
        availabilityZone: props.availabilityZone,
        ecsCluster: props.ecsCluster,
        desiredCount: props.desiredCount,
        taskDefinitionProps: {
          ecrRepositoryArn: props.ecrRepositoryArn,
          imageTag: props.imageTag,
          containerPort: props.containerPort,
          cpu: props.cpu,
          memoryMiB: props.memoryMiB,
          apiBaseUrl: props.apiBaseUrl,
        },
      },
    );

    new AlbRoute(this, "AlbRoute", {
      routeId: "Frontend",
      listener: props.albListener,
      albSecurityGroup: props.albSecurityGroup,
      dns: props.dns && {
        hostedZone: props.dns.hostedZone,
        alb: props.alb,
        hostNames: props.dns.domainNames,
      },
      targetSecurityGroup: this.fargateService.securityGroup,
      containerPort: props.containerPort,
      targets: [
        this.fargateService.fargateService.loadBalancerTarget({
          containerName: FRONTEND_CONTAINER_NAME,
          containerPort: props.containerPort,
        }),
      ],
      healthCheckPath: "/",
    });

    new CfnOutput(this, "FrontendUrl", {
      value: props.url,
      description: "Public URL of the velodruh frontend",
    });
  }
}
