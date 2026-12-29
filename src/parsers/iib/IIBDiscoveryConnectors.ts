/**
 * IIB / ACE Discovery Connector Nodes
 *
 * App Connect Enterprise ships one `<Application> Input` (event) and/or
 * `<Application> Request` node per SaaS or enterprise application. They are
 * configured with the Connector Discovery wizard: the account credential is
 * stored in the ACE vault and the connection details in a policy project.
 *
 * In `.msgflow` files the nodes are stored as
 * `ComIbmApplicationConnectorRequest_<token>.msgnode` /
 * `ComIbmApplicationConnectorInput_<token>.msgnode` with
 * `applicationConnectorType="<token>"`. Older connector nodes use
 * `com_ibm_connector_<token>_ComIbm<Kind>.msgnode`. The palette name
 * (`Salesforce Input`, `ServiceNowRequest`) is accepted as well.
 *
 * Sources:
 * - IBM node lists ("Discovery connectors"):
 *   https://www.ibm.com/docs/en/app-connect/13.0.x?topic=development-built-in-nodes and
 *   https://www.ibm.com/docs/en/app-connect/12.0.x?topic=development-built-in-nodes
 * - Tokens: ACE 12.0.12 Toolkit connector node definitions and the IBM discovery
 *   tutorials (https://github.com/ot4i).
 * - Logic Apps connectors: https://learn.microsoft.com/connectors/ and
 *   https://learn.microsoft.com/azure/logic-apps/connectors/built-in/reference/
 *
 * @module parsers/iib/IIBDiscoveryConnectors
 */

import { ActionType } from '../../ir/types/actions';
import { ConnectionCategory, ConnectionType } from '../../ir/types/connections';
import { TriggerType } from '../../ir/types/triggers';

/**
 * Logic Apps target for one discovery-connector application.
 */
export interface IIBDiscoveryConnector {
    /** Application name as shown on the ACE palette (for example `ServiceNow`) */
    readonly app: string;
    /** IBM `applicationConnectorType` tokens and other known names for the application */
    readonly tokens?: readonly string[];
    /** IBM ships an `<Application> Input` (event) node as well as the Request node */
    readonly input?: boolean;
    /** Logic Apps connector: managed API name or built-in service provider id */
    readonly connector?: string;
    /** Logic Apps connector display name */
    readonly logicApps?: string;
    /** The Logic Apps connector has at least one trigger */
    readonly trigger?: boolean;
    /** Preview or Independent Publisher connector (not covered by vendor support) */
    readonly preview?: boolean;
    readonly category?: ConnectionCategory;
    readonly triggerType?: TriggerType;
    readonly actionType?: ActionType;
    readonly notes?: string;
}

/** A node type resolved to a discovery-connector application. */
export interface IIBDiscoveryMatch {
    readonly connector: IIBDiscoveryConnector;
    readonly kind: 'input' | 'request';
}

type Target = readonly [connector: string, logicApps: string, trigger: boolean];

type Options = Omit<
    IIBDiscoveryConnector,
    'app' | 'tokens' | 'connector' | 'logicApps' | 'trigger'
> & {
    readonly la?: Target;
};

const app = (
    name: string,
    tokens: readonly string[],
    options: Options = {}
): IIBDiscoveryConnector => {
    const { la, ...rest } = options;
    return {
        app: name,
        tokens,
        ...(la ? { connector: la[0], logicApps: la[1], trigger: la[2] } : {}),
        ...rest,
    };
};

/**
 * Discovery-connector applications in ACE 12 and ACE 13, with the matching Logic Apps
 * connector where Microsoft Learn documents one. Applications without a connector are
 * migrated with the HTTP action (or a custom connector) against the vendor REST API.
 */
