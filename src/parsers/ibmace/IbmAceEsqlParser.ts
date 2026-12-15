/**
 * IBM ACE ESQL Parser
 *
 * Parses `.esql` source files: broker schema, PATH, modules, routines and
 * the constructs that drive migration effort (dynamic SQL, THROW, handlers,
 * PROPAGATE, EXTERNAL/SHARED variables, database table references and
 * hardcoded credentials).
 *
 * @module parsers/ibmace/IbmAceEsqlParser
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AbstractParser, ParseErrorAccumulator } from '../AbstractParser';
import { ArtifactSummary, IArtifactParser } from '../IParser';
import { ParseOptions, ParserCapabilities, ProgressCallback } from '../types';
import { IRDocument, IRGap } from '../../ir/types';
import {
    buildIrDocument,
    createCredentialGap,
    createGap,
    isCredentialName,
    isHardcodedCredentialValue,
    lineAt,
    sanitizeId,
} from './IbmAceHelpers';
import type {
    IbmAceCredentialFinding,
    IbmAceEsqlExtension,
    IbmAceEsqlModule,
    IbmAceEsqlRoutine,
    IbmAceEsqlStatement,
} from './types';

type ParseOpts = Required<Omit<ParseOptions, 'onProgress' | 'cancellationToken' | 'basePath'>> & {
    onProgress?: ProgressCallback;
    cancellationToken?: vscode.CancellationToken;
    basePath: string;
};

const MAX_STATEMENT_TEXT = 160;

export class IbmAceEsqlParser extends AbstractParser implements IArtifactParser {
    readonly capabilities: ParserCapabilities = {
        platform: 'ibmace',
        fileExtensions: ['.esql'],
        fileTypes: ['esql'],
        supportsFolder: false,
        description: 'Parses IBM ACE/IIB ESQL modules and routines into IR',
    };

    protected async doParse(
        inputPath: string,
        options: ParseOpts,
        errors: ParseErrorAccumulator
    ): Promise<IRDocument | null> {
        this.reportProgress(options.onProgress, 1, 2, `Reading ESQL: ${path.basename(inputPath)}`);
        const content = await this.readFile(inputPath, errors);
        if (content === null) {
            return null;
        }
        this.reportProgress(options.onProgress, 2, 2, 'Analyzing ESQL');
        return this.toIr(inputPath, analyzeEsql(inputPath, content));
    }

    override async getArtifactSummary(filePath: string): Promise<ArtifactSummary> {
        const name = path.basename(filePath, path.extname(filePath));
        const content = await fs.promises.readFile(filePath, 'utf-8').catch(() => null);
        if (content === null) {
            return { name, type: 'esql' };
        }
        const ext = analyzeEsql(filePath, content);
        return {
            name,
            type: 'esql',
            elementCount: ext.modules.length + ext.routines.length,
            description: `${ext.modules.length} module(s), ${ext.routines.length} routine(s), ${ext.lineCount} line(s)`,
        };
    }

    private toIr(filePath: string, ext: IbmAceEsqlExtension): IRDocument {
        const artifactName = path.basename(filePath);
        const name = path.basename(filePath, path.extname(filePath));
        const fileId = sanitizeId(name);
        const gaps: IRGap[] = [];

        if (ext.dynamicSql.length > 0) {
            gaps.push(
                createGap({
                    id: `gap-esql-${fileId}-dynamic-sql`,
                    category: 'complex-logic',
                    severity: 'high',
                    title: 'Dynamic SQL (PASSTHRU/EVAL)',
                    description: `Dynamic statements at line(s) ${ext.dynamicSql.map((s) => s.line).join(', ')} build SQL or ESQL at runtime. This is a mandatory migration blocker.`,
                    feature: 'PASSTHRU/EVAL',
                    artifacts: [artifactName],
                    resolution:
                        'Replace with parameterised SQL (stored procedure or SQL connector query) after review.',
                })
            );
        }
        const external = ext.routines.filter((r) => r.language);
        if (external.length > 0) {
            gaps.push(
                createGap({
                    id: `gap-esql-${fileId}-external-routines`,
                    category: 'custom-code',
                    severity: 'medium',
                    title: 'External language routines',
                    description: `Routine(s) ${external.map((r) => `${r.name} (${r.language})`).join(', ')} call Java, .NET or database code.`,
                    feature: 'LANGUAGE EXTERNAL',
                    artifacts: [artifactName],
                    resolution:
                        'Port the called code to a .NET local function or Azure Function, or call the stored procedure via the SQL connector.',
                })
            );
        }
        if (ext.sharedVariables.length > 0) {
            gaps.push(
                createGap({
                    id: `gap-esql-${fileId}-shared-state`,
                    category: 'other',
                    severity: 'medium',
                    title: 'SHARED variables (cross-message state)',
                    description: `SHARED variable(s) ${ext.sharedVariables.join(', ')} hold state across messages, which stateless workflows do not provide.`,
                    feature: 'SHARED',
                    artifacts: [artifactName],
                    resolution:
                        'Use an external cache (Azure Cache for Redis), Table Storage or app settings.',
                    strategy: 'alternative',
                })
            );
        }
        ext.credentialFindings.forEach((finding, i) => {
            gaps.push(
                createCredentialGap(
                    `gap-esql-${fileId}-credential-${i + 1}`,
                    artifactName,
                    finding.location,
                    finding.property
                )
            );
        });

        const score =
            ext.lineCount / 20 +
            ext.modules.length * 2 +
            ext.routines.length +
            ext.dynamicSql.length * 10 +
            ext.handlers.length * 2 +
            ext.propagates.length * 2 +
            external.length * 5 +
            ext.databaseTables.length;

        return buildIrDocument({
            idPrefix: 'esql',
            name,
            filePath,
            artifactType: 'map',
            fileType: 'esql',
            complexityScore: score,
            notes: [
                `ESQL ${ext.schema ? `schema ${ext.schema}` : 'default schema'}, ${ext.lineCount} line(s)`,
                `${ext.modules.length} module(s): ${ext.modules.map((m) => `${m.name} (${m.moduleType})`).join(', ') || 'none'}`,
                `${ext.routines.length} routine(s), ${ext.dynamicSql.length} dynamic SQL statement(s)`,
            ],
            extension: ext,
            partial: { gaps },
        });
    }
}

/**
 * Analyse ESQL text. Comments and string literals are masked (preserving
 * offsets and line breaks) before structural matching.
 */
