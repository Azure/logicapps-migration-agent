/**
 * IBM ACE Project Parser
 *
 * Parses IBM ACE/IIB Toolkit projects: Eclipse `.project` files carrying a
 * message broker nature (application, library, shared library, REST API,
 * policy or legacy integration project) together with their
 * `application.descriptor` / `library.descriptor`.
 *
 * @module parsers/ibmace/IbmAceProjectParser
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AbstractParser, ParseErrorAccumulator } from '../AbstractParser';
import { ArtifactSummary, IProjectParser } from '../IParser';
import {
    DetectedFile,
    ParseErrorCodes,
    ParseOptions,
    ParserCapabilities,
    ProgressCallback,
} from '../types';
import { parseXml } from '../utils/xml';
import { IRDocument, IRGap } from '../../ir/types';
import type { SourceFileType } from '../../ir/types/common';
import {
    buildIrDocument,
    createGap,
    descendantElements,
    localName,
    sanitizeId,
} from './IbmAceHelpers';
import type { IbmAceProjectExtension, IbmAceProjectKind } from './types';

type ParseOpts = Required<Omit<ParseOptions, 'onProgress' | 'cancellationToken' | 'basePath'>> & {
    onProgress?: ProgressCallback;
    cancellationToken?: vscode.CancellationToken;
    basePath: string;
};

const PROJECT_FILE = '.project';

/** Nature fragments that identify IBM ACE/IIB Toolkit projects. */
const ACE_NATURE_PATTERN = /com\.ibm\.etools\.(msgbroker|mft)\./i;

/** Artifact extensions inventoried in a project, with their IR file type. */
const PROJECT_ARTIFACTS: readonly { readonly ext: string; readonly type: SourceFileType }[] = [
    { ext: '.msgflow', type: 'flow' },
    { ext: '.subflow', type: 'flow' },
    { ext: '.esql', type: 'esql' },
    { ext: '.map', type: 'map' },
    { ext: '.xsl', type: 'map' },
    { ext: '.xslt', type: 'map' },
    { ext: '.xsd', type: 'schema' },
    { ext: '.wsdl', type: 'schema' },
    { ext: '.mset', type: 'schema' },
    { ext: '.json', type: 'api-spec' },
    { ext: '.yaml', type: 'api-spec' },
    { ext: '.policyxml', type: 'policy' },
    { ext: '.java', type: 'config' },
];

export class IbmAceProjectParser extends AbstractParser implements IProjectParser {
    readonly capabilities: ParserCapabilities = {
        platform: 'ibmace',
        fileExtensions: [PROJECT_FILE],
        fileTypes: ['project'],
        supportsFolder: true,
        description:
            'Parses IBM ACE/IIB Toolkit projects (applications, libraries, policy projects)',
    };

    override canParse(filePath: string): boolean {
        if (path.basename(filePath).toLowerCase() === PROJECT_FILE) {
            return isAceProjectFile(filePath);
        }
        try {
            if (fs.statSync(filePath).isDirectory()) {
                return isAceProjectFile(path.join(filePath, PROJECT_FILE));
            }
        } catch {
            // not accessible
        }
        return false;
    }

    /** `.project` has no extension per `path.extname`, so find project files by name. */
    override async getSupportedFiles(folderPath: string): Promise<DetectedFile[]> {
        const files: DetectedFile[] = [];
        const visit = async (dir: string): Promise<void> => {
            let entries: fs.Dirent[];
            try {
                entries = await fs.promises.readdir(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                const fullPath = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (!entry.name.startsWith('.') && !this.shouldSkipDirectory(entry.name)) {
                        await visit(fullPath);
                    }
                } else if (
                    entry.isFile() &&
                    entry.name === PROJECT_FILE &&
                    isAceProjectFile(fullPath)
                ) {
                    const stat = await fs.promises.stat(fullPath);
                    files.push({
                        path: fullPath,
                        type: 'project',
                        platform: 'ibmace',
                        size: stat.size,
                        lastModified: stat.mtime,
                    });
                }
            }
        };
        await visit(folderPath);
        return files;
    }

    async detectVersion(inputPath: string): Promise<string | null> {
        const projectDir = resolveProjectDir(inputPath);
        const natures = readNatures(path.join(projectDir, PROJECT_FILE));
        const counts = await this.countArtifacts(projectDir);
        return inferProductVersion(projectDir, natures, counts);
    }

    async getProjectArtifacts(inputPath: string): Promise<DetectedFile[]> {
        const projectDir = resolveProjectDir(inputPath);
        const files: DetectedFile[] = [];
        await this.scan(projectDir, async (fullPath, ext) => {
            const match = PROJECT_ARTIFACTS.find((a) => a.ext === ext);
            if (match) {
                const stat = await fs.promises.stat(fullPath);
                files.push({
                    path: fullPath,
                    type: match.type,
                    platform: 'ibmace',
                    size: stat.size,
                    lastModified: stat.mtime,
                });
            }
        });
        return files;
    }

