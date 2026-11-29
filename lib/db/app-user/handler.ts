import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";
import { Client, escapeIdentifier, escapeLiteral } from "pg";

/**
 * Minimal shape of the event the CDK custom-resources `Provider` framework
 * passes to an `onEventHandler` Lambda. Not importing `@types/aws-lambda`
 * for this one small interface keeps the infra project's dependency list
 * lean.
 */
interface CustomResourceEvent {
  RequestType: "Create" | "Update" | "Delete";
  ResourceProperties: {
    MasterSecretArn: string;
    AppSecretArn: string;
    DatabaseName: string;
    DbHost: string;
    DbPort: string;
  };
}

interface CustomResourceResponse {
  PhysicalResourceId: string;
}

interface DbCredentials {
  username: string;
  password: string;
}

const secretsClient = new SecretsManagerClient({});

async function readCredentials(secretArn: string): Promise<DbCredentials> {
  const result = await secretsClient.send(
    new GetSecretValueCommand({ SecretId: secretArn }),
  );
  if (!result.SecretString) {
    throw new Error(`Secret ${secretArn} has no SecretString`);
  }
  return JSON.parse(result.SecretString) as DbCredentials;
}

/**
 * Custom-resource handler that provisions a dedicated, non-superuser
 * Postgres role for the API service to connect with at runtime, instead of
 * the RDS master user ("postgres"). Runs once (on Create/Update) using the
 * master credentials solely to create/update the app role and grant it
 * DML privileges on the application schema.
 */
export async function handler(
  event: CustomResourceEvent,
): Promise<CustomResourceResponse> {
  const props = event.ResourceProperties;
  const physicalResourceId = `${props.DatabaseName}-app-user`;

  if (event.RequestType === "Delete") {
    // Intentionally left as a no-op: the database instance this role lives
    // on is normally torn down together with this custom resource, and
    // attempting a fresh connection during stack deletion (when networking
    // may already be gone) would risk hanging/failing the deletion instead.
    return { PhysicalResourceId: physicalResourceId };
  }

  const [master, app] = await Promise.all([
    readCredentials(props.MasterSecretArn),
    readCredentials(props.AppSecretArn),
  ]);

  const client = new Client({
    host: props.DbHost,
    port: Number(props.DbPort),
    database: props.DatabaseName,
    user: master.username,
    password: master.password,
    // `require` (encrypt, don't verify the server certificate) is enough to
    // satisfy RDS's `hostssl`-only pg_hba.conf rules without bundling the
    // RDS CA bundle into this Lambda.
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  try {
    const roleIdent = escapeIdentifier(app.username);
    const roleLiteral = escapeLiteral(app.username);
    const passwordLiteral = escapeLiteral(app.password);
    const dbIdent = escapeIdentifier(props.DatabaseName);

    await client.query(`
      DO $do$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = ${roleLiteral}) THEN
          CREATE ROLE ${roleIdent} WITH LOGIN PASSWORD ${passwordLiteral};
        ELSE
          ALTER ROLE ${roleIdent} WITH LOGIN PASSWORD ${passwordLiteral};
        END IF;
      END
      $do$;
    `);
    await client.query(
      `GRANT ALL PRIVILEGES ON DATABASE ${dbIdent} TO ${roleIdent}`,
    );
    await client.query(`GRANT ALL PRIVILEGES ON SCHEMA public TO ${roleIdent}`);
    await client.query(
      `GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO ${roleIdent}`,
    );
    await client.query(
      `GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO ${roleIdent}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON TABLES TO ${roleIdent}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON SEQUENCES TO ${roleIdent}`,
    );
  } finally {
    await client.end();
  }

  return { PhysicalResourceId: physicalResourceId };
}
