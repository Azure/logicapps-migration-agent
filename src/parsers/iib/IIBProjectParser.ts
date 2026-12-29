/**
 * IIB / ACE Project Parser
 *
 * Parses IIB/ACE project descriptors (`application.descriptor`,
 * `library.descriptor`, `restapi.descriptor`, `service.descriptor`,
 * `policy.descriptor`) and project folders, discovering contained artifacts
 * and library references.
 *
 * @module parsers/iib/IIBProjectParser
 */

import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { AbstractParser, ParseErrorAccumulator } from '../AbstractParser';
import { IProjectParser, ArtifactSummary } from '../IParser';
import {
    ParseOptions,
    ParserCapabilities,
    DetectedFile,
    ParseErrorCodes,
    ProgressCallback,
} from '../types';
import { IRDocument, createEmptyIRDocument } from '../../ir/types';
import { SourceFileType } from '../../ir/types/common';
import { parseXml } from '../utils/xml';
import { IIBMapParser } from './IIBMapParser';

/**
 * Descriptor file names and the project type they denote.
 */
export const IIB_DESCRIPTORS: Readonly<Record<string, string>> = {
    'application.descriptor': 'application',
    'library.descriptor': 'library',
    'restapi.descriptor': 'rest-api',
    'service.descriptor': 'integration-service',
    'policy.descriptor': 'policy-project',
};

const IIB_PROJECT_NATURE = /com\.ibm\.etools\.(msgbroker|mft)\./;

const ARTIFACT_TYPES: { exts: string[]; type: SourceFileType }[] = [
    { exts: ['.msgflow', '.subflow'], type: 'flow' },
    { exts: ['.esql'], type: 'esql' },
    { exts: ['.map'], type: 'map' },
    { exts: ['.xsd', '.wsdl', '.mxsd'], type: 'schema' },
    { exts: ['.policyxml'], type: 'policy' },
    { exts: ['.java'], type: 'transform' },
];

/**
 * Parser for IIB/ACE projects.
 */
export class IIBProjectParser extends AbstractParser implements IProjectParser {
    readonly capabilities: ParserCapabilities = {
        platform: 'iib',
        fileExtensions: ['.descriptor'],
        fileTypes: ['project'],
        supportsFolder: true,
        description:
            'Parses IBM IIB/ACE application, library, REST API, service, and policy projects',
    };

