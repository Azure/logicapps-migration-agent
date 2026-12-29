---
name: connections-json-generation-rules
description: Rules for generating connections.json files for Logic Apps Standard from IBM IIB/ACE sources. Covers serviceProviderConnections format, mandatory reference lookup, FileSystem mountPath rule, connector parameter constraints, and mapping ACE policies, ODBC data sources, and BAR overrides to connections and app settings.
---

# Skill: Connections JSON Generation Rules

> **Purpose**: Authoritative rules for generating `connections.json` files. Follow exactly.

---

## 1. Mandatory Reference Lookup

BEFORE writing ANY `connections.json`:

1. Call `migration_searchReferenceWorkflows` with `category="connection"` to find the exact `connections.json` format for each connector.
2. Call `migration_readReferenceWorkflow` to read the full JSON.
3. If no results, retry with different wordings.
4. Copy the format verbatim — do NOT invent connection structures.

---

## 2. Connection Structure

All connections use the `serviceProviderConnections` format:

```json
{
  "serviceProviderConnections": {
    "<connectionName>": {
      "parameterValues": {
        "<param1>": "<value1>",
        ...
      },
      "serviceProvider": {
        "id": "/serviceProviders/<providerId>"
      },
      "displayName": "<Display Name>"
    }
  }
}
```

---

## 3. FileSystem Connection Rules

If the flow uses File System connector:

- The `connections.json` MUST include `mountPath` in `parameterValues` (the ONLY required parameter for runtime).
- Do NOT add `connectionString` or `rootFolder` to the FileSystem connection — they are NOT valid parameters.
- Use `@appsetting("FileSystem_mountPath")` for the value.
- Add `FileSystem_mountPath` to `local.settings.json`.
- For Azure/cloud execution, `FileSystem_mountPath` must NOT be `/home`, `/home/site`, or `/home/site/wwwroot`; use a dedicated non-overlapping path.

---

## 4. Connector Resource Provisioning

For EVERY connector used by the flow:

### Local-capable (NO Azure provisioning needed)

- **File System** — uses local folder path as `mountPath`
- **AzureWebJobsStorage** — uses Azurite (`UseDevelopmentStorage=true`)
- **HTTP / Timer triggers** — work locally
- **SQL Server, Cosmos DB, SFTP, PostgreSQL, MySQL** — use Docker containers for local testing

### Cloud-only (Azure provisioning required)

- **Service Bus** — provision namespace + queue/topic
- **Event Hubs** — provision namespace + hub
- **Integration Account** — provision with trading partners/agreements if X12/EDIFACT/AS2 is used

After provisioning cloud resources, retrieve the connection string and UPDATE `local.settings.json` with the real value.

---

## 5. Integration Account Rules

If ANY workflow uses X12/EDIFACT/AS2 encode/decode actions:

- Provision and deploy the Integration Account with trading partners and agreements in Azure before any Integration Account artifact upload task.
- Add to `local.settings.json`:
    - `WORKFLOWS_SUBSCRIPTION_ID`
    - `WORKFLOWS_TENANT_ID`
    - `WORKFLOWS_RESOURCE_GROUP_NAME`
    - `WORKFLOWS_LOCATION_NAME`
    - `WORKFLOWS_MANAGEMENT_BASE_URI`
- Retrieve the deployed Integration Account resource ID and add `WORKFLOWS_INTEGRATION_ACCOUNT_ID` with that value.
- Retrieve the deployed Integration Account callback URL and add `WORKFLOW_INTEGRATION_ACCOUNT_CALLBACK_URL` with that value.
- The provisioning task itself must update `local.settings.json` with those real deployed values.
- In the NEXT Integration Account artifact task, upload the required schemas/maps/certificates/partners/agreements into the Integration Account.
- **CRITICAL — Agreement Schema References**: After uploading schemas AND creating agreements, the agreement's `schemaReferences` array in BOTH `receiveAgreement.protocolSettings` and `sendAgreement.protocolSettings` MUST be populated with references to the uploaded message schemas. An agreement with empty `schemaReferences: []` will cause EdifactDecode/X12Decode actions to fail at runtime with "UnexpectedSegment" errors. For each message type the flow processes, add an entry like `{"messageId": "<messageType>", "schemaVersion": "<version>", "schemaName": "<schemaNameInIA>"}`. Use a PATCH or re-PUT of the agreement after schema upload to add these references.
- If this flow chooses the Integration Account model, schemas/maps/certificates/partner artifacts for that flow must be uploaded and managed through the Integration Account path consistently.
- Do NOT split the same flow between Integration Account artifacts and local `Artifacts/Schemas/` / `Artifacts/Maps/` folders.
- Use local `Artifacts/Schemas/` and `Artifacts/Maps/` folders only when the flow does NOT choose the Integration Account model.

