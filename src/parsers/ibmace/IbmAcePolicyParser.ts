/**
 * IBM ACE Policy Parser
 *
 * Parses ACE policy documents (`.policyxml`), which replace IIB configurable
 * services. Each policy becomes an IR connection. Credential values are
 * masked and hardcoded secrets are reported by location only.
 *
 * @module parsers/ibmace/IbmAcePolicyParser
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AbstractParser, ParseErrorAccumulator } from '../AbstractParser';
import { ArtifactSummary, IArtifactParser } from '../IParser';
import { ParseErrorCodes, ParseOptions, ParserCapabilities, ProgressCallback } from '../types';
import { parseXml } from '../utils/xml';
import { IRConnection, IRDocument, IRGap } from '../../ir/types';
import type { ConnectionCategory, ConnectionType } from '../../ir/types/connections';
import type { ConfigRecord } from '../../ir/types/common';
import {
    MASKED_VALUE,
    buildIrDocument,
    childElements,
    createCredentialGap,
    isCredentialName,
    isHardcodedCredentialValue,
    localName as localNameOf,
    sanitizeId,
} from './IbmAceHelpers';
import type { IbmAceCredentialFinding, IbmAcePolicy, IbmAcePolicyExtension } from './types';

type ParseOpts = Required<Omit<ParseOptions, 'onProgress' | 'cancellationToken' | 'basePath'>> & {
    onProgress?: ProgressCallback;
    cancellationToken?: vscode.CancellationToken;
    basePath: string;
};

interface PolicyMapping {
    readonly type: ConnectionType;
    readonly category: ConnectionCategory;
    readonly connector: string;
    readonly connectionType: 'managed' | 'service-provider' | 'custom';
    readonly gapReason?: string;
}

/** Logic Apps target for each ACE policy type. */
const POLICY_MAPPINGS: Readonly<Record<string, PolicyMapping>> = {
    mqendpoint: {
        type: 'mq-series',
        category: 'messaging',
        connector: 'mq',
        connectionType: 'service-provider',
    },
    jdbcproviders: {
        type: 'sql-server',
        category: 'database',
        connector: 'sql',
        connectionType: 'service-provider',
    },
    odbc: {
        type: 'sql-server',
        category: 'database',
        connector: 'sql',
        connectionType: 'service-provider',
    },
    kafka: {
        type: 'kafka',
        category: 'messaging',
        connector: 'eventHub',
        connectionType: 'service-provider',
    },
    jmsproviders: {
        type: 'service-bus',
        category: 'messaging',
        connector: 'serviceBus',
        connectionType: 'service-provider',
    },
    smtp: { type: 'smtp', category: 'email', connector: 'smtp', connectionType: 'managed' },
    email: { type: 'smtp', category: 'email', connector: 'smtp', connectionType: 'managed' },
    ftpserver: {
        type: 'sftp',
        category: 'file',
        connector: 'sftp',
        connectionType: 'service-provider',
    },
    sftp: { type: 'sftp', category: 'file', connector: 'sftp', connectionType: 'service-provider' },
    sapconnection: {
        type: 'sap',
        category: 'erp',
        connector: 'sap',
        connectionType: 'service-provider',
    },
    httpconnector: { type: 'http', category: 'api', connector: 'http', connectionType: 'custom' },
    httpsconnector: { type: 'http', category: 'api', connector: 'http', connectionType: 'custom' },
    cics: {
        type: 'custom',
        category: 'custom',
        connector: 'cics',
        connectionType: 'service-provider',
        gapReason:
            'CICS integration requires the IBM CICS built-in connector and network line-of-sight to the mainframe.',
    },
    ims: {
        type: 'custom',
        category: 'custom',
        connector: 'ims',
        connectionType: 'service-provider',
        gapReason: 'IMS integration requires the IBM IMS built-in connector.',
    },
};

export class IbmAcePolicyParser extends AbstractParser implements IArtifactParser {
    readonly capabilities: ParserCapabilities = {
        platform: 'ibmace',
        fileExtensions: ['.policyxml'],
        fileTypes: ['policy'],
        supportsFolder: false,
        description: 'Parses IBM ACE policy documents into IR connections',
    };

    protected async doParse(
        inputPath: string,
        options: ParseOpts,
        errors: ParseErrorAccumulator
    ): Promise<IRDocument | null> {
        this.reportProgress(
            options.onProgress,
            1,
            2,
            `Reading policy: ${path.basename(inputPath)}`
        );
        const content = await this.readFile(inputPath, errors);
        if (content === null) {
            return null;
        }
        const policies = extractPolicies(inputPath, content);
        if (!policies) {
            errors.addError(ParseErrorCodes.INVALID_XML, 'Policy document is not valid XML', {
                filePath: inputPath,
            });
            return null;
        }
        this.reportProgress(options.onProgress, 2, 2, 'Converting policies to IR');
        return this.toIr(inputPath, policies.policies, policies.credentialFindings);
    }

