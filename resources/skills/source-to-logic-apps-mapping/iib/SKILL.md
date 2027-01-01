---
name: source-to-logic-apps-mapping
description: One-to-one mapping of every IBM Integration Bus (IIB) / App Connect Enterprise (ACE) component (input, output, request and reply nodes, routing, transformation, ESQL, graphical maps, aggregation, error handling, message domains, policies, BAR overrides, platform features) to its Azure Logic Apps Standard equivalent, with service provider IDs, operation IDs, connection parameters, and gap guidance.
---

# IBM IIB / App Connect Enterprise to Azure Logic Apps Standard — Component Migration Reference

> **One-to-one mapping of every IIB/ACE message-flow component to its Azure Logic Apps Standard equivalent.**
>
> Service provider IDs below are case-sensitive and match the extension's reference workflow catalog. Always confirm operation IDs and parameter keys with `migration_searchReferenceWorkflows` / `migration_readReferenceWorkflow` before writing workflow JSON.

---

## Table of Contents

- <a href="#overview">Overview</a>
- <a href="#connector-mappings">Connector Mappings</a>
    - <a href="#ibm-mq">IBM MQ</a>
    - <a href="#jms">JMS</a>
    - <a href="#http-rest-and-soap">HTTP, REST, and SOAP</a>
    - <a href="#file-ftp-sftp-and-managed-file-transfer">File, FTP, SFTP, and Managed File Transfer</a>
    - <a href="#database">Database</a>
    - <a href="#email-kafka-mqtt-and-amqp">Email, Kafka, MQTT, and AMQP</a>
    - <a href="#mainframe-and-erp">Mainframe and ERP</a>
    - <a href="#decision-services-and-salesforce">Decision Services and Salesforce</a>
- <a href="#discovery-connector-nodes">Discovery Connector Nodes</a>
- <a href="#nodes-not-mapped-gaps">Nodes Not Mapped (Gaps)</a>
- <a href="#node-mappings">Node Mappings</a>
    - <a href="#construction-nodes">Construction Nodes</a>
    - <a href="#routing-nodes">Routing Nodes</a>
    - <a href="#transformation-nodes">Transformation Nodes</a>
    - <a href="#validation-and-timer-nodes">Validation and Timer Nodes</a>
    - <a href="#aggregation-collector-and-sequence">Aggregation, Collector, and Sequence</a>
    - <a href="#callable-flows">Callable Flows</a>
    - <a href="#error-handling-and-terminals">Error Handling and Terminals</a>
- <a href="#complete-node-reference-ibm-palette">Complete Node Reference (IBM Palette)</a>
- <a href="#parity-rules-by-node-family">Parity Rules by Node Family</a>
    - <a href="#listener-transaction-and-ordering-semantics">Listener, Transaction and Ordering Semantics</a>
    - <a href="#file-ftpsftp-and-managed-file-transfer">File, FTP/SFTP and Managed File Transfer</a>
    - <a href="#aggregation-collector-group-and-sequence">Aggregation, Collector, Group and Sequence</a>
    - <a href="#soap-parity">SOAP Parity</a>
    - <a href="#timers-and-callable-flows">Timers and Callable Flows</a>
- <a href="#runtime-semantics-that-decide-parity">Runtime Semantics That Decide Parity</a>
    - <a href="#effective-configuration-and-defaults">Effective configuration and defaults</a>
    - <a href="#compute-node-compute-mode-transactions-and-propagate">Compute node: compute mode, transactions and PROPAGATE</a>
    - <a href="#esql-language-semantics">ESQL language semantics</a>
    - <a href="#database-access-in-esql">Database access in ESQL</a>
    - <a href="#error-handling-paths">Error handling paths</a>
    - <a href="#email-emailoutput">Email (EmailOutput)</a>
    - <a href="#file-nodes">File nodes</a>
    - <a href="#soap-nodes">SOAP nodes</a>
    - <a href="#http-input-reply-and-label-routing">HTTP input, reply and label routing</a>
    - <a href="#integration-services-generated-gen-flows">Integration services (generated gen/ flows)</a>
    - <a href="#aggregation-aggregatecontrol-aggregaterequest-aggregatereply">Aggregation (AggregateControl, AggregateRequest, AggregateReply)</a>
    - <a href="#asynchronous-soap-soapasyncrequest-soapasyncresponse">Asynchronous SOAP (SOAPAsyncRequest, SOAPAsyncResponse)</a>
    - <a href="#tcpip-nodes">TCP/IP nodes</a>
    - <a href="#timers-timeoutcontrol-and-timeoutnotification">Timers: TimeoutControl and TimeoutNotification</a>
    - <a href="#collector">Collector</a>
    - <a href="#resetcontentdescriptor-and-model-round-trips">ResetContentDescriptor and model round trips</a>
    - <a href="#graphical-maps-map-mapping-node">Graphical maps (.map, Mapping node)</a>
    - <a href="#java-static-helpers-and-javacompute">Java static helpers and JavaCompute</a>
    - <a href="#monitoring-and-trace">Monitoring and Trace</a>
    - <a href="#parity-policy-for-latent-defects">Parity policy for latent defects</a>
- <a href="#flow-construct-mappings">Flow Construct Mappings</a>
- <a href="#message-domains-and-headers">Message Domains and Headers</a>
- <a href="#esql-to-logic-apps-expressions">ESQL → Logic Apps Expressions</a>
    - <a href="#esql-construct-coverage-complete-ibm-catalog">ESQL construct coverage (complete IBM catalog)</a>
- <a href="#custom-code-migration">Custom Code Migration</a>
- <a href="#platform-feature-mappings">Platform Feature Mappings</a>
- <a href="#quick-lookup-iib-node--logic-apps">Quick Lookup: IIB Node → Logic Apps</a>
- <a href="#coverage-summary">Coverage Summary</a>

---

## Overview

IIB/ACE processes each message through a **message flow**: a graph of **nodes** wired **terminal-to-terminal**. Azure Logic Apps Standard runs **workflows**: a trigger followed by actions ordered by `runAfter`. Built-in **service provider connectors** run in-process and replace IIB transport nodes.

### Key Concepts

| Concept              | IBM IIB / ACE                                           | Logic Apps Standard                                          |
| -------------------- | ------------------------------------------------------- | ------------------------------------------------------------ |
| Unit of integration  | Message flow (`.msgflow`)                               | Workflow (`workflow.json`)                                   |
| Reusable fragment    | Subflow (`.subflow`)                                    | Child workflow (Workflow action) or inline Scope             |
| Entry point          | Input node (MQ/HTTP/SOAP/File/JMS/Timer ...)            | Trigger                                                      |
| Processing step      | Node                                                    | Action                                                       |
| Wiring               | Terminal connections (out, failure, catch, true, ...)   | `runAfter` (`Succeeded`, `Failed`, `TimedOut`, `Skipped`)    |
| Transformation code  | ESQL modules (`.esql`), JavaCompute, graphical maps     | Expressions, Compose, Liquid, XSLT, .NET local functions     |
| Message tree         | `InputRoot` / `OutputRoot` + domain parser              | Trigger/action body + `xml()` / `json()` / Parse actions     |
| Scratchpad           | `Environment`, `LocalEnvironment`                       | Variables, Compose outputs                                   |
| Connection settings  | ACE policies (`.policyxml`), configurable services      | `connections.json` + app settings                            |
| Environment values   | BAR overrides, promoted properties, ESQL `EXTERNAL`     | `parameters.json`, app settings, Key Vault references        |
| Packaging            | Application / library / REST API project → BAR file     | Logic Apps Standard project (one app, many workflows)        |
| Runtime              | Integration node / integration server                   | Logic Apps Standard (Workflow Service Plan / ASE / hybrid)   |

### When to Use Integration Account

Use an Integration Account only for Integration Account-specific capabilities (X12, EDIFACT, AS2, trading partners, agreements, centrally managed B2B artifacts). For ordinary XSD, XSLT, and Liquid artifacts converted from IIB, use the Logic Apps Standard `Artifacts/Schemas` and `Artifacts/Maps` folders. If an Integration Account is chosen, use it consistently, configure `WORKFLOWS_INTEGRATION_ACCOUNT_ID` and `WORKFLOW_INTEGRATION_ACCOUNT_CALLBACK_URL`, and plan a separate artifact upload task after provisioning.

---

## Connector Mappings

### IBM MQ

|                      | IIB / ACE                                     | Logic Apps Standard     |
| -------------------- | --------------------------------------------- | ----------------------- |
| **Nodes**            | MQInput, MQOutput, MQGet, MQReply, MQHeader   | **IBM MQ (built-in)**   |
| **Service Provider** | —                                             | `/serviceProviders/mq`  |
| **Deployment Scope** | —                                             | Any (needs network path to the queue manager) |
| **Category**         | —                                             | Messaging               |

> **Migration Note:** MQInput → IBM MQ trigger. MQOutput → `sendMessage`. MQReply → `sendMessage` to the request's ReplyToQ with the request MsgId/CorrelId propagated. MQGet (by correlation id, mid-flow) → `receiveMessage` / `browseMessage`. The built-in connector uses a **client (server-connection channel)** connection: IIB flows using local bindings need a channel. Transactionality: use `browseMessage` + `completeMessage` (commit/abort) to emulate syncpoint/backout; there is no XA coordination with databases.

| Type    | Operation                       | Description                                                   |
| ------- | ------------------------------- | ------------------------------------------------------------- |
| Trigger | `pollAvailable`                 | When a message is available in a queue                        |
| Trigger | `pollMessages`                  | Receive messages (auto-complete)                              |
| Trigger | `pollBrowseMessages`            | Browse messages (browse-lock; complete explicitly)            |
| Action  | `sendMessage` _(default)_       | Send a message to a queue                                     |
| Action  | `sendBatch`                     | Send multiple messages                                        |
| Action  | `receiveMessage`                | Receive (delete) a message                                    |
| Action  | `receiveBatch`                  | Receive multiple messages                                     |
| Action  | `browseMessage`                 | Browse-lock a message                                         |
| Action  | `browseBatch`                   | Browse-lock multiple messages                                 |
| Action  | `completeMessage`               | Commit (delete) or abort (unlock) a browse-locked message     |
| Action  | `completeBatch`                 | Commit/abort multiple browse-locked messages                  |
| Action  | `moveMessageToDeadLetterQueue`  | Move a message to the MQ dead-letter queue (backout handling) |

**Connection Parameters:** `serverName`, `portNumber`, `channelName`, `queueManagerName`, `connectAs` (required); `userName`, `password`, `useTLS`, `clientCertThumbprint`, `connectionTimeoutSeconds`, backup server/port, dead-letter queue name (optional).

**Re-platforming option:** when the organisation is retiring MQ, MQ queues → Azure Service Bus queues (`/serviceProviders/serviceBus`, triggers `receiveQueueMessages` / `peekLockQueueMessagesV2`, action `sendMessage`) and MQ pub/sub topics → Service Bus topics. This is an architecture decision — record it, do not assume it.

---

### JMS

| IIB / ACE node                    | Logic Apps Standard                                                        | Notes                                                                 |
| --------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| JMSInput (`JMSClientInput`)       | IBM MQ trigger (JMS over MQ) or Service Bus trigger (`receiveQueueMessages` / `receiveTopicMessages`) | No generic JMS connector. Choose by JMS provider; Service Bus Premium supports JMS 2.0 clients. |
| JMSOutput / JMSReply              | IBM MQ `sendMessage` or Service Bus `sendMessage`                          | Preserve JMSReplyTo / JMSCorrelationID semantics.                     |
| JMSReceive                        | Service Bus `getMessagesFromQueueV2` or IBM MQ `receiveMessage`            | Mid-flow receive by selector/correlation.                             |
| JMSHeader, JMSMQTransform, MQJMSTransform | Compose (message properties)                                       | Map JMS properties ↔ MQRFH2 / Service Bus application properties.     |

---

### HTTP, REST, and SOAP

| IIB / ACE node                         | Logic Apps Standard                                     | Workflow JSON type        | Notes |
| -------------------------------------- | ------------------------------------------------------- | ------------------------- | ----- |
| HTTPInput (`WSInput`)                  | Request trigger (When an HTTP request is received)      | `Request` (kind `Http`)   | One `method` + `relativePath` per trigger. Wildcard `URLSpecifier` + RouteToLabel → one workflow per operation behind APIM. Query strings, request identifiers and error replies: <a href="#http-input-reply-and-label-routing">HTTP input, reply and label routing</a>. |
| HTTPReply (`WSReply`)                  | Response                                                | `Response`                | Status code from `LocalEnvironment.Destination.HTTP.ReplyStatusCode`; headers from `OutputRoot.HTTPReplyHeader` / `HTTPResponseHeader`. `ignoreTransportFailures="false"` makes a failed reply an exception (catch path, rollback). |
| HTTPRequest (`WSRequest`)              | HTTP action                                             | `Http`                    | `webServiceURL`, method, timeout, TLS. Failure/Error terminals → `runAfter` `Failed`/`TimedOut`. |
| HTTPAsyncRequest / HTTPAsyncResponse   | HTTP action (async 202 pattern) / HTTP Webhook          | `Http` / `HttpWebhook`    | Gap: persisted correlation context. |
| HTTPHeader                             | Compose (headers object)                                | `Compose`                 | |
| RESTRequest / RESTAsyncRequest         | HTTP action (optionally HTTP + Swagger)                 | `Http`                    | |
| REST API project operation subflow     | Request trigger per operation + APIM operation          | `Request`                 | Import the project's OpenAPI document into APIM. |
| SOAPInput                              | Request trigger (POST, XML) — optionally APIM SOAP pass-through | `Request`         | Dispatch on SOAPAction or body QName; preserve WSDL, SOAP version, faults. |
| SOAPReply                              | Response with SOAP envelope / fault                     | `Response`                | Content-Type `text/xml` (1.1) or `application/soap+xml` (1.2). |
| SOAPRequest                            | SOAP built-in connector (WSDL) or HTTP action with envelope | `Http`                | Distinguish SOAP fault vs transport failure vs timeout. See skill `soap-built-in-connector`. |
| SOAPAsyncRequest / SOAPAsyncResponse   | HTTP action + persisted correlation + callback workflow | `Http` / `Request`        | Gap (high): durable correlation. Paired by unique identifier; the response node is an entry point. A backend that answers synchronously → HTTP call in the same run (<a href="#asynchronous-soap-soapasyncrequest-soapasyncresponse">Asynchronous SOAP</a>). |
| SOAPExtract / SOAPEnvelope             | Compose with `xpath()` / envelope template              | `Compose`                 | |

---

### File, FTP, SFTP, and Managed File Transfer

| IIB / ACE node            | Logic Apps Standard                                     | Service Provider ID                                     | Operations |
| ------------------------- | ------------------------------------------------------- | ------------------------------------------------------- | ---------- |
| FileInput (local dir)     | File System trigger                                     | `/serviceProviders/FileSystem`                          | `whenFilesAreAdded`, `whenFilesAreAddedOrModified` |
| FileInput (FTP/SFTP props)| SFTP / FTP trigger                                      | `/serviceProviders/Sftp`, `/serviceProviders/Ftp`       | `whenFileIsAddedOrModified`, `whenFilesAreAddedOrModified` |
| FileInput (cloud target)  | Azure Blob trigger                                      | `/serviceProviders/AzureBlob`                           | — |
| FileOutput                | File System `createFile` / `appendFile`, SFTP `uploadFileContent`, Blob upload | as above                    | Preserve finish-file / record-append semantics. |
| FileRead                  | File System `getFileContent`, SFTP `getFileContent`     | as above                                                | |
| FileExists                | `getFileMetadata` + Condition                           | as above                                                | |
| FTEInput / FTEOutput (MQ MFT), CDInput / CDOutput (Connect:Direct) | **Gap** — agreed replacement (SFTP/Blob + Event Grid) | — | No connector. |

> **Record handling:** FileInput `recordDetection` (whole file / fixed length / delimited / parsed record) → whole file: one run per file; delimited/fixed: Flat File Decode or `split()` + `splitOn`/For each. Do NOT add delete/archive actions unless the source archived files and the user confirms.

---

### Database

| IIB / ACE construct                                         | Logic Apps Standard                     | Service Provider ID           | Operations |
| ----------------------------------------------------------- | --------------------------------------- | ----------------------------- | ---------- |
| ODBC DSN → SQL Server                                       | SQL Server built-in                     | `/serviceProviders/sql`       | `executeQuery`, `executeStoredProcedure`, `getRows`, `insertRow`, `updateRows`, `deleteRows`; triggers `whenARowIsInserted`, `whenARowIsModified`, `whenARowIsUpdated`, `whenARowIsDeleted` |
| ODBC DSN → IBM DB2                                          | IBM DB2 built-in                        | `/serviceProviders/DB2`       | `executeQuery`, `executeNonQuery`, `storedProcedure`, `insertRow`, `updateRow`, `deleteRow`, `getTables` |
| ODBC DSN → Oracle                                           | Oracle Database built-in                | `/serviceProviders/oracledb`  | (confirm via reference workflows) |
| ODBC/JDBC → PostgreSQL, MySQL, other                        | JDBC built-in (driver JAR in `lib/builtinOperationSdks/JAR/`) | `/serviceProviders/Jdbc` | `rawQuery`, `getSchema`, `getTables` |
| Database node / ESQL `INSERT/UPDATE/DELETE Database.*`, `PASSTHRU` | Execute query / non-query action  | per engine                    | Parameterise; one statement per action (each action is its own transaction). |
| DatabaseInput (event table polling)                         | SQL trigger or Recurrence + query + mark processed | per engine         | Gap (medium) for non-SQL-Server engines. |
| Change Data Capture (`ComIbmChangeDataCapture`)             | SQL Server trigger on change tracking; Db2 / Oracle: CDC stream to Event Hubs or Kafka | `/serviceProviders/sql`, `/serviceProviders/eventHub`, `/serviceProviders/confluentKafka` | Gap (medium): preserve captured operations (insert / update / delete) and ordering. |
| LoopBackRequest (`com_ibm_connector_loopback_ComIbmRequest`) | The data store's own connector (SQL / Oracle / DB2 / JDBC, Cosmos DB `/serviceProviders/AzureCosmosDB`, or HTTP to the store API) | per data source | Read the LoopBack `datasources.json`; map create / retrieve / update / delete to insert / get / update / delete actions. Gap (medium). |
| DatabaseRetrieve / DatabaseRoute                            | Execute query + Compose / Switch        | per engine                    | |

> **Engine resolution:** never guess the engine from the DSN name. Use `odbc.ini`, the `JDBCProviders` policy, or SQL dialect (`LASTVAL()` → PostgreSQL, `SYSIBM` → DB2, `TOP` → SQL Server).

---

### Email, Kafka, MQTT, and AMQP

| IIB / ACE node            | Logic Apps Standard                                 | Service Provider ID                  | Operations |
| ------------------------- | --------------------------------------------------- | ------------------------------------ | ---------- |
| EmailOutput               | SMTP built-in                                       | `/serviceProviders/Smtp`             | `sendEmail` |
| EmailInput                | Office 365 Outlook trigger (managed) / IMAP polling  | managed API                          | No built-in email trigger. |
| KafkaConsumer (`com_ibm_connector_kafka_ComIbmEventInput`) | Confluent Kafka built-in trigger | `/serviceProviders/confluentKafka` | `ReceiveMessage` |
| KafkaProducer (`com_ibm_connector_kafka_ComIbmOutput`) | Confluent Kafka built-in action | `/serviceProviders/confluentKafka`   | `SendMessage` |
| KafkaConsumer/Producer (re-platform to Event Hubs) | Event Hubs built-in        | `/serviceProviders/eventHub`         | `receiveEvents`, `sendEvent`, `sendEvents` |
| KafkaRead (`com_ibm_connector_kafka_ComIbmRequest`) | Gap (medium): reads one message by topic, partition and offset mid-flow | — | Local function or Azure Function with a Kafka / Event Hubs client. |
| MQTTSubscribe / MQTTPublish (`com_ibm_connector_mqtt_ComIbmEventInput` / `_ComIbmOutput`) | Gap (medium): no MQTT connector | — | Event Grid MQTT broker; route messages to Event Hubs or Service Bus (built-in triggers) or to an Event Grid subscription; publish over HTTP. Preserve QoS and retained messages. |
| AMQP Consumer (ACE 13, AMQP 1.0) | Service Bus built-in trigger (Service Bus speaks AMQP 1.0) | `/serviceProviders/serviceBus` | `receiveQueueMessages`, `peekLockQueueMessagesV2`, or the topic-subscription triggers. Map `sourceAddress` to a queue or subscription; keep `durableSubscription` and the acknowledgement mode. |
| AMQP Producer (ACE 13, AMQP 1.0) | Service Bus built-in action                    | `/serviceProviders/serviceBus`       | `sendMessage`, `sendMessages` (target address → queue or topic) |
| AMQP Consumer with a RabbitMQ broker that stays | RabbitMQ built-in trigger           | `/serviceProviders/rabbitmq`         | `receiveRabbitMQMessages`, `peeklockRabbitMQMessages`, `completeMessage`. No send action: an AMQP Producer that keeps the broker needs an AMQP client in a local function. |

