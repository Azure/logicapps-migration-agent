/**
 * IIB / ACE Policy Parser
 *
 * Parses ACE policy documents (`.policyxml`) into IR connections. Policy
 * connection IDs match the `policyUrl` references emitted by the message-flow
 * parser so flows and the policies they use are linked in discovery.
 *
 * @module parsers/iib/IIBPolicyParser
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { AbstractParser, ParseErrorAccumulator } from '../AbstractParser';
import { IArtifactParser } from '../IParser';
import { ParseOptions, ParserCapabilities, ParseErrorCodes, ProgressCallback } from '../types';
import { IRDocument, createEmptyIRDocument } from '../../ir/types';
import { getAllChildElements, parseXml } from '../utils/xml';

/** Setting names that hold credentials (masked before they reach the IR, cache, or prompts). */
const SECRET_SETTING_NAME =
    /password|passwd|passphrase|pwd|secret|token(?!url|uri|endpoint)|credential|connection[-_]?string|signature|key$/i;

/** Values that embed credentials, e.g. `Endpoint=…;SharedAccessKey=…` or a JDBC URL `;password=…`. */
const SECRET_SETTING_VALUE =
    /(?:^|[;&?\s])(?:password|pwd|secret|token|sharedaccesskey|accountkey|sig)\s*=/i;

/**
 * Logic Apps target for well-known ACE policy types.
 */
const POLICY_TARGETS: Record<string, { type: string; category: string; connector: string }> = {
    mqendpoint: { type: 'mq-series', category: 'messaging', connector: 'mq (IBM MQ built-in)' },
    mqttsubscribe: { type: 'custom', category: 'messaging', connector: 'Event Grid MQTT broker' },
    mqttpublish: { type: 'custom', category: 'messaging', connector: 'Event Grid MQTT broker' },
    jmsproviders: { type: 'service-bus', category: 'messaging', connector: 'serviceBus' },
    kafka: { type: 'kafka', category: 'messaging', connector: 'confluentKafka (or eventHub)' },
    jdbcproviders: { type: 'custom', category: 'database', connector: 'sql / jdbc / DB2 built-in' },
    odbc: { type: 'custom', category: 'database', connector: 'sql / jdbc / DB2 built-in' },
    emailserver: { type: 'smtp', category: 'email', connector: 'Smtp built-in' },
    ftpserver: { type: 'sftp', category: 'file', connector: 'Sftp / Ftp built-in' },
    sftp: { type: 'sftp', category: 'file', connector: 'Sftp built-in' },
    httpconnector: { type: 'http', category: 'api', connector: 'host.json / Request trigger' },
    httpsconnector: { type: 'http', category: 'api', connector: 'host.json / Request trigger' },
    sapconnection: { type: 'sap', category: 'erp', connector: 'sap built-in' },
    cicsconnection: { type: 'custom', category: 'custom', connector: 'CICS built-in' },
    securityprofiles: { type: 'custom', category: 'custom', connector: 'Easy Auth / APIM policy' },
    tcpipclient: { type: 'custom', category: 'custom', connector: 'Custom TCP bridge' },
    tcpipserver: { type: 'custom', category: 'custom', connector: 'Custom TCP bridge' },
    userdefined: {
        type: 'custom',
        category: 'custom',
        connector: 'parameters.json / app settings',
    },
};

/**
 * Parser for ACE `.policyxml` files.
 */
export class IIBPolicyParser extends AbstractParser implements IArtifactParser {
    readonly capabilities: ParserCapabilities = {
        platform: 'iib',
        fileExtensions: ['.policyxml'],
        fileTypes: ['policy'],
        supportsFolder: false,
        description: 'Parses IBM ACE policies into connection definitions',
    };

    override canParse(filePath: string): boolean {
        return path.extname(filePath).toLowerCase() === '.policyxml';
    }

    protected async doParse(
        inputPath: string,
        _options: Required<Omit<ParseOptions, 'onProgress' | 'cancellationToken' | 'basePath'>> & {
            onProgress?: ProgressCallback;
            cancellationToken?: vscode.CancellationToken;
            basePath: string;
        },
        errors: ParseErrorAccumulator
    ): Promise<IRDocument | null> {
        const content = await this.readFile(inputPath, errors);
        if (!content) {
            return null;
        }
        const doc = parseXml(content);
        if (!doc?.documentElement) {
            errors.addError(ParseErrorCodes.INVALID_XML, 'Policy file is not valid XML', {
                filePath: inputPath,
            });
            return null;
        }

        const name = path.basename(inputPath, path.extname(inputPath));
        const policies = Array.from(doc.getElementsByTagName('policy')).map((el) => {
            const settings: Record<string, string> = {};
            for (const child of getAllChildElements(el)) {
                const value = child.textContent?.trim() ?? '';
                const secret =
                    SECRET_SETTING_NAME.test(child.tagName) || SECRET_SETTING_VALUE.test(value);
                settings[child.tagName] = secret && value ? '***' : value;
            }
            return {
                policyType: el.getAttribute('policyType') || 'unknown',
                policyName: el.getAttribute('policyName') || name,
                policyTemplate: el.getAttribute('policyTemplate') || '',
                settings,
            };
        });

        const connections = policies.map((policy) => {
            const target = POLICY_TARGETS[policy.policyType.toLowerCase()] ?? {
                type: 'custom',
                category: 'custom',
                connector: 'Manual mapping required',
            };
            return {
                id: `iib-policy-${policy.policyName}`,
                name: policy.policyName,
                type: target.type,
                category: target.category,
                config: { policyType: policy.policyType, ...policy.settings },
                sourceMapping: {
                    iib: { policyType: policy.policyType, template: policy.policyTemplate },
                },
                targetMapping: { connector: target.connector, gap: target.type === 'custom' },
            };
        });

        // Distinct from the connection IDs (`iib-policy-<policyName>`) so the two never collide.
        const ir = createEmptyIRDocument(`iib-policyfile-${name}`, name, 'iib');
        return {
            ...ir,
            metadata: {
                ...ir.metadata,
                source: {
                    ...ir.metadata.source,
                    platform: 'iib',
                    platformVersion: 'ACE 11+',
                    // ACE policy project name = the folder that holds the .policyxml files.
                    application: path.basename(path.dirname(inputPath)),
                    artifact: {
                        ...ir.metadata.source.artifact,
                        name,
                        type: 'binding',
                        filePath: inputPath,
                        fileType: 'policyxml',
                    },
                },
                migration: {
                    ...ir.metadata.migration,
                    complexity: 'low',
                    notes: [
                        `ACE policy: ${policies.map((p) => `${p.policyName} (${p.policyType})`).join(', ') || 'none'}.`,
                        'Map to connections.json + app settings; keep secrets in Key Vault references.',
                    ],
                },
            },
            connections,
            extensions: {
                iib: {
                    artifactKind: 'policy',
                    sourceFile: path.basename(inputPath),
                    policies: policies.map((p) => ({
                        policyName: p.policyName,
                        policyType: p.policyType,
                        policyTemplate: p.policyTemplate,
                    })),
                },
            },
        } as unknown as IRDocument;
    }
}
