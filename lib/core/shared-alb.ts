import { Construct } from "constructs";
import { RemovalPolicy } from "aws-cdk-lib";
import {
  Certificate,
  CertificateValidation,
} from "aws-cdk-lib/aws-certificatemanager";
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
   * Every hostname the certificate should cover, e.g. `["velodruh.com",
   * "www.velodruh.com"]` (must include `domainName` itself). Only consulted
   * when `domainName` is set and `tlsCertificateArn` isn't — see below.
   */
  certificateDomainNames?: string[];
  /**
   * Bring-your-own ACM certificate ARN, for the rare case of reusing a
   * certificate issued/managed outside this stack. Optional and normally
   * unnecessary: whenever `domainName` is set, a certificate covering
   * `certificateDomainNames` is requested and DNS-validated automatically
   * against the looked-up hosted zone, so there's nothing to provision or
   * paste by hand. Without `domainName` either, both listeners fall back to
   * plain HTTP on the ALB's own default DNS name.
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
 * (443 if a certificate ends up configured, else 80), the API gets its own
 * dedicated listener (`apiPort`), same protocol. Each service stack sets
 * its listener's default action (forward to its own target group) via
 * `AlbRoute` — see `lib/common/alb-route.ts`.
 *
 * TLS: a certificate is requested and DNS-validated automatically whenever
 * `domainName` is set (see `tlsCertificateArn` below for the bring-your-own
 * escape hatch) — there's no manual ACM step before deploying a custom
 * domain.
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

    // Looked up before certificate issuance below: DNS validation needs the
    // hosted zone to write its validation record into.
    this.hostedZone = props.domainName
      ? HostedZone.fromLookup(this, "HostedZone", {
          domainName: props.domainName,
        })
      : undefined;

    // Bring-your-own ARN takes priority; otherwise, auto-request and
    // DNS-validate a certificate whenever there's a domain (and thus a
    // hosted zone) to validate it against. Either way, CloudFormation's
    // default DeletionPolicy (Delete) applies to a certificate created here
    // since no RemovalPolicy.RETAIN is ever set on it — it's gone on stack
    // destroy, not left behind as an orphaned resource.
    const autoIssuedCertificate =
      !props.tlsCertificateArn && props.domainName && this.hostedZone
        ? new Certificate(this, "Certificate", {
            domainName: props.domainName,
            subjectAlternativeNames: (
              props.certificateDomainNames ?? []
            ).filter((name) => name !== props.domainName),
            validation: CertificateValidation.fromDns(this.hostedZone),
          })
        : undefined;
    // Explicit, even though it's already CloudFormation's default: makes
    // sure the certificate is deleted (not left behind as an orphaned
    // resource) when CoreStack is destroyed, regardless of this or any
    // future CDK version's own default.
    autoIssuedCertificate?.applyRemovalPolicy(RemovalPolicy.DESTROY);
    const tlsCertificateArn =
      props.tlsCertificateArn ?? autoIssuedCertificate?.certificateArn;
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
  }
}