---

### Mainframe and ERP

| IIB / ACE node                     | Logic Apps Standard                            | Service Provider ID                  | Operations |
| ---------------------------------- | ---------------------------------------------- | ------------------------------------ | ---------- |
| CICSRequest (`CICSIPICRequest`)    | IBM CICS Program Call built-in                 | `/serviceProviders/cicsProgramCall`  | `executeMethod` (needs HIDX metadata generated from the COMMAREA/channel copybook with HIS Designer) |
| IMSRequest                         | IBM IMS Program Call built-in                  | `/serviceProviders/imsProgramCall`   | `executeMethod` (HIDX metadata) |
| SAPInput                           | SAP built-in trigger                           | `/serviceProviders/sap`              | `SapTrigger` |
| SAPRequest                         | SAP built-in                                   | `/serviceProviders/sap`              | `callRfc`, `bapiCallMethod`, `bapiCommit`, `sendIDoc`, `readTable` |
| SAPReply                           | SAP built-in                                   | `/serviceProviders/sap`              | `respondToSapServer`, `sendExceptionToSapServer` |
| Siebel / PeopleSoft / JD Edwards / CORBA nodes | Gap — vendor REST/OData via HTTP or custom connector | —                       | |

---

### Decision Services and Salesforce

| IIB / ACE node | Logic Apps Standard | Connector | Notes |
| -------------- | ------------------- | --------- | ----- |
| ODMRules (`ComIbmODMRules`) | HTTP action to the ODM Rule Execution Server (HTDS REST), or the Azure Logic Apps Rules Engine | `Http`; Rules Engine built-in actions "Execute Rules Engine" (Preview, XML facts) and "Call a local rules function in this logic app" | Gap (medium, `rules`). Preserve the ruleset path and version and the XML parameters. Re-authoring for the Rules Engine uses the Microsoft Rules Composer. |
| DecisionService (IIB 9/10, removed in ACE 12) | Same as ODMRules | `Http` | Gap (high, `rules`). Export the ruleset from the BAR file first. |
| SalesforceRequest, no discovery (`com_ibm_connector_salesforce_ComIbmRequest`) | Salesforce managed connector | `salesforce` (managed API) | Map the operation and object (create / retrieve / update / upsert / delete) to the Salesforce action; OAuth credentials move to the API connection. |
| `<Application> Input` / `<Application> Request` | Per application | see <a href="#discovery-connector-nodes">Discovery Connector Nodes</a> | |

---

## Discovery Connector Nodes

ACE ships one `<Application> Input` (event) and/or `<Application> Request` node per SaaS or enterprise application, configured with the Connector Discovery wizard. ACE 12 has 97 discovery applications; ACE 13 has 200 discovery nodes (56 Input, 144 Request).

**How they appear in `.msgflow` files:**

- `ComIbmApplicationConnectorRequest_<token>` / `ComIbmApplicationConnectorInput_<token>`, with `applicationConnectorType="<token>"` (for example `servicenow`; `kronos` = UKG; `yammer` = Microsoft Viva Engage; `azuread` = Microsoft Entra ID; `cloudantdb` = IBM Cloudant).
- Older connector nodes use `com_ibm_connector_<token>_ComIbm<Kind>` (Kafka, MQTT, LoopBack, Salesforce without discovery).
- The discovery parser resolves both forms and the palette name, sets `iib.nodes[].paletteName` (for example `ServiceNow Request`), and adds one `iib-saas-<token>` connection per application.

**Migration rules:**

1. **Credentials and connection details.** The account credential is in the ACE vault and the connection details are in a policy project. Move them to the Logic Apps connection (`connections.json` / API connection) and Key Vault. Never copy secrets into workflow JSON.
2. **Operation.** Rebuild the operation (create / retrieve / update / upsert / delete, or the application action), the object, the filter conditions, and the limit and pagination settings from the node properties. Confirm the operation exists on the Logic Apps connector.
3. **Mapping.** The request node's JSONata **Map Inputs** become workflow expressions or a Liquid map. When the node took its input from **Data location** (no mapping), the incoming message must already match the request schema.
4. **Schemas.** Connector discovery generated request and response schemas. Reuse them for Parse JSON and for validation.
5. **Input nodes.** Use the connector trigger when there is one. Otherwise use a Recurrence trigger with a list or query action and a high-water mark, or an application webhook to a Request trigger. Preserve the event type and the de-duplication behaviour.
6. **No Logic Apps connector.** Use the HTTP action against the application's REST API (OAuth or API key from Key Vault), or a custom connector built from the vendor's OpenAPI document. Record an `unsupported-adapter` gap (medium). AWS services (CloudWatch, DynamoDB, EC2, EventBridge, Kinesis, Lambda, RDS, SES, SNS, Bedrock, SageMaker) require SigV4 request signing, which the HTTP action does not do: call them from a local function with the AWS SDK for .NET.
7. **Preview / Independent Publisher connectors.** These are community-built or in preview and are not covered by vendor support. Record a low-severity gap and let the user choose between the connector and HTTP.
8. **Failure terminal.** Map the node's Failure terminal to `runAfter: ["Failed"]` and keep the error-path behaviour.

Connector availability was checked against the Microsoft Learn connector reference and the Logic Apps built-in connector reference. **Token** is the IBM `applicationConnectorType` value where it is confirmed. Managed connectors use the API-connection format in the `connections-json-generation-rules` skill (§6.4). Applications with no connector: 72 of 146.

| IBM application | Token | IBM nodes | Logic Apps connector | API name / service provider ID | Trigger | Notes |
| --------------- | ----- | --------- | -------------------- | ------------------------------ | ------- | ----- |
| Amazon Bedrock | — | Request | none | — | — | HTTP to the REST API / custom connector |
| Amazon CloudWatch | `amazoncloudwatch` | Request | none | — | — | HTTP to the REST API / custom connector |
| Amazon DynamoDB | `amazondynamodb` | Request | none | — | — | HTTP to the REST API / custom connector |
| Amazon EC2 | `amazonec2` | Request | none | — | — | HTTP to the REST API / custom connector |
| Amazon EventBridge | `amazoneventbridge` | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Amazon Kinesis | `amazonkinesis` | Request | none | — | — | HTTP to the REST API / custom connector |
| Amazon RDS | `amazonrds` | Request | none | — | — | HTTP to the REST API / custom connector |
| Amazon S3 | `amazons3` | Request | Amazon S3 | `amazons3` | yes | — |
| Amazon SageMaker | — | Request | none | — | — | HTTP to the REST API / custom connector |
| Amazon SES | `amazonses` | Request | none | — | — | HTTP to the REST API / custom connector |
| Amazon SNS | `amazonsns` | Request | none | — | — | HTTP to the REST API / custom connector |
| Amazon SQS | `amazonsqs` | Input, Request | Amazon SQS | `amazonsqs` | yes | — |
| AWS Lambda | `amazonlambda` | Request | none | — | — | HTTP to the REST API / custom connector |
| Anaplan | `anaplan` | Request | none | — | — | HTTP to the REST API / custom connector |
| Apache Pulsar | — | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Asana | `asana` | Input, Request | Asana | `asana` | yes | — |
| Astra DB | — | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| BambooHR | `bamboohr` | Request | none | — | — | HTTP to the REST API / custom connector |
| Box | `box` | Request | Box | `box` | yes | — |
| Calendly | `calendly` | Request | Calendly (Preview / Independent Publisher) | `calendlyv2` | yes | — |
| ClickSend | — | Request | ClickSend | `clicksendsms` | yes | — |
| CMIS | `cmis` | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Confluence | `confluence` | Request | Confluence | `confluence` | no | — |
| Couchbase | — | Request | none | — | — | HTTP to the REST API / custom connector |
| Coupa | `coupa` | Input, Request | Coupa (Independent Publisher) (Preview / Independent Publisher) | `coupaip` | no | Input: Recurrence + query, or webhook to a Request trigger |
| Crystal Ball | — | Request | none | — | — | HTTP to the REST API / custom connector |
| Databricks | — | Input, Request | Databricks | `databricksinc` | no | Input: Recurrence + query, or webhook to a Request trigger The Databricks connector targets Databricks on AWS or GCP. Azure Databricks has no Logic Apps connector: call the Databricks REST API (Jobs, SQL Statement Execution) with HTTP. |
| Datadog | — | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| DocuSign | `docusign` | Request | Docusign | `docusign` | yes | — |
| Dropbox | `dropbox` | Request | Dropbox | `dropbox` | yes | — |
| Eventbrite | `eventbrite` | Request | Eventbrite | `eventbrite` | yes | — |
| Expensify | `expensify` | Request | none | — | — | HTTP to the REST API / custom connector |
| Factorial HR | — | Request | none | — | — | HTTP to the REST API / custom connector |
| flexEngage | `flexengage` | Request | none | — | — | HTTP to the REST API / custom connector |
| Freshservice | — | Input, Request | Freshservice (Preview / Independent Publisher) | `freshservice` | yes | — |
| Front | — | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| GitHub | `github` | Input, Request | GitHub | `github` | yes | — |
| GitLab | `gitlab` | Input, Request | GitLab (Independent Publisher) (Preview / Independent Publisher) | `gitlabip` | no | Input: Recurrence + query, or webhook to a Request trigger |
| Gmail | `gmail` | Input, Request | Gmail | `gmail` | yes | — |
| Google Analytics | `googleanalytics` | Request | none | — | — | HTTP to the REST API / custom connector |
| Google Universal Analytics | — | Request | none | — | — | HTTP to the REST API / custom connector |
| Google Calendar | `googlecalendar` | Input, Request | Google Calendar | `googlecalendar` | yes | — |
| Google Chat | `googlechat` | Request | none | — | — | HTTP to the REST API / custom connector |
| Google Cloud BigQuery | `googlebigquery` | Request | Google BigQuery (Independent Publisher) (Preview / Independent Publisher) | `googlebigqueryip` | no | — |
| Google Cloud PubSub | `googlepubsub` | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Google Cloud Storage | `googlecloudstorage` | Request | none | — | — | HTTP to the REST API / custom connector |
| Google Contacts | `googlecontacts` | Request | Google Contacts | `googlecontacts` | yes | — |
| Google Drive | `googledrive` | Request | Google Drive | `googledrive` | no | — |
| Google Gemini | — | Request | Google Gemini (Independent Publisher) (Preview / Independent Publisher) | `googlegemini` | no | — |
| Google Groups | `googlegroups` | Request | none | — | — | HTTP to the REST API / custom connector |
| Google Sheets | `googlesheet` | Input, Request | Google Sheets | `googlesheet` | no | Input: Recurrence + query, or webhook to a Request trigger |
| Google Tasks | `googletasks` | Request | Google Tasks | `googletasks` | yes | — |
| Google Translate | `googletranslate` | Request | Google Cloud Translation (Independent Publisher) (Preview / Independent Publisher) | `googlecloudtranslaip` | no | — |
| Greenhouse | `greenhouse` | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| HashiCorp Vault | — | Input, Request | none | — | — | HTTP to the REST API / custom connector Secrets move to Azure Key Vault (Key Vault built-in connector or Key Vault references in app settings). |
| HubSpot CRM | `hubspotcrm` | Request | HubSpot CRM V2 (Independent Publisher) (Preview / Independent Publisher) | `hubspotcrmv2` | no | — |
| HubSpot Marketing | `hubspotmarketing` | Input, Request | HubSpot Marketing V2 (Independent Publisher) (Preview / Independent Publisher) | `hubspotmarketingv2` | no | Input: Recurrence + query, or webhook to a Request trigger |
| Hugging Face | — | Request | Hugging Face (Independent Publisher) (Preview / Independent Publisher) | `huggingfaceip` | no | — |
| Hunter | — | Request | Hunter (Independent Publisher) (Preview / Independent Publisher) | `hunterip` | no | — |
| IBM Aspera | — | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM Cloudant | `cloudantdb` | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM Cloud Object Storage S3 | `ibmcoss3` | Request | none | — | — | HTTP to the REST API / custom connector S3-compatible API: call it with HTTP (HMAC signature), or move the data to Azure Blob Storage. |
| IBM Engineering Workflow Management | `ibmewm` | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| IBM FileNet Content Manager | `filenet` | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM Food Trust | `ift` | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM Maximo | `maximo` | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM Maximo Real Estate and Facilities | — | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM OpenPages with Watson | `ibmopenpages` | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| IBM Planning Analytics | — | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM Sterling Intelligent Promising | `ibmsterlingiv` | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM Supply Chain Intelligence Suite | `ibmsterlingsci` | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM Targetprocess | — | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM Watson Discovery | `watsondiscovery` | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM watsonx.ai | `ibmwatsonxai` | Request | none | — | — | HTTP to the REST API / custom connector |
| IBM z/OS Connect | — | Request | none | — | — | HTTP to the REST API / custom connector z/OS Connect exposes CICS, IMS and Db2 assets as REST APIs: call the API with HTTP, or use the IBM CICS / IMS Program Call built-in connectors. |
| The Weather Company | `ibmtwc` | Request | none | — | — | HTTP to the REST API / custom connector |
| Infobip | — | Request | Infobip | `infobip` | yes | — |
| Insightly | `insightly` | Input, Request | Insightly (Preview / Independent Publisher) | `insightly` | yes | — |
| Jenkins | `jenkins` | Request | none | — | — | HTTP to the REST API / custom connector |
| Jira | `jira` | Input, Request | Jira | `jira` | yes | — |
| LDAP | `ldap` | Input, Request | none | — | — | HTTP to the REST API / custom connector Microsoft Entra ID identities: Microsoft Entra ID connector or Microsoft Graph. On-premises directories: an LDAP client in a local function. |
| Magento | `magento` | Request | none | — | — | HTTP to the REST API / custom connector |
| MailChimp | `mailchimp` | Input, Request | MailChimp | `mailchimp` | yes | — |
| Marketo | `marketo` | Request | Marketo (Preview / Independent Publisher) | `marketo` | no | — |
| Microsoft Active Directory | `msad` | Input, Request | none | — | — | HTTP to the REST API / custom connector No connector for on-premises Active Directory: use Microsoft Entra ID / Microsoft Graph for synchronized identities, or an LDAP client in a local function. |
| Microsoft Azure Blob Storage | `azureblobstorage` | Request | Azure Blob Storage | `/serviceProviders/AzureBlob` (built-in) | yes | — |
| Microsoft Azure Cosmos DB | — | Request | Azure Cosmos DB | `/serviceProviders/AzureCosmosDB` (built-in) | yes | — |
| Microsoft Azure Data Factory | — | Input, Request | Azure Data Factory | `azuredatafactory` | no | Input: Recurrence + query, or webhook to a Request trigger |
| Microsoft Azure Data Lake Storage | — | Request | Azure Blob Storage | `azureblob` | yes | ADLS Gen2 accounts are reached through the Azure Blob Storage connector (multi-protocol access). |
| Microsoft Azure DevOps | — | Input, Request | Azure DevOps | `visualstudioteamservices` | yes | — |
| Microsoft Azure Event Hubs | — | Input, Request | Azure Event Hubs | `/serviceProviders/eventHub` (built-in) | yes | — |
| Microsoft Azure OpenAI | — | Request | Azure OpenAI | `/serviceProviders/OpenAI` (built-in) | no | — |
| Microsoft Azure Service Bus | — | Input, Request | Azure Service Bus | `/serviceProviders/serviceBus` (built-in) | yes | — |
| Microsoft Azure Synapse Analytics | — | Request | Azure SQL Data Warehouse | `sqldw` | no | — |
| Microsoft Dynamics 365 for Finance and Operations | `msdynamicsfando` | Request | Fin & Ops Apps (Dynamics 365) | `dynamicsax` | yes | — |
| Microsoft Dynamics 365 for Sales | `msdynamicscrmrest` | Input, Request | Microsoft Dataverse | `commondataservice` | yes | — |
| Microsoft Entra ID | `azuread` | Input, Request | Microsoft Entra ID | `azuread` | no | Input: Recurrence + query, or webhook to a Request trigger |
| Microsoft Excel Online | `msexcel` | Input, Request | Excel Online (Business) | `excelonlinebusiness` | no | Input: Recurrence + query, or webhook to a Request trigger |
| Microsoft Exchange | `msexchange` | Input, Request | Office 365 Outlook | `office365` | yes | Office 365 Outlook covers Exchange Online mailboxes; on-premises Exchange needs EWS or Microsoft Graph through HTTP. |
| Microsoft OneDrive for Business | `msonedrive` | Request | OneDrive for Business | `onedriveforbusiness` | yes | — |
| Microsoft OneNote | `msonenote` | Request | OneNote (Business) | `onenote` | yes | — |
| Microsoft Power BI | `mspowerbi` | Request | Power BI | `powerbi` | yes | — |
| Microsoft SharePoint | `mssharepoint` | Input, Request | SharePoint | `sharepointonline` | yes | — |
| Microsoft Teams | `msteams` | Input, Request | Microsoft Teams | `teams` | yes | — |
| Microsoft To Do | `mstodo` | Request | Microsoft To-Do (Business) | `todo` | yes | — |
| Microsoft Viva Engage | `yammer` | Input, Request | Viva Engage | `yammer` | yes | — |
| Milvus | — | Request | none | — | — | HTTP to the REST API / custom connector |
| monday.com | `mondaydotcom` | Input, Request | monday | `monday` | yes | — |
| New Relic | — | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Oracle E-Business Suite | `oracleebs` | Request | none | — | — | HTTP to the REST API / custom connector |
| Oracle Human Capital Management | `oraclehcm` | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Pinecone Vector Database | `pineconedb` | Request | Pinecone (Preview / Independent Publisher) | `pineconeip` | no | — |
| Qdrant | — | Request | Qdrant (Independent Publisher) (Preview / Independent Publisher) | `qdrant` | no | — |
| Redis | — | Request | none | — | — | HTTP to the REST API / custom connector No connector for Redis / Azure Cache for Redis: use a Redis client in a local function or an Azure Function. |
| Salesforce | `salesforce` | Input, Request | Salesforce | `salesforce` | yes | — |
| Salesforce Account Engagement | `salesforceae` | Request | none | — | — | HTTP to the REST API / custom connector |
| Salesforce Commerce Cloud Digital Data | `sfcommerceclouddata` | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Salesforce Marketing Cloud | `salesforcemc` | Request | none | — | — | HTTP to the REST API / custom connector |
| Salesloft | — | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| SAP Ariba | `sapariba` | Request | none | — | — | HTTP to the REST API / custom connector |
| SAP Commerce Cloud | — | Request | none | — | — | HTTP to the REST API / custom connector |
| SAP OData | `sapodata` | Request | SAP OData | `sapodata` | no | — |
| SAP S/4HANA | — | Input, Request | SAP | `/serviceProviders/sap` (built-in) | yes | RFC, BAPI and IDoc through the SAP built-in connector; OData services through the SAP OData connector. |
| SAP SuccessFactors | `sapsuccessfactors` | Input, Request | Successfactors Gateway (Independent Publisher) (Preview / Independent Publisher) | `successfactorsgatewa` | no | Input: Recurrence + query, or webhook to a Request trigger |
| ServiceNow | `servicenow` | Input, Request | ServiceNow | `service-now` | no | Input: Recurrence + query, or webhook to a Request trigger |
| Shopify | `shopify` | Input, Request | Shopify (Independent Publisher) (Preview / Independent Publisher) | `shopifyip` | no | Input: Recurrence + query, or webhook to a Request trigger |
| Slack | `slack` | Request | Slack | `slack` | yes | — |
| Snowflake | `snowflake` | Request | Snowflake | `snowflakev2` | no | — |
| Splunk | — | Request | none | — | — | HTTP to the REST API / custom connector |
| Square | `square` | Request | Square Payments (Independent Publisher) (Preview / Independent Publisher) | `squarepaymentsip` | no | — |
| SurveyMonkey | `surveymonkey` | Input, Request | SurveyMonkey | `surveymonkey` | yes | — |
| Toggl Track | — | Input, Request | Toggl Track (Independent Publisher) (Preview / Independent Publisher) | `toggltrack` | yes | — |
| Trello | `trello` | Request | Trello | `trello` | yes | — |
| Twilio | `twilio` | Request | Twilio | `twilio` | no | — |
| UKG | `kronos` | Request | UKG Pro HCM (Preview / Independent Publisher) | `ukgprohcm` | no | — |
| Vespa | — | Request | none | — | — | HTTP to the REST API / custom connector |
| WordPress | `wordpress` | Request | WordPress | `wordpress` | yes | — |
| Workday | — | Request | Workday | `workdaysoap` | no | The Workday HCM (Preview) connector (workdayhcm) has an employee added-or-updated trigger. |
| Wrike | — | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Wufoo | `wufoo` | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Yapily | `yapily` | Request | none | — | — | HTTP to the REST API / custom connector |
| Zendesk Service | `zendeskservice` | Input, Request | Zendesk | `zendesk` | yes | — |
| Zoho Books | — | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Zoho CRM | — | Input, Request | none | — | — | HTTP to the REST API / custom connector |
| Zoho Inventory | — | Request | none | — | — | HTTP to the REST API / custom connector |
| Zoho Recruit | — | Input, Request | none | — | — | HTTP to the REST API / custom connector |

