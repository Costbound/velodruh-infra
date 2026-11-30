import { Construct } from "constructs";
import type { IVpc } from "aws-cdk-lib/aws-ec2";
import { Cluster } from "aws-cdk-lib/aws-ecs";

export interface MainEcsClusterProps {
  vpc: IVpc;
}

export class MainEcsCluster extends Construct {
  readonly cluster: Cluster;

  constructor(scope: Construct, id: string, props: MainEcsClusterProps) {
    super(scope, id);

    this.cluster = new Cluster(this, "Cluster", {
      vpc: props.vpc,
      // Enables the FARGATE_SPOT capacity provider, used by the API service
      // to keep running costs down.
      enableFargateCapacityProviders: true,
      // Container Insights is disabled by default (its CloudWatch metrics
      // have a per-task cost); kept implicit here rather than re-stated.
    });
  }
}
