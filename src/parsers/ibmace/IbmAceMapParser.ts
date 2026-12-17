/**
 * IBM ACE Graphical Map Parser
 *
 * Parses IBM graphical data maps (`.map`, `mappingRoot` documents) and
 * summarises inputs, outputs, transform usage and custom code hooks.
 *
 * @module parsers/ibmace/IbmAceMapParser
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AbstractParser, ParseErrorAccumulator } from '../AbstractParser';
import { ArtifactSummary, IArtifactParser } from '../IParser';
import {
    DetectedFile,
    ParseErrorCodes,
    ParseOptions,
    ParserCapabilities,
    ProgressCallback,
} from '../types';
import { parseXml } from '../utils/xml';
import { IRDocument, IRGap } from '../../ir/types';
import {
    buildIrDocument,
    createGap,
    descendantElements,
    localName,
    sanitizeId,
} from './IbmAceHelpers';
import type { IbmAceMapExtension } from './types';

type ParseOpts = Required<Omit<ParseOptions, 'onProgress' | 'cancellationToken' | 'basePath'>> & {
    onProgress?: ProgressCallback;
    cancellationToken?: vscode.CancellationToken;
    basePath: string;
};

/** Map transform elements worth counting. */
const TRANSFORM_ELEMENTS = new Set([
    'move',
    'assign',
    'convert',
    'concat',
    'substring',
    'normalize',
    'foreach',
    'if',
    'else',
    'condition',
    'expression',
    'cast',
    'append',
    'group',
    'join',
    'lookup',
    'submap',
    'local',
    'function',
    'createElement',
    'xpath',
    'regex',
    'sort',
    'customFunction',
    'customJava',
    'customXPath',
    'esql',
    'dbSelect',
    'dbUpdate',
    'dbInsert',
    'dbDelete',
    'dbRoutine',
    'storedProcedure',
]);

const CUSTOM_CODE_ELEMENTS = new Set([
    'customFunction',
    'customJava',
    'customXPath',
    'esql',
    'dbRoutine',
    'storedProcedure',
]);
const DATABASE_ELEMENTS = new Set([
    'dbSelect',
    'dbUpdate',
    'dbInsert',
    'dbDelete',
    'dbRoutine',
    'storedProcedure',
]);

/** Bytes read when sniffing a `.map` file (JavaScript source maps share the extension). */
const SNIFF_BYTES = 2048;

export class IbmAceMapParser extends AbstractParser implements IArtifactParser {
    readonly capabilities: ParserCapabilities = {
        platform: 'ibmace',
        fileExtensions: ['.map'],
        fileTypes: ['map'],
        supportsFolder: false,
        description: 'Parses IBM ACE/IIB graphical data maps into IR',
    };

    override canParse(filePath: string): boolean {
        if (path.extname(filePath).toLowerCase() !== '.map') {
            return false;
        }
        try {
            const fd = fs.openSync(filePath, 'r');
            try {
                const buffer = Buffer.alloc(SNIFF_BYTES);
                const read = fs.readSync(fd, buffer, 0, SNIFF_BYTES, 0);
                return /<(?:\w+:)?mappingRoot\b/.test(buffer.toString('utf-8', 0, read));
            } finally {
                fs.closeSync(fd);
            }
        } catch {
            return false;
        }
    }

    override async getSupportedFiles(folderPath: string): Promise<DetectedFile[]> {
        const files = await super.getSupportedFiles(folderPath);
        return files.filter((f) => this.canParse(f.path));
    }

    protected async doParse(
        inputPath: string,
        options: ParseOpts,
        errors: ParseErrorAccumulator
    ): Promise<IRDocument | null> {
        this.reportProgress(options.onProgress, 1, 2, `Reading map: ${path.basename(inputPath)}`);
        const content = await this.readFile(inputPath, errors);
        if (content === null) {
            return null;
        }
        const ext = analyzeMap(content);
        if (!ext) {
            errors.addError(
                ParseErrorCodes.INVALID_MAP,
                'Map is not a valid IBM graphical map (mappingRoot)',
                {
                    filePath: inputPath,
                }
            );
            return null;
        }
        this.reportProgress(options.onProgress, 2, 2, 'Converting map to IR');
        return this.toIr(inputPath, ext);
    }