    async getProjectDependencies(inputPath: string): Promise<string[]> {
        const projectDir = resolveProjectDir(inputPath);
        const referenced = readReferencedProjects(path.join(projectDir, PROJECT_FILE));
        const shared = readDescriptorLibraries(projectDir);
        return [...new Set([...referenced, ...shared])];
    }

    protected async doParse(
        inputPath: string,
        options: ParseOpts,
        errors: ParseErrorAccumulator
    ): Promise<IRDocument | null> {
        const projectDir = resolveProjectDir(inputPath);
        const projectFile = path.join(projectDir, PROJECT_FILE);
        this.reportProgress(options.onProgress, 1, 3, 'Reading IBM ACE project');

        const content = await this.readFile(projectFile, errors);
        if (content === null) {
            return null;
        }
        const doc = parseXml(content);
        if (!doc?.documentElement || localName(doc.documentElement) !== 'projectDescription') {
            errors.addError(ParseErrorCodes.INVALID_PROJECT, 'Not an Eclipse .project file', {
                filePath: projectFile,
            });
            return null;
        }

        this.reportProgress(options.onProgress, 2, 3, 'Inventorying IBM ACE project artifacts');
        const name = textOf(doc.documentElement, 'name') || path.basename(projectDir);
        const natures = readNatures(projectFile);
        const referencedProjects = readReferencedProjects(projectFile);
        const sharedLibraries = readDescriptorLibraries(projectDir);
        const artifactCounts = await this.countArtifacts(projectDir);
        const projectKind = classifyProject(projectDir, natures);
        const productVersion = inferProductVersion(projectDir, natures, artifactCounts) ?? '';

        this.reportProgress(options.onProgress, 3, 3, 'Converting IBM ACE project to IR');
        const gaps: IRGap[] = [];
        if ((artifactCounts['.java'] ?? 0) > 0) {
            gaps.push(
                createGap({
                    id: `gap-project-${sanitizeId(name)}-java`,
                    category: 'custom-code',
                    severity: 'medium',
                    title: 'Project contains Java source',
                    description: `${artifactCounts['.java']} Java file(s) (JavaCompute nodes, user-defined nodes or helper classes) must be ported.`,
                    feature: 'java',
                    artifacts: [PROJECT_FILE],
                    resolution: 'Port the Java logic to .NET local functions or Azure Functions.',
                })
            );
        }
        if ((artifactCounts['.mset'] ?? 0) > 0) {
            gaps.push(
                createGap({
                    id: `gap-project-${sanitizeId(name)}-message-set`,
                    category: 'other',
                    severity: 'medium',
                    title: 'Legacy message set',
                    description:
                        'The project defines an MRM message set, which has no Logic Apps equivalent.',
                    feature: 'MRM',
                    artifacts: [PROJECT_FILE],
                    resolution:
                        'Model the message format with XSD/JSON schema or a flat-file schema (Flat File Decode/Encode).',
                    strategy: 'alternative',
                })
            );
        }

        const extension: IbmAceProjectExtension = {
            artifactKind: 'project',
            projectKind,
            natures,
            referencedProjects,
            sharedLibraries,
            productVersion,
            artifactCounts,
        };

        const flowCount = (artifactCounts['.msgflow'] ?? 0) + (artifactCounts['.subflow'] ?? 0);
        return buildIrDocument({
            idPrefix: 'project',
            name,
            filePath: projectFile,
            artifactType: 'project',
            fileType: 'project',
            application: name,
            platformVersion: productVersion,
            complexityScore:
                flowCount * 3 +
                (artifactCounts['.esql'] ?? 0) * 3 +
                (artifactCounts['.map'] ?? 0) * 2 +
                (artifactCounts['.java'] ?? 0) * 4 +
                referencedProjects.length,
            notes: [
                `IBM ACE ${projectKind} project ${name}`,
                `Artifacts: ${
                    Object.entries(artifactCounts)
                        .map(([ext, count]) => `${count} ${ext}`)
                        .join(', ') || 'none'
                }`,
                referencedProjects.length > 0
                    ? `References: ${referencedProjects.join(', ')}`
                    : 'No project references',
            ],
            extension,
            partial: { gaps },
        });
    }

    override async getArtifactSummary(filePath: string): Promise<ArtifactSummary> {
        const projectDir = resolveProjectDir(filePath);
        const counts = await this.countArtifacts(projectDir);
        const total = Object.values(counts).reduce((a, b) => a + b, 0);
        return {
            name: path.basename(projectDir),
            type: 'project',
            elementCount: total,
            references: readReferencedProjects(path.join(projectDir, PROJECT_FILE)),
            description: `IBM ACE ${classifyProject(projectDir, readNatures(path.join(projectDir, PROJECT_FILE)))} project with ${total} artifact(s)`,
        };
    }