---

## 6. IIB / ACE Connection Sources (MANDATORY for IIB migrations)

IIB/ACE keeps connection details outside the message flow. Before writing `connections.json`, collect them from ALL of these sources (read with `migration_readSourceFile`):

| IIB/ACE source                                                    | Typical content                                                   | Target                                                                    |
| ----------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
| ACE policy `MQEndpoint` (`.policyxml`)                            | queue manager, host, port, channel, TLS cipher, security identity | `mq` service provider connection (`/serviceProviders/mq`)                 |
| Node properties `queueManagerName` / `connection` / `policyUrl`   | client vs. local bindings, MQ endpoint policy reference           | same `mq` connection; one connection per distinct queue manager           |
| ACE policy `JDBCProviders` / ODBC DSN (`dataSource` on Compute/Database nodes, `odbc.ini`) | database type, server, port, database name           | `sql`, `DB2`, `oracledb`, or `Jdbc` service provider by database engine   |
| ACE policy `TCPIPClient` / `TCPIPServer`                          | host, port, record framing                                        | NO connector — custom bridge (see mapping skill); document as a gap       |
| ACE policy `EmailServer`, `FtpServer`, `SFTP`                     | SMTP/FTP/SFTP host, port, security identity                       | `Smtp`, `Ftp`, `Sftp` service provider connections                        |
| ACE policy `SecurityProfiles`, `mqsisetdbparms` identities        | credentials and certificates (names only in source)               | Key Vault references in app settings — NEVER literal secrets              |
| ACE policy `UserDefined`, ESQL `EXTERNAL` variables, BAR overrides | environment-specific values                                       | `parameters.json` / app settings — NOT connections                        |
| ACE policy `Kafka` (bootstrap servers, security protocol, SASL mechanism) | Kafka cluster and credentials | `confluentKafka` service provider (or `eventHub` when re-platforming to Event Hubs) |
| AMQP Consumer / Producer properties (`hostname`, `port`, `virtualHost`) or their policy | AMQP 1.0 broker endpoint and credentials | `serviceBus` service provider (re-platform), or the `rabbitmq` service provider for a RabbitMQ broker that stays (receive only) |
| ACE policy `JMSProviders` (JNDI context, connection factory) | JMS provider (IBM MQ JMS, other brokers) | `serviceBus` service provider, or `mq` when the JMS provider is IBM MQ |
| ACE policy `MQTTSubscribe` / `MQTTPublish` | MQTT broker host, port, client ID | Event Grid MQTT broker (HTTP publish / Event Grid trigger); gap |
| ACE policy `SAPConnection`, adapter files (`.inadapter`, `.outadapter`) | SAP application server, system number, client, gateway / program ID | `sap` service provider (SAP NCo libraries in `lib/builtinOperationSdks/net472/`) |
| ACE policy `CICSConnection`, IMS Connect settings | CICS / IMS host, port, transaction | `cicsProgramCall` / `imsProgramCall` service providers + HIS metadata (`.hidx`) |
| ACE policies `CDServer` (Connect:Direct), FTE agent settings | Managed-file-transfer servers | NO connector — keep the transfer product; document the gap |
| ACE policy `WSRR`, `HTTPConnector` / `HTTPSConnector`, `SOAPHTTPConnector` | Registry endpoints, HTTP listener ports, TLS | App settings for endpoints; `host.json` / platform TLS settings |
| Discovery connector credentials (ACE vault, `mqsicredentials`) | SaaS account, OAuth client, API key (names only in source) | Managed API connection (see §6.4) |
| Discovery connector policy project (connection details) | Application endpoint (instance URL, account, region) | Managed API connection, a service provider connection for built-in targets, or an HTTP base-URL app setting for applications without a connector |

