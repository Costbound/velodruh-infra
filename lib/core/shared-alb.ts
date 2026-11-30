import { Construct } from "constructs";
import { SecurityGroup, type IVpc } from "aws-cdk-lib/aws-ec2";
import {
  type ApplicationListener,
  ApplicationLoadBalancer,
  ApplicationProtocol,
  ListenerAction,
  ListenerCertificate,
} from "aws-cdk-lib/aws-elasticloadbalancingv2";
import { HostedZone, type IHostedZone } from "aws-cdk-lib/aws-route53";

export interface SharedAlbProps {
  vpc: IVpc;
  /**
   * Both public subnets the ALB spans. AWS requires at least two AZs for an
   * ALB; only the first one actually carries any other traffic (NAT, ECS,
   * RDS all live in the primary AZ) — see MainVpc.
   */
  availabilityZones: string[];
  /**
   * Root/apex domain owning the hosted zone (also used for its Route 53
   * lookup). Optional: without it, there's no hosted zone to look up and
   * the ALB is only reachable via its own default DNS name.
   */
  domainName?: string;
  /**
   * ACM certificate ARN, covering `domainName` and its `www` alias, for
   * both HTTPS listeners. Optional: without it, both listeners fall back to
   * plain HTTP (an ACM cert needs a validated domain to issue, so this is
   * only meaningful together with `domainName` anyway).
   */
  tlsCertificateArn?: string;
  /**
   * Port the API's dedicated listener answers on — the API is reached at
   * `<scheme>://<host>:<apiPort>`, not a subdomain, so one ALB can serve
   * both services by port instead of by Host header.
   */
  apiPort: number;
}

/**
 * One Application Load Balancer shared by the frontend and the API — one
 * fixed monthly cost instead of paying for an ALB per service. They're told
 * apart by port, not by hostname: the frontend gets the standard listener
 * (443 if `tlsCertificateArn` is set, else 80), the API gets its own
 * dedicated listener (`apiPort`), same protocol. Each service stack sets
 * its listener's default action (forward to its own target group) via
 * `AlbRoute` — see `lib/common/alb-route.ts`.
 */
export class SharedAlb extends Construct {
  readonly loadBalancer: ApplicationLoadBalancer;
  readonly securityGroup: SecurityGroup;
  readonly frontendListener: ApplicationListener;
  readonly apiListener: ApplicationListener;
  /** Only set when `domainName` is provided. */
  readonly hostedZone?: IHostedZone;

  constructor(scope: Construct, id: string, props: SharedAlbProps) {
    super(scope, id);

    this.securityGroup = new SecurityGroup(this, "SecurityGroup", {
      vpc: props.vpc,
      description: "Security group for the shared Application Load Balancer",
    });

    this.loadBalancer = new ApplicationLoadBalancer(this, "LoadBalancer", {
      vpc: props.vpc,
      internetFacing: true,
      securityGroup: this.securityGroup,
      vpcSubnets: {
        availabilityZones: props.availabilityZones,
        subnetGroupName: "Public",
      },
    });

    const tlsCertificateArn = props.tlsCertificateArn;
    const hasCert = tlsCertificateArn !== undefined;
    const certificates = tlsCertificateArn
      ? [ListenerCertificate.fromArn(tlsCertificateArn)]
      : undefined;
    const protocol = hasCert
      ? ApplicationProtocol.HTTPS
      : ApplicationProtocol.HTTP;
    const notFoundAction = ListenerAction.fixedResponse(404, {
      contentType: "text/plain",
      messageBody: "Not found",
    });

    this.frontendListener = this.loadBalancer.addListener("FrontendListener", {
      port: hasCert ? 443 : 80,
      protocol,
      certificates,
      open: true,
      // Replaced with "forward to the frontend's target group" by
      // FrontendStack; nothing should ever hit this.
      defaultAction: notFoundAction,
    });
    if (hasCert) {
      // Redirect plain HTTP to HTTPS. Only meaningful with a cert — without
      // one, the frontend listener already *is* the plain HTTP endpoint.
      this.loadBalancer.addRedirect();
    }

    this.apiListener = this.loadBalancer.addListener("ApiListener", {
      port: props.apiPort,
      protocol,
      certificates,
      open: true,
      // Replaced with "forward to the API's target group" by ApiStack;
      // nothing should ever hit this.
      defaultAction: notFoundAction,
    });

    this.hostedZone = props.domainName
      ? HostedZone.fromLookup(this, "HostedZone", {
          domainName: props.domainName,
        })
      : undefined;
  }
}