    override canParse(filePath: string): boolean {
        const base = path.basename(filePath).toLowerCase();
        if (IIB_DESCRIPTORS[base]) {
            return true;
        }
        if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
            return this.findDescriptor(filePath) !== null || this.isIibEclipseProject(filePath);
        }
        return false;
    }

    async detectVersion(inputPath: string): Promise<string | null> {
        const projectDir = this.resolveProjectDir(inputPath);
        const descriptor = this.findDescriptor(projectDir);
        const hasPolicies =
            (descriptor !== null &&
                path.basename(descriptor).toLowerCase() === 'policy.descriptor') ||
            fs.existsSync(path.join(projectDir, 'server.conf.yaml')) ||
            (await this.hasFileWithExt(projectDir, '.policyxml'));
        if (hasPolicies) {
            return 'ACE 11+';
        }
        if (descriptor || this.isIibEclipseProject(projectDir)) {
            return 'IIB 9/10 or ACE';
        }
        return null;
    }

    async getProjectArtifacts(inputPath: string): Promise<DetectedFile[]> {
        const projectDir = this.resolveProjectDir(inputPath);
        const files: DetectedFile[] = [];
        await this.scanDirectory(projectDir, files);
        return files;
    }

    async getProjectDependencies(inputPath: string): Promise<string[]> {
        const projectDir = this.resolveProjectDir(inputPath);
        const refs = new Set<string>();

        const descriptor = this.findDescriptor(projectDir);
        if (descriptor) {
            const content = await fs.promises.readFile(descriptor, 'utf-8').catch(() => '');
            const doc = content ? parseXml(content) : null;
            const references = doc?.getElementsByTagName('references')[0];
            if (references) {
                for (const el of Array.from(references.getElementsByTagName('*'))) {
                    const value = el.textContent?.trim();
                    if (value && el.childNodes.length === 1) {
                        refs.add(value);
                    }
                }
            }
        }

        const projectFile = path.join(projectDir, '.project');
        const projectContent = await fs.promises.readFile(projectFile, 'utf-8').catch(() => '');
        const projectDoc = projectContent ? parseXml(projectContent) : null;
        const projects = projectDoc?.getElementsByTagName('projects')[0];
        if (projects) {
            for (const el of Array.from(projects.getElementsByTagName('project'))) {
                const value = el.textContent?.trim();
                if (value) {
                    refs.add(value);
                }
            }
        }

        return Array.from(refs);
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
        const projectDir = this.resolveProjectDir(inputPath);
        const descriptor = this.findDescriptor(projectDir);
        this.reportProgress(options.onProgress, 1, 3, 'Reading IIB project descriptor');

        if (!descriptor && !this.isIibEclipseProject(projectDir)) {
            errors.addError(
                ParseErrorCodes.PROJECT_NOT_FOUND,
                'No IIB/ACE project descriptor found (application/library/restapi/service/policy .descriptor or IIB .project)',
                { filePath: projectDir }
            );
            return null;
        }

        let projectType = 'legacy-broker-project';
        if (descriptor) {
            const content = await this.readFile(descriptor, errors);
            if (content === null) {
                return null;
            }
            projectType = IIB_DESCRIPTORS[path.basename(descriptor).toLowerCase()] ?? projectType;
            if (projectType === 'library' && /sharedLibraryNature/.test(content)) {
                projectType = 'shared-library';
            }
        }

        this.reportProgress(options.onProgress, 2, 3, 'Discovering IIB project artifacts');
        const artifacts = await this.getProjectArtifacts(projectDir);
        const references = await this.getProjectDependencies(projectDir);
        const version = (await this.detectVersion(projectDir)) ?? '';
        const projectName =
            (await this.readEclipseProjectName(projectDir)) || path.basename(projectDir);

        this.reportProgress(options.onProgress, 3, 3, 'Converting IIB project to IR');
        const counts: Record<string, number> = {};
        for (const file of artifacts) {
            counts[file.type] = (counts[file.type] ?? 0) + 1;
        }

        const ir = createEmptyIRDocument(`iib-project-${projectName}`, projectName, 'iib');
        return {
            ...ir,
            metadata: {
                ...ir.metadata,
                source: {
                    ...ir.metadata.source,
                    platform: 'iib',
                    platformVersion: version,
                    application: projectName,
                    artifact: {
                        ...ir.metadata.source.artifact,
                        name: projectName,
                        type: 'project',
                        filePath: descriptor ?? path.join(projectDir, '.project'),
                        fileType: 'descriptor',
                    },
                },
                migration: {
                    ...ir.metadata.migration,
                    notes: [
                        `IIB/ACE ${projectType} with ${artifacts.length} artifact(s).`,
                        references.length > 0
                            ? `References: ${references.join(', ')}.`
                            : 'No library references.',
                    ],
                },
            },
            extensions: {
                iib: {
                    artifactKind: 'project',
                    projectName,
                    projectType,
                    descriptorFile: descriptor ? path.basename(descriptor) : '.project',
                    references,
                    artifactCount: artifacts.length,
                    artifactCounts: counts,
                },
            },
        } as unknown as IRDocument;
    }

    override async getArtifactSummary(filePath: string): Promise<ArtifactSummary> {
        const projectDir = this.resolveProjectDir(filePath);
        const artifacts = await this.getProjectArtifacts(projectDir);
        return {
            name: path.basename(projectDir),
            type: 'project',
            elementCount: artifacts.length,
            references: await this.getProjectDependencies(projectDir),
            description: `IIB/ACE project with ${artifacts.length} artifact(s)`,
        };
    }

    protected override getFileType(_extension: string): SourceFileType {
        return 'project';
    }

    // =========================================================================
    // Helpers
    // =========================================================================

    private findDescriptor(projectDir: string): string | null {
        if (!fs.existsSync(projectDir)) {
            return null;
        }
        for (const name of Object.keys(IIB_DESCRIPTORS)) {
            const candidate = path.join(projectDir, name);
            if (fs.existsSync(candidate)) {
                return candidate;
            }
        }
        return null;
    }

    private isIibEclipseProject(projectDir: string): boolean {
        const projectFile = path.join(projectDir, '.project');
        try {
            return IIB_PROJECT_NATURE.test(fs.readFileSync(projectFile, 'utf-8'));
        } catch {
            return false;
        }
    }

    private async readEclipseProjectName(projectDir: string): Promise<string | undefined> {
        const content = await fs.promises
            .readFile(path.join(projectDir, '.project'), 'utf-8')
            .catch(() => '');
        const match = /<projectDescription>\s*<name>([^<]+)<\/name>/.exec(content);
        return match?.[1].trim() || undefined;
    }

    private resolveProjectDir(inputPath: string): string {
        if (fs.existsSync(inputPath) && fs.statSync(inputPath).isDirectory()) {
            return inputPath;
        }
        return path.dirname(inputPath);
    }

    private async hasFileWithExt(dir: string, ext: string): Promise<boolean> {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
        return entries.some((e) => e.isFile() && e.name.toLowerCase().endsWith(ext));
    }

    private async scanDirectory(dirPath: string, output: DetectedFile[]): Promise<void> {
        const entries = await fs.promises.readdir(dirPath, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name);
            if (entry.isDirectory()) {
                if (!entry.name.startsWith('.') && !this.shouldSkipDirectory(entry.name)) {
                    await this.scanDirectory(fullPath, output);
                }
                continue;
            }
            if (!entry.isFile()) {
                continue;
            }
            const ext = path.extname(entry.name).toLowerCase();
            const match = ARTIFACT_TYPES.find((a) => a.exts.includes(ext));
            if (!match || (ext === '.map' && !IIBMapParser.isIbmMapping(fullPath))) {
                continue;
            }
            const stat = await fs.promises.stat(fullPath);
            output.push({
                path: fullPath,
                type: match.type,
                platform: 'iib',
                size: stat.size,
                lastModified: stat.mtime,
            });
        }
    }
}
