/**
 * BizTalk Home
 *
 * Sections of the Home page shown only for BizTalk sources: actions to export and re-detect the
 * logical groups, missing projects, ports without a flow, a filter, and the route and artifacts of
 * each flow.
 *
 * @module views/discovery/BizTalkHome
 */

import type { FlowGroup, FlowGroupsResult } from '../../services/LLMFlowGenerator';
import {
    ArtifactLookup,
    describeFlowRoute,
    entryLabel,
    flowSearchText,
} from '../../stages/discovery/FlowGroupInventory';

/** HTML fragments added to one flow card. */
export interface BizTalkFlowCard {
    readonly searchAttribute: string;
    readonly route: string;
    readonly sharedCount: string;
    readonly flowId: string;
    readonly artifacts: string;
}

/** HTML fragments added to the Home page. */
export interface BizTalkHome {
    readonly styles: string;
    readonly header: string;
    readonly missingProjects: string;
    readonly explanation: string;
    readonly sharedCount: string;
    readonly filter: string;
    readonly script: string;
    readonly card: (group: FlowGroup) => BizTalkFlowCard;
}

const STYLES = `
        .page-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 12px;
            flex-wrap: wrap;
        }
        .page-actions { display: flex; gap: 8px; flex-wrap: wrap; }
        .page-actions .btn[disabled] { opacity: 0.5; cursor: not-allowed; }
        .warning-banner {
            padding: 10px 14px;
            margin-bottom: 16px;
            border-radius: 6px;
            border: 1px solid var(--vscode-inputValidation-warningBorder, #cca700);
            background: var(--vscode-inputValidation-warningBackground, rgba(204, 167, 0, 0.12));
            font-size: 13px;
        }
        .grouping-explanation { margin: -12px 0 16px; font-size: 12px; color: var(--vscode-descriptionForeground); }
        .grouping-explanation summary { cursor: pointer; }
        .flow-filter { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
        .flow-filter input {
            flex: 1;
            padding: 6px 10px;
            border-radius: 4px;
            border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
            background: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
        }
        #flow-filter-count { font-size: 12px; color: var(--vscode-descriptionForeground); white-space: nowrap; }
        .flow-route {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 6px;
            font-size: 12px;
            margin-bottom: 8px;
        }
        .route-label {
            font-size: 10px;
            font-weight: 600;
            text-transform: uppercase;
            padding: 1px 6px;
            margin-right: 4px;
            border-radius: 8px;
            background: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
        }
        .route-arrow { opacity: 0.6; }
        .flow-card { overflow-wrap: anywhere; }
        .flow-id { font-family: var(--vscode-editor-font-family); }
        .flow-artifacts { margin-top: 8px; font-size: 12px; }
        .flow-artifacts summary { cursor: pointer; color: var(--vscode-textLink-foreground); }
        .flow-artifacts ul { margin: 6px 0 0; padding-left: 18px; columns: 2; }
        .artifact-type {
            display: inline-block;
            min-width: 84px;
            margin-right: 6px;
            color: var(--vscode-descriptionForeground);
        }
        .badge-shared {
            margin-left: 6px;
            background: rgba(0, 123, 255, 0.15);
            color: var(--vscode-textLink-foreground);
        }`;

const FILTER = `
    <div class="flow-filter">
        <input id="flow-filter" type="search" placeholder="Filter by flow, orchestration, port, schema or map name" oninput="filterFlows(this.value)" />
        <span id="flow-filter-count"></span>
    </div>`;