### 6.1 IBM MQ connection

Use the IBM MQ built-in service provider and keep every value in app settings:

```json
{
  "serviceProviderConnections": {
    "mq": {
      "displayName": "<QueueManagerName>",
      "parameterValues": {
        "serverName": "@appsetting('mq_serverName')",
        "portNumber": "@appsetting('mq_portNumber')",
        "channelName": "@appsetting('mq_channelName')",
        "queueManagerName": "@appsetting('mq_queueManagerName')",
        "connectAs": "@appsetting('mq_connectAs')",
        "userName": "@appsetting('mq_userName')",
        "password": "@appsetting('mq_password')",
        "useTLS": "@appsetting('mq_useTLS')"
      },
      "serviceProvider": { "id": "/serviceProviders/mq" }
    }
  }
}
```

- Still confirm the exact parameter keys with `migration_searchReferenceWorkflows` (`category="connection"`, query `mq`) — copy the reference verbatim.
- IIB flows that used **local bindings** (no channel) need a server-connection channel on the queue manager for Logic Apps. Record this as an infrastructure prerequisite gap.
- Create ONE connection per distinct queue manager. Queue names are action/trigger parameters, not connection parameters.

### 6.2 Database connection

- Resolve the ODBC DSN (`dataSource="..."` on Compute/Database nodes) to the real engine from `odbc.ini`, the `JDBCProviders` policy, or `PASSTHRU` SQL dialect. Do NOT guess the engine.
- SQL Server → `/serviceProviders/sql`; IBM DB2 → `/serviceProviders/DB2`; Oracle → `/serviceProviders/oracledb`; PostgreSQL, MySQL and other JDBC databases → `/serviceProviders/Jdbc` (upload the JDBC driver JAR to `lib/builtinOperationSdks/JAR/`).
- Name the connection after the DSN (e.g. `CUSTDB`) so every subflow that shared the DSN uses the same connection.
- Use the EFFECTIVE data source per node: a promoted property (`attributeLinks` to `dataSource`), a dynamic `Database.{dsVar}.{schemaVar}.T` qualifier or a `PASSTHRU ... TO Database.{dsVar}` target fed by an EXTERNAL user-defined property overrides the node attribute. Several promoted properties (`Datasource1` … `DatasourceN`) that resolve to the same DSN share ONE connection; distinct DSNs get distinct connections even when a raw node attribute names another DSN.
- Graphical maps (`msl:db-name('{<policyProject>}:<JDBCProvider>')`) and JavaCompute (`getJDBCType4Connection`) reach the database through a `JDBCProviders` policy. When it points to the same database as an ODBC DSN, reuse the same SQL connection, but keep the source's separate commit points in the workflow (see `logic-apps-planning-rules` §3.2b).
- The engine and version can also come from a database design project (`.dbm` `vendor` / `version`, DDL `.sql` scripts) — evidence, not runtime configuration.
- When the sources disagree (for example `odbc.ini` names a DB2 driver while the ESQL uses PostgreSQL `LASTVAL()` and the DDL scripts are PostgreSQL), do not pick one: record an open item with the evidence and ask which engine production uses before writing the connection.
- `server.conf.yaml` `Credentials` entries (`odbc::<DSN>` aliases set with `mqsisetdbparms` / `mqsicredentials`) name the database credential → a Key Vault-backed app setting per environment.

### 6.3 Secrets

- IIB credentials are stored with `mqsisetdbparms` / vault and never appear in source. Create app settings placeholders that reference Key Vault (`@Microsoft.KeyVault(SecretUri=...)`) and list each one in the handoff notes. Never copy a password value found in a policy file into `connections.json` or `local.settings.json` committed to source control.
- User-defined properties with an empty default (supplied only by BAR overrides) are usually secrets — API Management subscription keys (`Ocp-Apim-Subscription-Key`), tokens, passwords. Each one becomes a Key Vault-backed app setting referenced through `parameters.json`.

### 6.3a Endpoints That Are Not Connections

