#!/usr/bin/env node
import { App } from "aws-cdk-lib";

import { getConfig } from "../config/config";
import { CoreStack } from "../lib/core/stack";
import { DatabaseStack } from "../lib/db/stack";
import { ApiStack } from "../lib/api/stack";
import { FrontendStack } from "../lib/frontend/stack";

const config = getConfig();

const app = new App();

const env = { account: config.account, region: config.region };

const coreStack = new CoreStack(app, "CoreStack", {
  env,
  availabilityZone: config.core.availabilityZone,
  secondaryAvailabilityZone: config.core.secondaryAvailabilityZone,
  vpcCidr: config.core.vpcCidr,
  domainName: config.edge.domainName,
  certificateDomainNames: config.edge.frontendDomainNames,
  tlsCertificateArn: config.edge.tlsCertificateArn,
  apiPort: config.api.port,
});

// Without a custom domain, both services are only reachable via the ALB's
// own DNS name (known only after CoreStack creates it — hence a CDK token
// here rather than a value resolved from config alone). A domain always
// implies HTTPS: SharedAlb auto-issues and DNS-validates a certificate for
// it whenever no bring-your-own ARN is supplied — see SharedAlb.
const scheme =
  config.edge.domainName || config.edge.tlsCertificateArn ? "https" : "http";
const host = config.edge.domainName ?? coreStack.alb.loadBalancerDnsName;
const frontendUrl = `${scheme}://${host}`;
const apiUrl = `${scheme}://${host}:${config.api.port}`;

const databaseStack = new DatabaseStack(app, "DatabaseStack", {
  env,
  vpc: coreStack.vpc,
  availabilityZone: config.core.availabilityZone,
  databaseName: config.database.dbName,
  instanceClass: config.database.instanceClass,
  engineVersion: config.database.engineVersion,
  allocatedStorageGb: config.database.allocatedStorageGb,
  maxAllocatedStorageGb: config.database.maxAllocatedStorageGb,
  backupRetentionDays: config.database.backupRetentionDays,
  deletionProtection: config.database.deletionProtection,
  removalPolicy: config.database.removalPolicy,
  snapshotIdentifier: config.database.snapshotIdentifier,
});
databaseStack.addStackDependency(coreStack);

const apiStack = new ApiStack(app, "ApiStack", {
  env,
  vpc: coreStack.vpc,
  ecsCluster: coreStack.ecsCluster,
  availabilityZone: config.core.availabilityZone,
  database: databaseStack.database.instance,
  appSecret: databaseStack.appSecret,
  databaseName: config.database.dbName,
  ecrRepositoryArn: config.api.ecrRepositoryArn,
  imageTag: config.api.imageTag,
  containerPort: config.api.port,
  cpu: config.api.cpu,
  memoryMiB: config.api.memoryMiB,
  desiredCount: config.api.desiredCount,
  corsOrigins: config.api.corsOrigins ?? [frontendUrl],
  catalogSource: config.api.catalogSource,
  albListener: coreStack.apiListener,
  albSecurityGroup: coreStack.albSecurityGroup,
  url: apiUrl,
});
apiStack.addStackDependency(coreStack);
apiStack.addStackDependency(databaseStack);

const frontendStack = new FrontendStack(app, "FrontendStack", {
  env,
  vpc: coreStack.vpc,
  ecsCluster: coreStack.ecsCluster,
  availabilityZone: config.core.availabilityZone,
  ecrRepositoryArn: config.frontend.ecrRepositoryArn,
  imageTag: config.frontend.imageTag,
  containerPort: config.frontend.containerPort,
  cpu: config.frontend.cpu,
  memoryMiB: config.frontend.memoryMiB,
  desiredCount: config.frontend.desiredCount,
  apiBaseUrl: apiUrl,
  url: frontendUrl,
  alb: coreStack.alb,
  albListener: coreStack.frontendListener,
  albSecurityGroup: coreStack.albSecurityGroup,
  dns: coreStack.hostedZone &&
    config.edge.frontendDomainNames && {
      hostedZone: coreStack.hostedZone,
      domainNames: config.edge.frontendDomainNames,
    },
});
frontendStack.addStackDependency(coreStack);
frontendStack.addStackDependency(apiStack);