---

## Nodes Not Mapped (Gaps)

| IIB / ACE node / feature                       | Gap Reason                                              | Recommended Alternative                                              |
| ---------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------- |
| TCPIPServer/Client Input/Output/Receive        | No raw TCP connector                                    | Azure Function / Container App TCP bridge → HTTP or Service Bus      |
| FTEInput / FTEOutput, CDInput / CDOutput       | No managed-file-transfer connector                      | SFTP / Blob + Event Grid, or keep MFT and hand off via MQ            |
| AggregateControl/Request/Reply                 | Stateful correlation across messages                    | Parallel branches in a stateful workflow, or correlated receive loop |
| Collector, Resequence, Sequence                | Durable collection / ordering                           | Service Bus sessions + stateful workflow, Table storage              |
| TimeoutControl (persisted)                     | Durable scheduled requests                              | Service Bus scheduled messages                                       |
| SecurityPEP, security profiles                 | Identity mapping / propagation                          | App Service Easy Auth, APIM policies, managed identity               |
| ESQL `SHARED` variables, in-memory caches      | Cross-instance state                                    | Azure Cache for Redis, Table storage                                 |
| DFDL / MRM message sets                        | No DFDL runtime                                         | Flat File Decode/Encode with converted flat-file XSD, or local function |
| Coordinated (XA) transactions                  | No distributed transactions                             | Idempotency, single-statement atomic SQL, compensation               |
| User-defined (plug-in) nodes                   | Custom node implementation                              | .NET local function after reading the plug-in source                 |
| ODMRules, DecisionService                      | Business-rules engine                                   | ODM Rule Execution Server REST via HTTP, or the Azure Logic Apps Rules Engine |
| KafkaRead                                      | Offset-bounded mid-flow read                            | Local function / Azure Function with a Kafka or Event Hubs client    |
| MQTTSubscribe / MQTTPublish                    | No MQTT connector                                       | Event Grid MQTT broker → Event Hubs / Service Bus trigger; HTTP publish |
| AMQP Producer to a broker that stays           | The RabbitMQ built-in connector only receives           | Re-platform to Service Bus, or an AMQP client in a local function    |
| LoopBackRequest                                | LoopBack data-source abstraction                        | The data store's own connector (SQL / Oracle / DB2 / JDBC / Cosmos DB) |
| Change Data Capture (Db2, Oracle)              | No CDC trigger for these engines                        | CDC tool → Event Hubs / Confluent Kafka trigger                      |
| CORBARequest                                   | No IIOP support                                         | REST/SOAP facade over the CORBA service, called with HTTP            |
| SiebelInput/Request, PeopleSoftInput/Request, JDEdwardsInput/Request | WebSphere Adapters with no connector | Vendor REST/SOAP API through HTTP or a custom connector; inbound events → webhook or polling |
| Discovery connector with no Logic Apps connector | No connector for the application                      | HTTP action to the REST API or a custom connector (<a href="#discovery-connector-nodes">Discovery Connector Nodes</a>) |
| Discovery Input node whose connector has no trigger | No event trigger                                   | Recurrence + query with a high-water mark, or webhook → Request trigger |
| JSONata Mapping, If (JSONata conditions)       | No JSONata runtime                                      | Liquid / workflow expressions; complex JSONata in a local function   |
| PHPCompute, MQOptimizedFlow, SCA, Real-time, SCADA, MQe, Twineball nodes (removed) | Removed technology            | Re-design; requires a user decision                                   |

---

## Node Mappings

### Construction Nodes

| IIB / ACE node            | Logic Apps Equivalent                       | Notes |
| ------------------------- | ------------------------------------------- | ----- |
| Input / Output (subflow terminals) | Start / end of child workflow or Scope | Boundary only, no transport. |
| Passthrough               | (none) / Compose marker                     | Keep its label if used for correlation. |
| Trace                     | `trackedProperties` / Application Insights  | Do not log payloads unless the source did and policy allows it. Expand the `pattern` (`${Root}`, `${Environment}`, `${ExceptionList}`) into the same fields. A Trace-only error path means the error is handled. |
| Log (ACE 12+)             | `trackedProperties` / Application Insights custom event | Activity-log entry: keep the event text, inserts and log level. |
| Log4j (ACE 13)            | `trackedProperties` / Application Insights trace | Logger name, level and message; `log4j2.xml` appenders → diagnostic settings. |
| Extract (WMB legacy)      | Compose                                     | Copies selected parts of the message tree. |
| ResetContentDescriptor    | Parse JSON / `xml()` / `base64ToString()`   | Preserve CCSID/encoding. Re-parse with a different model (DFDL A → DFDL B round trips) → see <a href="#resetcontentdescriptor-and-model-round-trips">model round trips</a>. |

### Routing Nodes

| IIB / ACE node      | Logic Apps Equivalent                                 | Notes |
| ------------------- | ----------------------------------------------------- | ----- |
| Filter              | Condition (`If`)                                      | ESQL FILTER module → expression. `true`, `false`, and `unknown` terminals are distinct paths (`unknown` = NULL result). |
| Route               | Switch / ordered Condition chain                      | Preserve filter-table order (first match wins when "distribute to first match" is set) and the `default` terminal. |
| RouteToLabel + Label| Switch on routing key, or one workflow per operation | `LocalEnvironment.Destination.RouterList.DestinationData[].labelName` set by the preceding Compute (or SOAPInput in integration services). `mode` default Route To Last (last list entry); no matching Label → exception. HTTP method/path dispatch → per-operation workflows behind APIM. |
| FlowOrder           | Sequential Scopes                                     | `first` then `second`; never parallelise unless order-independent. |
| Publication / MQPublication (`ComIbmPublication`) | IBM MQ `sendMessage` to topic alias, or Service Bus topic `sendMessage` | Gap: MQ pub/sub topics are not natively supported by the MQ built-in connector. |
| If (ACE 13)         | Condition / Switch                                    | One output terminal per JSONata condition (first match wins) plus Else (→ Switch `default`). Translate each JSONata condition to a workflow expression. |
| Terminate (ACE 13)  | Response (request-reply flows) + Terminate            | Commit → `Succeeded`; Rollback → `Failed` with the configured status code. Without a reply node ACE answers HTTPInput with 204 (commit) or a fault (rollback), and SOAPInput with a SOAP fault 500 — add the matching Response first. |

### Transformation Nodes

| IIB / ACE node      | Logic Apps Equivalent                                         | Notes |
| ------------------- | ------------------------------------------------------------- | ----- |
| Compute (ESQL)      | Expressions / Compose / Liquid, or .NET local function (`InvokeFunction`) | See <a href="#esql-to-logic-apps-expressions">ESQL → expressions</a>. Honour compute mode (Message / LocalEnvironment / Exception / All). |
| JavaCompute         | .NET local function                                           | Rewrite `MbMessageAssembly` logic in C#; never stub. |
| .NET Compute        | .NET local function                                           | Port the C# logic; replace `NbMessage` APIs. |
| Mapping (`MSLMapping`, `.map`) | Transform XML (`Xslt`, map in `Artifacts/Maps`) or Liquid | Re-author graphical maps as XSLT 3.0 (XML) or Liquid (JSON); Data Mapper where suitable. Custom Java/ESQL map functions → local function. |
| XSLTransform (`XslMqsi`) | Transform XML (`Xslt`)                                   | Reuse the stylesheet. |
| JSONata Mapping (ACE 13) | Transform JSON to JSON (Liquid) / Compose expressions    | Builds JSON from Map Inputs with JSONata; reuse the JSON schema it generates for Parse JSON. |
| DataInsert / DataUpdate / DataDelete, Warehouse (WMB legacy) | SQL insert / update / delete actions | Legacy database nodes, replaced by the Mapping node in WMB 8. |

### Validation and Timer Nodes

| IIB / ACE node        | Logic Apps Equivalent                              | Notes |
| --------------------- | -------------------------------------------------- | ----- |
| Validate              | XML Validation (`XmlValidation`) / Parse JSON with schema | Preserve Content vs Content-and-Value and the failure action. |
| Check (deprecated)    | XML Validation / Parse JSON                        | Predecessor of Validate (domain, set, type and format checks). |
| Scheduler (ACE 12+)   | Recurrence trigger                                 | Same interval, start time and time zone. |
| TimeoutNotification   | Recurrence trigger                                 | Automatic mode. Controlled mode: a fixed production TimeoutRequest → Recurrence with the same start / interval / count / time zone; dynamic SET / CANCEL requests → Service Bus scheduled messages (see <a href="#timers-timeoutcontrol-and-timeoutnotification">Timers</a>). |
| TimeoutControl        | Service Bus scheduled message / Delay              | Gap when the timeout store is persistent. |

### Aggregation, Collector, and Sequence

| IIB / ACE node      | Logic Apps Equivalent                                   | Critical parity requirement |
| ------------------- | ------------------------------------------------------- | --------------------------- |
| AggregateControl    | Start of Parallel branches (stateful workflow)          | Aggregate name; timeout from the message (`timeoutLocation`) → Aggregation policy → node (0 = infinite); requests are sent sequentially. |
| AggregateRequest    | Branch metadata (folder name) in a variable             | Duplicate folder names are legal — never de-duplicate. |
| AggregateReply      | Join of Parallel branch outputs, or Until loop of correlated receives (MQ `browseBatch` with headers + match on CorrelId + `completeMessage` / Service Bus sessions) | Out / Timeout / Unknown / Failure / Catch terminals; compound reply under `ComIbmAggregateReplyBody.<folder>`; unwired Timeout / Unknown discard the message; MQ replies need `CorrelId` = request `MsgId`. |
| Collector           | Until loop over correlated receives + durable store     | Quantity/timeout release, expiry. Per-terminal `quantity` defaults to 1: an omitted quantity means every collection holds ONE message (no batching). Output tree `InputRoot.Collection.<terminal>[n]`. |
| GroupScatter / GroupGather / GroupComplete | For each + Compose join          | Group correlation and completion. |
| Sequence / Resequence | Service Bus sessions / increment variable             | Missing-message timeout and out-of-sequence path. |

### Callable Flows

| IIB / ACE node            | Logic Apps Equivalent                 | Notes |
| ------------------------- | ------------------------------------- | ----- |
| CallableInput / CallableReply | Request trigger / Response of a child workflow | Child workflow. |
| CallableFlowInvoke        | Workflow action (`InvokeWorkflow`)    | Synchronous call. |
| CallableFlowAsyncInvoke / CallableFlowAsyncResponse | Workflow action + callback workflow | Gap: persist correlation before dispatch. |

### Error Handling and Terminals

| IIB / ACE pattern                                 | Logic Apps Equivalent                                             | Notes |
| ------------------------------------------------- | ----------------------------------------------------------------- | ----- |
| `out` terminal                                    | `runAfter: { prev: ["Succeeded"] }`                               | |
| `failure` terminal (wired)                        | `runAfter: { prev: ["Failed"] }` (often inside a Catch Scope)     | |
| `catch` terminal on input node / TryCatch         | Try Scope + Catch Scope with `runAfter: { Try: ["Failed","TimedOut"] }` | A catch / failure path that only traces and ends HANDLES the error: the Catch Scope ends without Terminate Failed and the input is consumed (see <a href="#error-handling-paths">Error handling paths</a>). |
| `timeout` terminal (HTTP/SOAP/Aggregate)          | `runAfter: ["TimedOut"]` + action `limit.timeout`                 | |
| Unwired `failure`/`catch`                         | Error propagates: Terminate (Failed) / MQ abort / HTTP 500        | Reproduce the rollback/backout consequence. |
| TryCatch                                          | Scope (Try) + Scope (Catch)                                       | |
| Throw (user exception)                            | Terminate (`runStatus: Failed`, code + message)                   | Preserve message catalog / number. |
| MQ backout (`backoutThreshold`, backout queue)    | `browseMessage` + `completeMessage` abort, then `moveMessageToDeadLetterQueue` or send to backout queue after N attempts | |
| `ExceptionList` inspection                        | `result('Try')` + `actions('X')?['error']`                         | |

---

## Complete Node Reference (IBM Palette)

Every built-in node on the IBM App Connect Enterprise 13 palette (Toolbox and Connectors), plus nodes from IIB 9/10 and WMB that later versions removed. Sources: IBM Documentation "Built-in nodes" for <a href="https://www.ibm.com/docs/en/app-connect/13.0.x?topic=development-built-in-nodes">ACE 13</a>, <a href="https://www.ibm.com/docs/en/app-connect/12.0.x?topic=development-built-in-nodes">ACE 12</a> and <a href="https://www.ibm.com/docs/en/integration-bus/10.0.0?topic=development-built-in-nodes">IIB 10</a>.

- **`.msgflow` type** is the `xmi:type` without the `.msgnode:FCMComposite_1` suffix. The parser also accepts the palette name. "Not published" means IBM has not documented the type name.
- **Gap** gives the severity and category recorded when Logic Apps has no behaviour-equivalent target.
- Discovery connector nodes are listed in <a href="#discovery-connector-nodes">Discovery Connector Nodes</a>.

### Toolbox: Callable flow

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| CallableInput | `ComIbmCallableFlowInput` | Request trigger (nested workflow) | — |
| CallableReply | `ComIbmCallableFlowReply` | Response | — |
| CallableFlowInvoke | `ComIbmCallableFlowInvoke` | Workflow (call nested workflow) | — |
| CallableFlowAsyncInvoke | `ComIbmCallableFlowAsyncInvoke` | Workflow (async) + correlation | medium (correlation) |
| CallableFlowAsyncResponse | `ComIbmCallableFlowAsyncResponse` | Correlated callback workflow | medium (correlation) |

### Toolbox: Error handling

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| Throw | `ComIbmThrow` | Terminate (Failed) with error code/message | — |
| TryCatch | `ComIbmTryCatch` | Scope (Try) + Scope runAfter Failed (Catch) | — |
| Trace | `ComIbmTrace` | trackedProperties / Application Insights | — |
| Validate | `ComIbmValidate` | XML Validation (schema in Artifacts/Schemas) / Parse JSON | — |
| Log | `ComIbmLog` | trackedProperties / Application Insights (activity log entry) | — |
| Log4j | `ComIbmLog4j` | trackedProperties / Application Insights (application log) | — |

### Toolbox: Grouping

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| AggregateControl | `ComIbmAggregateControl` | Parallel branches (scatter) | high (correlation) |
| AggregateReply | `ComIbmAggregateReply` | Join parallel results / correlated receive loop | high (correlation) |
| AggregateRequest | `ComIbmAggregateRequest` | Append branch metadata (folder name) | high (correlation) |
| Collector | `ComIbmCollector` | Until loop over correlated receives | high (correlation) |
| GroupScatter | `ComIbmGroupScatter` | For each (fan-out) | medium (correlation) |
| GroupGather | `ComIbmGroupGather` | Join for-each outputs | medium (correlation) |
| GroupComplete | `ComIbmGroupComplete` | Compose completion signal | — |

### Toolbox: Routing

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| Filter | `ComIbmFilter` | Condition (If) | — |
| FlowOrder | `ComIbmFlowOrder` | Sequential Scopes (runAfter ordering) | — |
| If | `ComIbmJSONataIf` (inferred) | Condition / Switch (JSONata conditions as workflow expressions) | — |
| Label | `ComIbmLabel` | Switch case / dedicated workflow | — |
| Passthrough | `ComIbmPassthru` | Compose (no-op marker) | — |
| Resequence | `ComIbmReSequence` | Service Bus sessions (ordered delivery) | high (correlation) |
| Route | `ComIbmRoute` | Switch / Condition chain | — |
| RouteToLabel | `ComIbmRouteToLabel` | Switch on routing key, or one workflow per operation | — |
| Sequence | `ComIbmSequence` | Increment variable / Service Bus session sequence | medium (correlation) |
| Terminate | `ComIbmTerminate` | Terminate (Succeeded for Commit, Failed for Rollback) | — |

### Toolbox: Security, Subflows, Timer

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| SecurityPEP | `ComIbmSecurityPEP` | Easy Auth / API Management policy | medium (unsupported-feature) |
| Input | `eflow:FCMSource` | Start of the child workflow or Scope (subflow In terminal) | — |
| Output | `eflow:FCMSink` | End of the child workflow or Scope (subflow Out terminal) | — |
| Scheduler | `ComIbmScheduler` | Recurrence trigger | — |
| TimeoutControl | `ComIbmTimeoutControl` | Service Bus scheduled message / Delay | medium (unsupported-feature) |
| TimeoutNotification | `ComIbmTimeoutNotification` | Recurrence trigger | — |