    protected override getFileType(_extension: string): SourceFileType {
        return 'project';
    }

    private async countArtifacts(projectDir: string): Promise<Record<string, number>> {
        const counts: Record<string, number> = {};
        await this.scan(projectDir, async (_fullPath, ext) => {
            if (PROJECT_ARTIFACTS.some((a) => a.ext === ext)) {
                counts[ext] = (counts[ext] ?? 0) + 1;
            }
        });
        return counts;
    }

    /** Walk a project directory, not descending into nested projects. */
    private async scan(
        dir: string,
        visit: (fullPath: string, ext: string) => Promise<void>,
        root = dir
    ): Promise<void> {
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (
                    !entry.name.startsWith('.') &&
                    !this.shouldSkipDirectory(entry.name) &&
                    !fs.existsSync(path.join(fullPath, PROJECT_FILE))
                ) {
                    await this.scan(fullPath, visit, root);
                }
            } else if (entry.isFile()) {
                await visit(fullPath, path.extname(entry.name).toLowerCase());
            }
        }
    }
}

// =============================================================================
// Helpers
// =============================================================================

function resolveProjectDir(inputPath: string): string {
    try {
        if (fs.statSync(inputPath).isDirectory()) {
            return inputPath;
        }
    } catch {
        // fall through
    }
    return path.dirname(inputPath);
}

function readXml(filePath: string): Document | null {
    try {
        return parseXml(fs.readFileSync(filePath, 'utf-8'));
    } catch {
        return null;
    }
}

function textOf(parent: Element, name: string): string {
    const el = descendantElements(parent).find((e) => localName(e) === name);
    return (el?.textContent ?? '').trim();
}

/** Whether a `.project` file declares an IBM ACE/IIB nature. */
export function isAceProjectFile(projectFile: string): boolean {
    return readNatures(projectFile).some((n) => ACE_NATURE_PATTERN.test(n));
}

function readNatures(projectFile: string): string[] {
    const root = readXml(projectFile)?.documentElement;
    if (!root) {
        return [];
    }
    return descendantElements(root)
        .filter((el) => localName(el) === 'nature')
        .map((el) => (el.textContent ?? '').trim())
        .filter(Boolean);
}

function readReferencedProjects(projectFile: string): string[] {
    const root = readXml(projectFile)?.documentElement;
    if (!root) {
        return [];
    }
    const projects = descendantElements(root).find(
        (el) => localName(el) === 'projects' && el.parentNode === root
    );
    return projects
        ? descendantElements(projects)
              .filter((el) => localName(el) === 'project')
              .map((el) => (el.textContent ?? '').trim())
              .filter(Boolean)
        : [];
}

/** Shared/static library references from application.descriptor or library.descriptor. */
function readDescriptorLibraries(projectDir: string): string[] {
    const libraries: string[] = [];
    for (const descriptor of ['application.descriptor', 'library.descriptor']) {
        const root = readXml(path.join(projectDir, descriptor))?.documentElement;
        if (!root) {
            continue;
        }
        for (const el of descendantElements(root)) {
            if (localName(el) === 'libraryName') {
                const value = (el.textContent ?? '').trim();
                if (value) {
                    libraries.push(value);
                }
            }
        }
    }
    return [...new Set(libraries)];
}

function classifyProject(projectDir: string, natures: readonly string[]): IbmAceProjectKind {
    const joined = natures.join(' ').toLowerCase();
    if (/restapi/.test(joined)) {
        return 'rest-api';
    }
    if (/policy/.test(joined) || fs.existsSync(path.join(projectDir, 'policy.descriptor'))) {
        return 'policy-project';
    }
    if (/sharedlibrary/.test(joined)) {
        return 'shared-library';
    }
    if (
        /applicationnature/.test(joined) ||
        fs.existsSync(path.join(projectDir, 'application.descriptor'))
    ) {
        return 'application';
    }
    if (/librarynature/.test(joined)) {
        return 'library';
    }
    if (/messagebroker|msgbroker/.test(joined)) {
        return 'integration-project';
    }
    return 'unknown';
}

function inferProductVersion(
    projectDir: string,
    natures: readonly string[],
    counts: Readonly<Record<string, number>>
): string | null {
    const joined = natures.join(' ').toLowerCase();
    const aceEvidence =
        (counts['.policyxml'] ?? 0) > 0 ||
        /sharedlibrary|policy/.test(joined) ||
        fs.existsSync(path.join(projectDir, 'policy.descriptor'));
    const iibEvidence = (counts['.mset'] ?? 0) > 0;
    if (aceEvidence && !iibEvidence) {
        return 'ACE 11/12';
    }
    if (iibEvidence && !aceEvidence) {
        return 'IIB 9/10';
    }
    return null;
}
