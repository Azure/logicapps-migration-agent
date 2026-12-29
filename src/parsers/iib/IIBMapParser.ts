/**
 * IIB / ACE Graphical Map Parser
 *
 * Parses IIB/ACE graphical data maps (`.map`, MSL `mappingRoot` documents)
 * into IR map metadata: source/target message assemblies, schemas, and the
 * number of move/assign/function transforms. Only files whose content is an
 * IBM mapping document are claimed, so unrelated `.map` files (for example
 * JavaScript source maps) are never parsed.
 *
 * @module parsers/iib/IIBMapParser
 */

import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { AbstractParser, ParseErrorAccumulator } from '../AbstractParser';
import { IArtifactParser, ArtifactSummary } from '../IParser';
import { ParseOptions, ParserCapabilities, ParseErrorCodes, ProgressCallback } from '../types';
import { IRDocument, createEmptyIRDocument } from '../../ir/types';
import { getChildElements, parseXml } from '../utils/xml';

const IBM_MAPPING_MARKER = /<mappingRoot\b[^>]*http:\/\/www\.ibm\.com\/2008\/ccl\/Mapping/;

interface IIBMapModel {
    readonly name: string;
    readonly inputs: string[];
    readonly outputs: string[];
    readonly declarations: string[];
    readonly transforms: Record<string, number>;
    readonly generationEngine?: string;
}

/**
 * Parser for IIB/ACE graphical `.map` files.
 */
export class IIBMapParser extends AbstractParser implements IArtifactParser {
    readonly capabilities: ParserCapabilities = {
        platform: 'iib',
        fileExtensions: ['.map'],
        fileTypes: ['map'],
        supportsFolder: false,
        description: 'Parses IBM IIB/ACE graphical data maps (MSL)',
    };

    override canParse(filePath: string): boolean {
        if (path.extname(filePath).toLowerCase() !== '.map') {
            return false;
        }
        return IIBMapParser.isIbmMapping(filePath);
    }

    override async getSupportedFiles(folderPath: string) {
        const files = await super.getSupportedFiles(folderPath);
        return files.filter((file) => IIBMapParser.isIbmMapping(file.path));
    }

    /**
     * Read the head of the file and check for an IBM mapping root element.
     */
    static isIbmMapping(filePath: string): boolean {
        let fd: number | undefined;
        try {
            fd = fs.openSync(filePath, 'r');
            const buffer = Buffer.alloc(4096);
            const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
            return IBM_MAPPING_MARKER.test(buffer.toString('utf-8', 0, bytes));
        } catch {
            return false;
        } finally {
            if (fd !== undefined) {
                fs.closeSync(fd);
            }
        }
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
        this.reportProgress(
            options.onProgress,
            1,
            2,
            `Reading IIB map: ${path.basename(inputPath)}`
        );
        const content = await this.readFile(inputPath, errors);
        if (!content) {
            return null;
        }

        const model = this.parseModel(inputPath, content, errors);
        if (!model) {
            return null;
        }

        this.reportProgress(options.onProgress, 2, 2, 'Converting IIB map to IR');
        return this.toIr(inputPath, model);
    }

    override async getArtifactSummary(filePath: string): Promise<ArtifactSummary> {
        const content = await fs.promises.readFile(filePath, 'utf-8').catch(() => null);
        const model = content ? this.parseModel(filePath, content) : null;
        const total = model ? Object.values(model.transforms).reduce((a, b) => a + b, 0) : 0;
        return {
            name: model?.name ?? path.basename(filePath, '.map'),
            type: 'map',
            elementCount: total,
            references: model ? [...model.inputs, ...model.outputs] : [],
            description: `IIB graphical map with ${total} transform(s)`,
        };
    }