### Toolbox: Transformation

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| .NETCompute | `ComIbmDotNetCompute` | .NET local function (port C#) | low (custom-code) |
| Compute | `ComIbmCompute` | Workflow expressions / Compose, or .NET local function | medium (custom-code) |
| JavaCompute | `ComIbmJavaCompute` | .NET local function (rewrite Java) | high (custom-code) |
| JSONata Mapping | not published | Transform JSON to JSON (Liquid) / Compose expressions | medium (complex-logic) |
| Mapping | `ComIbmMSLMapping` | Transform XML (XSLT map in Artifacts/Maps) or Liquid | medium (complex-logic) |
| ResetContentDescriptor | `ComIbmResetContentDescriptor` | Parse JSON / XML compose (re-parse domain) | — |
| XSLTransform | `ComIbmXslMqsi` | Transform XML (reuse XSLT) | — |

### Connectors: AMQP, CORBA, Database, Email

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| AMQP Consumer | not published | Service Bus built-in trigger (AMQP 1.0), or RabbitMQ built-in trigger | — |
| AMQP Producer | not published | Service Bus built-in: Send message (AMQP 1.0) | — |
| CORBARequest | `ComIbmCORBARequest` | Bridge service (REST/SOAP facade over IIOP) | high (unsupported-adapter) |
| Change Data Capture | `ComIbmChangeDataCapture` | SQL built-in trigger (change tracking), or CDC stream -> Event Hubs trigger | medium (unsupported-feature) |
| Database | `ComIbmDatabase` | SQL Server / JDBC / DB2 built-in: Execute query | — |
| DatabaseInput | `ComIbmDatabaseInput` | SQL built-in trigger / Recurrence + query | medium (unsupported-feature) |
| DatabaseRetrieve | `ComIbmDatabaseRetrieve` | SQL / JDBC built-in: Execute query (enrich) | — |
| DatabaseRoute | `ComIbmDatabaseRoute` | Execute query + Switch | — |
| EmailInput | `ComIbmEmailInput` | Office 365 Outlook / IMAP trigger | — |
| EmailOutput | `ComIbmEmailOutput` | SMTP built-in / Office 365 Outlook: Send email | — |

### Connectors: File, IBM Sterling C:D

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| FileInput | `ComIbmFileInput` | File System / Azure Blob / SFTP built-in trigger | — |
| FileOutput | `ComIbmFileOutput` | File System / Azure Blob / SFTP built-in: Create file | — |
| FileRead | `ComIbmFileRead` | File System / Azure Blob built-in: Read file | — |
| FileExists | `ComIbmFileExists` | Condition on Get file metadata | — |
| FileIterator | `ComIbmFileIterator` | For each record | — |
| CDInput | `ComIbmCDInput` | Agreed Connect:Direct replacement | high (unsupported-adapter) |
| CDOutput | `ComIbmCDOutput` | Agreed Connect:Direct replacement | high (unsupported-adapter) |

### Connectors: HTTP, REST

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| HTTPInput | `ComIbmWSInput` | Request trigger (When an HTTP request is received) | — |
| HTTPReply | `ComIbmWSReply` | Response | — |
| HTTPRequest | `ComIbmWSRequest` | HTTP action | — |
| HTTPAsyncRequest | `ComIbmHTTPAsyncRequest` | HTTP action (async pattern) + correlation | medium (correlation) |
| HTTPAsyncResponse | `ComIbmHTTPAsyncResponse` | Correlated callback / HTTP Webhook | medium (correlation) |
| HTTPHeader | `ComIbmHTTPHeader` | Compose HTTP headers | — |
| RESTRequest | `ComIbmRESTRequest` | HTTP action (or HTTP + Swagger) | — |
| RESTAsyncRequest | `ComIbmRESTAsyncRequest` | HTTP action (async pattern) | medium (correlation) |
| RESTAsyncResponse | `ComIbmRESTAsyncResponse` | Correlated callback / HTTP Webhook | medium (correlation) |
| AppConnectRESTRequest | `ComIbmAppConnectRESTRequest` | HTTP action (or Workflow action once migrated) | — |

### Connectors: IBM MQ, JMS

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| MQInput | `ComIbmMQInput` | IBM MQ built-in trigger: Receive messages | — |
| MQOutput | `ComIbmMQOutput` | IBM MQ built-in: Send message | — |
| MQReply | `ComIbmMQReply` | IBM MQ built-in: Send message to MQMD ReplyToQ | — |
| MQGet | `ComIbmMQGet` | IBM MQ built-in: Receive message (by correlation id) | — |
| MQHeader | `ComIbmMQHeader` | Compose MQ headers/properties | — |
| MQPublication | `ComIbmPublication` | Service Bus built-in: Send message to topic | medium (unsupported-adapter) |
| FTEInput | `ComIbmFTEInput` | Agreed managed-file-transfer replacement | high (unsupported-adapter) |
| FTEOutput | `ComIbmFTEOutput` | Agreed managed-file-transfer replacement | high (unsupported-adapter) |
| JMSInput | `ComIbmJMSClientInput` | Service Bus built-in trigger (JMS) or IBM MQ trigger | medium (unsupported-adapter) |
| JMSOutput | `ComIbmJMSClientOutput` | Service Bus built-in: Send message | medium (unsupported-adapter) |
| JMSReceive | `ComIbmJMSClientReceive` | Service Bus built-in: Receive message | medium (unsupported-adapter) |
| JMSReply | `ComIbmJMSClientReply` | Service Bus built-in: Send message to ReplyTo | medium (unsupported-adapter) |
| JMSHeader | `ComIbmJMSHeader` | Compose message properties | — |
| JMSMQTransform | `ComIbmJMSMQTransform` | Compose (header/property mapping) | — |
| MQJMSTransform | `ComIbmMQJMSTransform` | Compose (header/property mapping) | — |

### Connectors: Kafka, MQTT, LoopBack, .NET

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| KafkaConsumer | `com_ibm_connector_kafka_ComIbmEventInput` | Confluent Kafka built-in trigger (or Event Hubs Kafka endpoint) | — |
| KafkaProducer | `com_ibm_connector_kafka_ComIbmOutput` | Confluent Kafka built-in: Send message (or Event Hubs) | — |
| KafkaRead | `com_ibm_connector_kafka_ComIbmRequest` | Event Hubs: read by offset (custom) | medium (unsupported-feature) |
| MQTTSubscribe | `com_ibm_connector_mqtt_ComIbmEventInput` | Event Grid MQTT broker -> Event Grid trigger | medium (unsupported-adapter) |
| MQTTPublish | `com_ibm_connector_mqtt_ComIbmOutput` | Event Grid MQTT broker publish (HTTP) | medium (unsupported-adapter) |
| LoopBackRequest | `com_ibm_connector_loopback_ComIbmRequest` | Data-store connector for the LoopBack data source | medium (unsupported-adapter) |
| .NETInput | `ComIbmDotNetInput` | Equivalent Logic Apps trigger | medium (custom-code) |

### Connectors: IBM CICS, IBM IMS, IBM ODM, SAP, Salesforce, Oracle

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| CICSRequest | `ComIbmCICSIPICRequest` | IBM CICS Program Call built-in connector (HIS metadata) | — |
| IMSRequest | `ComIbmIMSRequest` | IBM IMS Program Call built-in connector (HIS metadata) | — |
| ODMRules | `ComIbmODMRules` | HTTP action to ODM Rule Execution Server (REST), or Azure Logic Apps Rules Engine | medium (rules) |
| SAPInput | `ComIbmSAPInput` | SAP built-in trigger (IDoc/RFC) | — |
| SAPReply | `ComIbmSAPReply` | SAP built-in: Respond to SAP | — |
| SAPRequest | `ComIbmSAPRequest` | SAP built-in: Call BAPI/RFC | — |
| SalesforceRequest | `com_ibm_connector_salesforce_ComIbmRequest` | Salesforce connector | — |
| JDEdwardsInput | `ComIbmJDEdwardsInput` | Vendor REST API via HTTP / custom connector | high (unsupported-adapter) |
| JDEdwardsRequest | `ComIbmJDEdwardsRequest` | Vendor REST API via HTTP / custom connector | high (unsupported-adapter) |
| PeopleSoftInput | `ComIbmPeopleSoftInput` | Vendor REST API via HTTP / custom connector | high (unsupported-adapter) |
| PeopleSoftRequest | `ComIbmPeopleSoftRequest` | Vendor REST API via HTTP / custom connector | high (unsupported-adapter) |
| SiebelInput | `ComIbmSiebelInput` | Vendor REST API via HTTP / custom connector | high (unsupported-adapter) |
| SiebelRequest | `ComIbmSiebelRequest` | Vendor REST API via HTTP / custom connector | high (unsupported-adapter) |

### Connectors: SOAP, service registry, TCP/IP

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| SOAPInput | `ComIbmSOAPInput` | Request trigger (SOAP envelope over HTTP) or APIM SOAP pass-through | — |
| SOAPReply | `ComIbmSOAPReply` | Response (SOAP envelope / fault) | — |
| SOAPRequest | `ComIbmSOAPRequest` | SOAP built-in connector / HTTP action with envelope | — |
| SOAPAsyncRequest | `ComIbmSOAPAsyncRequest` | HTTP action (async) + persisted correlation | high (correlation) |
| SOAPAsyncResponse | `ComIbmSOAPAsyncResponse` | Correlated callback workflow | high (correlation) |
| SOAPEnvelope | `ComIbmSOAPEnvelope` | Compose SOAP envelope | — |
| SOAPExtract | `ComIbmSOAPExtract` | Compose with xpath() on the envelope | — |
| RegistryLookup | `SRRetrieveEntity` | Workflow parameters / app settings | — |
| EndpointLookup | `SRRetrieveITService` | Workflow parameters / app settings | — |
| TCPIPClientInput | `ComIbmTCPIPClientInput` | Custom TCP bridge (Azure Function / Container App) | high (unsupported-adapter) |
| TCPIPClientOutput | `ComIbmTCPIPClientOutput` | Custom TCP bridge (Azure Function / Container App) | high (unsupported-adapter) |
| TCPIPClientReceive | `ComIbmTCPIPClientReceive` | Custom TCP bridge (Azure Function / Container App) | high (unsupported-adapter) |
| TCPIPServerInput | `ComIbmTCPIPServerInput` | Custom TCP bridge (Azure Function / Container App) | high (unsupported-adapter) |
| TCPIPServerOutput | `ComIbmTCPIPServerOutput` | Custom TCP bridge (Azure Function / Container App) | high (unsupported-adapter) |
| TCPIPServerReceive | `ComIbmTCPIPServerReceive` | Custom TCP bridge (Azure Function / Container App) | high (unsupported-adapter) |

### Earlier versions and removed nodes

| Node | `.msgflow` type | Logic Apps Standard | Gap |
| ---- | --------------- | ------------------- | --- |
| Publication | `ComIbmPublication` | Service Bus built-in: Send message to topic | medium (unsupported-adapter) |
| Check | `ComIbmCheck` | XML Validation / Parse JSON (message template check) | — |
| Extract | `ComIbmExtract` | Compose (copy selected fields) | — |
| DataInsert | `ComIbmDataInsert` | SQL / JDBC built-in: Insert row | — |
| DataUpdate | `ComIbmDataUpdate` | SQL / JDBC built-in: Update rows | — |
| DataDelete | `ComIbmDataDelete` | SQL / JDBC built-in: Delete rows | — |
| Warehouse | `ComIbmWarehouse` | SQL / JDBC built-in: Insert row | — |
| DecisionService | `ComIbmDecisionService` | HTTP action to ODM Rule Execution Server (REST), or Azure Logic Apps Rules Engine | high (rules) |
| PHPCompute | `ComIbmPhpCompute` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| MQOptimizedFlow | `ComIbmMQOptimizedFlow` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| SCAInput | `ComIbmSCAInput` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| SCAReply | `ComIbmSCAReply` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| SCARequest | `ComIbmSCARequest` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| SCAAsyncRequest | `ComIbmSCAAsyncRequest` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| SCAAsyncResponse | `ComIbmSCAAsyncResponse` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| Real-timeInput | `ComIbmRealtimeInput` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| Real-timeOptimizedFlow | `ComIbmRealtimeOptimizedFlow` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| SCADAInput | `ComIbmSCADAInput` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| SCADAOutput | `ComIbmSCADAOutput` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| MQeInput | `ComIbmMQeInput` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| MQeOutput | `ComIbmMQeOutput` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| TwineballInput | `ComIbmTwineballInput` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |
| TwineballRequest | `ComIbmTwineballRequest` | Re-design required (node not supported in ACE 12+) | high (unsupported-feature) |

---

## Parity Rules by Node Family

### Listener, Transaction and Ordering Semantics

For every input node, collect the transport properties, the resolved policy (queue manager, channel, connection, destination), the transaction and acknowledgement mode, persistence and expiry, the backout threshold, backout requeue queue and dead-letter queue, additional instances and pool, order mode, TCP framing, poll schedule, and reply destination and correlation. Record a missing value as `unknown` with an owner. Never guess it.

| IIB / ACE behaviour | Logic Apps Standard equivalent |
| --- | --- |
| MQInput `Transaction mode` Yes / Automatic (read under syncpoint, rolled back on failure) | IBM MQ browse trigger (`pollBrowseMessages`), then `completeMessage` after successful processing; on failure the message stays on the queue. Use the auto-complete trigger (`pollMessages`) only for `Transaction mode` No. |
| Backout threshold, backout requeue queue, queue-manager dead-letter queue, `MQMD.BackoutCount` | Count attempts (backout count or run counter); after the threshold, `sendMessage` to the backout queue and complete, or `moveMessageToDeadLetterQueue`. A missing backout configuration is a finding (poison-message loop). |
| Unwired `Failure` / `Catch` on the input node | Error propagates: message rolled back and retried until backout; HTTP inputs return 500. Reproduce it; never complete the message silently. |
| `Order mode` (by queue order, by user ID, by connection), message groups (logical order, all messages available) | Trigger concurrency 1 (`runtimeConfiguration.concurrency.runs: 1`) for strict order; Service Bus sessions for per-key order; MQ groups → gap (re-assembly). |
| `Additional instances` / instance pool | Trigger concurrency and plan scale-out. Ordered flows need 0 additional instances → concurrency 1. |
| `Commit count` / `Commit interval` | Batch receive (`pollMessages` / `receiveBatch` with a batch size) with one completion per batch; record any change from per-message commit. |
| Coordinated transaction (XA across MQ and databases) | No distributed transactions: idempotent writes, inbox/outbox tables, single-statement atomic SQL, compensation. Record a `TRANSACTION_DIVERGENCE` risk. |
| Output `Persistence`, `Expiry`, `Priority`, `New message ID`, `New correlation ID` | IBM MQ send options / Service Bus `timeToLive`, `messageId`, `correlationId`. |
| JMSInput transaction and acknowledgement mode, durable subscription, message selector | Service Bus peek-lock trigger (complete / abandon / dead-letter), topic subscription with a SQL filter, `MaxDeliveryCount` + DLQ. |
| HTTPInput / SOAPInput client wait time and the `HTTP Timeout` terminal | Synchronous Response limit; long processing → asynchronous 202 pattern. Model the timeout reply explicitly. |

### File, FTP/SFTP and Managed File Transfer

| IIB / ACE property or behaviour | Logic Apps equivalent |
| --- | --- |
| FileInput `Input directory`, `File name or pattern`, `File exclusion pattern`, `Include local subdirectories` | File System / SFTP / FTP / Blob trigger folder and file mask; exclusion → Condition on the name; subdirectories → extra triggers or recursive listing. |
| `Polling interval` / FTP `Scan delay` | Trigger recurrence interval. |
| Record detection `Whole File` | Whole file content (watch size limits; chunk large files). |
| Record detection `Fixed Length` (`Length`, default 80) | `chunk(content, length)` + For each; a shorter trailing fragment is still a record. |
| Record detection `Delimited` (`DOS or UNIX Line End`, custom hex delimiter, `Postfix` / `Infix`) | `split()` on the delimiter (normalise CRLF/LF first); Postfix → drop the empty last item. |
| Record detection `Parsed Record Sequence` | Flat File Decode with a repeating-record schema, or local function. |
| `Skip first record` | `skip(records, 1)`; record numbers still count physical records. |
| `End of Data` terminal (empty message + total record count in `LocalEnvironment.File.Record`) | Actions after the For each (`runAfter` the loop) using `length(records)`. |
| Empty file (still propagates one empty record) | Handle `empty()` explicitly. |
| `Action on successful processing`: Delete, Move to archive subdirectory (`mqsiarchive`), Add time stamp and move to archive | Delete file, or copy to `mqsiarchive/` (time-stamp prefix with `formatDateTime(utcNow(), ...)`) then delete; `Replace duplicate archive files` → overwrite flag. |
| Retry mechanism (Failure / Short retry / Short and long retry, threshold, intervals), `Action on failing file` (backout subdirectory `mqsibackout`, delete, time stamp) | Action retry policy + Catch scope that moves the file to `mqsibackout/`. IIB retries restart at record 1, so keep record processing idempotent. |
| FileInput `Transaction mode` Yes | Move or delete the file only after downstream work succeeds. |
| Remote transfer: `Transfer protocol` FTP / SFTP, `Remote server and port`, `Server directory`, `Security identity`, `Transfer mode` Binary / ASCII | FTP / SFTP built-in connectors (credentials in Key Vault). ASCII mode converts line ends and code page; convert explicitly. |
| FileOutput `Directory`, `File name or pattern` (`*` is replaced by `LocalEnvironment.Wildcard.WildcardMatch`) | Create file with a path built by expressions. |
| FileOutput write mode: stage in `mqsitransit` and move on `Finish File`, or write directly | Write to a temporary name, then rename / move at completion; Append file or append blob for record-by-record writes. |
| FileOutput `Record definition`: Whole File, Unmodified Data, Fixed Length (`Length`, `Padding byte`), Delimited (`Broker System Line End` or custom delimiter, Postfix / Infix) | Build content with `concat()` / `join()` and padding; Postfix writes a delimiter after every record, Infix only between records. |
| `Action if file exists`: Replace, Append, Fail, Archive and replace, Time stamp, archive and replace | Overwrite flag; Append; Get file metadata + Condition + Terminate; copy to archive, then overwrite. |
| `Action on final file processing failure` (`mqsifailure` subdirectory) | Catch scope moving the file to `mqsifailure/`. |
| `Finish File` / `End of Data` terminals | Final rename / move action; later actions run after it. |
| FileRead (mid-flow read, record selection, `No match` terminal, archive / delete after read) | Read file content + Filter array; `No match` → Condition on an empty result; delete or archive actions. |
| FileExists / FileIterator | Get file metadata or List files + Condition / For each. |
| `LocalEnvironment.File.Directory/Name/LastModified/TimeStamp/Offset/Record/Delimiter/IsEmpty`, `LocalEnvironment.File.Read.*` | Trigger and action outputs (name, path, last modified) and a computed record index. `TimeStamp` values are UTC. |
| `LocalEnvironment.Destination.File.Directory/Name`, `Remote.Server`, `Remote.ServerDirectory` | Dynamic file path; a different remote server needs its own (parameterised) connection. |
| `LocalEnvironment.Destination.File.Remote.Precommand / Postcommand` (FTP commands) | Gap: SFTP rename / delete actions or a local function. |
| `LocalEnvironment.WrittenDestination.File.*` (Directory, Name, Action, Timestamp) | `outputs('Create_file')` |
| FTEInput / FTEOutput (IBM MQ Managed File Transfer agents, job name, overwrite, checksum) and `LocalEnvironment.Destination.FTE.*` | Gap: keep MFT and hand off through a landing folder or queue, or replace with SFTP / Blob transfers. Surface failed overwrites. |
| CDInput / CDOutput (Connect:Direct SNODE, process name, SYSOPTS, `CDServer` policy) | Gap: keep Connect:Direct with a landing zone; record process, audit and SYSOPTS details. |
| Several flow instances writing one output file | IIB serialises writes per path; Logic Apps does not. Use concurrency 1 or unique file names. |

### Aggregation, Collector, Group and Sequence

- AggregateControl (`Aggregate name`, `Timeout` in seconds, 0 = no timeout), AggregateRequest (`Folder name`; duplicates are legal and kept), AggregateReply (`Unknown message timeout`; terminals `Out`, `Timeout`, `Unknown`, `Failure`, `Catch`). Pair control and reply nodes by aggregate name, not by file location. Never infer the expected reply count from the number of branches: conditional and filtered branches change it.
- Fan-out with replies received by another flow → stateful workflow: send each request, then an Until loop of correlated receives (MQ `browseBatch` with headers, match `CorrelId`, `completeMessage` the matches — the MQ actions have no correlation-id filter; or Service Bus sessions) bounded by the aggregate timeout. Fully synchronous fan-out → Parallel branches + Compose.
- Reproduce the compound reply (`ComIbmAggregateReplyBody.<folder>`), partial output on timeout, unknown, duplicate and late replies. Timeout and last-reply completion must produce exactly one result, and the state must survive restarts and scale-out.
- Collector (one input terminal per source; quantity, timeout and correlation path/pattern event handlers; collection expiry; `Control` terminal) → Until loop over correlated receives with a durable store. Gap, high.
- GroupScatter / GroupGather / GroupComplete (group timeout, gathering of replies) → For each with concurrency + join of the outputs.
- Sequence (sequence number per group) → per-key counter in Table storage or Service Bus session state. Resequence (`Missing message wait time`, `Out of sequence` and `Expire` terminals) → Service Bus sessions with a buffering stateful workflow. Gap.

### SOAP Parity

- Record for each SOAP node: WSDL or gateway mode, transport (HTTP or JMS), path or destination, operation and binding, SOAP version, `SOAPAction` and WS-Addressing `Action` (different values), validation and parse timing, one-way or request-response, timeout, MTOM, WS-Security profile, identity propagation and the `?wsdl` address.
- SOAPInput (terminals `Out`, `Failure`, `Catch`, `HTTP Timeout`) → Request trigger on the same path, or APIM SOAP pass-through. Operation dispatch follows the source precedence of body QName, `SOAPAction` and WS-Addressing `Action`.
- SOAPReply → Response with the SOAP envelope. Faults → HTTP 500 with a SOAP fault of the same version and detail. One-way operations send no reply.
- SOAPRequest (terminals `Out`, `Fault`, `Failure`) → SOAP built-in connector or HTTP with the envelope. Keep timeout, TLS, compression and dynamic destination (`LocalEnvironment.Destination.SOAP.Request.Transport.HTTP.WebServiceURL`). Keep modelled faults, transport errors, timeouts and validation failures distinct.
- SOAPExtract (stores and removes the envelope; optional routing to the Label named `labelPrefix` + the local name of the first SOAP Body child) → `xpath()` extraction + Switch. SOAPEnvelope (re-wraps the body) → Compose.
- MTOM / XOP attachments and WS-Security (signatures, encryption, tokens, timestamps) must be preserved. Logic Apps has no WS-Security processing: use APIM policies or a local function and record a gap.
- SOAPAsyncRequest / SOAPAsyncResponse (unique identifier, `UserContext`, reply-to address, shared reply queue, timeout): persist the correlation context before sending, complete exactly once, and define duplicate, unknown, late and expired behaviour. Use a stateful workflow or Service Bus sessions.

### Timers and Callable Flows

- TimeoutNotification in automatic mode (interval) → Recurrence trigger. Controlled mode with TimeoutControl requests (`Action` SET / CANCEL, start date and time, interval, count, `IgnoreMissed`, `AllowOverwrite`, unique identifier) → Service Bus scheduled messages (store the sequence number to cancel). Gap when the timeout store is persistent.
- Scheduler → Recurrence trigger with the same interval, start time and time zone.
- CallableInput / CallableReply → child workflow (Request trigger + Response). CallableFlowInvoke (`Target endpoint name`, target application and integration server, timeout) → Workflow action, or HTTP to the other Logic App's callback URL / APIM across apps. The discovery parser links caller and callee through a shared `iib-callable-<endpoint>` connection.
- CallableFlowAsyncInvoke / CallableFlowAsyncResponse (paired by unique identifier, same integration server) → asynchronous call + callback workflow with durable correlation. Gap.

---

## Runtime Semantics That Decide Parity

These IBM runtime rules decide what a flow actually does, and they are where converted flows most often diverge from the source. Apply them to every reachable node. Record each unavoidable difference as `SEMANTIC_DIVERGENCE` with a test that proves the chosen behaviour.

### Effective configuration and defaults

- Use effective values only, in this precedence: BAR override → subflow-instance attribute → promoted property (`attributeLinks`) → node attribute → IBM default for an omitted property. `analyse-source-design` §1.2–§1.3 gives the procedure and the defaults table. A raw node attribute that a promoted property overrides is stale and never reaches the target.
- User-defined properties feed ESQL `EXTERNAL` variables, JavaCompute `getUserDefinedAttribute()` and map functions → `parameters.json` backed by app settings (secrets → Key Vault references). An `EXTERNAL` declared once at schema level serves every module of that broker schema; its value comes from the user-defined property of the flow that runs the module.

### Compute node: compute mode, transactions and PROPAGATE

| `computeMode` (XMI value) | Trees propagated | Consequence |
| --- | --- | --- |
| omitted (`Message`) | OutputRoot, InputLocalEnvironment, InputExceptionList | Every `OutputLocalEnvironment` change (`Destination.File.Name`, `Destination.Email.*`, `Destination.MQ.*`, `Destination.RouterList`) is discarded. |
| `destination` (LocalEnvironment) | InputRoot, OutputLocalEnvironment, InputExceptionList | The message passes unchanged. |
| `destinationAndMessage` (LocalEnvironment And Message) | OutputRoot, OutputLocalEnvironment, InputExceptionList | LocalEnvironment starts EMPTY unless the module runs `SET OutputLocalEnvironment = InputLocalEnvironment;`. |
| `exception`, `exceptionAndMessage`, `exceptionAndDestination` | The named trees from Output, the others from Input | |
| `all` | OutputRoot, OutputLocalEnvironment, OutputExceptionList | `CopyEntireMessage()` copies only the message: the input LocalEnvironment (`File.*`, `Wildcard.*`, `Variables.*`) and ExceptionList are lost unless copied explicitly. |

- `transaction` omitted (`Automatic`): the node's ESQL database work belongs to the flow's unit of work and commits only when the whole flow instance succeeds; a failure rolls it back. Compute nodes of one flow instance that use the same ODBC data source share the thread's connection, so later nodes see earlier uncommitted changes. `transaction="commit"`: the node commits its own work when it finishes, even if the flow fails later — but an uncaught exception thrown downstream of a `PROPAGATE` stops the module before that commit.
- Each Logic Apps action commits on its own. `commit` nodes → individual SQL actions. `Automatic` statements that must succeed or fail together → ONE transaction (a stored procedure, or one local function with `SqlTransaction`); otherwise record `TRANSACTION_DIVERGENCE` and design compensation.
- Graphical maps and JavaCompute (`getJDBCType4Connection`) use a JDBC provider policy: a separate connection from ESQL's ODBC DSN. Changes made through one are invisible to the other until committed. Keep the order and the commit points.
- `connectDatasourceBeforeFlowStarts="true"` opens the connection at flow start (fail fast): a deployment check, not message logic.

**PROPAGATE** (IBM ESQL reference):

- No target → `out`. `TO TERMINAL 'out'`, `'out1'` … `'out4'`, `'failure'`, `'nowhere'` (or 0 … 4, -1, -2); terminal names are case sensitive. `TO LABEL 'x'` → the Label node whose `labelName` is `x`; no match → exception.
- Propagation is synchronous and depth-first: the whole downstream path (MQ puts, emails, SOAP calls, nested propagations) completes before the next ESQL statement runs. An uncaught downstream exception ends the module at the `PROPAGATE` statement.
- The default `DELETE` clears OutputRoot, OutputLocalEnvironment and OutputExceptionList after each propagation, so the next iteration starts from empty trees: anything set before the loop (namespace declarations, attributes, copied headers, Properties) is in the FIRST propagated message only, unless the loop sets it again. `DELETE NONE` keeps the trees: later iterations carry over everything they do not reset.
- `RETURN TRUE` propagates once more to `out`; `RETURN FALSE` propagates nothing more. `RETURN TRUE` with an unwired `out` discards the message silently.
- `Environment` is ONE tree for the whole flow invocation. Values written by nodes reached through `PROPAGATE` (fault flags, counters, statuses) are visible to the propagating module when control returns; both FlowOrder branches and every catch path share it.

Logic Apps mapping: a `PROPAGATE` loop → `Until` / `Foreach` with `runtimeConfiguration.concurrency.repetitions = 1` (sequential, same order). Its body holds the actions of the downstream path, or a child workflow call whose Response returns every Environment value the caller reads afterwards (child workflows cannot change the caller's variables). Rebuild each iteration's message exactly as the source does, including what the default delete removes. A flag checked after each propagation (`IF Environment.Variables.FaultFlag THEN LEAVE X;`) → the Until condition on a variable the inner actions set.

### ESQL language semantics

| ESQL rule | Parity consequence |
| --- | --- |
| Three-valued logic: a comparison with NULL is UNKNOWN; `IF` / `ELSEIF` treat UNKNOWN as false; `NOT UNKNOWN` is UNKNOWN; `TRUE OR UNKNOWN` is TRUE | `IF x = ''` is "x exists and is empty", not "x is missing or empty": a missing field takes the ELSE branch. |
| `\|\|` and arithmetic with a NULL operand yield NULL | A message text built from a missing field is NULL (and a SET of it deletes the target). |
| `SET path = NULL` (or a NULL expression) deletes the field; a NULL assigned to a missing field creates nothing | Omit the element; never emit an empty one. |
| A path without an index refers to the FIRST instance: a second `SET a.b = y` overwrites the first; repeats need `[n]` or `CREATE LASTCHILD` | Two SETs of the same path produce ONE element with the last value. |
| Fields are created in the order of their first assignment | Keep the source order in the output, not the schema order. |
| `CARDINALITY(missing[])` = 0; `EXISTS(path[])`; `[<]` = last; `*[]` = any name | |
| Schema-level `DECLARE` (NAMESPACE, CONSTANT, EXTERNAL) outside a module is visible to every module and file of the same broker schema; files without `BROKER SCHEMA` share the default schema | Resolve namespace prefixes and constants across files before translating a module. |
| A misspelt path is not an error: `Environment.Variable.X` (no "s") is simply NULL | Reproduce the NULL outcome and record it as a decision; never fix silently. |
| Implicit casts in comparisons (`boolVar = 'FALSE'`, CHARACTER vs INTEGER) | Make the cast explicit with the same result. |
| DECIMAL literals keep their scale (`1.00` serialises as `1.00`) | Emit strings, not JSON numbers (JSON turns `1.00` into `1`). |
| `CAST(x AS T DEFAULT d)` returns `d` when the conversion fails; a NULL source still yields NULL | |
| `CURRENT_TIMESTAMP` / `CURRENT_DATE` / `CURRENT_TIME` are integration-node LOCAL time and constant within one node's processing of a message | `convertFromUtc(utcNow(), '<Windows time zone id>')`, computed once per node and message; record the node's time zone (unknown → open item). |
| `UUIDASCHAR` | `guid()` (compare case-insensitively). |
| `CREATE ... DOMAIN('JSON' \| 'XMLNSC') PARSE(bitstream ...)` without OPTIONS: `RootBitStream` + `ValidateNone`, parse timing On Demand | A malformed body is NOT detected by the CREATE. The parser exception is raised later, when the code navigates into the tree (often past the module's own "invalid payload" checks), and goes to the failure / catch path. Reproduce the observed response (for example the catch path's 500, not the module's 400) or record a decision. |
| `CREATE FIELD x IDENTITY (JSON.Array)name` | A JSON array, empty when nothing is added; item names are ignored. |
| JSON output built from ESQL values | INTEGER / DECIMAL / FLOAT → number, CHARACTER → string, BOOLEAN → `true` / `false`. A NULL database column assigned with SET deletes the field, so the key is OMITTED, not `null` → remove null properties in the target unless the plan records the change. |
| `LOG EVENT [SEVERITY n] VALUES(...)` | A system log (event log / syslog) entry with no business effect → Application Insights trace; switches such as `DECLARE TRACE_ENABLED EXTERNAL BOOLEAN TRUE` become app settings. |
| `CAST(blob AS CHARACTER)` without CCSID / ENCODING | The literal text `X'hhhh'`, not decoded characters. |
| `CAST(date or time AS CHARACTER)` without FORMAT | The ESQL literal form including its keyword, for example `TIMESTAMP '2002-10-05 09:24:15'`. |
| `CAST(float AS DECIMAL or CHARACTER)` | Rounded to 15 significant digits. |
| Hex literal `X'27'` with `CAST(... AS CHAR CCSID 1208)` | The apostrophe character. |
| `CAST(blob AS CHAR CCSID n [ENCODING e])`, `CAST(text AS BLOB CCSID n)` | `Encoding.GetEncoding(n)` (1208 = UTF-8). |
| Field-type constants `(XMLNSC.Attribute)`, `(XMLNSC.NamespaceDecl)xmlns:p`, `(XML.NamespaceDecl)`, `(XML.XmlDecl)`, `(XML.Version)` | Attributes, namespace declarations (prefix + URI) and the XML declaration in the output. `XML.*` constants belong to the legacy XML / XMLNS parsers: when they appear in an XMLNSC tree, confirm the serialized output from a source sample. |
| Typed values written to XMLNSC (DATE, TIME, TIMESTAMP, DECIMAL, BOOLEAN) | XML Schema lexical forms (`yyyy-MM-dd`, `HH:mm:ss[.ffffff]`, `yyyy-MM-ddTHH:mm:ss[.ffffff]`); confirm fractional digits from a source sample. |

**Date/time format patterns** (`CAST ... FORMAT`, ICU symbols; IBM topic "Formatting and parsing dateTimes as strings"):

| ESQL pattern | Meaning | .NET / `formatDateTime()` |
| --- | --- | --- |
| `yyyy`, `yy`, `MM`, `MMM`, `dd`, `HH`, `mm`, `ss` | Calendar year, month, day, 24-hour clock | Same letters |
| `SSS` / `SSSSSS` | Milliseconds / microseconds | `fff` / `ffffff` |
| `YYYY` / `YY` | Week-based year: the year of the week that contains the date, where January 1 is ALWAYS in week 1 (ESQL rule; weeks start on the integration node locale's first day — Sunday for `en_US`). Not ISO-8601. | No `formatDateTime` letter and NOT `ISOWeek.GetYear()`: compute it in a local function (`dotnet-local-functions-logic-apps` §10a). Differs from `yyyy` in the last days of December. |
| `w` / `ww` / `W` | Week of year / week of month under the same rule | Local function (same week rule) |
| `D` / `DD` / `DDD` | Day of the YEAR (1–366) | `DayOfYear` padded — NOT the day of the month |
| `hh` / `h` | Hour on the 12-hour clock (01–12); no AM/PM unless `a` is present | `hh` / `h` (13:05 → `01:05`) |
| `a` | AM / PM | `tt` |
| `I` | ISO 8601: TIMESTAMP → `yyyy-MM-dd'T'HH:mm:ss.SSS` + the node's local offset (`+hh:mm`, `+00:00` for UTC); DATE → `yyyy-MM-dd`; TIME → `'T'HH:mm:ss.SSS` + offset | `yyyy-MM-ddTHH:mm:ss.fffzzz` on a `DateTimeOffset` in that zone (by value type) |
| `IU` / `TU` / `ZZZU` | As `I` / `T` / `ZZZ`, but `Z` instead of `+00:00` | As above, with `Z` for UTC |
| `T` | ISO 8601 time with offset | `HH:mm:ss.fffzzz` |
| `ZZZ` / `ZZZZZ` / `ZZZZ` / `zzzz` | Offset `+03:00` / `+0300` / `GMT+03:00` / zone name | `zzz` / custom / custom / explicit zone-name mapping (`zzz` abbreviations are ambiguous) |

Reproduce latent format defects (week-year `YYYY`, day-of-year `DD`, 12-hour `hh` without `a`) exactly and record each as a decision; downstream systems consume these strings. Fractional seconds (`S`…`SSSSSS`) are truncated, not rounded.

### Database access in ESQL

- `Database.T`, `Database.S.T`, `Database.DS.S.T` and dynamic `Database.{dsVar}.{schemaVar}.T`: with three qualifiers the first is the data source; `{...}` evaluates an expression (often an EXTERNAL user-defined property). Resolve the effective data source and schema per environment.
- `PASSTHRU(stmt [, p1, ...])` and `PASSTHRU(stmt TO Database.DS VALUES (...))`: without `TO` the node's effective `dataSource` is used; `?` markers bind positionally. A SELECT assigned to `Env.x[]` is a list of rows; assigned to a field or ROW (`SET Env.c = PASSTHRU('SELECT COUNT(*) AS CNT ...')`) it is the first row (`Env.c.CNT`).
- SQL built by concatenation (`'... WHERE NAME = "' || v || '"'` with `"` replaced by `X'27'`) → parameterised queries in the target. Record a `SECURITY_FINDING`, and note that values containing quotes now succeed where the source failed.
- Unqualified table names resolve against the DSN user's default schema; `{schema}` substitution does not work inside `PASSTHRU` strings (sources often hard-code the schema there). Reproduce the effective schema.
- Keep the SQL dialect of the same engine (SQL Server `TOP`, `GETDATE()`; DB2 `SYSIBM`, `FETCH FIRST`); translate only when the target engine changes.
- Compute `throwExceptionOnDatabaseError` (default selected): a database error stops the node and raises an exception to its failure terminal or the nearest catch point. ESQL such as `IF SQLCODE <> 0 THEN CALL HandleSqlError(...)` runs only when the property is cleared — with the default, a database failure produces the catch path's response (for example a generic 500), not the module's own error branch. A SELECT that returns no rows sets `SQLCODE` 0. Reproduce the effective behaviour or record the decision.
- Generated keys: `PASSTHRU('SELECT LASTVAL()')`, `VALUES IDENTITY_VAL_LOCAL()` or `SELECT SCOPE_IDENTITY()` read the key of the INSERT just run on the SAME connection (same node, same thread). Separate Logic Apps actions can use different connections → return the key from the INSERT itself (`INSERT ... RETURNING id`, `OUTPUT INSERTED.id`) in one action, stored procedure or local function.
- `CURRENT_TIMESTAMP` in an ESQL INSERT / UPDATE is the integration node's local time, bound as a parameter → pass the node-local time as a parameter; SQL `CURRENT_TIMESTAMP` in the target uses the database server's clock and time zone.
- The DSN's engine comes from `odbc.ini` (the `Driver` of the `[<DSN>]` stanza) or the Windows ODBC administrator. When it disagrees with the SQL in the code (for example a DB2 driver but PostgreSQL `LASTVAL()`), record an open item before choosing the connector.

### Error handling paths

| IIB / ACE behaviour | Logic Apps equivalent |
| --- | --- |
| A `failure`, `catch` or `timeout` terminal wired to a path that only traces or logs and then ends | The error is HANDLED: the run succeeds and the input is consumed (MQ commit / complete, file archived, Service Bus complete). The Catch scope logs (`trackedProperties` / Application Insights) and ends WITHOUT `Terminate Failed`. For SOAP / HTTP inputs that path sends no reply: the client receives the SOAPInput timeout fault after `maxClientWaitTime` — make the Response explicit. |
| TryCatch `catch` path ending in a Throw node | Re-throw: the exception travels to the previous catch point (outer TryCatch, input node `catch`) with the new message (Throw default BIP3001 plus `messageText`). |
| `THROW USER EXCEPTION MESSAGE n VALUES(...)` / Throw node downstream of a `PROPAGATE` | Unwinds through the propagating module to the nearest catch point; the module's remaining statements do not run. |
| FlowOrder | `first` completes fully (nested propagations included), then `second` receives the ORIGINAL input message (message changes on the first path are ignored; Environment changes are visible). If the first path fails, `second` does not run; a TryCatch inside the first path that handles the error counts as success. Several wires on one FlowOrder terminal run in an unpredictable order. → Two sequential Scopes, the second `runAfter` the first `Succeeded`, both reading the original trigger message. |
| Input node `catch` unwired; TimeoutNotification `catch` unwired | MQ: backout and redelivery until the backout threshold. TimeoutNotification: the error is logged and the request is retried until it succeeds. |
| Collector `catch` | Downstream exceptions return to the Collector (the completed collection starts a new transaction); unwired → rollback and retry of the collection. |
| Message trees on a catch path (input node or TryCatch `catch`) | The message and LocalEnvironment are RESTORED to what that node propagated: every downstream change (including `OutputLocalEnvironment.Variables.*`, such as a correlation id set by a router) is lost; only `Environment` keeps its content, and `ExceptionList` describes the error. A wired failure terminal of the failing node receives that node's input trees instead. Values a catch path reads from LocalEnvironment that were set downstream are NULL → reproduce the result (for example an empty correlation header) or record the fix (a variable visible to the Catch scope). |

### Email (EmailOutput)

- Precedence: `EmailOutputHeader` children (`To`, `Cc`, `Bcc`, `From`, `Reply-To`, `Subject`, `Sender`, plus any custom header) override node properties. `LocalEnvironment.Destination.Email.SMTPServer` (`host:port`, port default 25), `SecurityIdentity`, `BodyContentType` (default `text/plain`), `MultiPartContentType` and `Attachment.Content` / `ContentType` / `ContentName` / `ContentEncoding` override the node. Address lists are comma separated.
- Body: the node's message text property OVERRIDES the message body. Only when the node has no message text is the message body used, serialized by its parser (an XMLNSC tree such as `html.body.table.tr[i].td` becomes HTML markup).
- Every `PROPAGATE` that reaches the node sends one email.
- No resolvable `From` (no node `fromAddress` and no `EmailOutputHeader.From`, for example because a map function returned NULL) → `CONTRACT_GAP`: the SMTP / Office 365 action needs a From.
- Target: SMTP built-in `sendEmail` (or Office 365 Outlook) with every field computed by the same precedence; HTML body when the content type is `text/html`; attachments as base64 content with name and content type.

### File nodes

- FileOutput name: one `*` in `outputFilename` is replaced by `LocalEnvironment.Wildcard.WildcardMatch` (empty string when absent). `LocalEnvironment.Destination.File.Name` / `.Directory` override the properties and switch wildcard substitution off — and they reach the node only if every upstream Compute propagates its LocalEnvironment (`computeMode`).
- Record definition Whole File (default): every message is a complete file, staged in `mqsitransit` and then moved to the output directory. Action if file exists: `archiveAndReplaceWithTimestamp` → the existing file is moved to `<outputDirectory>/mqsiarchive/` with a UTC time stamp (`yyyyMMdd_HHmmss_SSSUUU`) added to its name before the new file is written; Replace (default) overwrites. Two messages that compute the same name in one run replace (or archive) each other — reproduce that.
- FileInput: `filenamePattern` uses `*` / `?`, or a regular expression in parentheses; `moveToArchiveWithTimestamp` → `<inputDirectory>/mqsiarchive/` with the UTC `LocalEnvironment.File.TimeStamp` added to the name (`replaceDuplicateArchives` overwrites an existing archive file); `shortRetryInterval` is the wait between retries; the domain defaults to BLOB.
- Absolute UNIX paths (`/appl/...`) → an Azure Files share or SFTP folder per environment (app settings), never hard-coded.
- Output file action "Append to existing file" (`outputMode="append"`): each message's record is appended unmodified to the existing file — no delimiter or newline between records, no BOM, and no XML declaration unless the tree has one (XMLNSC writes compact XML with the prefixes declared in the tree or map, for example `out:`). Target: Append file / append blob with exactly those bytes, and concurrency 1 for the writer (IIB serialises writes to one path).

### SOAP nodes

- SOAPInput: path = `urlSelector` (Request trigger `relativePath`); `allowQueryWSDL` → publish `?wsdl` (API Management); `maxClientWaitTime` (seconds) bounds the wait for a SOAPReply, and the `timeout` terminal fires when no reply was sent in time — a `timeout` path without SOAPReply leaves the client without a reply from the flow.
- SOAPExtract: moves the envelope to `envelopeDestination` (default `$LocalEnvironment/SOAP/Envelope`) and outputs the first child of `SOAP.Body`. With `routeToOperation`, the message goes to the Label node named `labelPrefix` + the LOCAL NAME of the first child of the SOAP Body — for document-literal WSDLs that is the request element (`ws_updateRequest`), not the WSDL operation (`updateApproval`). The `out` terminal is then not used; no matching Label → exception.
- SOAPRequest: the SOAP version comes from the selected BINDING (`selectedBinding="...Soap12Binding"` → SOAP 1.2, `Content-Type: application/soap+xml; charset=utf-8; action="..."`), never from the URL path (a URL ending in `/soap11` does not make it SOAP 1.1). The module may build the whole envelope in XMLNSC (`OutputRoot.XMLNSC.soapenv:Envelope...`), including vendor SOAP headers (for example Guidewire `locale`). Headers the module puts in `OutputRoot.HTTPRequestHeader` (an API Management `Ocp-Apim-Subscription-Key`, custom headers) are transport headers of the call → HTTP action headers from Key Vault-backed parameters. `requestTimeout` (default 120 s) → `limit.timeout`. Terminals: `out` (response in the SOAP domain), `fault` (modelled SOAP fault), `failure` (transport error, timeout).
- Faults: SOAP 1.1 fields are `faultcode` / `faultstring`; SOAP 1.2 uses `Code/Value` and `Reason/Text`. ESQL that reads the 1.1 names from a 1.2 fault gets NULL — reproduce that outcome and flag it.

### HTTP input, reply and label routing

- HTTPInput `URLSpecifier`: a trailing `*` matches every path that starts with the prefix (`/customers*` matches `/customers/42` and `/customersXYZ`), and the flow's own router decides the 400 / 404 / 405 outcomes. A Logic Apps Request trigger has one `method` and a `relativePath` with `{parameters}` but no wildcard → one workflow per operation behind API Management plus an APIM catch-all that returns the router's 404 / 405 bodies (with the `Allow` header), or one workflow without `method` that reproduces the router.
- Request data: the request line (method, path with query, protocol) is in `InputRoot.HTTPInputHeader."X-Original-HTTP-Command"`; `parseQueryString="true"` fills `LocalEnvironment.HTTP.Input.QueryString.<name>` (→ `triggerOutputs()?['queries']?['<name>']`); path segments → `triggerOutputs()?['relativePathParameters']`. `LocalEnvironment.Destination.HTTP.RequestIdentifier` is a BLOB: `CAST(... AS CHARACTER)` without a CCSID renders it as the text `X'...'` — when a flow exposes it (for example as a fallback correlation id), reproduce that format or record the change.
- `messageDomainProperty="BLOB"` plus an explicit parse in ESQL (`CREATE ... DOMAIN('JSON') PARSE(...)`) keeps bodyless GET / DELETE requests from failing at the input node. When a malformed body is detected depends on the parse timing (see `CREATE ... PARSE` in <a href="#esql-language-semantics">ESQL language semantics</a>).
- HTTPReply: status from `LocalEnvironment.Destination.HTTP.ReplyStatusCode` (it reaches the node only if every upstream Compute propagates LocalEnvironment, for example `destinationAndMessage` with `SET OutputLocalEnvironment = InputLocalEnvironment;`), headers from `OutputRoot.HTTPResponseHeader` / `HTTPReplyHeader`, body = the last child of OutputRoot serialized by its parser (an empty BLOB gives an empty body, as for 204). `Generate default HTTP headers` (default selected) and `Content-Length` are added by the node.
- `ignoreTransportFailures` (default selected): `false` turns a failed reply write (client disconnected) into an exception — the catch path runs and the flow's `Automatic` database work rolls back. A failed Logic Apps Response never undoes earlier actions → record `TRANSACTION_DIVERGENCE` when the flow writes before replying.
- Error replies (IBM-documented): a validation failure with an unwired Failure terminal, or an exception with an unwired Catch terminal, discards the message, and the client gets an error only when `Maximum client wait time` (default 180 s) expires — a SOAP fault body, even for HTTPInput. A wired HTTP Timeout terminal must lead to the reply node (HTTPInput: any body, status via `ReplyStatusCode`; SOAPInput: a SOAP fault with status 500, not changeable); that path is bounded by a further wait (the shorter of `Maximum client wait time` and 10 s), after which the listener sends the timeout fault itself. A path that ends without a reply node (Trace only, an empty handler subflow) therefore still produces the timeout fault after the wait. Capture status, body and timing in a golden fixture; an immediate, explicit error Response is the usual target decision (`SEMANTIC_DIVERGENCE`).
- RouteToLabel: `mode` defaults to Route To Last — the node takes the LAST entry of `LocalEnvironment.Destination.RouterList.DestinationData[]` (Route To First: the first) and propagates to the Label whose `labelName` matches (case sensitive); no match → exception. The list is written by a Compute in a mode that propagates LocalEnvironment (`DestinationData[1].labelName = 'getCustomers'`) or by SOAPInput (next section). Target: Switch on the same computed key, or the per-operation split above, keeping the fallback label (for example `noRoute` building 404 / 405) as the default case.

### Integration services (generated gen/ flows)

- An integration service project (`service.descriptor` with root `<service:services>`, flows under `gen/`) is generated from a WSDL: SOAPInput → RouteToLabel → one Label per WSDL operation → `<operation>_Request_Response` subflow → SOAPReply, plus `<Service>InputCatchHandler`, `...InputFailureHandler` and `...InputHTTPTimeoutHandler` subflows on the SOAPInput Catch, Failure and HTTP Timeout terminals. Analyse the main flow and its generated subflows as one unit.
- SOAPInput `Set destination list` (default selected) adds the operation name, prefixed by `Label prefix` (default none), to the destination list → the Label of the same name. The operation comes from the request (`SOAPAction` / body element); an unknown or missing `SOAPAction` produces a SOAP fault from inside the flow, never an HTTP 404.
- `extractSOAPBody="true"`: operation subflows receive and return only the body payload in XMLNSC (`mb:msg(<operation>,assembly,XMLNSC,Properties)` in their maps); SOAPReply wraps the result in an envelope of the binding's SOAP version.
- SOAPInput `Validate` defaults to Content and value: requests are validated against the WSDL schemas before the flow runs, and failures go to the Failure terminal (FailureHandler). Reproduce it with XML Validation against the same XSDs.
- The generated handlers define the error contract. A handler whose Mapping node casts `Body/any` to `soapenv:Fault` and assigns constants (`faultcode` `soapenv:Server`, a fixed `faultstring`) → return exactly that fault with HTTP 500. An EMPTY handler (Input wired to nothing) sends no reply → the client receives the listener's timeout fault after `Maximum client wait time`. Empty handlers are not dead code: record them as `UNHANDLED_TERMINAL` with that observable result.
- Target: one Request trigger on the WSDL path (or APIM SOAP pass-through) + Switch on the operation, or one workflow per operation behind APIM; publish `?wsdl` when `allowQueryWSDL`; operation elements are namespace-qualified, their children follow the schema's `elementFormDefault`.

### Aggregation (AggregateControl, AggregateRequest, AggregateReply)

- Pairing: `aggregateName`, unique in an integration server; it can also name an Aggregation policy (`{project}:policy`). Fan-out and fan-in can be one flow or two; never deploy two copies of a fan-in flow.
- Fan-out order: the requests are sent in sequence from one thread — each branch wired to AggregateControl `out` runs to completion (map, output node, AggregateRequest) before the next one starts. AggregateRequest records the request just sent (for MQ, the `MsgId` written by the preceding MQOutput, usually with `newMsgId="true"`) under its `folderName`.
- Correlation (MQ): every reply must carry `CorrelId` = the request's `MsgId` (backend flows copy `MQMD.MsgId` to `MQMD.CorrelId`); a reply whose `CorrelId` is MQCI_NONE is not a valid reply. SOAP replies are correlated by the asynchronous SOAP node pair.
- Timeout precedence: a value in the message at `timeoutLocation` (default `$LocalEnvironment/Aggregation/Timeout`) → the Aggregation policy `timeoutSeconds` (one decimal place) → the node's `timeoutInterval` (seconds). 0 = wait forever: an incomplete aggregation never completes and its state is never removed. Timeouts are checked every 5 seconds, so a 7-second timeout fires after about 10 seconds.
- Compound reply: `InputRoot.ComIbmAggregateReplyBody.<folderName>[n]`, each holding the whole reply tree (`Properties`, `MQMD`, body in its own domain — replies from SOAPAsyncResponse are in the SOAP domain: `...Backend1.SOAP.Body.ns1:opResponse`). Replies are not validated, `MQMD.Expiry` is -1, and `Properties.ReplyIdentifier` correlates the original request. Only a Compute (or JavaCompute) turns it into an output message — reproduce which reply's `Properties` / `MQMD` the module copies.
- AggregateReply terminals: `out` (all replies), `timeout` (the replies received so far), `unknown` (unrecognised or late replies, after `unsolicitedTimeout`; default 0 = at once), `failure`, `catch`. An unwired `timeout` or `unknown` terminal DISCARDS the message: nothing is sent when the timeout expires, and late replies vanish. `transactionMode` defaults to selected. State is kept on IBM MQ queues (`SYSTEM.BROKER.AGGR.*`) and survives a restart only for persistent messages.
- Target: asynchronous replies (MQ) → stateful workflow that sends each request (keeping its message id), then an `Until` loop of correlated receives (MQ `browseBatch` with headers, match `CorrelId`, `completeMessage` the matches — see `workflow-json-generation-rules` §10.9; or Service Bus sessions) bounded by the effective timeout, then a Compose of the compound result; produce timeout output only when the source wired `timeout`. Synchronous backends → calls in the same run. Parallel branches send concurrently, unlike the source: use them only when the backends are independent (record the decision).

### Asynchronous SOAP (SOAPAsyncRequest, SOAPAsyncResponse)

- The pair shares a unique identifier (`asyncResponseCorrelator` on the request node = `asyncRequestCorrelator` on the response node) on the same integration server. SOAPAsyncResponse has no In terminal: it starts its own thread when the reply arrives, so it is an entry point and never dead code, although no wire leads to it.
- Context saved by the request node is in `LocalEnvironment.SOAP.Response.UserContext`; a `Destination.SOAP.Response.ReplyIdentifier` or `Destination.HTTP.RequestIdentifier` given to the request node is passed to the response node's LocalEnvironment.
- Response terminals: `out` (normal reply, SOAP domain), `fault` (SOAP fault reply), `failure`, `catch`. An unwired `fault` discards the fault: in an aggregation that reply never arrives and the aggregation waits for its timeout (forever when it is 0). Backout threshold and timeout are set on the request node; no SOAP fault is sent when the backout threshold is reached.
- Target: when the backend answers synchronously, the asynchronous pair only frees the IIB thread → an HTTP or SOAP call in the same run (keep the request timeout; keep fault, transport error and timeout distinct). Genuinely asynchronous replies (WS-Addressing ReplyTo, HTTP 202) → HTTP Webhook or a callback workflow with durable correlation.

### TCP/IP nodes

- Connections come from the TCPIP policy in `connectionDetails` (`{project}:policy`): server port, client host and port, `MinimumConnections` (opened at start) / `MaximumConnections`, `MaxReceiveRecordBytes`, `ExpireConnectionSec`, TLS settings. Resolve them per environment.
- TCPIPServerOutput waits for a client connection and sends on any available connection unless `LocalEnvironment.Destination.TCPIP.Output.Id` names one; `timeoutSendingData` (default 60 s, overridable at `...Output.Timeout`) → exception to the Failure terminal. There is no delivery acknowledgement: bytes accepted by the socket count as sent. `out` propagates the sent message, so an HTTP Reply after it echoes the request.
- TCPIPClientInput `recordDetection`: `parsedRecordSequence` = the message domain parser decides where each record ends (one well-formed XML document per record, no delimiter); fixed length and delimited (`customDelimiter` in hex) split the stream. Without a transaction, a record that fails after the input node is not redelivered.
- Target: Logic Apps has no TCP listener or socket pool. Choose between a TCP bridge (Azure Function / Container App) that keeps the framing and connection behaviour, and replacing the socket with a queue when both ends migrate (record the decision and the at-most-once → at-least-once change).

### Timers: TimeoutControl and TimeoutNotification

- Pairing: the same `uniqueIdentifier` (12 characters at most) on the same integration server. The TimeoutControl node is often in another flow fed by a queue.
- Controlled mode (`operationMode="controlled"`): TimeoutControl validates and stores the message found at `requestLocation` (for example `InputRoot.XMLNSC.TimeoutRequest`) and propagates it unchanged. TimeoutNotification later propagates what was stored, according to the request: `Action` SET / CANCEL; `StartDate` TODAY or yyyy-mm-dd; `StartTime` NOW or hh:mm:ss in the integration node's LOCAL time (more than about 5 minutes in the past → rejected); `Interval` in seconds; `Count` (-1 = forever); `IgnoreMissed` (TRUE: timeouts missed while stopped are skipped); `AllowOverwrite`.
- Automatic mode: the node fires every Timeout interval with only Properties and the LocalEnvironment timeout data.
- Logic Apps: when the production TimeoutRequest is a fixed setup message (confirm with the owner and capture the real message), → Recurrence trigger with the same start, interval, count and time zone, and retire the TimeoutControl flow (a recorded decision). When requests are dynamic (SET / CANCEL at run time) → a scheduler workflow on Service Bus scheduled messages (`ScheduledEnqueueTimeUtc`), with the sequence number stored per identifier for CANCEL and overwrite, and re-scheduling for repeats. Without the production request the schedule is a `CONTRACT_GAP` (blocker).

### Collector

- Each dynamic input terminal has a row in `eventHandlerPropertyTable`: `quantity` (default 1), `timeout` in seconds (default 0 = none), `correlationPath` / `correlationPattern`. A terminal stops accepting messages at the first threshold reached, so with `quantity` omitted every collection completes on its FIRST message and the node does NOT batch. `collectionExpiry` (default 0) sends incomplete collections to `expire`.
- Output tree: `InputRoot.Collection` holds a `CollectionName` and one folder per received message named after its terminal (`InputRoot.Collection.<terminal>[n]`, each with that message's parsed tree). Only Compute, JavaCompute and .NETCompute can process a collection.
- Collections are stored on MQ queues and complete in a new transaction; with additional instances or several inputs the order is unpredictable.
- Logic Apps: derive the real batching rule from the resolved quantity and timeout first. One message per collection → no batching (wrap the single message in the collection shape). Real batching → Service Bus peek-lock batch receive on a Recurrence, or sessions with a stateful aggregator workflow keyed by the correlation value; reproduce expiry.

### ResetContentDescriptor and model round trips

- ResetContentDescriptor serializes the current body with its current parser and re-parses the bit stream with the new `messageDomain` / `messageType` (and set / format when `resetMessageType` / `resetMessageFormat` are selected).
- A common trick: a map serializes data with DFDL model A (for example a CSV model whose escape scheme wraps a field containing commas in quotes) and ResetContentDescriptor re-parses it with DFDL model B, which treats the quotes as initiators and terminators. Reproduce the END RESULT (the structure model B produces) with a local function over structured data; rebuild the intermediate text only if something outside the flow consumes it. Derive tests from both models' rules (initiators such as `key:%SP;`, separators, `%LF;` terminators, `documentFinalTerminatorCanBeMissing`).

### Graphical maps (`.map`, Mapping node)

- Inputs and outputs: `mb:msg(<root>,assembly,<domain>,<headers>)`. `Properties` moves can carry `<override>` assignments (for example `Properties/MessageType`); outputs can include `EmailOutputHeader` and `LocalEnvironment`.
- `db:select` (with `db:where(...)`) reads through the JDBC provider named in `msl:db-name(...)`; `db:update` / `db:insert` / `db:delete` with `transaction` elements write through it. Map each to SQL actions (or one local function) with the same where clause and transaction scope.
- `customFunction lang="java" ref="<prefix>:<method>"` → the static method of the class imported with `<import kind="java" location="<package.Class>">`, called with the `param` values; `lang="esql"` → the ESQL function in the imported `.esql` file, which reads the EXTERNAL user-defined properties of the running flow. A custom function that returns NULL normally creates no target element — confirm with a test.
- `foreach` (nested), `if` / `elseif` / `else` with `test lang="xpath"`, `sort` (keys in order, `ASC` / `DESC`, `caseOrder`, `dataOrder`), `join`, `assign`, `move`: reproduce sort keys and their precedence exactly; the XPath test `$x != ''` is FALSE when `$x` is missing.
- Mapping node `validateMaster` (`content`, `contentAndValue`) validates the OUTPUT against its schema → XML Validation after the transform; the failure terminal → Catch scope.
- An index in a map path selects ONE instance: `Invoice[1]` as the input of a `foreach` iterates only the first `Invoice` (confirmed on the ACE runtime: a two-invoice message produces one record), and `Initial[1]` moves only the first occurrence. Reproduce it even when it looks like a defect, and record it; a For each over every instance has no index.
- XPath functions keep XPath semantics: `fn:upper-case` / `fn:lower-case` apply full Unicode case mapping (`ß` → `SS`, `ﬁ` → `FI`), while Logic Apps `toUpper()` and .NET `ToUpperInvariant()` leave such characters unchanged → a local function with the full mapping (or record the divergence) when non-ASCII text is possible.
- `<code lang="xpath">` expressions with `div` on `xs:decimal` (`5 div 9 * ($TemperatureInF - 32)`) have implementation-defined precision: take the exact output digits from a golden fixture and reproduce scale and rounding with decimal arithmetic, never double.
- A map that casts `Body/any` to `soapenv:Fault` and assigns constants builds a SOAP fault → keep the constant `faultcode` / `faultstring` text.

### Java static helpers and JavaCompute

- Classes called from maps or from ESQL `LANGUAGE JAVA` are static helpers whose static initializer runs once per JVM. Port each side effect: `MbPolicy.getPolicy("UserDefined", "{proj}:name").getStringPropertyValue(key)` → app settings; `MbCredential.getCredential(type, name)` → Key Vault; `MbBroker.getBroker().getName()` → app setting; `.properties` files read from disk → app settings; `javax.net.ssl.trustStore` → trusted certificates (Key Vault / App Service certificates).
- LDAP through JNDI (`InitialLdapContext`, `SearchControls.SUBTREE_SCOPE`, `PagedResultsControl`) → `System.DirectoryServices.Protocols` (`LdapConnection`, `SearchRequest`, `PageResultRequestControl` with the same page size) with the same base DN, filter (for example `(memberOf=CN=<group>,<groupBase>)`) and attribute list. JNDI `Attribute.toString()` renders `name: value` (multi-valued: `name: v1, v2`): reproduce the exact string when downstream parsing depends on it, together with every default and normalization rule in the code (fallback phone numbers, removed spaces, duplicated records for secondary IDs).
- Static state reused across calls (a context closed after the first call, caches) changes behaviour on later calls: reproduce the effective single-run behaviour and flag the defect.
- A JavaCompute node that only logs, or is unreachable → `DEAD_CODE`, not a function.

### Monitoring and Trace

- `monitorEvents` (transaction start / end, terminal events) with `eventName`, `applicationData` (`$Root`, `$LocalEnvironment`, XPath fields) and correlators → `trackedProperties` on the matching action plus `clientTrackingId` for correlation; capture payloads only where the source did and policy allows it.
- Trace node with `destination="file"` and a `pattern` expanding `${Root}`, `${Environment}`, `${LocalEnvironment}`, `${ExceptionList}` → Application Insights trace (or `trackedProperties`) with the same fields. A Trace node is not transactional and never changes the message.

### Parity policy for latent defects

Reachable code sometimes contains defects that production depends on: misspelt paths that read NULL, overwritten fields, SOAP 1.1 fault fields read from a SOAP 1.2 binding, week-year or day-of-year formats, collections that never batch, a missing From address. Default: reproduce the observable behaviour, record each defect as `SEMANTIC_DIVERGENCE` (or `CONTRACT_GAP`) with the evidence and a proposed fix, and let the owner decide. Security fixes (parameterised SQL, secrets out of code) are applied by default and recorded as `SECURITY_FINDING`. Never fix silently; never convert dead code.

---
## Flow Construct Mappings

| IIB / ACE construct                     | Logic Apps Equivalent                                | Notes |
| --------------------------------------- | ---------------------------------------------------- | ----- |
| Message flow with input node            | Workflow with trigger                                | 1:1 |
| Subflow (embedded in several flows)     | Child workflow (Workflow action)                     | Shared logic. |
| Subflow (single use, small)             | Inline Scope                                         | Document the inlining. |
| Application / integration service       | Logic Apps Standard project                          | One app → one Logic App (or per domain). |
| REST API project                        | Workflows per operation + Azure API Management       | Import OpenAPI into APIM. |
| Shared library / static library         | Shared child workflows, shared `Artifacts/`, shared local-function project | |
| Policy project                          | `connections.json` + app settings + Key Vault        | |
| BAR file / BAR overrides                | Deployment package + `parameters.json` / app settings per environment | The deployed value is the contract. |
| Additional instances, commit count      | Trigger concurrency (`runtimeConfiguration.concurrency`), `splitOn` | |
| Integration server / node               | Logic Apps Standard plan (Workflow Standard / ASE / hybrid) | |

---

## Message Domains and Headers

Record every parser use (one row per `<flow>/<node>/<direction>`) with its domain, model (message set, type, format), CCSID and encoding, validation, null handling, copy behaviour (like or unlike parser) and status (`mapped` / `partial` / `unsupported`). A body format with no recorded target decision blocks conversion.

### Body domains (parsers)

| IIB / ACE domain | Nature | Logic Apps handling | Parity notes |
| --- | --- | --- | --- |
| XMLNSC | Compact, namespace-aware XML (the usual XML domain) | XML body: `xml()`, `xpath()`, Parse XML / Compose XML with schema, Transform XML | Preserve namespaces, attributes vs elements, mixed content and element order. |
| XMLNS | Namespace-aware XML | As XMLNSC | Check whether ESQL paths relied on the non-compact tree shape. |
| XML | Legacy XML parser | As XMLNSC | Confirm the tree shape the ESQL expected. |
| SOAP | WSDL-modelled SOAP envelope | Request trigger / HTTP / SOAP built-in; envelope parts through `xpath()` | Keep SOAP 1.1 vs 1.2; see <a href="#soap-parity">SOAP parity</a>. |
| JSON | JSON | `triggerBody()`, Parse JSON (schema), Compose | Preserve null vs missing vs empty. In the ESQL tree a JSON array is a sequence of `Item` children. |
| BLOB | Opaque bytes | Binary content, `base64()`, `base64ToBinary()` | Never re-encode characters; keep the bytes. |
| MIME | Multipart MIME, attachments | Multipart body (`$multipart`), `triggerMultipartBody(i)` | Preserve boundaries, part headers and transfer encodings. |
| DFDL | Model-driven text or binary formats (CSV, fixed width, COBOL copybooks, ISO 8583, HL7 v2, SWIFT MT) | Flat File Decode / Encode with a flat-file XSD converted from the DFDL schema, or a .NET local function | Packed and zoned decimals, EBCDIC and binary numbers need a local function. Keep record and field order. |
| MRM (CWF) | Custom wire format (fixed or binary) from message sets (`.mxsd`) | Flat File Decode / Encode (positional schema) or local function | Convert the message set definitions; gap. |
| MRM (TDS) | Tagged or delimited text from message sets | Flat File Decode / Encode (delimited schema) | Separators, tags, group indicators, repeat counts. |
| MRM (XML) | XML physical format of a message set | As XMLNSC | |
| DataObject | Adapter business objects (SAP, Siebel, PeopleSoft, JD Edwards) | Connector payload (SAP built-in XML / IDoc XML) or the vendor API JSON | Map the generated business-object schemas. |
| IDOC | SAP IDoc | SAP built-in IDoc actions and trigger (XML IDoc), or Flat File Decode for flat IDocs | Decide by the wire form actually used. |
| JMSMap / JMSStream | JMS MapMessage / StreamMessage | Service Bus application properties + JSON body | Gap for typed map/stream bodies; preserve field types and order. |
| User-defined parser (plug-in) | Bespoke format | .NET local function after reading the plug-in source | |

### Header parsers and message trees

| IIB / ACE header or tree | Logic Apps equivalent | Notes |
| --- | --- | --- |
| Properties folder (MessageSet, MessageType, MessageFormat, CodedCharSetId, Encoding, Transactional, Persistence, ReplyIdentifier, ...) | Variables and trigger metadata | Message template fields drive parsing and validation. |
| MQMD (MsgId, CorrelId, ReplyToQ/ReplyToQMgr, Persistence, Expiry, Priority, Format, CodedCharSetId, Encoding, MsgType, Report, Feedback, BackoutCount, PutDate/PutTime, UserIdentifier) | IBM MQ connector message properties (send / receive / browse) | `MsgId` and `CorrelId` are 24 raw bytes: keep them binary-safe (hex or base64), never as text. |
| MQMDE and message groups / segmentation (GroupId, MsgSeqNumber, LogicalSequenceNumber, MsgFlags) | Gap: group re-assembly in a local function, or Service Bus sessions | Record whether the flow relied on logical order. |
| MQRFH2 (`mcd`, `jms`, `usr` folders) / MQRFH2C / MQRFH | IBM MQ message properties / Service Bus application properties | The `usr` folder usually carries application correlation fields. |
| MQCIH (CICS bridge), MQIIH (IMS bridge) | CICS / IMS Program Call built-in connectors | A header the flow builds by hand is a fixed binary layout (local function). |
| MQDLH (dead-letter header) | `moveMessageToDeadLetterQueue`, or reason code and original destination in the DLQ message | Preserve reason code and original destination. |
| MQCFH (PCF), MQRMH, MQSAPH, MQWIH, SMQ_BMH | Gap: rare admin and bridge headers | Local function. |
| JMSTransport (JMSDestination, JMSReplyTo, JMSCorrelationID, JMSMessageID, JMSType, JMSPriority, JMSExpiration, JMSDeliveryMode) + user properties | Service Bus message properties (`messageId`, `correlationId`, `replyTo`, `timeToLive`, application properties) | Keep property names and types. |
| HTTPInputHeader / HTTPRequestHeader / HTTPResponseHeader / HTTPReplyHeader | `triggerOutputs()?['headers']`, HTTP action `headers`, Response `headers` | Preserve multi-value headers. |
| EmailOutputHeader (To, Cc, Bcc, From, Reply-To, Subject) | SMTP / Office 365 Outlook action fields | |
| `LocalEnvironment.Destination` (MQ, HTTP, File, Email, SOAP, REST, RouterList) | Dynamic action inputs: MQ `queueName`, HTTP `uri`, file path, Switch key | Per-message overrides; see <a href="#parity-rules-by-node-family">parity rules</a>. |
| `LocalEnvironment.WrittenDestination` | Action outputs (`body('Send_message')`, `outputs('Create_file')`) | Downstream nodes read what was written. |
| `LocalEnvironment.Variables` / `Environment.Variables` | Workflow variables | Environment lasts for the whole flow invocation; LocalEnvironment follows the message path. |
| `LocalEnvironment.REST.Input.Parameters`, `HTTP.Input.Path`, `HTTP.Input.QueryString` | `triggerOutputs()?['relativePathParameters']`, `triggerOutputs()?['queries']` | |
| ExceptionList (RecoverableException, ParserException, DatabaseException, ConversionException, SecurityException, UserException; Number, Text, Insert[]) | `result('Try')` items, `actions('X')?['error']` (`code`, `message`) | Keep the BIP number and inserts when the error contract exposes them. |

### Parser decisions that must be recorded

| Concept | Logic Apps handling |
| --- | --- |
| Like-parser copy (`SET OutputRoot.XMLNSC = InputRoot.XMLNSC`) | Pass the body through. |
| Unlike-parser copy (`SET OutputRoot.JSON.Data = InputRoot.XMLNSC.Order`) | Explicit transform (XSLT, Liquid, Data Mapper or Compose). `json(xml(...))` changes arrays and attributes, so verify the output shape. |
| Parse timing (On Demand / Immediate / Complete) | Logic Apps parses whole bodies. Large payloads → chunking, or claim check in Blob storage. |
| Message template (Domain, Model/Set, Type, Format) | Schema in `Artifacts/Schemas` + parse / validate action. A missing value is a blocker. |
| CCSID and encoding (for example 1208, 819, 500, 37; encoding 273 / 546 / 785) | Explicit conversion: MQ connector data conversion, or a local function using `System.Text.Encoding`. Never rely on platform defaults. |
| Validation (None / Content / Content and Value; failure action Exception, Exception List, Local Error, User Trace) | XML Validation action / Parse JSON with schema, plus the error path. |
| Null handling (absent / empty / nil / NULL) | `coalesce()`, `empty()`, `equals(x, null)`, XML `xsi:nil`. Prove both directions. |
| Opaque elements | Keep the raw XML subtree as a string. |
| `ResetContentDescriptor` | Re-parse: `json()`, `xml()`, `base64ToString()`, Flat File Decode. |
| `ASBITSTREAM` / `CREATE ... PARSE` (CCSID, ENCODING, SET, TYPE, FORMAT, options `RootBitStream`, `FolderBitStream`, `Validate*`, `Parse*`) | Serialize with `string()`, `xml()`, `base64()`; parse with `json()`, `xml()`, Flat File Decode. Capture every option. |

---

## ESQL to Logic Apps Expressions

### Common Conversions

| ESQL                                                     | Logic Apps                                                        |
| -------------------------------------------------------- | ----------------------------------------------------------------- |
| `InputRoot.JSON.Data.orderId`                            | `@triggerBody()?['orderId']`                                      |
| `InputRoot.XMLNSC.Order.Id`                              | `@xpath(xml(triggerBody()), 'string(/Order/Id)')`                 |
| `SET OutputRoot = InputRoot;`                            | pass the body through (`@triggerBody()`)                          |
| `SET OutputRoot.JSON.Data.x = ...` (build message)       | Compose with JSON object                                          |
| `DECLARE v CHARACTER ...; SET v = ...`                   | Initialize variable / Set variable                                |
| `Environment.Variables.x` / `LocalEnvironment.Variables.x` | `@variables('x')`                                               |
| `COALESCE(a, b)`                                         | `@coalesce(a, b)`                                                 |
| `UPPER(s)` / `LOWER(s)` / `TRIM(s)`                      | `@toUpper(s)` / `@toLower(s)` / `@trim(s)`                        |
| `LENGTH(s)`                                              | `@length(s)`                                                      |
| `SUBSTRING(s FROM n FOR m)`                              | `@slice(s, sub(n,1), add(sub(n,1),m))` (ESQL is 1-based and returns the overlap — possibly `''` — when the range exceeds the string; `substring()` throws instead) |
| `SUBSTRING(s BEFORE 'x')` / `AFTER 'x'`                  | `@if(contains(s,'x'), first(split(s,'x')), '')` / `@if(contains(s,'x'), substring(s, add(indexOf(s,'x'), length('x'))), '')` — ESQL returns `''` when `'x'` does not occur; NULL in → NULL out |
| `POSITION('x' IN s)`                                     | `@add(indexOf(s,'x'),1)` (0 when not found → check `-1`)          |
| `REPLACE(s, a, b)`                                       | `@replace(s, a, b)`                                               |
| `CAST(x AS INTEGER)` / `DECIMAL` / `CHARACTER` / `BOOLEAN` | `@int(x)` / `@decimal(x)` / `@string(x)` / `@bool(x)`           |
| `CAST(blob AS CHARACTER CCSID 1208)`                     | `@base64ToString(...)`                                            |
| `CURRENT_TIMESTAMP` / `CURRENT_DATE`                     | `@convertFromUtc(utcNow(), '<node time zone>')` / `@convertFromUtc(utcNow(), '<node time zone>', 'yyyy-MM-dd')` — integration-node LOCAL time, constant within one node |
| `UUIDASCHAR`                                             | `@guid()`                                                         |
| `IF ... ELSEIF ... ELSE`                                 | Condition / nested `@if()`                                        |
| `CASE ... WHEN`                                          | Switch                                                            |
| `FOR r AS ref.Item[] DO ... END FOR`                     | For each over `@xpath(...)` / `@body(...)?['Item']`               |
| `WHILE ... DO`                                           | Until                                                             |
| `PROPAGATE TO TERMINAL 'out1'`                           | Run the actions wired to `out1` inline at that point (synchronous); default `DELETE` empties the output trees afterwards — see <a href="#compute-node-compute-mode-transactions-and-propagate">PROPAGATE</a> |
| `PROPAGATE TO LABEL 'x'`                                 | Switch case `x` / call workflow `x`                               |
| `SET OutputLocalEnvironment.Destination.RouterList...labelName` | Switch routing key / per-operation workflow                |
| `SET OutputLocalEnvironment.Destination.HTTP.ReplyStatusCode = 404` | Response `statusCode`                                   |
| `SET OutputLocalEnvironment.Destination.MQ.DestinationData[1].queueName` | Dynamic `queueName` on IBM MQ `sendMessage`        |
| `THROW USER EXCEPTION MESSAGE n VALUES(...)`             | Terminate (Failed) with code/message                              |
| `SELECT ... FROM Database.T WHERE ...`                   | SQL / DB2 / JDBC execute query (parameterised)                    |
| `INSERT INTO Database.T ...` / `UPDATE` / `DELETE`       | Execute query / `insertRow` / `updateRows` / `deleteRows`         |
| `PASSTHRU('...', p1, p2)`                                | Execute query with parameters (same dialect)                      |
| `DECLARE x EXTERNAL CHARACTER 'default'`                 | `@parameters('x')` (workflow parameter / app setting)             |
| `DECLARE x SHARED ...`                                   | Azure Cache for Redis / Table storage (gap)                       |
| `CREATE LASTCHILD OF OutputRoot DOMAIN('JSON') PARSE(...)` / `ASBITSTREAM` | Parse JSON / `json()` / `xml()` / `string()`    |

### Choosing expressions vs. local function

- Use expressions/Compose when the module is a handful of assignments and conditions (the parser sets `iib.recommendedTarget: "expressions"` on the `.esql` artifact returned by `migration_getArtifactDetails`).
- Use a .NET local function when the module has PASSTHRU, loops over the message tree, PARSE/ASBITSTREAM, external Java routines, or is large (`recommendedTarget: "dotnet-local-function"`). Keep ESQL routine names as C# method names and the broker schema as the C# namespace.

### ESQL construct coverage (complete IBM catalog)

Every ESQL construct in scope gets a status: `mapped`, `partial` or `unsupported`. Conversion is incomplete while any construct is unclassified; each `partial` or `unsupported` item needs a mitigation and a test. "Local function" below means a .NET 8 local function called with `InvokeFunction` (see `dotnet-local-functions-logic-apps`).

**Statements**

| ESQL statement | Logic Apps equivalent |
| --- | --- |
| `BROKER SCHEMA`, `PATH` | C# namespace of the local function; `PATH` resolution decides which module wins. |
| `CREATE MODULE` (COMPUTE / FILTER / DATABASE), `CREATE FUNCTION`, `CREATE PROCEDURE` | Expressions, or a C# class and methods; `LANGUAGE JAVA` / `LANGUAGE DATABASE` routines → local function / SQL stored procedure action. |
| `DECLARE` | Initialize variable (or C# local). |
| `SET` | Set variable / Compose; `SET field = NULL` deletes the field → `removeProperty()`. |
| `CREATE` (FIELD, FIRSTCHILD/LASTCHILD/PREVIOUSSIBLING/NEXTSIBLING, `DOMAIN`, `PARSE`) | `setProperty()` / `addProperty()` for JSON, Compose XML, or local function for XML positional inserts. |
| `DELETE` (FIELD) / `DETACH` / `ATTACH` / `MOVE` (REFERENCE navigation) | `removeProperty()`; tree moves and cursor navigation → local function (`XElement`, `JsonNode`). |
| `IF` / `ELSEIF` / `ELSE` | Condition / `if()` |
| `CASE` | Switch / nested `if()` (first match wins). |
| `WHILE` | Until with the negated condition, guarded by a Condition (Until always runs once). |
| `REPEAT ... UNTIL` | Until (both run at least once). |
| `LOOP` + `LEAVE` / `ITERATE` | Until with a flag variable (`LEAVE` = set flag, `ITERATE` = skip with Condition). |
| `FOR r AS ref.Item[] DO` | For each (set concurrency to 1 when the loop body depends on order or shared variables). |
| `BEGIN ... END` / `BEGIN ATOMIC ... END` | Scope; `ATOMIC` protects SHARED data → Redis lock or concurrency 1. |
| `CALL` | Local function, child workflow, or SQL "Execute stored procedure". |
| `RETURN` | Response action / local function return value; FILTER `RETURN TRUE/FALSE/UNKNOWN` → condition result with an explicit NULL branch. |
| `PROPAGATE` (TO TERMINAL / TO LABEL, `DELETE NONE/DEFAULT`, FINALIZE) | One send / child call per propagation; inside loops → For each with the send. `TO LABEL` → Switch case or workflow. |
| `THROW USER EXCEPTION` (CATALOG, MESSAGE, VALUES) | Terminate (Failed) with code and message, or a throwing local function inside a Try scope. |
| `DECLARE ... HANDLER FOR SQLSTATE` (CONTINUE / EXIT) | EXIT → Try / Catch scopes; CONTINUE → `runAfter` including `Failed` on the next action. |
| `RESIGNAL` | Rethrow: let the Catch scope end Failed, or Terminate (Failed) with the original error. |
| `LOG EVENT` | `trackedProperties` / Application Insights. |
| `INSERT INTO Database.T` / `UPDATE Database.T` / `DELETE FROM Database.T` | SQL / DB2 / Oracle / JDBC built-in insert, update, delete, or Execute query (parameterised). |
| `SELECT ... FROM Database.T` (incl. `THE (SELECT ...)`) | Execute query; `THE` → `first()`. |
| `PASSTHRU` (statement or function) | Execute query with parameters, same SQL dialect. Never concatenate values into SQL. |
| `EVAL` | No dynamic evaluation in Logic Apps: rewrite each possible expression statically (gap if open-ended). |

**DECLARE variants and data types**

| ESQL declaration | Logic Apps equivalent |
| --- | --- |
| Normal variable | Workflow variable / C# local. |
| `EXTERNAL` (user-defined property; BAR-overridable) | Workflow parameter in `parameters.json` backed by an app setting. |
| `SHARED` (module/schema scope, shared across instances and messages) | Azure Cache for Redis or Table storage; gap when updates must be atomic. |
| `CONSTANT` | Workflow parameter or C# `const`. |
| `NAMESPACE` / `NAME` constants | Namespace prefixes in `xpath()`, or `local-name()` paths. |
| `REFERENCE TO` | Navigation by path, For each, or local function cursor. |
| `ROW` / `LIST` | JSON object / array in Compose. |
| BOOLEAN, INT/INTEGER, FLOAT, DECIMAL, CHAR/CHARACTER | `bool()`, `int()`, `float()`, `decimal()`, `string()`; keep DECIMAL precision (local function `decimal` for money). |
| DATE, TIME, TIMESTAMP, GMTTIME, GMTTIMESTAMP, INTERVAL | ISO 8601 strings with `formatDateTime()`, `parseDateTime()`, `convertTimeZone()`, `addToTime()`, `dateDifference()`; INTERVAL arithmetic → `addDays/addHours/addMinutes/addSeconds`. |
| BLOB, BIT | Base64 content (`base64()`, `base64ToBinary()`); bit strings → local function. |

**Functions**

| Family | ESQL functions | Logic Apps equivalent |
| --- | --- | --- |
| String | `LENGTH`, `UPPER`/`UCASE`, `LOWER`/`LCASE`, `TRIM`, `CONTAINS`, `STARTSWITH`, `ENDSWITH`, `REPLACE`, `POSITION`, `SUBSTRING` (FROM/FOR/BEFORE/AFTER), `LEFT`, `RIGHT`, `OVERLAY`, `URLENCODE`, `URLDECODE` | `length()`, `toUpper()`, `toLower()`, `trim()`, `contains()`, `startsWith()`, `endsWith()`, `replace()`, `indexOf()`+1 (ESQL is 1-based, 0 = not found), `substring()` / `slice()`, `take()`, `slice(s, -n)`, `concat()` of slices, `encodeUriComponent()`, `decodeUriComponent()`. |
| String (no direct function) | `LTRIM`, `RTRIM`, `TRIM` of characters other than spaces, `TRANSLATE`, `REPLICATE`, `SPACE` | Chained `replace()` where possible, otherwise local function. |
| Numeric | `MOD`, `RAND`, arithmetic | `mod()`, `rand()`, `add()`, `sub()`, `mul()`, `div()` (integer division truncates; use `float()`/`decimal()` operands). |
| Numeric (no direct function) | `ABS`/`ABSVAL`, `CEIL`/`CEILING`, `FLOOR`, `ROUND`, `TRUNCATE`, `POWER`, `SQRT`, `EXP`, `LN`, `LOG`, `LOG10`, `SIGN`, `SIN`/`COS`/`TAN`/`COT`/`ASIN`/`ACOS`/`ATAN`/`ATAN2`/`SINH`/`COSH`/`TANH`, `DEGREES`, `RADIANS`, `BITAND`/`BITOR`/`BITXOR`/`BITNOT` | Local function (`System.Math`, `decimal.Round` with the same rounding mode). `ABS` alone can be `if(less(x,0),mul(x,-1),x)`. |
| Date and time | `CURRENT_DATE`, `CURRENT_TIME`, `CURRENT_TIMESTAMP`, `CURRENT_GMTDATE`, `CURRENT_GMTTIME`, `CURRENT_GMTTIMESTAMP`, `LOCAL_TIMEZONE`, `EXTRACT` | `utcNow()`, `convertFromUtc(utcNow(), '<zone>')` (the CURRENT_* values are broker local time), `formatDateTime()` parts (`yyyy`, `MM`, `dd`, `HH`), `dayOfWeek()`, `dayOfYear()`. A constant timestamp within one message (ESQL semantics) → compute once into a variable. |
| Field | `FIELDNAME`, `FIELDNAMESPACE`, `FIELDTYPE`, `FIELDVALUE`, `ASBITSTREAM`, `BITSTREAM` (deprecated), `FOR` (ALL / ANY / SOME quantifier), `LASTMOVE`, `SAMEFIELD` | `xpath()` with `name()` / `namespace-uri()` / `string()`; `string()`/`xml()`/`base64()` for bitstreams; quantifiers → Filter array + `length()` comparison; cursor functions → local function. |
| List | `CARDINALITY`, `EXISTS`, `SINGULAR`, `THE` | `length()`, `not(empty())`, `equals(length(x), 1)`, `first()`. |
| Complex | `CASE` (function), `CAST` (incl. `FORMAT`, `CCSID`, `ENCODING`, `DEFAULT`), `SELECT` (incl. `ITEM`, `COUNT/MAX/MIN/SUM` aggregates, `WHERE`), ROW / LIST constructors and comparisons | `if()`; `int()`/`float()`/`decimal()`/`string()`/`bool()`/`formatDateTime()`/`parseDateTime()`/`formatNumber()`, `base64ToString()` for CCSID 1208; Select / Filter array data operations, `xpath()` aggregates (`sum()`, `count()`); JSON object/array Compose and `equals()`. Implicit ESQL casts become explicit conversions. |
| Database state | `SQLCODE`, `SQLSTATE`, `SQLNATIVEERROR`, `SQLERRORTEXT` | The failed action's `outputs()` / `actions('X')?['error']` inside the Catch scope. |
| Miscellaneous | `COALESCE`, `NULLIF`, `BASE64ENCODE`, `BASE64DECODE`, `UUIDASCHAR`, `UUIDASBLOB`, `SLEEP`, `EVAL`, `PASSTHRU`, `INSTANCESTOPPING`, `CHANGEIDENTIFIERTIMEOUT` | `coalesce()`, `if(equals(a,b), null, a)`, `base64()`, `base64ToString()`/`base64ToBinary()`, `guid()`, local function, Delay, (static rewrite), Execute query, (no equivalent: drop the shutdown check), correlation-store update (gap with Collector/timeout patterns). |

**Constants**: `RootBitStream` / `FolderBitStream` (ASBITSTREAM scope), `ValidateNone/Content/ContentAndValue/Value`, `ValidateException/ExceptionList/LocalError/UserTrace`, `ParseImmediate/ParseOnDemand/ParseComplete` → serialization scope, XML Validation action options and error path, whole-body parsing.

**Field reference semantics to preserve**: correlation names (`InputRoot`, `OutputRoot`, `InputLocalEnvironment`, `OutputLocalEnvironment`, `Environment`, `InputExceptionList`, `InputBody`, `InputProperties`); 1-based indexes, `[<]` (last), `[<n]` (from the end) and `[]` wildcards; namespace prefixes (`ns:Element`); dynamic names `{expr}`; attribute vs element (`(XMLNSC.Attribute)`); missing vs empty vs NULL; element order and repeating elements.

---

## Custom Code Migration

| IIB / ACE Source                           | Logic Apps Target                         | Notes |
| ------------------------------------------ | ----------------------------------------- | ----- |
| ESQL Compute module (simple)               | Expressions / Compose                     | |
| ESQL Compute module (complex)              | .NET local function                       | Port logic statement-by-statement; keep NULL semantics. |
| ESQL Filter module                         | Condition expression (or local function returning a result class with a `Matched` property) | `unknown` → explicit NULL branch. |
| ESQL Database module                       | SQL / DB2 / JDBC connector actions        | |
| ESQL `LANGUAGE JAVA` routine               | .NET local function                       | Read the Java source. |
| JavaCompute node                           | .NET local function                       | `MbMessage` tree → `JObject`/`XDocument`. |
| .NET Compute node                          | .NET local function                       | |
| Graphical map custom Java/ESQL functions   | .NET local function called before/after the XSLT | |
| User-defined node (plug-in)                | .NET local function or Azure Function     | |

### JavaCompute nodes

A JavaCompute node without its `.java` source is a blocker. Record the class binding, terminal routing, tree API use, instance state, classpath (JARs, shared libraries, Java isolation) and Java version.

| JavaCompute construct | .NET local function / Logic Apps equivalent |
| --- | --- |
| Terminals In, Out, Alternate, Failure (`getOutputTerminal("out" / "alternate").propagate(...)`) | Return a result object with a route value; the workflow switches on it. Failure → exception → Catch scope. Several `propagate()` calls → return a list and use For each. |
| `onInitialize()` / `onDelete()` lifecycle, static fields, singletons | Lazy static initialization of immutable resources only. Local functions run concurrently: no shared mutable state. |
| `MbMessage` / `MbElement` tree reads and writes (`getRootElement`, `getFirstElementByPath`, `evaluateXPath`, `createElementAsLastChild`, `setValue`, `delete`, `detach`, `addAsLastChild`) | `XDocument` / `XElement` (XML) or `JsonNode` (JSON) operations; keep element order, namespaces and attribute vs element. |
| `MbMessageAssembly` with LocalEnvironment, Environment (global), ExceptionList | Pass the needed LocalEnvironment / Environment values as function parameters and return the updated values; ExceptionList → caught exception details. |
| Header and Properties manipulation (MQMD, MQRFH2, HTTP headers) | Return header values; the MQ / HTTP / Service Bus action sets them. |
| `getUserDefinedAttribute()` (user-defined properties) | Function parameter from `parameters.json`, or `Environment.GetEnvironmentVariable()` for app settings. |
| Broker, integration server and flow properties (`getBroker()`, `getExecutionGroup()`, `getMessageFlow()`) | `workflow()` properties passed in as parameters, or app settings. |
| Global cache `MbGlobalMap` (embedded / external WebSphere eXtreme Scale) | Azure Cache for Redis (StackExchange.Redis) with the same key format and session-policy TTL. |
| JDBC / ODBC access (`getJDBCType4Connection`, `getSQLDatabase`, `MbSQLStatement`) | Prefer SQL / DB2 / Oracle / JDBC connector actions in the workflow; otherwise ADO.NET in the function (connection string from Key Vault). Keep the transaction boundary. |
| `MbUserException`, `MbRecoverableException`, logging (`MbService.logError/logWarning/logInformation`) | Throw an exception with code and message; log through `ILogger` (Application Insights). |
| External calls (EJB, RMI, sockets, third-party Java libraries) | .NET equivalent library or HTTP call; Java-only libraries without a .NET equivalent → Azure Function or container. |

### .NETCompute and .NETInput nodes

| Construct | Equivalent |
| --- | --- |
| .NETCompute (`NbMessage`, `NbElement`, `Evaluate`, app domains) | Port the C# into a .NET 8 local function; replace `NbMessage` with `XDocument` / `JsonNode`. COM interop and .NET Framework-only assemblies need re-targeting or a Windows Azure Function. |
| .NETInput (polls MSMQ, files, databases through .NET code) | The matching Logic Apps trigger (MSMQ built-in on-premises, File System, SQL), or Recurrence + local function. |

### Mapping node and graphical data maps

A Mapping node without its `.map` file, or with an unresolved submap, is a blocker. Resolve every submap, local map, map override and bound input/output model (XSD, JSON schema, DFDL, DB table).

| Mapping construct | Logic Apps equivalent |
| --- | --- |
| Message map (`.map`), submap, local map, legacy message map (`.msgmap`) | Data Mapper map (generates XSLT) or hand-written XSLT 3.0 in `Artifacts/Maps` (Transform XML); JSON-to-JSON → Liquid or Data Mapper. Submaps → named XSLT templates / Data Mapper reusable functions. |
| Mapping Routine property and dynamic override `LocalEnvironment.Mapping.MappingRoutine` (`{schema}:map` or shared-library qualified) | Transform XML with the map name chosen by expression, or a Switch over Transform actions. The override map must exist in `Artifacts/Maps`. |
| Terminals In, Out, Failure; transaction mode Automatic; validation and failure action | Transform action + Catch scope; validate before/after with XML Validation. |
| Properties, MQ/HTTP/JMS header and LocalEnvironment mappings | Compose header values separately; maps transform bodies only. |
| Database table inputs (lookup) and outputs (insert / update / delete) inside the map | SQL connector actions before the map (pass results as extra input) and after the map; keep the transaction boundary (gap for map-driven atomic updates). |
| Custom Java / ESQL / XPath functions called from the map | Local function before or after the map, or custom XSLT functions for Data Mapper. |

Transform types (all must be classified): Move (direct), Assign (constant), Condition / If-Else, Choice (branch), For each repeating copy, repeating filter, repeating aggregation (sum, count, concatenation), type conversion (cast, format), XPath built-in functions (XPath 2.0 in IIB; Data Mapper / XSLT 3.0 functions), custom XPath, custom Java, database lookup, database update, submap call, local map group, multi-output construction, routing / destination control, header and Properties mapping, LocalEnvironment mapping, override groups (precedence), null / exists / empty checks, BLOB mapping, JSON mapping, SOAP mapping. Parity risks: null coercion, cardinality and order of repeating elements, implicit else branches, locale / time zone formats, XPath 1.0 vs 2.0 behaviour, namespace handling.

---

## Platform Feature Mappings

| IIB / ACE Feature                          | Logic Apps Standard Equivalent                          |
| ------------------------------------------ | ------------------------------------------------------- |
| Integration node / server                  | Logic Apps Standard app (Workflow Standard plan / ASE / hybrid) |
| Additional instances                       | Trigger concurrency + plan scale-out                    |
| BAR file deployment (`mqsideploy`)         | Zip deploy / CI/CD (Bicep + `az logicapp deployment`)   |
| BAR overrides (`mqsiapplybaroverride`)     | `parameters.json` + app settings per environment        |
| Policies / configurable services           | `connections.json` + app settings                       |
| `mqsisetdbparms` / vault credentials       | Azure Key Vault references                              |
| Global cache / SHARED variables            | Azure Cache for Redis                                   |
| Activity log, user trace, Trace nodes      | Run history, `trackedProperties`, Application Insights  |
| Resource statistics / accounting & statistics | Azure Monitor metrics, Application Insights          |
| Web user interface / admin REST API        | Azure portal, Logic Apps management APIs                |
| Toolkit unit tests                         | Logic Apps automated test SDK / local runtime tests     |
| Monitoring / business events (event sources on terminals, transaction start/end/rollback, correlation, payload capture) | `trackedProperties`, `clientTrackingId` (correlation), Application Insights custom events |
| Record and replay                          | Run history + resubmit, Application Insights / Log Analytics; replay of business events needs a store |
| Workload management (maximum rate, notification thresholds) | Trigger concurrency, APIM rate limiting, Azure Monitor alerts |
| Security profiles (LDAP, WS-Trust/TFIM), identity propagation, SecurityPEP | Easy Auth (Microsoft Entra ID), APIM `validate-jwt`, managed identity for outbound calls |
| Credentials vault (`mqsivault`, `mqsicredentials`, `mqsisetdbparms`), keystores and truststores | Azure Key Vault references; certificates in Key Vault / app certificates |
| `server.conf.yaml` / `node.conf.yaml` (ResourceManagers, HTTP listeners, statistics, connector providers) | `host.json`, app settings, `connections.json` |
| Switch server / callable flows across servers | Workflow action within an app; HTTP / APIM across apps |
| ACE containers / Cloud Pak for Integration, integration runtimes | Logic Apps Standard (single-tenant), or hybrid deployment on Azure Arc-enabled Kubernetes for on-premises |
| User exits (`mqsichangeflowuserexits`) | Gap: workflow-level logic or Application Insights instrumentation |
| ESQL shared variables / Java singletons used as caches | Azure Cache for Redis (shared, with TTL) |

---

## Quick Lookup: IIB Node → Logic Apps

| IIB / ACE node                    | Logic Apps                               | Service Provider ID / Type           |
| --------------------------------- | ---------------------------------------- | ------------------------------------ |
| MQInput                           | IBM MQ trigger                           | `/serviceProviders/mq`               |
| MQOutput / MQReply                | IBM MQ `sendMessage`                     | `/serviceProviders/mq`               |
| MQGet                             | IBM MQ `receiveMessage` / `browseMessage`| `/serviceProviders/mq`               |
| HTTPInput / SOAPInput             | Request trigger                          | `Request`                            |
| HTTPReply / SOAPReply             | Response                                 | `Response`                           |
| HTTPRequest / RESTRequest         | HTTP                                     | `Http`                               |
| SOAPRequest                       | SOAP built-in / HTTP                     | `Http`                               |
| FileInput / FileOutput            | File System / SFTP / FTP / Blob          | `/serviceProviders/FileSystem`, `/serviceProviders/Sftp`, `/serviceProviders/Ftp`, `/serviceProviders/AzureBlob` |
| Database (SQL Server)             | SQL Server                               | `/serviceProviders/sql`              |
| Database (DB2)                    | IBM DB2                                  | `/serviceProviders/DB2`              |
| Database (Oracle)                 | Oracle Database                          | `/serviceProviders/oracledb`         |
| Database (PostgreSQL/MySQL/other) | JDBC                                     | `/serviceProviders/Jdbc`             |
| JMSInput / JMSOutput              | Service Bus or IBM MQ                    | `/serviceProviders/serviceBus`, `/serviceProviders/mq` |
| KafkaConsumer / KafkaProducer     | Confluent Kafka                          | `/serviceProviders/confluentKafka`   |
| EmailOutput                       | SMTP                                     | `/serviceProviders/Smtp`             |
| CICSRequest                       | IBM CICS Program Call                    | `/serviceProviders/cicsProgramCall`  |
| IMSRequest                        | IBM IMS Program Call                     | `/serviceProviders/imsProgramCall`   |
| SAPInput / SAPRequest             | SAP                                      | `/serviceProviders/sap`              |
| Compute / JavaCompute             | Expressions / .NET local function        | `InvokeFunction`                     |
| Mapping / XSLTransform            | Transform XML / Liquid                   | `Xslt` / `Liquid`                    |
| Validate                          | XML Validation                           | `XmlValidation`                      |
| Filter / Route / RouteToLabel     | Condition / Switch                       | `If` / `Switch`                      |
| TryCatch / Throw                  | Scope / Terminate                        | `Scope` / `Terminate`                |
| Subflow / CallableFlowInvoke      | Workflow                                 | `Workflow`                           |
| Scheduler / TimeoutNotification   | Recurrence                               | `Recurrence`                         |
| If / Terminate                    | Condition or Switch / Terminate          | `If` / `Switch` / `Terminate`        |
| Log / Log4j / Trace               | trackedProperties / Application Insights | —                                    |
| JSONata Mapping                   | Liquid / Compose                         | `Liquid` / `Compose`                 |
| AMQP Consumer / AMQP Producer     | Service Bus (AMQP 1.0)                   | `/serviceProviders/serviceBus`       |
| Change Data Capture               | SQL trigger / Event Hubs / Kafka         | `/serviceProviders/sql`, `/serviceProviders/eventHub` |
| ODMRules                          | HTTP to ODM REST / Rules Engine          | `Http`                               |
| SalesforceRequest                 | Salesforce (managed)                     | `salesforce`                         |
| Discovery connector nodes         | Application connector or HTTP            | see <a href="#discovery-connector-nodes">Discovery Connector Nodes</a> |

---

## Coverage Summary

- **Node coverage:** all 116 Toolbox and Connector nodes on the ACE 13 palette (ACE 12 plus Log4j, If, Terminate, JSONata Mapping, AMQP Consumer and AMQP Producer), the subflow Input/Output terminals, IIB 9/10 and WMB nodes removed since, and all 146 discovery-connector applications of ACE 12 and ACE 13. See <a href="#complete-node-reference-ibm-palette">Complete Node Reference</a> and <a href="#discovery-connector-nodes">Discovery Connector Nodes</a>.
- **Direct built-in equivalents:** MQ, HTTP, SOAP (request/response), REST, File System, SFTP, FTP, SQL Server, DB2, Oracle, JDBC databases, SMTP, Confluent Kafka, Service Bus (JMS, AMQP 1.0), Event Hubs, Blob Storage, Cosmos DB, CICS, IMS, SAP, XSLT, XML validation, routing, error scopes, subflows/callable flows, timers.
- **Managed connectors:** Salesforce, Office 365 Outlook, and 74 of the 146 discovery applications (20 of them Preview or Independent Publisher).
- **Convert (review required):** ESQL modules, graphical maps, JSONata (JSONata Mapping, If, discovery Map Inputs), JavaCompute / .NET Compute, DFDL/MRM message models, discovery-connector operations, BAR overrides and policies.
- **Gaps (design decision required):** TCP/IP nodes, MQ MFT / Connect:Direct, aggregation/collector/resequence state, coordinated (XA) transactions, MQ pub/sub topics, security PEP identity propagation, SHARED variables, ODM rules, KafkaRead, MQTT, CORBA, WebSphere Adapters (Siebel, PeopleSoft, JD Edwards), LoopBack, CDC for Db2/Oracle, the 72 discovery applications without a connector, removed nodes, user-defined nodes.
- **Runtime semantics:** effective configuration (promoted properties, user-defined properties, IBM defaults), compute mode, transactions, `PROPAGATE` and Environment state, ESQL NULL / path / cast / date-format rules, PASSTHRU result shapes, error-path handling, FlowOrder, EmailOutput precedence, file naming, archiving and append bytes, SOAP routing / version / faults, HTTP wildcard routing and error replies, integration services and their generated handlers, aggregation timeouts and correlation, asynchronous SOAP pairs, TCP/IP framing, JSON output (arrays, omitted nulls), on-demand `CREATE ... PARSE`, database-error throwing and generated keys, catch-path tree restoration, controlled timers, Collector defaults, model round trips, map indexes, XPath case mapping and decimal division, map database and custom-function calls, Java static helpers and LDAP, monitoring events, and the latent-defect parity policy — see <a href="#runtime-semantics-that-decide-parity">Runtime Semantics That Decide Parity</a>.

The discovery parser records each node's Logic Apps target in `iib.nodes[].logicApps` and every gap node in `iib.gaps` (both returned by `migration_getArtifactDetails`) — start from those and confirm with this skill and the reference workflows.
