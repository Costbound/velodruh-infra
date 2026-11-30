import type { Construct } from "constructs";
import { Duration } from "aws-cdk-lib";
import {
  AppProtocol,
  ContainerImage,
  CpuArchitecture,
  FargateTaskDefinition,
  LogDrivers,
  OperatingSystemFamily,
  Protocol,
} from "aws-cdk-lib/aws-ecs";
import { Repository } from "aws-cdk-lib/aws-ecr";

/** Name of the frontend container, referenced by the ALB target group. */
export const FRONTEND_CONTAINER_NAME = "FrontendContainer";

export interface FrontendTaskDefinitionProps {
  ecrRepositoryArn: string;
  imageTag: string;
  containerPort: number;
  cpu: number;
  memoryMiB: number;
  /** Base URL of the API, e.g. "https://api.velodruh.ua". Read by the frontend server at container startup (not baked into the image). */
  apiBaseUrl: string;
}

export class FrontendTaskDefinition extends FargateTaskDefinition {
  constructor(
    scope: Construct,
    id: string,
    props: FrontendTaskDefinitionProps,
  ) {
    super(scope, id, {
      cpu: props.cpu,
      memoryLimitMiB: props.memoryMiB,
      runtimePlatform: {
        cpuArchitecture: CpuArchitecture.X86_64,
        operatingSystemFamily: OperatingSystemFamily.LINUX,
      },
    });

    this.addContainer(FRONTEND_CONTAINER_NAME, {
      image: ContainerImage.fromEcrRepository(
        Repository.fromRepositoryArn(
          scope,
          "FrontendRepository",
          props.ecrRepositoryArn,
        ),
        props.imageTag,
      ),
      logging: LogDrivers.awsLogs({ streamPrefix: "velodruh-frontend" }),
      portMappings: [
        {
          name: "http",
          containerPort: props.containerPort,
          protocol: Protocol.TCP,
          appProtocol: AppProtocol.http,
        },
      ],
      healthCheck: {
        command: [
          "CMD-SHELL",
          `node -e "fetch('http://localhost:${props.containerPort}/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"`,
        ],
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
        retries: 3,
        startPeriod: Duration.seconds(30),
      },
      environment: {
        NODE_ENV: "production",
        PORT: props.containerPort.toString(),
        VELODRUH_API_BASE_URL: props.apiBaseUrl,
      },
    });
  }
}