    private parseModel(
        filePath: string,
        content: string,
        errors?: ParseErrorAccumulator
    ): IIBMapModel | null {
        const doc = parseXml(content);
        const root = doc?.documentElement;
        if (!doc || !root || root.tagName !== 'mappingRoot') {
            errors?.addError(
                ParseErrorCodes.INVALID_MAP,
                'File is not an IBM mappingRoot document',
                {
                    filePath,
                }
            );
            return null;
        }

        const paths = (tag: string) =>
            getChildElements(root, tag)
                .map((el) => el.getAttribute('path') || '')
                .filter(Boolean);

        const declarations = Array.from(doc.getElementsByTagName('mappingDeclaration'))
            .map((el) => el.getAttribute('name') || '')
            .filter(Boolean);

        const transforms: Record<string, number> = {};
        for (const tag of [
            'move',
            'assign',
            'convert',
            'function',
            'customFunction',
            'local',
            'foreach',
            'if',
            'else',
            'join',
            'submap',
            'append',
            'normalize',
            'lookup',
            'customXPath',
            'customJava',
            'customESQL',
        ]) {
            const n = doc.getElementsByTagName(tag).length;
            if (n > 0) {
                transforms[tag] = n;
            }
        }

        const generation = getChildElements(root, 'generation')[0];
        return {
            name: declarations[0] || path.basename(filePath, '.map'),
            inputs: paths('input'),
            outputs: paths('output'),
            declarations,
            transforms,
            generationEngine: generation?.getAttribute('engine') || undefined,
        };
    }

    private toIr(inputPath: string, model: IIBMapModel): IRDocument {
        const ir = createEmptyIRDocument(`iib-map-${model.name}`, model.name, 'iib');
        const hasCustomCode =
            (model.transforms['customJava'] ?? 0) +
                (model.transforms['customESQL'] ?? 0) +
                (model.transforms['customFunction'] ?? 0) >
            0;
        const transformCount = Object.values(model.transforms).reduce((a, b) => a + b, 0);
        const schemaRef = (p: string | undefined) => (p ? path.posix.basename(p) : undefined);

        return {
            ...ir,
            metadata: {
                ...ir.metadata,
                source: {
                    ...ir.metadata.source,
                    platform: 'iib',
                    artifact: {
                        ...ir.metadata.source.artifact,
                        name: model.name,
                        type: 'map',
                        filePath: inputPath,
                        fileType: 'map',
                    },
                },
                migration: {
                    ...ir.metadata.migration,
                    complexity:
                        hasCustomCode || transformCount > 50
                            ? 'high'
                            : transformCount > 15
                              ? 'medium'
                              : 'low',
                    notes: [
                        `IIB graphical map: ${transformCount} transform(s) (${
                            Object.entries(model.transforms)
                                .map(([k, v]) => `${k} x${v}`)
                                .join(', ') || 'none'
                        }).`,
                        'Re-author as XSLT 3.0 (Transform XML) for XML, or Liquid for JSON; consider Data Mapper.',
                    ],
                },
            },
            maps: [
                {
                    id: `map-${model.name}`,
                    name: model.name,
                    type: 'xslt',
                    source: { schemaRef: schemaRef(model.inputs[0]) },
                    target: { schemaRef: schemaRef(model.outputs[0]) },
                    sourceMapping: {
                        iib: { mapType: 'msl', generationEngine: model.generationEngine },
                    },
                },
            ],
            gaps: [
                {
                    id: `gap-iib-map-${model.name}`,
                    category: hasCustomCode ? 'custom-code' : 'complex-logic',
                    severity: hasCustomCode ? 'high' : 'medium',
                    title: `Graphical map ${model.name}`,
                    description: hasCustomCode
                        ? 'Map contains custom Java/ESQL/function transforms: re-author as XSLT plus a .NET local function for custom logic.'
                        : 'IIB graphical (MSL) maps are not executable in Logic Apps: re-author as XSLT 3.0 or Liquid.',
                    sourceFeature: {
                        platform: 'iib',
                        feature: 'Graphical map',
                        artifacts: [model.name],
                    },
                    resolution: { strategy: 'manual', pattern: 'Transform XML (XSLT) / Liquid' },
                    status: 'pending',
                },
            ],
            extensions: {
                iib: {
                    artifactKind: 'map',
                    sourceFile: path.basename(inputPath),
                    inputs: model.inputs,
                    outputs: model.outputs,
                    declarations: model.declarations,
                    transforms: model.transforms,
                    generationEngine: model.generationEngine,
                },
            },
        } as unknown as IRDocument;
    }
}