    override async getArtifactSummary(filePath: string): Promise<ArtifactSummary> {
        const name = path.basename(filePath, path.extname(filePath));
        const content = await fs.promises.readFile(filePath, 'utf-8').catch(() => null);
        const ext = content ? analyzeMap(content) : null;
        return {
            name,
            type: 'map',
            elementCount: ext
                ? Object.values(ext.transformCounts).reduce((a, b) => a + b, 0)
                : undefined,
            references: ext ? [...ext.inputs, ...ext.outputs] : undefined,
        };
    }

    private toIr(filePath: string, ext: IbmAceMapExtension): IRDocument {
        const artifactName = path.basename(filePath);
        const name = path.basename(filePath, path.extname(filePath));
        const gaps: IRGap[] = [];
        if (ext.customCode.length > 0) {
            gaps.push(
                createGap({
                    id: `gap-map-${sanitizeId(name)}-custom-code`,
                    category: 'custom-code',
                    severity: 'medium',
                    title: 'Map calls custom code',
                    description: `The map uses ${ext.customCode.join(', ')}, which must be re-implemented.`,
                    feature: 'map-custom-code',
                    artifacts: [artifactName],
                    resolution:
                        'Port the custom logic to a .NET local function called from the map or workflow.',
                    strategy: 'alternative',
                })
            );
        }
        const total = Object.values(ext.transformCounts).reduce((a, b) => a + b, 0);
        const dbCount = Object.entries(ext.transformCounts)
            .filter(([k]) => DATABASE_ELEMENTS.has(k))
            .reduce((a, [, v]) => a + v, 0);

        return buildIrDocument({
            idPrefix: 'map',
            name,
            filePath,
            artifactType: 'map',
            fileType: 'map',
            complexityScore: total / 2 + ext.customCode.length * 5 + dbCount * 4,
            notes: [
                `Inputs: ${ext.inputs.join(', ') || 'none'}; outputs: ${ext.outputs.join(', ') || 'none'}`,
                `${total} transform(s)`,
            ],
            extension: ext,
            partial: { gaps },
        });
    }
}

/** Analyse an IBM graphical map document. Returns null if it is not a map. */
export function analyzeMap(content: string): IbmAceMapExtension | null {
    const doc = parseXml(content);
    const root = doc?.documentElement;
    if (!root || localName(root) !== 'mappingRoot') {
        return null;
    }
    const inputs: string[] = [];
    const outputs: string[] = [];
    const transformCounts: Record<string, number> = {};
    const customCode = new Set<string>();

    for (const el of descendantElements(root)) {
        const tag = localName(el);
        // Only the map-level declarations, not inputs/outputs of individual transforms
        const parentName = el.parentNode ? localName(el.parentNode as Element) : '';
        if (
            (tag === 'input' || tag === 'output') &&
            (parentName === 'mappingRoot' || parentName === 'mappingDeclaration')
        ) {
            const ref = el.getAttribute('path') || el.getAttribute('var');
            if (ref) {
                (tag === 'input' ? inputs : outputs).push(ref);
            }
            continue;
        }
        if (TRANSFORM_ELEMENTS.has(tag)) {
            transformCounts[tag] = (transformCounts[tag] ?? 0) + 1;
            if (CUSTOM_CODE_ELEMENTS.has(tag)) {
                const target =
                    el.getAttribute('ref') ||
                    el.getAttribute('javaClass') ||
                    el.getAttribute('routine') ||
                    el.getAttribute('name') ||
                    '';
                customCode.add(target ? `${tag}:${target}` : tag);
            }
        }
    }

    return {
        artifactKind: 'map',
        inputs: [...new Set(inputs)],
        outputs: [...new Set(outputs)],
        transformCounts,
        customCode: [...customCode],
    };
}
