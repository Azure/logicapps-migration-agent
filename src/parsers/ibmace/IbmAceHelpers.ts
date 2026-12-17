/**
 * IBM ACE Parser Helpers
 *
 * Shared utilities for the IBM ACE / IIB parsers: gap creation, credential
 * detection (location only — values are never captured) and IR assembly.
 *
 * @module parsers/ibmace/IbmAceHelpers
 */

import * as fs from 'fs';
import * as path from 'path';
import type {
    ArtifactType,
    ComplexityLevel,
    GapCategory,
    GapSeverity,
} from '../../ir/types/common';
import type { ConfigRecord } from '../../ir/types/common';
import { IRDocument, IRGap, createEmptyIRDocument } from '../../ir/types';

export const IBMACE_PLATFORM = 'ibmace' as const;

/** Placeholder that replaces credential values in captured properties. */
export const MASKED_VALUE = '***';

const CREDENTIAL_NAME_PATTERN =
    /(pass(word|wd|phrase)?|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|token|credential)/i;

/** Whether a property name looks like it holds a credential. */
export function isCredentialName(name: string): boolean {
    return CREDENTIAL_NAME_PATTERN.test(name);
}

/**
 * Whether a credential-named property holds a literal value (as opposed to
 * being empty or an externalised reference such as a policy, security
 * identity, environment variable or placeholder).
 */
export function isHardcodedCredentialValue(value: string | undefined): boolean {
    if (!value) {
        return false;
    }
    const trimmed = value.trim();
    if (trimmed === '' || trimmed === MASKED_VALUE) {
        return false;
    }
    // Externalised: ${VAR}, {policyProject}:policy, %VAR%, $VAR
    return !/^(\$\{.*\}|\{[^}]*\}:.*|%[^%]+%|\$[A-Za-z_]\w*)$/.test(trimmed);
}

/** Make a string safe to use as an IR identifier segment. */
export function sanitizeId(value: string): string {
    return (
        value
            .replace(/[^A-Za-z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 80) || 'item'
    );
}

/** Build an IR gap for the IBM ACE platform. */
export function createGap(options: {
    id: string;
    category: GapCategory;
    severity: GapSeverity;
    title: string;
    description: string;
    feature: string;
    artifacts: readonly string[];
    resolution?: string;
    strategy?: 'auto-generate' | 'alternative' | 'azure-function' | 'manual' | 'skip';
    details?: ConfigRecord;
}): IRGap {
    return {
        id: options.id,
        category: options.category,
        severity: options.severity,
        title: options.title,
        description: options.description,
        sourceFeature: {
            platform: IBMACE_PLATFORM,
            feature: options.feature,
            artifacts: options.artifacts,
        },
        status: 'pending',
        resolution: options.resolution
            ? {
                  strategy: options.strategy ?? 'manual',
                  description: options.resolution,
              }
            : undefined,
        sourceMapping: options.details ? { ibmace: options.details } : undefined,
    };
}

/** Build a CRITICAL hardcoded-credential gap (location only). */
export function createCredentialGap(
    id: string,
    artifactName: string,
    location: string,
    property: string
): IRGap {
    return createGap({
        id,
        category: 'other',
        severity: 'critical',
        title: `Hardcoded credential: ${property}`,
        description: `A literal credential value is configured for "${property}" at ${location}. The value has not been captured.`,
        feature: 'hardcoded-credential',
        artifacts: [artifactName],
        resolution:
            'Move the secret to Azure Key Vault and reference it from app settings or the connection definition.',
        details: { location, property },
    });
}

/** Map a numeric complexity score onto a complexity level. */
export function scoreToComplexity(score: number): ComplexityLevel {
    if (score >= 60) {
        return 'very-high';
    }
    if (score >= 35) {
        return 'high';
    }
    if (score >= 15) {
        return 'medium';
    }
    return 'low';
}

/** Assemble an IR document with IBM ACE metadata. */
export function buildIrDocument(options: {
    idPrefix: string;
    name: string;
    filePath: string;
    artifactType: ArtifactType;
    fileType: string;
    application?: string;
    platformVersion?: string;
    complexityScore: number;
    notes: readonly string[];
    extension: object;
    partial?: Partial<
        Pick<IRDocument, 'triggers' | 'actions' | 'connections' | 'gaps' | 'maps' | 'variables'>
    >;
}): IRDocument {
    const id = `ibmace-${options.idPrefix}-${sanitizeId(options.name)}`;
    const ir = createEmptyIRDocument(id, options.name, IBMACE_PLATFORM);
    const complexityScore = Math.min(100, Math.round(options.complexityScore));

    return {
        ...ir,
        metadata: {
            ...ir.metadata,
            source: {
                ...ir.metadata.source,
                platform: IBMACE_PLATFORM,
                platformVersion: options.platformVersion ?? '',
                application: options.application ?? inferApplicationName(options.filePath),
                artifact: {
                    name: options.name,
                    type: options.artifactType,
                    filePath: options.filePath,
                    fileType: options.fileType,
                },
            },
            migration: {
                ...ir.metadata.migration,
                complexity: scoreToComplexity(complexityScore),
                complexityScore,
                notes: [...options.notes],
            },
        },
        ...options.partial,
        extensions: {
            ...ir.extensions,
            ibmace: options.extension as unknown as ConfigRecord,
        },
    };
}

/**
 * Infer the owning ACE application/library from a file path: the nearest
 * ancestor folder that contains a `.project` file, falling back to the parent
 * folder name.
 */
export function inferApplicationName(filePath: string): string {
    let dir = path.dirname(filePath);
    for (let i = 0; i < 12; i++) {
        if (fs.existsSync(path.join(dir, '.project'))) {
            return path.basename(dir);
        }
        const parent = path.dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return path.basename(path.dirname(filePath));
}

/** Return the 1-based line number for a character offset. */
export function lineAt(text: string, offset: number): number {
    let line = 1;
    for (let i = 0; i < offset && i < text.length; i++) {
        if (text.charCodeAt(i) === 10) {
            line++;
        }
    }
    return line;
}

/** Element local name, ignoring any namespace prefix. */
export function localName(el: Element): string {
    return el.localName || el.tagName.replace(/^.*:/, '');
}

/** Direct child elements of an element. */
export function childElements(el: Element): Element[] {
    const result: Element[] = [];
    for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === 1) {
            result.push(child as Element);
        }
    }
    return result;
}

/** All descendant elements of an element (depth first). */
export function descendantElements(el: Element): Element[] {
    const result: Element[] = [];
    const visit = (parent: Element): void => {
        for (const child of childElements(parent)) {
            result.push(child);
            visit(child);
        }
    };
    visit(el);
    return result;
}

/** Invoke a callback for each attribute of an element. */
export function forEachAttribute(el: Element, fn: (name: string, value: string) => void): void {
    const attrs = el.attributes;
    for (let i = 0; i < attrs.length; i++) {
        const attr = attrs.item(i);
        if (attr) {
            fn(attr.name, attr.value);
        }
    }
}
