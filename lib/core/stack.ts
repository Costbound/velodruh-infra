import type { Construct } from "constructs";
import { Stack, type StackProps } from "aws-cdk-lib";
import type { IVpc, SecurityGroup } from "aws-cdk-lib/aws-ec2";
import type { ICluster } from "aws-cdk-lib/aws-ecs";
import type {
  ApplicationListener,
  ApplicationLoadBalancer,
} from "aws-cdk-lib/aws-elasticloadbalancingv2";
import type { IHostedZone } from "aws-cdk-lib/aws-route53";

import { MainVpc } from "./main-vpc";
import { MainEcsCluster } from "./main-ecs-cluster";
import { SharedAlb } from "./shared-alb";

export interface CoreStackProps extends StackProps {
  /** Primary availability zone; hosts the NAT Gateway and every private/isolated subnet. */
  availabilityZone: string;
  /** Secondary availability zone, used only for the ALB's second public subnet. */
  secondaryAvailabilityZone: string;
  /** CIDR block for the VPC. */
  vpcCidr: string;
  /** Root/apex domain owning the Route 53 hosted zone. Optional — falls back to the ALB's own DNS name when unset. */
  domainName?: string;
  /** Every hostname the auto-issued certificate should cover, e.g. `["velodruh.com", "www.velodruh.com"]`. Only consulted when `domainName` is set. */
  certificateDomainNames?: string[];
  /** Bring-your-own ACM certificate ARN. Optional and normally unnecessary — see `SharedAlb` for why. */
  tlsCertificateArn?: string;
  /** Port the API's dedicated listener answers on (the API has no subdomain — it's reached at `<scheme>://<host>:<apiPort>`). */
  apiPort: number;
}

export class CoreStack extends Stack {
  readonly vpc: IVpc;
  readonly ecsCluster: ICluster;
  readonly alb: ApplicationLoadBalancer;
  /** The frontend's dedicated listener (standard port: 443 with a cert, 80 without). */
  readonly frontendListener: ApplicationListener;
  /** The API's dedicated listener (`apiPort`). */
  readonly apiListener: ApplicationListener;
  readonly albSecurityGroup: SecurityGroup;
  /** Only set when `domainName` is provided. */
  readonly hostedZone?: IHostedZone;

  constructor(scope: Construct, id: string, props: CoreStackProps) {
    super(scope, id, props);

    this.vpc = new MainVpc(this, "MainVpc", {
      availabilityZone: props.availabilityZone,
      secondaryAvailabilityZone: props.secondaryAvailabilityZone,
      vpcCidr: props.vpcCidr,
    }).vpc;

    this.ecsCluster = new MainEcsCluster(this, "MainEcsCluster", {
      vpc: this.vpc,
    }).cluster;

    const sharedAlb = new SharedAlb(this, "SharedAlb", {
      vpc: this.vpc,
      availabilityZones: [
        props.availabilityZone,
        props.secondaryAvailabilityZone,
      ],
      domainName: props.domainName,
      certificateDomainNames: props.certificateDomainNames,
      tlsCertificateArn: props.tlsCertificateArn,
      apiPort: props.apiPort,
    });
    this.frontendListener = sharedAlb.frontendListener;
    this.apiListener = sharedAlb.apiListener;
    this.albSecurityGroup = sharedAlb.securityGroup;
    this.hostedZone = sharedAlb.hostedZone;
    this.alb = sharedAlb.loadBalancer;
  }
}