    override async getArtifactSummary(filePath: string): Promise<ArtifactSummary> {
        const name = path.basename(filePath, path.extname(filePath));
        const content = await fs.promises.readFile(filePath, 'utf-8').catch(() => null);
        const result = content ? extractPolicies(filePath, content) : null;
        return {
            name,
            type: 'policy',
            elementCount: result?.policies.length ?? 0,
            description: result
                ? result.policies.map((p) => `${p.name} (${p.policyType})`).join(', ')
                : undefined,
        };
    }

    private toIr(
        filePath: string,
        policies: readonly IbmAcePolicy[],
        credentialFindings: readonly IbmAceCredentialFinding[]
    ): IRDocument {
        const artifactName = path.basename(filePath);
        const name = path.basename(filePath, path.extname(filePath));
        const policyProject = path.basename(path.dirname(filePath));

        const connections: IRConnection[] = policies.map((policy) => {
            const mapping = POLICY_MAPPINGS[policy.policyType.toLowerCase()];
            return {
                id: `conn-${sanitizeId(policyProject)}-${sanitizeId(policy.name)}`,
                name: policy.name,
                description: `ACE ${policy.policyType} policy {${policyProject}}:${policy.name}`,
                type: mapping?.type ?? 'custom',
                category: mapping?.category ?? 'custom',
                config: { ...policy.properties } as ConfigRecord,
                sourceMapping: {
                    ibmace: {
                        policyType: policy.policyType,
                        policyTemplate: policy.template ?? '',
                        policyReference: `{${policyProject}}:${policy.name}`,
                    },
                },
                targetMapping: {
                    connector: mapping?.connector ?? 'custom',
                    connectionType: mapping?.connectionType ?? 'custom',
                    gap: mapping === undefined || mapping.gapReason !== undefined,
                    gapReason:
                        mapping?.gapReason ??
                        (mapping
                            ? undefined
                            : `No direct Logic Apps connection for policy type "${policy.policyType}".`),
                },
            };
        });

        const gaps: IRGap[] = credentialFindings.map((finding, i) =>
            createCredentialGap(
                `gap-policy-${sanitizeId(name)}-credential-${i + 1}`,
                artifactName,
                finding.location,
                finding.property
            )
        );

        const extension: IbmAcePolicyExtension = {
            artifactKind: 'policy',
            policyProject,
            policies,
            credentialFindings,
        };

        return buildIrDocument({
            idPrefix: 'policy',
            name,
            filePath,
            artifactType: 'binding',
            fileType: 'policyxml',
            application: policyProject,
            platformVersion: 'ACE 11/12',
            complexityScore: policies.length * 2 + gaps.length * 5,
            notes: [
                `${policies.length} policy definition(s): ${policies.map((p) => p.policyType).join(', ')}`,
            ],
            extension,
            partial: { connections, gaps },
        });
    }
}

/** Extract the policies from a `.policyxml` document. */
export function extractPolicies(
    filePath: string,
    content: string
): { policies: IbmAcePolicy[]; credentialFindings: IbmAceCredentialFinding[] } | null {
    const doc = parseXml(content);
    if (!doc?.documentElement) {
        return null;
    }
    const root = doc.documentElement;
    const policyElements =
        localNameOf(root) === 'policy'
            ? [root]
            : childElements(root).filter((el) => localNameOf(el) === 'policy');

    const credentialFindings: IbmAceCredentialFinding[] = [];
    const policies = policyElements.map((el) => {
        const policyName =
            el.getAttribute('policyName') ||
            el.getAttribute('name') ||
            path.basename(filePath, '.policyxml');
        const policyType =
            el.getAttribute('policyType') || el.getAttribute('policyTemplate') || 'Unknown';
        const properties: Record<string, string> = {};
        for (const child of childElements(el)) {
            const propName = localNameOf(child);
            const value = (child.textContent ?? '').trim();
            if (isCredentialName(propName)) {
                if (isHardcodedCredentialValue(value)) {
                    credentialFindings.push({
                        filePath,
                        location: `policy ${policyName} property ${propName}`,
                        property: propName,
                    });
                }
                properties[propName] = value ? MASKED_VALUE : '';
            } else {
                properties[propName] = value;
            }
        }
        return {
            name: policyName,
            policyType,
            template: el.getAttribute('policyTemplate') || undefined,
            properties,
        };
    });

    return { policies, credentialFindings };
}
