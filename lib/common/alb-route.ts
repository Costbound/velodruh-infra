import { Construct } from "constructs";
import { Duration } from "aws-cdk-lib";
import {
  Peer,
  Port,
  type ISecurityGroup,
  type SecurityGroup,
} from "aws-cdk-lib/aws-ec2";
import {
  type ApplicationListener,
  type ApplicationLoadBalancer,
  ApplicationProtocol,
  type IApplicationLoadBalancerTarget,
} from "aws-cdk-lib/aws-elasticloadbalancingv2";
import {
  ARecord,
  RecordTarget,
  type IHostedZone,
} from "aws-cdk-lib/aws-route53";
import { LoadBalancerTarget } from "aws-cdk-lib/aws-route53-targets";

export interface AlbRouteProps {
  /**
   * Unique identifier for this route's target group, since it is parented
   * under the shared listener (owned by CoreStack) rather than this stack —
   * two routes using the same id would collide. E.g. "Api", "Frontend".
   */
  routeId: string;
  /**
   * This service's own dedicated listener on the shared ALB (owned by
   * CoreStack) — e.g. the frontend's 443 listener, or the API's own port.
   * Since each service has its own listener (no Host-header/path sharing),
   * this route always becomes that listener's default action.
   */
  listener: ApplicationListener;
  /** The shared ALB's security group (owned by CoreStack); referenced one-way to avoid a cross-stack dependency cycle. */
  albSecurityGroup: ISecurityGroup;
  /**
   * Route 53 alias record(s) to create for this service's hostname(s), if
   * any. Only the service answering on the ALB's standard HTTPS port needs
   * this — a service reached via a non-standard port (e.g. the API) is
   * already addressable through the same domain name, just a different
   * port, so it needs no DNS record of its own.
   */
  dns?: {
    hostedZone: IHostedZone;
    alb: ApplicationLoadBalancer;
    hostNames: string[];
  };
  /** The service's own security group; gains an ingress rule from the ALB's security group. */
  targetSecurityGroup: SecurityGroup;
  containerPort: number;
  targets: IApplicationLoadBalancerTarget[];
  healthCheckPath: string;
}

/**
 * Wires one service (API, frontend) onto its own dedicated listener on the
 * shared ALB: sets the listener's default action to forward to this
 * service's target group, a one-way security-group ingress rule from the
 * ALB, and (optionally) Route 53 alias record(s) for its hostname(s).
 *
 * Note: `listener.addTargets()` parents the new target group under the
 * *listener* (owned by CoreStack), not under this construct — so that
 * resource ends up in CoreStack's template even though this is invoked from
 * ApiStack/FrontendStack. That's expected and harmless: the ECS Service
 * (in this stack) references the target group ARN one-way, the same
 * direction every other cross-stack reference to CoreStack already goes.
 */
export class AlbRoute extends Construct {
  constructor(scope: Construct, id: string, props: AlbRouteProps) {
    super(scope, id);

    // One-directional: only adds an ingress rule to the service's own
    // security group (here, in this stack). Using `Connections.allowFrom`
    // instead would also try to add a reciprocal egress rule to the ALB's
    // security group in CoreStack, creating a dependency cycle.
    props.targetSecurityGroup.addIngressRule(
      Peer.securityGroupId(props.albSecurityGroup.securityGroupId),
      Port.tcp(props.containerPort),
      "Allow traffic from the shared ALB",
    );

    // No `priority`/`conditions`: this service is the only thing on its
    // listener, so this replaces the listener's default action instead of
    // adding a separate rule.
    props.listener.addTargets(`${props.routeId}Target`, {
      port: props.containerPort,
      protocol: ApplicationProtocol.HTTP,
      targets: props.targets,
      healthCheck: {
        path: props.healthCheckPath,
        healthyHttpCodes: "200",
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
      },
    });

    if (props.dns) {
      const { hostedZone, alb, hostNames } = props.dns;
      hostNames.forEach((hostName, index) => {
        new ARecord(this, `AliasRecord${index}`, {
          zone: hostedZone,
          recordName: hostName,
          target: RecordTarget.fromAlias(new LoadBalancerTarget(alb)),
        });
      });
    }
  }
}