export const IIB_DISCOVERY_CONNECTORS: readonly IIBDiscoveryConnector[] = [
    // Amazon Web Services
    app('Amazon Bedrock', ['amazonbedrock']),
    app('Amazon CloudWatch', ['amazoncloudwatch']),
    app('Amazon DynamoDB', ['amazondynamodb'], { category: 'database' }),
    app('Amazon EC2', ['amazonec2']),
    app('Amazon EventBridge', ['amazoneventbridge'], { input: true, category: 'messaging' }),
    app('Amazon Kinesis', ['amazonkinesis'], { category: 'messaging' }),
    app('Amazon RDS', ['amazonrds'], { category: 'database' }),
    app('Amazon S3', ['amazons3'], { la: ['amazons3', 'Amazon S3', true], category: 'storage' }),
    app('Amazon SageMaker', ['amazonsagemaker']),
    app('Amazon SES', ['amazonses'], { category: 'email' }),
    app('Amazon SNS', ['amazonsns'], { category: 'messaging' }),
    app('Amazon SQS', ['amazonsqs'], {
        input: true,
        la: ['amazonsqs', 'Amazon SQS', true],
        category: 'messaging',
    }),
    app('AWS Lambda', ['amazonlambda']),

    // A - H
    app('Anaplan', ['anaplan'], { category: 'erp' }),
    app('Apache Pulsar', ['apachepulsar'], { input: true, category: 'messaging' }),
    app('Asana', ['asana'], { input: true, la: ['asana', 'Asana', true] }),
    app('Astra DB', ['astradb', 'DataStax Astra DB'], { input: true, category: 'database' }),
    app('BambooHR', ['bamboohr'], { category: 'erp' }),
    app('Box', ['box'], { la: ['box', 'Box', true], category: 'storage' }),
    app('Calendly', ['calendly'], { la: ['calendlyv2', 'Calendly', true], preview: true }),
    app('ClickSend', ['clicksend'], { la: ['clicksendsms', 'ClickSend', true] }),
    app('CMIS', ['cmis'], { input: true, category: 'storage' }),
    app('Confluence', ['confluence'], { la: ['confluence', 'Confluence', false] }),
    app('Couchbase', ['couchbase'], { category: 'database' }),
    app('Coupa', ['coupa'], {
        input: true,
        la: ['coupaip', 'Coupa (Independent Publisher)', false],
        preview: true,
        category: 'erp',
    }),
    app('Crystal Ball', ['crystalball']),
    app('Databricks', ['databricks'], {
        input: true,
        la: ['databricksinc', 'Databricks', false],
        category: 'database',
        notes: 'The Databricks connector targets Databricks on AWS or GCP. Azure Databricks has no Logic Apps connector: call the Databricks REST API (Jobs, SQL Statement Execution) with HTTP.',
    }),
    app('Datadog', ['datadog'], { input: true }),
    app('DocuSign', ['docusign'], { la: ['docusign', 'Docusign', true] }),
    app('Dropbox', ['dropbox'], { la: ['dropbox', 'Dropbox', true], category: 'storage' }),
    app('Eventbrite', ['eventbrite'], { la: ['eventbrite', 'Eventbrite', true] }),
    app('Expensify', ['expensify'], { category: 'erp' }),
    app('Factorial HR', ['factorialhr'], { category: 'erp' }),
    app('flexEngage', ['flexengage']),
    app('Freshservice', ['freshservice'], {
        input: true,
        la: ['freshservice', 'Freshservice', true],
        preview: true,
    }),
    app('Front', ['front'], { input: true }),
    app('GitHub', ['github'], { input: true, la: ['github', 'GitHub', true] }),
    app('GitLab', ['gitlab'], {
        input: true,
        la: ['gitlabip', 'GitLab (Independent Publisher)', false],
        preview: true,
    }),
    app('Gmail', ['gmail'], { input: true, la: ['gmail', 'Gmail', true], category: 'email' }),
    app('Google Analytics', ['googleanalytics']),
    app('Google Universal Analytics', ['googleuniversalanalytics']),
    app('Google Calendar', ['googlecalendar'], {
        input: true,
        la: ['googlecalendar', 'Google Calendar', true],
    }),
    app('Google Chat', ['googlechat']),
    app('Google Cloud BigQuery', ['googlebigquery'], {
        la: ['googlebigqueryip', 'Google BigQuery (Independent Publisher)', false],
        preview: true,
        category: 'database',
    }),
    app('Google Cloud PubSub', ['googlepubsub'], { input: true, category: 'messaging' }),
    app('Google Cloud Storage', ['googlecloudstorage'], { category: 'storage' }),
    app('Google Contacts', ['googlecontacts'], { la: ['googlecontacts', 'Google Contacts', true] }),
    app('Google Drive', ['googledrive'], {
        la: ['googledrive', 'Google Drive', false],
        category: 'storage',
    }),
    app('Google Gemini', ['googlegemini'], {
        la: ['googlegemini', 'Google Gemini (Independent Publisher)', false],
        preview: true,
    }),
    app('Google Groups', ['googlegroups']),
    app('Google Sheets', ['googlesheet'], {
        input: true,
        la: ['googlesheet', 'Google Sheets', false],
    }),
    app('Google Tasks', ['googletasks'], { la: ['googletasks', 'Google Tasks', true] }),
    app('Google Translate', ['googletranslate'], {
        la: ['googlecloudtranslaip', 'Google Cloud Translation (Independent Publisher)', false],
        preview: true,
    }),
    app('Greenhouse', ['greenhouse'], { input: true, category: 'erp' }),
    app('HashiCorp Vault', ['hashicorpvault', 'ibmvault', 'HashiCorp Vault (IBM Vault)'], {
        input: true,
        notes: 'Secrets move to Azure Key Vault (Key Vault built-in connector or Key Vault references in app settings).',
    }),
    app('HubSpot CRM', ['hubspotcrm'], {
        la: ['hubspotcrmv2', 'HubSpot CRM V2 (Independent Publisher)', false],
        preview: true,
        category: 'crm',
    }),
    app('HubSpot Marketing', ['hubspotmarketing'], {
        input: true,
        la: ['hubspotmarketingv2', 'HubSpot Marketing V2 (Independent Publisher)', false],
        preview: true,
        category: 'crm',
    }),
    app('Hugging Face', ['huggingface'], {
        la: ['huggingfaceip', 'Hugging Face (Independent Publisher)', false],
        preview: true,
    }),
    app('Hunter', ['hunter'], {
        la: ['hunterip', 'Hunter (Independent Publisher)', false],
        preview: true,
    }),

    // IBM
    app('IBM Aspera', ['ibmaspera'], { category: 'file' }),
    app('IBM Cloudant', ['cloudantdb'], { category: 'database' }),
    app('IBM Cloud Object Storage S3', ['ibmcoss3'], {
        category: 'storage',
        notes: 'S3-compatible API: call it with HTTP (HMAC signature), or move the data to Azure Blob Storage.',
    }),
    app('IBM Engineering Workflow Management', ['ibmewm'], { input: true }),
    app('IBM FileNet Content Manager', ['filenet'], { category: 'storage' }),
    app('IBM Food Trust', ['ift']),
    app('IBM Maximo', ['maximo']),
    app('IBM Maximo Real Estate and Facilities', ['ibmmaximorealestate', 'IBM TRIRIGA']),
    app('IBM OpenPages with Watson', ['ibmopenpages', 'openpages'], { input: true }),
    app('IBM Planning Analytics', ['ibmplanninganalytics']),
    app('IBM Sterling Intelligent Promising', [
        'ibmsterlingiv',
        'IBM Sterling Inventory Visibility',
    ]),
    app('IBM Supply Chain Intelligence Suite', ['ibmsterlingsci']),
    app('IBM Targetprocess', ['ibmtargetprocess']),
    app('IBM Watson Discovery', ['watsondiscovery']),
    app('IBM watsonx.ai', ['ibmwatsonxai']),
    app('IBM z/OS Connect', ['ibmzosconnect'], {
        notes: 'z/OS Connect exposes CICS, IMS and Db2 assets as REST APIs: call the API with HTTP, or use the IBM CICS / IMS Program Call built-in connectors.',
    }),
    app('The Weather Company', ['ibmtwc', 'IBM Weather Company Data']),

    // I - M
    app('Infobip', ['infobip'], { la: ['infobip', 'Infobip', true] }),
    app('Insightly', ['insightly'], {
        input: true,
        la: ['insightly', 'Insightly', true],
        preview: true,
        category: 'crm',
    }),
    app('Jenkins', ['jenkins']),
    app('Jira', ['jira'], { input: true, la: ['jira', 'Jira', true] }),
    app('LDAP', ['ldap'], {
        input: true,
        notes: 'Microsoft Entra ID identities: Microsoft Entra ID connector or Microsoft Graph. On-premises directories: an LDAP client in a local function.',
    }),
    app('Magento', ['magento', 'Adobe Commerce']),
    app('MailChimp', ['mailchimp'], {
        input: true,
        la: ['mailchimp', 'MailChimp', true],
        category: 'crm',
    }),
    app('Marketo', ['marketo'], {
        la: ['marketo', 'Marketo', false],
        preview: true,
        category: 'crm',
    }),

    // Microsoft
    app('Microsoft Active Directory', ['msad'], {
        input: true,
        notes: 'No connector for on-premises Active Directory: use Microsoft Entra ID / Microsoft Graph for synchronized identities, or an LDAP client in a local function.',
    }),
    app('Microsoft Azure Blob Storage', ['azureblobstorage'], {
        la: ['/serviceProviders/AzureBlob', 'Azure Blob Storage', true],
        category: 'storage',
    }),
    app('Microsoft Azure Cosmos DB', ['azurecosmosdb'], {
        la: ['/serviceProviders/AzureCosmosDB', 'Azure Cosmos DB', true],
        triggerType: 'database',
        actionType: 'database-execute',
        category: 'database',
    }),
    app('Microsoft Azure Data Factory', ['azuredatafactory'], {
        input: true,
        la: ['azuredatafactory', 'Azure Data Factory', false],
    }),
    app('Microsoft Azure Data Lake Storage', ['azuredatalakestorage'], {
        la: ['azureblob', 'Azure Blob Storage', true],
        category: 'storage',
        notes: 'ADLS Gen2 accounts are reached through the Azure Blob Storage connector (multi-protocol access).',
    }),
    app('Microsoft Azure DevOps', ['azuredevops'], {
        input: true,
        la: ['visualstudioteamservices', 'Azure DevOps', true],
    }),
    app('Microsoft Azure Event Hubs', ['azureeventhubs'], {
        input: true,
        la: ['/serviceProviders/eventHub', 'Azure Event Hubs', true],
        triggerType: 'event-hub',
        actionType: 'queue-send',
        category: 'messaging',
    }),
    app('Microsoft Azure OpenAI', ['azureopenai'], {
        la: ['/serviceProviders/OpenAI', 'Azure OpenAI', false],
    }),
    app('Microsoft Azure Service Bus', ['azureservicebus'], {
        input: true,
        la: ['/serviceProviders/serviceBus', 'Azure Service Bus', true],
        triggerType: 'service-bus',
        actionType: 'queue-send',
        category: 'messaging',
    }),
    app('Microsoft Azure Synapse Analytics', ['azuresynapseanalytics'], {
        la: ['sqldw', 'Azure SQL Data Warehouse', false],
        actionType: 'database-query',
        category: 'database',
    }),
    app('Microsoft Dynamics 365 for Finance and Operations', ['msdynamicsfando'], {
        la: ['dynamicsax', 'Fin & Ops Apps (Dynamics 365)', true],
        actionType: 'dynamics-operation',
        category: 'erp',
    }),
    app('Microsoft Dynamics 365 for Sales', ['msdynamicscrmrest'], {
        input: true,
        la: ['commondataservice', 'Microsoft Dataverse', true],
        actionType: 'dynamics-operation',
        category: 'crm',
    }),
    app('Microsoft Entra ID', ['azuread', 'Microsoft Azure Active Directory'], {
        input: true,
        la: ['azuread', 'Microsoft Entra ID', false],
    }),
    app('Microsoft Excel Online', ['msexcel'], {
        input: true,
        la: ['excelonlinebusiness', 'Excel Online (Business)', false],
    }),
    app('Microsoft Exchange', ['msexchange'], {
        input: true,
        la: ['office365', 'Office 365 Outlook', true],
        category: 'email',
        notes: 'Office 365 Outlook covers Exchange Online mailboxes; on-premises Exchange needs EWS or Microsoft Graph through HTTP.',
    }),
    app('Microsoft OneDrive for Business', ['msonedrive'], {
        la: ['onedriveforbusiness', 'OneDrive for Business', true],
        category: 'storage',
    }),
    app('Microsoft OneNote', ['msonenote'], { la: ['onenote', 'OneNote (Business)', true] }),
    app('Microsoft Power BI', ['mspowerbi'], { la: ['powerbi', 'Power BI', true] }),
    app('Microsoft SharePoint', ['mssharepoint'], {
        input: true,
        la: ['sharepointonline', 'SharePoint', true],
        category: 'storage',
    }),
    app('Microsoft Teams', ['msteams'], { input: true, la: ['teams', 'Microsoft Teams', true] }),
    app('Microsoft To Do', ['mstodo'], { la: ['todo', 'Microsoft To-Do (Business)', true] }),
    app('Microsoft Viva Engage', ['yammer'], { input: true, la: ['yammer', 'Viva Engage', true] }),

    // M - R
    app('Milvus', ['milvus'], { category: 'database' }),
    app('monday.com', ['mondaydotcom'], { input: true, la: ['monday', 'monday', true] }),
    app('New Relic', ['newrelic'], { input: true }),
    app('Oracle E-Business Suite', ['oracleebs'], { category: 'erp' }),
    app('Oracle Human Capital Management', ['oraclehcm'], { input: true, category: 'erp' }),
    app('Pinecone Vector Database', ['pineconedb', 'Pinecone'], {
        la: ['pineconeip', 'Pinecone', false],
        preview: true,
        category: 'database',
    }),
    app('Qdrant', ['qdrant'], {
        la: ['qdrant', 'Qdrant (Independent Publisher)', false],
        preview: true,
        category: 'database',
    }),
    app('Redis', ['redis'], {
        category: 'database',
        notes: 'No connector for Redis / Azure Cache for Redis: use a Redis client in a local function or an Azure Function.',
    }),

    // Salesforce and SAP
    app('Salesforce', ['salesforce'], {
        input: true,
        la: ['salesforce', 'Salesforce', true],
        actionType: 'salesforce-operation',
        category: 'crm',
    }),
    app('Salesforce Account Engagement', ['salesforceae', 'Pardot'], { category: 'crm' }),
    app('Salesforce Commerce Cloud Digital Data', ['sfcommerceclouddata'], {
        input: true,
        category: 'crm',
    }),
    app('Salesforce Marketing Cloud', ['salesforcemc'], { category: 'crm' }),
    app('Salesloft', ['salesloft'], { input: true, category: 'crm' }),
    app('SAP Ariba', ['sapariba'], { category: 'erp' }),
    app('SAP Commerce Cloud', ['sapcommercecloud'], { category: 'erp' }),
    app('SAP OData', ['sapodata'], { la: ['sapodata', 'SAP OData', false], category: 'erp' }),
    app('SAP S/4HANA', ['saps4hana'], {
        input: true,
        la: ['/serviceProviders/sap', 'SAP', true],
        actionType: 'sap-call',
        category: 'erp',
        notes: 'RFC, BAPI and IDoc through the SAP built-in connector; OData services through the SAP OData connector.',
    }),
    app('SAP SuccessFactors', ['sapsuccessfactors'], {
        input: true,
        la: ['successfactorsgatewa', 'Successfactors Gateway (Independent Publisher)', false],
        preview: true,
        category: 'erp',
    }),

    // S - Z
    app('ServiceNow', ['servicenow'], { input: true, la: ['service-now', 'ServiceNow', false] }),
    app('Shopify', ['shopify'], {
        input: true,
        la: ['shopifyip', 'Shopify (Independent Publisher)', false],
        preview: true,
    }),
    app('Slack', ['slack'], { la: ['slack', 'Slack', true] }),
    app('Snowflake', ['snowflake'], {
        la: ['snowflakev2', 'Snowflake', false],
        category: 'database',
    }),
    app('Splunk', ['splunk']),
    app('Square', ['square'], {
        la: ['squarepaymentsip', 'Square Payments (Independent Publisher)', false],
        preview: true,
    }),
    app('SurveyMonkey', ['surveymonkey'], {
        input: true,
        la: ['surveymonkey', 'SurveyMonkey', true],
    }),
    app('Toggl Track', ['toggltrack'], {
        input: true,
        la: ['toggltrack', 'Toggl Track (Independent Publisher)', true],
        preview: true,
    }),
    app('Trello', ['trello'], { la: ['trello', 'Trello', true] }),
    app('Twilio', ['twilio'], { la: ['twilio', 'Twilio', false] }),
    app('UKG', ['kronos', 'UKG Pro'], {
        la: ['ukgprohcm', 'UKG Pro HCM', false],
        preview: true,
        category: 'erp',
    }),
    app('Vespa', ['vespa'], { category: 'database' }),
    app('WordPress', ['wordpress'], { la: ['wordpress', 'WordPress', true] }),
    app('Workday', ['workday'], {
        la: ['workdaysoap', 'Workday', false],
        category: 'erp',
        notes: 'The Workday HCM (Preview) connector (workdayhcm) has an employee added-or-updated trigger.',
    }),
    app('Wrike', ['wrike'], { input: true }),
    app('Wufoo', ['wufoo'], { input: true }),
    app('Yapily', ['yapily']),
    app('Zendesk Service', ['zendeskservice', 'Zendesk'], {
        input: true,
        la: ['zendesk', 'Zendesk', true],
    }),
    app('Zoho Books', ['zohobooks'], { input: true, category: 'erp' }),
    app('Zoho CRM', ['zohocrm'], { input: true, category: 'crm' }),
    app('Zoho Inventory', ['zohoinventory'], { category: 'erp' }),
    app('Zoho Recruit', ['zohorecruit'], { input: true, category: 'erp' }),
];

