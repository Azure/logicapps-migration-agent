/**
 * IIB / ACE ESQL Parser
 *
 * Extracts a structural summary from ESQL (`.esql`) files: broker schema,
 * COMPUTE/FILTER/DATABASE modules, functions, procedures, EXTERNAL
 * (BAR-overridable) and SHARED variables, and constructs that drive the
 * Logic Apps conversion choice (expressions vs. .NET local function).
 *
 * @module parsers/iib/IIBEsqlParser
 */

import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { AbstractParser, ParseErrorAccumulator } from '../AbstractParser';
import { IArtifactParser, ArtifactSummary } from '../IParser';
import { ParseOptions, ParserCapabilities, ParseErrorCodes, ProgressCallback } from '../types';
import { IRDocument, createEmptyIRDocument } from '../../ir/types';
import { IRGap } from '../../ir/types/advanced';
import { IIBEsqlFileModel, IIBEsqlModule } from './types';

/**
 * Parser for IIB/ACE `.esql` files.
 */
export class IIBEsqlParser extends AbstractParser implements IArtifactParser {
    readonly capabilities: ParserCapabilities = {
        platform: 'iib',
        fileExtensions: ['.esql'],
        fileTypes: ['esql'],
        supportsFolder: false,
        description:
            'Parses IBM IIB/ACE ESQL modules, routines, and conversion-relevant constructs',
    };

    override canParse(filePath: string): boolean {
        return path.extname(filePath).toLowerCase() === '.esql';
    }

    protected async doParse(
        inputPath: string,
        options: Required<Omit<ParseOptions, 'onProgress' | 'cancellationToken' | 'basePath'>> & {
            onProgress?: ProgressCallback;
            cancellationToken?: vscode.CancellationToken;
            basePath: string;
        },
        errors: ParseErrorAccumulator
    ): Promise<IRDocument | null> {
        this.reportProgress(options.onProgress, 1, 2, `Reading ESQL: ${path.basename(inputPath)}`);
        const content = await this.readFile(inputPath, errors);
        if (content === null) {
            return null;
        }

        if (this.isCancelled(options.cancellationToken)) {
            errors.addError(ParseErrorCodes.CANCELLED, 'Parse operation was cancelled');
            return null;
        }

        const model = IIBEsqlParser.analyze(path.basename(inputPath, '.esql'), content);
        if (
            model.modules.length === 0 &&
            model.functions.length === 0 &&
            model.procedures.length === 0
        ) {
            errors.addWarning(
                ParseErrorCodes.UNSUPPORTED_FORMAT,
                'ESQL file declares no modules, functions, or procedures',
                { filePath: inputPath }
            );
        }

        this.reportProgress(options.onProgress, 2, 2, 'Converting ESQL summary to IR');
        return this.toIr(inputPath, model);
    }

    override async getArtifactSummary(filePath: string): Promise<ArtifactSummary> {
        const content = await fs.promises.readFile(filePath, 'utf-8').catch(() => '');
        const model = IIBEsqlParser.analyze(path.basename(filePath, '.esql'), content);
        return {
            name: model.name,
            type: 'esql',
            elementCount: model.modules.length,
            references: model.modules.map((m) => m.name),
            description: `${model.modules.length} module(s), ${model.functions.length} function(s), ${model.procedures.length} procedure(s)`,
        };
    }

    /**
     * Analyze ESQL source text. Comments and string literals are removed
     * before counting constructs so that commented-out code is ignored.
     */
    static analyze(name: string, content: string): IIBEsqlFileModel {
        const code = IIBEsqlParser.stripCommentsAndStrings(content);
        const all = (re: RegExp) => Array.from(code.matchAll(re));
        const count = (re: RegExp) => all(re).length;
        const unique = (values: string[]) => Array.from(new Set(values));

        const schemaMatch = /\bBROKER\s+SCHEMA\s+([A-Za-z0-9_.]+)/i.exec(code);

        const modules: IIBEsqlModule[] = all(
            /\bCREATE\s+(?:(COMPUTE|FILTER|DATABASE)\s+)?MODULE\s+([A-Za-z0-9_]+)/gi
        ).map((m) => ({
            name: m[2],
            type: (m[1]?.toUpperCase() as IIBEsqlModule['type']) || 'OTHER',
        }));

        const pathImports = unique(
            all(/^\s*PATH\s+([A-Za-z0-9_.,\s]+);/gim).flatMap((m) =>
                m[1]
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean)
            )
        );