- **SMTP** (EmailOutput `smtpServer`, often a promoted property such as `SMTPServerAndPort`, or `LocalEnvironment.Destination.Email.SMTPServer`): the value is `host[:port]` (port 25 when omitted). Split it into the SMTP connection's server and port app settings; the security identity name → Key Vault credentials.
- **SOAP / HTTP endpoints** (SOAPRequest `webServiceURL`, subflow-instance overrides such as `WebServiceURL`, `requestTimeout`): app settings per environment consumed by HTTP actions through `parameters.json` — not `connections.json` entries — unless the SOAP built-in connector is used.
- **LDAP** (Java `InitialLdapContext` with a policy's `ldapServerURL`, bind user, group base and a credential name): no built-in connector. App settings for URL, base DN and group base; bind credentials in Key Vault; the local function reads them (see `dotnet-local-functions-logic-apps` §10a).
- **File directories** (FileInput / FileOutput absolute UNIX paths such as `/appl/<app>/<env>/inbound`): one Azure Files share (File System connector `mountPath`) or SFTP folder per environment; keep the relative layout (`inbound`, `mqsiarchive`, backup folders) in app settings.
- **IBM MQ** `queueManagerName` on an MQOutput is the DESTINATION queue manager (remote queue resolution through a transmission queue). The Logic Apps connection targets the queue manager the channel connects to; record the remote-QM routing as an infrastructure prerequisite, or the Service Bus re-platforming decision.
- **HTTP listener settings** (`server.conf.yaml` `HTTPSConnector` / `HTTPConnector`: ports, plain HTTP disabled, keystore, CORS allowed origins / methods / headers): not connections. They become API Management (or Logic App `cors`) settings and TLS configuration; record callers that depend on the old host and port.
- **Aggregation state queues** (`SYSTEM.BROKER.AGGR.*`) and TCP/IP ports: runtime internals with no target connection.

### 6.4 Managed API connections (discovery connector nodes)

Discovery connector nodes (`<Application> Input` / `<Application> Request`) and SalesforceRequest map to Azure-hosted **managed** connectors. These need a `Microsoft.Web/connections` resource in Azure (cloud-only, see §4) and a `managedApiConnections` entry. Follow the repository reference exactly (`migration_searchReferenceWorkflows` with `category="connection"`; for example the `Agent` reference connection):

```json
{
  "managedApiConnections": {
    "salesforce": {
      "api": {
        "id": "/subscriptions/@{appsetting('WORKFLOWS_SUBSCRIPTION_ID')}/providers/Microsoft.Web/locations/@{appsetting('WORKFLOWS_LOCATION_NAME')}/managedApis/salesforce"
      },
      "connection": {
        "id": "/subscriptions/@{appsetting('WORKFLOWS_SUBSCRIPTION_ID')}/resourceGroups/@{appsetting('WORKFLOWS_RESOURCE_GROUP_NAME')}/providers/Microsoft.Web/connections/salesforce"
      },
      "connectionRuntimeUrl": "@parameters('salesforce-ConnectionRuntimeUrl')",
      "authentication": "@parameters('salesforce-Authentication')"
    }
  }
}
```

- Use the managed API name from the "Discovery Connector Nodes" table of `source-to-logic-apps-mapping` (for example `salesforce`, `service-now`, `sharepointonline`). One connection per application account.
- `connectionRuntimeUrl` and `authentication` come from `parameters.json`: managed identity in Azure, a connection key app setting for local runs. Never put OAuth secrets or API keys in source.
- Applications without a Logic Apps connector use HTTP with the vendor REST API (credentials in Key Vault) or a custom connector; record a gap.
- Discovery applications whose Logic Apps target is a built-in connector (Microsoft Azure Service Bus, Event Hubs, Blob Storage, Cosmos DB, Azure OpenAI, SAP S/4HANA) use `serviceProviderConnections` with `/serviceProviders/serviceBus`, `/serviceProviders/eventHub`, `/serviceProviders/AzureBlob`, `/serviceProviders/AzureCosmosDB`, `/serviceProviders/OpenAI` or `/serviceProviders/sap`. Copy the reference connection for each.
- Preview / Independent Publisher connectors use the same `managedApiConnections` shape; record the support decision with the user.