export function analyzeEsql(filePath: string, content: string): IbmAceEsqlExtension {
    const masked = maskCommentsAndStrings(content);
    const lines = content.split(/\r?\n/);

    const schema = /^\s*BROKER\s+SCHEMA\s+([\w.]+)/im.exec(masked)?.[1] ?? '';
    const pathMatch = /^\s*PATH\s+([\w.,\s]+?);/im.exec(masked);
    const esqlPath = pathMatch?.[1]
        ? pathMatch[1]
              .split(',')
              .map((p) => p.trim())
              .filter(Boolean)
        : [];

    // Modules
    const modules: {
        name: string;
        moduleType: IbmAceEsqlModule['moduleType'];
        start: number;
        end: number;
    }[] = [];
    const moduleRe = /\bCREATE\s+(?:(COMPUTE|FILTER|DATABASE)\s+)?MODULE\s+(\w+)/gi;
    for (let m = moduleRe.exec(masked); m; m = moduleRe.exec(masked)) {
        const endRe = /\bEND\s+MODULE\b/gi;
        endRe.lastIndex = m.index;
        const end = endRe.exec(masked);
        modules.push({
            name: m[2] as string,
            moduleType: (m[1]?.toLowerCase() as IbmAceEsqlModule['moduleType']) ?? 'other',
            start: m.index,
            end: end ? end.index + end[0].length : masked.length,
        });
    }
    const moduleAt = (offset: number): string | undefined =>
        modules.find((mod) => offset >= mod.start && offset <= mod.end)?.name;

    // Routines
    const routines: IbmAceEsqlRoutine[] = [];
    const routineRe = /\bCREATE\s+(FUNCTION|PROCEDURE)\s+(\w+)\s*\(/gi;
    for (let m = routineRe.exec(masked); m; m = routineRe.exec(masked)) {
        const startLine = lineAt(masked, m.index);
        const rest = masked.slice(m.index);
        // An external routine ends at its EXTERNAL NAME clause; others at the
        // next routine/module boundary.
        const header = /^[\s\S]*?(?:\bBEGIN\b|;)/i.exec(rest)?.[0] ?? '';
        const language = /\bLANGUAGE\s+(JAVA|DATABASE|\.NET|CLR)\b/i
            .exec(header)?.[1]
            ?.toUpperCase();
        const nextBoundary =
            /\b(?:CREATE\s+(?:FUNCTION|PROCEDURE|(?:COMPUTE\s+|FILTER\s+|DATABASE\s+)?MODULE)|END\s+MODULE)\b/gi;
        nextBoundary.lastIndex = m[0].length;
        const next = nextBoundary.exec(rest);
        const endOffset = m.index + (next ? next.index : rest.length);
        routines.push({
            name: m[2] as string,
            kind: (m[1] as string).toLowerCase() as IbmAceEsqlRoutine['kind'],
            module: moduleAt(m.index),
            startLine,
            lineCount: Math.max(1, lineAt(masked, endOffset) - startLine),
            language,
        });
    }

    const statements = (re: RegExp): IbmAceEsqlStatement[] => {
        const result: IbmAceEsqlStatement[] = [];
        for (let m = re.exec(masked); m; m = re.exec(masked)) {
            const line = lineAt(masked, m.index);
            result.push({
                line,
                text: (lines[line - 1] ?? '').trim().slice(0, MAX_STATEMENT_TEXT),
            });
        }
        return result;
    };

    const dynamicSql = statements(/\b(?:PASSTHRU|EVAL)\s*\(/gi);
    const throws = statements(/\bTHROW\s+USER\s+EXCEPTION\b/gi);
    const handlers = statements(/\bDECLARE\s+(?:CONTINUE|EXIT)\s+HANDLER\b/gi);
    const propagates = statements(/\bPROPAGATE\b/gi);

    const declared = (keyword: string): string[] => {
        const re = new RegExp(`\\bDECLARE\\s+(\\w+)\\s+${keyword}\\b`, 'gi');
        const names = new Set<string>();
        for (let m = re.exec(masked); m; m = re.exec(masked)) {
            names.add(m[1] as string);
        }
        return [...names];
    };

    const tables = new Set<string>();
    const tableRe = /\bDatabase\s*\.\s*((?:\{[^}]*\}|\w+)(?:\s*\.\s*(?:\{[^}]*\}|\w+)){0,2})/gi;
    for (let m = tableRe.exec(masked); m; m = tableRe.exec(masked)) {
        tables.add((m[1] as string).replace(/\s+/g, ''));
    }

    // Credential literals: DECLARE password ... 'literal' / SET x.password = 'literal'
    const credentialFindings: IbmAceCredentialFinding[] = [];
    const credRe = /\b(?:DECLARE\s+(\w+)\b[^;]*?|SET\s+[\w.{}"[\]]*?\.?(\w+)\s*=\s*)'([^']*)'/gi;
    for (let m = credRe.exec(content); m; m = credRe.exec(content)) {
        const varName = (m[1] ?? m[2]) as string;
        if (masked.slice(m.index, m.index + 3) !== content.slice(m.index, m.index + 3)) {
            continue; // match starts inside a comment or string
        }
        if (isCredentialName(varName) && isHardcodedCredentialValue(m[3])) {
            credentialFindings.push({
                filePath,
                location: `${path.basename(filePath)} line ${lineAt(content, m.index)}`,
                property: varName,
            });
        }
    }

    return {
        artifactKind: 'esql',
        schema,
        path: esqlPath,
        lineCount: lines.length,
        modules: modules.map((mod) => {
            const startLine = lineAt(masked, mod.start);
            return {
                name: mod.name,
                moduleType: mod.moduleType,
                startLine,
                lineCount: Math.max(1, lineAt(masked, mod.end) - startLine + 1),
                routines: routines.filter((r) => r.module === mod.name).map((r) => r.name),
            };
        }),
        routines,
        dynamicSql,
        throws,
        handlers,
        propagates,
        externalVariables: declared('EXTERNAL'),
        sharedVariables: declared('SHARED'),
        databaseTables: [...tables],
        credentialFindings,
    };
}

/** Replace comment and string-literal characters with spaces, keeping newlines. */
export function maskCommentsAndStrings(text: string): string {
    const out = text.split('');
    let i = 0;
    const blank = (from: number, to: number): void => {
        for (let k = from; k < to && k < out.length; k++) {
            if (out[k] !== '\n' && out[k] !== '\r') {
                out[k] = ' ';
            }
        }
    };
    while (i < text.length) {
        const c = text[i];
        const next = text[i + 1];
        if (c === '-' && next === '-') {
            const end = text.indexOf('\n', i);
            const stop = end === -1 ? text.length : end;
            blank(i, stop);
            i = stop;
        } else if (c === '/' && next === '*') {
            const end = text.indexOf('*/', i + 2);
            const stop = end === -1 ? text.length : end + 2;
            blank(i, stop);
            i = stop;
        } else if (c === "'") {
            let j = i + 1;
            while (j < text.length) {
                if (text[j] === "'" && text[j + 1] === "'") {
                    j += 2;
                    continue;
                }
                if (text[j] === "'") {
                    break;
                }
                j++;
            }
            blank(i + 1, j);
            i = j + 1;
        } else {
            i++;
        }
    }
    return out.join('');
}
