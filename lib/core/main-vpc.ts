import { Construct } from "constructs";
import { IpAddresses, type IVpc, SubnetType, Vpc } from "aws-cdk-lib/aws-ec2";

export interface MainVpcProps {
  /** Primary availability zone; hosts the NAT Gateway and every private/isolated subnet. */
  availabilityZone: string;
  /**
   * Secondary availability zone, used only for a second (free) public
   * subnet. AWS requires an Application Load Balancer to span at least two
   * AZs; no other resource is placed here.
   */
  secondaryAvailabilityZone: string;
  /** CIDR block for the VPC. */
  vpcCidr: string;
}

export class MainVpc extends Construct {
  readonly vpc: IVpc;

  constructor(scope: Construct, id: string, props: MainVpcProps) {
    super(scope, id);

    this.vpc = new Vpc(this, "Vpc", {
      availabilityZones: [
        props.availabilityZone,
        props.secondaryAvailabilityZone,
      ],
      ipAddresses: IpAddresses.cidr(props.vpcCidr),
      enableDnsHostnames: true,
      enableDnsSupport: true,
      // Pinned to the primary AZ: the secondary AZ only exists so the ALB
      // has a second public subnet to satisfy AWS's two-AZ requirement.
      // Always one NAT Gateway — the private (egress) subnet needs
      // outbound internet access (e.g. for the ECS tasks it hosts to pull
      // images/talk to AWS APIs).
      natGateways: 1,
      natGatewaySubnets: {
        subnetType: SubnetType.PUBLIC,
        availabilityZones: [props.availabilityZone],
      },
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: "Public",
          subnetType: SubnetType.PUBLIC,
        },
        {
          cidrMask: 24,
          name: "Private",
          subnetType: SubnetType.PRIVATE_WITH_EGRESS,
        },
        {
          cidrMask: 24,
          name: "Database",
          subnetType: SubnetType.PRIVATE_ISOLATED,
        },
      ],
    });
  }
}