        return {
            name,
            brokerSchema: schemaMatch ? schemaMatch[1] : '',
            modules,
            functions: unique(all(/\bCREATE\s+FUNCTION\s+([A-Za-z0-9_]+)/gi).map((m) => m[1])),
            procedures: unique(all(/\bCREATE\s+PROCEDURE\s+([A-Za-z0-9_]+)/gi).map((m) => m[1])),
            externalVariables: unique(
                all(/\bDECLARE\s+([A-Za-z0-9_]+)\s+EXTERNAL\b/gi).map((m) => m[1])
            ),
            sharedVariables: unique(
                all(/\bDECLARE\s+([A-Za-z0-9_]+)\s+SHARED\b/gi).map((m) => m[1])
            ),
            pathImports,
            lineCount: content.split(/\r?\n/).length,
            features: {
                passthru: count(/\bPASSTHRU\b/gi),
                databaseStatements:
                    count(/\bINSERT\s+INTO\s+Database\./gi) +
                    count(/\bUPDATE\s+Database\./gi) +
                    count(/\bDELETE\s+FROM\s+Database\./gi) +
                    count(/\bFROM\s+Database\./gi),
                propagate: count(/\bPROPAGATE\b/gi),
                throwStatements: count(/\bTHROW\s+USER\s+EXCEPTION\b/gi),
                externalCalls: count(/\bLANGUAGE\s+(?:JAVA|\.NET|CLR)\b/gi),
                parseOrAsBitstream: count(/\bASBITSTREAM\s*\(/gi) + count(/\bPARSE\s*\(/gi),
                // Count loop openings only: `END WHILE` / `END REPEAT` / `END LOOP` close a loop.
                loops:
                    count(/(?<!\bEND\s+)\bWHILE\b/gi) +
                    count(/(?<!\bEND\s+)\bREPEAT\b/gi) +
                    count(/(?<!\bEND\s+)\bLOOP\b/gi) +
                    count(/\bFOR\s+[A-Za-z0-9_]+\s+AS\b/gi),
                cast: count(/\bCAST\s*\(/gi),
            },
        };
    }

    /**
     * Remove block/line comments and string-literal contents (keeping quotes).
     */
    static stripCommentsAndStrings(content: string): string {
        let out = '';
        let i = 0;
        while (i < content.length) {
            const ch = content[i];
            const next = content[i + 1];
            if (ch === '/' && next === '*') {
                const end = content.indexOf('*/', i + 2);
                i = end === -1 ? content.length : end + 2;
                out += ' ';
            } else if (ch === '-' && next === '-') {
                const end = content.indexOf('\n', i);
                i = end === -1 ? content.length : end;
            } else if (ch === "'") {
                let j = i + 1;
                while (j < content.length) {
                    if (content[j] === "'" && content[j + 1] === "'") {
                        j += 2;
                    } else if (content[j] === "'") {
                        break;
                    } else {
                        j++;
                    }
                }
                out += "''";
                i = j + 1;
            } else {
                out += ch;
                i++;
            }
        }
        return out;
    }

    private toIr(inputPath: string, model: IIBEsqlFileModel): IRDocument {
        const ir = createEmptyIRDocument(`iib-esql-${model.name}`, model.name, 'iib');
        const f = model.features;
        const needsLocalFunction =
            f.passthru > 0 ||
            f.loops > 2 ||
            f.parseOrAsBitstream > 0 ||
            f.externalCalls > 0 ||
            model.lineCount > 300;

        const gaps: IRGap[] = [];
        if (model.modules.length > 0) {
            gaps.push({
                id: `gap-iib-esql-${model.name}`,
                category: 'custom-code',
                severity: needsLocalFunction ? 'high' : 'medium',
                title: `ESQL modules in ${model.name}.esql`,
                description: needsLocalFunction
                    ? 'ESQL uses PASSTHRU / loops / PARSE / external calls or is large: port to a .NET 8 local function called with InvokeFunction.'
                    : 'Small ESQL logic: convert to workflow expressions, Compose, Condition, and Liquid where possible.',
                sourceFeature: {
                    platform: 'iib',
                    feature: 'ESQL',
                    artifacts: [model.name],
                },
                resolution: {
                    strategy: needsLocalFunction ? 'azure-function' : 'alternative',
                    pattern: needsLocalFunction
                        ? '.NET local function (InvokeFunction)'
                        : 'Workflow expressions / Compose / Liquid',
                },
                status: 'pending',
            });
        }
        if (model.sharedVariables.length > 0) {
            gaps.push({
                id: `gap-iib-esql-shared-${model.name}`,
                category: 'unsupported-feature',
                severity: 'medium',
                title: `SHARED variables in ${model.name}.esql`,
                description:
                    'SHARED variables are cached across flow instances. Workflows are stateless between runs: use Azure Cache for Redis, Table storage, or app settings.',
                sourceFeature: { platform: 'iib', feature: 'ESQL SHARED', artifacts: [model.name] },
                status: 'pending',
            });
        }

        return {
            ...ir,
            metadata: {
                ...ir.metadata,
                source: {
                    ...ir.metadata.source,
                    platform: 'iib',
                    application: model.brokerSchema,
                    artifact: {
                        ...ir.metadata.source.artifact,
                        name: model.name,
                        type: 'map',
                        filePath: inputPath,
                        fileType: 'esql',
                    },
                },
                migration: {
                    ...ir.metadata.migration,
                    complexity: needsLocalFunction
                        ? 'high'
                        : model.modules.length > 3
                          ? 'medium'
                          : 'low',
                    notes: [
                        `ESQL: ${model.modules.length} module(s), ${model.functions.length} function(s), ${model.procedures.length} procedure(s), ${model.lineCount} line(s).`,
                        model.externalVariables.length > 0
                            ? `EXTERNAL (BAR-overridable) variables -> workflow parameters/app settings: ${model.externalVariables.join(', ')}.`
                            : 'No EXTERNAL variables.',
                        `Recommended target: ${needsLocalFunction ? '.NET local function' : 'workflow expressions / Compose / Liquid'}.`,
                    ],
                },
            },
            gaps,
            extensions: {
                iib: {
                    artifactKind: 'esql',
                    sourceFile: path.basename(inputPath),
                    brokerSchema: model.brokerSchema,
                    modules: model.modules.map((m) => ({ name: m.name, type: m.type })),
                    functions: model.functions,
                    procedures: model.procedures,
                    externalVariables: model.externalVariables,
                    sharedVariables: model.sharedVariables,
                    pathImports: model.pathImports,
                    lineCount: model.lineCount,
                    features: { ...model.features },
                    recommendedTarget: needsLocalFunction ? 'dotnet-local-function' : 'expressions',
                },
            },
        } as unknown as IRDocument;
    }
}