const SCRIPT = `
        function filterFlows(value) {
            const query = (value || '').trim().toLowerCase();
            const cards = document.querySelectorAll('.flow-card');
            let shown = 0;
            cards.forEach((card) => {
                const match = !query || (card.getAttribute('data-search') || '').includes(query);
                card.style.display = match ? '' : 'none';
                if (match) {
                    shown++;
                }
            });
            document.getElementById('flow-filter-count').textContent = query
                ? shown + ' of ' + cards.length + ' flows'
                : '';
            vscode.setState(Object.assign({}, vscode.getState() || {}, { query: value || '' }));
        }
        function redetectGroups() {
            vscode.postMessage({ command: 'redetectFlowGroups' });
        }
        function exportInventory() {
            vscode.postMessage({ command: 'exportFlowGroupInventory' });
        }
        (function restoreFilter() {
            const saved = (vscode.getState() || {}).query || '';
            if (saved) {
                document.getElementById('flow-filter').value = saved;
                filterFlows(saved);
            }
        })();`;

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function renderBizTalkHome(
    flowGroups: FlowGroupsResult,
    lookup: ArtifactLookup,
    isAnyFlowBusy: boolean
): BizTalkHome {
    const sharedIds = new Set(flowGroups.sharedArtifactIds ?? []);
    const missingProjects = flowGroups.missingProjects ?? [];
    const unlinkedPorts = flowGroups.unlinkedPorts ?? [];
    return {
        styles: STYLES,
        header: `<div class="page-header">
        <h1>Discovered Logical Groups</h1>
        <div class="page-actions">
            <button class="btn btn-outline" onclick="exportInventory()" title="Save a Markdown inventory of every group with its ports and artifacts">⬇ Export Inventory</button>
            <button class="btn btn-outline" onclick="redetectGroups()" ${isAnyFlowBusy ? 'disabled' : ''} title="Re-detect logical groups for the current inventory. Flows that keep their ID keep their progress.">⟳ Re-detect Groups</button>
            <button class="btn btn-outline" onclick="refreshPage()">↻ Refresh</button>
        </div>
    </div>`,
        missingProjects:
            missingProjects.length > 0
                ? `<div class="warning-banner">⚠ Referenced projects are missing from the source folder: <strong>${escapeHtml(missingProjects.map((p) => p.project).join(', '))}</strong>. Add them and run <em>Rescan Artifacts</em> so flows include their schemas and code.</div>`
                : '',
        explanation: [
            flowGroups.explanation
                ? `<details class="grouping-explanation"><summary>How these groups were formed</summary><p>${escapeHtml(flowGroups.explanation)}</p></details>`
                : '',
            unlinkedPorts.length > 0
                ? `<details class="grouping-explanation"><summary>${unlinkedPorts.length} port(s) without a flow</summary><p>Bindings and filters do not link these ports to a flow, for example because they route by a promoted property: ${escapeHtml(unlinkedPorts.join(', '))}. To let Copilot place them, set <code>logicAppsMigrationAgent.discovery.groupingMode</code> to <code>copilot</code> and re-detect the groups.</p></details>`
                : '',
        ].join(''),
        sharedCount:
            sharedIds.size > 0
                ? `<div class="stat-pill" title="Artifacts used by more than one flow"><span class="stat-count">${sharedIds.size}</span> Shared Artifacts</div>`
                : '',
        filter: FILTER,
        script: SCRIPT,
        card: (group) => renderFlowCard(group, sharedIds, lookup),
    };
}

function renderFlowCard(
    group: FlowGroup,
    sharedIds: ReadonlySet<string>,
    lookup: ArtifactLookup
): BizTalkFlowCard {
    const route = describeFlowRoute(group, lookup);
    const routeParts = [
        route.entry ? `<span class="route-label">In</span>${escapeHtml(entryLabel(route))}` : '',
        route.processes.length > 0
            ? `<span class="route-label">Process</span>${escapeHtml(route.processes.join(', '))}`
            : '',
        route.exits.length > 0
            ? `<span class="route-label">Out</span>${escapeHtml(route.exits.join(', '))}`
            : '',
    ].filter(Boolean);
    const sharedCount = group.artifactIds.filter((id) => sharedIds.has(id)).length;
    const artifactItems = group.artifactIds
        .map((id) => ({ id, info: lookup(id) }))
        .sort(
            (a, b) =>
                (a.info?.type ?? '').localeCompare(b.info?.type ?? '') ||
                (a.info?.name ?? a.id).localeCompare(b.info?.name ?? b.id)
        )
        .map(
            ({ id, info }) =>
                `<li><span class="artifact-type">${escapeHtml(info?.type ?? 'artifact')}</span>${escapeHtml(info?.name ?? id)}${sharedIds.has(id) ? '<span class="badge badge-shared" title="Also used by other flows">shared</span>' : ''}</li>`
        )
        .join('');
    return {
        searchAttribute: ` data-search="${escapeHtml(flowSearchText(group, lookup))}"`,
        route:
            routeParts.length > 0
                ? `<div class="flow-route">${routeParts.join('<span class="route-arrow">→</span>')}</div>`
                : '',
        sharedCount: sharedCount > 0 ? ` (${sharedCount} shared)` : '',
        flowId: `<span class="meta-item flow-id" title="Flow ID">${escapeHtml(group.id)}</span>`,
        artifacts: `<details class="flow-artifacts"><summary>Artifacts</summary><ul>${artifactItems}</ul></details>`,
    };
}
