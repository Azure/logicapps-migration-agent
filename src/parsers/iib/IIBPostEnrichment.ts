/**
 * IIB / ACE Post-Parse Enrichment
 *
 * Cross-references IIB artifacts after all files are parsed:
 * - resolves ESQL module references (`esql://routine/<schema>#<Module>`) in
 *   message flows to the `.esql` file that declares the module, so the
 *   dependency graph links flows to their ESQL files;
 * - flags subflows, ESQL modules, and graphical maps that are referenced but
 *   not present in the scanned source (typically shared libraries).
 *
 * @module parsers/iib/IIBPostEnrichment
 */

import { ParsedArtifact } from '../../stages/discovery/types';
import { LoggingService } from '../../services/LoggingService';
import { IRDocument } from '../../ir/types';

type IibExtension = Record<string, unknown> & { artifactKind?: string };

function iibExt(artifact: ParsedArtifact): IibExtension | undefined {
    return (artifact.ir.extensions as Record<string, unknown> | undefined)?.iib as
        | IibExtension
        | undefined;
}

/**
 * Enrich IIB message flows with resolved ESQL/subflow/map references.
 */
export function enrichIibReferences(artifacts: ParsedArtifact[], logger: LoggingService): void {
    const esqlByModule = new Map<string, string>();
    const knownFlows = new Set<string>();
    const knownMaps = new Set<string>();

    for (const artifact of artifacts) {
        const ext = iibExt(artifact);
        if (!ext) {
            continue;
        }
        if (ext.artifactKind === 'esql') {
            const schema = (ext.brokerSchema as string) || '';
            for (const module of (ext.modules as { name: string }[]) ?? []) {
                esqlByModule.set(module.name.toLowerCase(), artifact.name);
                if (schema) {
                    esqlByModule.set(`${schema}.${module.name}`.toLowerCase(), artifact.name);
                }
            }
        } else if (ext.artifactKind === 'msgflow' || ext.artifactKind === 'subflow') {
            knownFlows.add(artifact.name.toLowerCase());
        } else if (ext.artifactKind === 'map') {
            knownMaps.add(artifact.name.toLowerCase());
            for (const decl of (ext.declarations as string[]) ?? []) {
                knownMaps.add(decl.toLowerCase());
            }
        }
    }

    for (let i = 0; i < artifacts.length; i++) {
        const artifact = artifacts[i];
        const ext = iibExt(artifact);
        if (!ext || (ext.artifactKind !== 'msgflow' && ext.artifactKind !== 'subflow')) {
            continue;
        }

        const routines = (ext.esqlRoutines as { brokerSchema: string; module: string }[]) ?? [];
        const resolveEsql = (schema: string, module: string) =>
            esqlByModule.get(`${schema}.${module}`.toLowerCase()) ??
            esqlByModule.get(module.toLowerCase());

        const unresolvedEsql = Array.from(
            new Set(
                routines
                    .filter((r) => !resolveEsql(r.brokerSchema, r.module))
                    .map((r) => (r.brokerSchema ? `${r.brokerSchema}.${r.module}` : r.module))
            )
        );
        const unresolvedSubflows = ((ext.subflowReferences as string[]) ?? []).filter(
            (s) => !knownFlows.has(s.toLowerCase())
        );
        const unresolvedMaps = ((ext.mapReferences as string[]) ?? []).filter(
            (m) => !knownMaps.has(m.toLowerCase())
        );

        const deps = (artifact.ir.dependencies?.customCode ?? []).map((dep) => {
            const record = dep as unknown as Record<string, unknown>;
            if (record.language !== 'esql') {
                return dep;
            }
            const qualified =
                (record.components as { class: string }[] | undefined)?.[0]?.class ?? '';
            const schema = qualified.includes('.')
                ? qualified.substring(0, qualified.lastIndexOf('.'))
                : '';
            const file = resolveEsql(schema, dep.name);
            return file
                ? ({ ...record, assemblyRef: file, esqlFile: file } as unknown as typeof dep)
                : dep;
        });

        const actions = artifact.ir.actions.map((action) => {
            const record = action as unknown as Record<string, unknown>;
            const config = record.config as Record<string, unknown> | undefined;
            if (!config?.esqlModule) {
                return action;
            }
            const file = resolveEsql(
                (config.brokerSchema as string) || '',
                config.esqlModule as string
            );
            return file
                ? ({ ...record, config: { ...config, esqlFile: file } } as unknown as typeof action)
                : action;
        });

        const missingGaps = [
            ...unresolvedEsql.map((m) => ({ kind: 'ESQL module', name: m })),
            ...unresolvedSubflows.map((s) => ({ kind: 'Subflow', name: s })),
            ...unresolvedMaps.map((m) => ({ kind: 'Map', name: m })),
        ].map((missing) => ({
            id: `gap-iib-missing-${artifact.name}-${missing.kind.replace(/\s+/g, '')}-${missing.name}`.replace(
                /[^A-Za-z0-9_.-]/g,
                '_'
            ),
            category: 'other',
            severity: 'high',
            title: `${missing.kind} "${missing.name}" not found in source`,
            description: `${artifact.name} references ${missing.kind.toLowerCase()} "${missing.name}" which was not found in the scanned folder (often a shared library). Add the library source before conversion so the logic can be migrated without stubs.`,
            sourceFeature: { platform: 'iib', feature: missing.kind, artifacts: [artifact.name] },
            resolution: {
                strategy: 'manual',
                description: 'Add the referenced library/project to the source folder.',
            },
            status: 'pending',
        }));

        const enriched = {
            ...artifact.ir,
            actions,
            gaps: [...artifact.ir.gaps, ...missingGaps],
            ...(artifact.ir.dependencies
                ? { dependencies: { ...artifact.ir.dependencies, customCode: deps } }
                : {}),
            extensions: {
                ...artifact.ir.extensions,
                iib: {
                    ...ext,
                    unresolvedEsqlModules: unresolvedEsql,
                    unresolvedSubflows,
                    unresolvedMaps,
                },
            },
        } as unknown as IRDocument;

        artifacts[i] = { ...artifact, ir: enriched };

        if (missingGaps.length > 0) {
            logger.debug('IIB flow references artifacts not found in source', {
                flow: artifact.name,
                esql: unresolvedEsql.length,
                subflows: unresolvedSubflows.length,
                maps: unresolvedMaps.length,
            });
        }
    }
}