/** Lower-case alphanumeric key (`monday.com` -> `mondaycom`). */
export function discoveryKey(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Vendor prefixes that IBM sometimes drops from node names (`Cloudant Request`). */
const VENDOR_PREFIXES = ['microsoftazure', 'microsoft', 'amazon', 'aws', 'apache', 'ibm', 'the'];

const KEYS: ReadonlyMap<string, IIBDiscoveryConnector> = (() => {
    const map = new Map<string, IIBDiscoveryConnector>();
    const put = (key: string, entry: IIBDiscoveryConnector) => {
        if (key && !map.has(key)) {
            map.set(key, entry);
        }
    };
    for (const entry of IIB_DISCOVERY_CONNECTORS) {
        const name = discoveryKey(entry.app);
        put(name, entry);
        for (const token of entry.tokens ?? []) {
            put(discoveryKey(token), entry);
        }
        for (const prefix of VENDOR_PREFIXES) {
            const rest = name.startsWith(prefix) ? name.slice(prefix.length) : '';
            if (rest.length >= 4) {
                put(rest, entry);
                if (prefix.startsWith('microsoft')) {
                    put(`ms${rest}`, entry);
                }
            }
        }
    }
    return map;
})();

/**
 * Resolve a discovery-connector node type (`ApplicationConnectorRequest_servicenow`,
 * `com_ibm_connector_salesforce_ComIbmInput`, `SalesforceInput`, `Microsoft Teams Request`).
 */
export function lookupDiscoveryConnector(nodeType: string): IIBDiscoveryMatch | undefined {
    const type = nodeType.replace(/\.msgnode$/i, '').replace(/^ComIbm/, '');
    let key: string | undefined;
    let kind: 'input' | 'request' | undefined;

    const discovery = /^ApplicationConnector(Input|Request)_?(.+)$/i.exec(type);
    const connectorNode = /^com_ibm_connector_(.+?)_ComIbm(EventInput|Input|Request|Output)$/i.exec(
        type
    );
    if (discovery) {
        key = discoveryKey(discovery[2]);
        kind = discovery[1].toLowerCase() === 'input' ? 'input' : 'request';
    } else if (connectorNode) {
        key = discoveryKey(connectorNode[1]);
        kind = /input$/i.test(connectorNode[2]) ? 'input' : 'request';
    } else {
        const palette = /^(.+?)(input|request)$/.exec(discoveryKey(type).replace(/node$/, ''));
        if (palette) {
            key = palette[1];
            kind = palette[2] === 'input' ? 'input' : 'request';
        }
    }

    const connector = key ? KEYS.get(key) : undefined;
    return connector && kind ? { connector, kind } : undefined;
}

const CONNECTION_TYPES: Readonly<Record<string, ConnectionType>> = {
    salesforce: 'salesforce',
    commondataservice: 'dynamics365',
    dynamicsax: 'dynamics365',
    sharepointonline: 'sharepoint',
    teams: 'teams',
    office365: 'office365-email',
    sapodata: 'odata',
    azureblob: 'storage-blob',
    sqldw: 'sql-server',
    '/serviceProviders/sap': 'sap',
    '/serviceProviders/AzureBlob': 'storage-blob',
    '/serviceProviders/serviceBus': 'service-bus',
    '/serviceProviders/eventHub': 'event-hub',
    '/serviceProviders/AzureCosmosDB': 'cosmos-db',
    '/serviceProviders/sql': 'sql-server',
};

/**
 * IR connection type for a SaaS / discovery connector target. Applications without a
 * Logic Apps connector are reached over their REST API.
 */
export function discoveryConnectionType(connector?: string): ConnectionType {
    if (!connector) {
        return 'rest';
    }
    return CONNECTION_TYPES[connector] ?? 'custom';
}
