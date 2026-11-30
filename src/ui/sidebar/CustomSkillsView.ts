/**
 * Custom Skills view
 *
 * Always-visible sidebar view for the team's custom skills folder: the folder, each
 * skill with how it is used, and skipped or invalid skills with the reason. With no
 * folder selected the view shows its welcome content with a "Select Custom Skills
 * Folder" button (see `viewsWelcome` in package.json).
 *
 * `registerCustomSkills` also registers the custom skills commands and connects the
 * service to the migration (agent file provisioning, flow progress).
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { CustomSkillsService } from '../../services/CustomSkillsService';
import { AgentFileProvisioner } from '../../services/AgentFileProvisioner';
import { StateManager } from '../../services/StateManager';
import { DiscoveryCacheService } from '../../stages/discovery/DiscoveryCacheService';
import { SourceFlowVisualizer } from '../../views/discovery/SourceFlowVisualizer';
import {
    describeUse,
    formatStages,
    roleSourceLabel,
    type ResolvedSkill,
} from '../../services/customSkills';

const VIEW_ID = 'logicAppsMigrationAgent.customSkills';

const STATUS_ORDER: Readonly<Record<ResolvedSkill['status'], number>> = {
    active: 0,
    ignored: 1,
    skipped: 2,
    invalid: 3,
};

/** A skill row; `skillName` is read by the Change Role command. */
class CustomSkillTreeItem extends vscode.TreeItem {
    constructor(public readonly skillName: string) {
        super(skillName, vscode.TreeItemCollapsibleState.None);
    }
}

function roleIcon(item: ResolvedSkill, blocked: boolean): vscode.ThemeIcon {
    if (blocked || item.status === 'skipped' || item.status === 'invalid') {
        return new vscode.ThemeIcon(
            'warning',
            new vscode.ThemeColor('problemsWarningIcon.foreground')
        );
    }
    switch (item.role) {
        case 'override':
            return new vscode.ThemeIcon('layers-active');
        case 'replace':
            return new vscode.ThemeIcon('replace-all');
        case 'add':
            return new vscode.ThemeIcon('add');
        case 'global':
            return new vscode.ThemeIcon('globe');
        default:
            return new vscode.ThemeIcon('circle-slash');
    }
}

function skillRow(item: ResolvedSkill, folder: string, blockedReason?: string): vscode.TreeItem {
    const reason = blockedReason ?? item.reason;
    const row = new CustomSkillTreeItem(item.name);
    row.id = `customSkill:${item.skill.dir}`;
    row.description = blockedReason ? 'not copied' : describeUse(item);
    row.iconPath = roleIcon(item, !!blockedReason);
    row.contextValue =
        item.status === 'invalid' ? 'customSkills.invalidSkill' : 'customSkills.skill';
    row.command = {
        command: 'vscode.open',
        title: 'Open SKILL.md',
        arguments: [vscode.Uri.file(item.skill.skillFile)],
    };
    const tooltip = new vscode.MarkdownString(undefined, true);
    tooltip.appendMarkdown(`**${item.name}** — ${describeUse(item)}\n\n`);
    if (item.skill.header.description) {
        tooltip.appendText(`${item.skill.header.description}\n\n`);
    }
    if (item.status !== 'invalid') {
        tooltip.appendMarkdown(`Role from ${roleSourceLabel(item.source)}.`);
        if (item.role === 'add' || item.role === 'global') {
            tooltip.appendMarkdown(` Read in: ${formatStages(item.stages)}.`);
        }
        tooltip.appendMarkdown('\n\n');
    }
    if (reason) {
        tooltip.appendMarkdown('$(warning) ');
        tooltip.appendText(`${reason}\n\n`);
    }
    for (const note of item.notes) {
        tooltip.appendText(`• ${note}\n`);
    }
    tooltip.appendText(
        `\n${path.relative(folder, item.skill.dir) || path.basename(item.skill.dir)}`
    );
    row.tooltip = tooltip;
    return row;
}

export class CustomSkillsTreeProvider
    implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable
{
    private readonly emitter = new vscode.EventEmitter<void>();
    public readonly onDidChangeTreeData = this.emitter.event;
    private readonly subscription: vscode.Disposable;

    constructor(private readonly service: CustomSkillsService) {
        this.subscription = service.onDidChange(() => this.emitter.fire());
    }

    public getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
        return element;
    }

    public getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
        const state = this.service.getViewState();
        if (element || !state.folder) {
            // No folder: the view shows its welcome content
            return [];
        }
        const exists = state.scan?.exists ?? false;
        const folderRow = new vscode.TreeItem(
            path.basename(state.folder),
            vscode.TreeItemCollapsibleState.None
        );
        folderRow.id = 'customSkills:folder';
        folderRow.description = exists ? state.folder : 'folder not found';
        folderRow.iconPath = new vscode.ThemeIcon(exists ? 'folder-library' : 'warning');
        folderRow.tooltip = exists
            ? state.folder
            : `${state.folder}\nThe folder was not found. The skills copied last time stay in use.`;
        if (exists) {
            folderRow.command = {
                command: 'revealFileInOS',
                title: 'Open Folder',
                arguments: [vscode.Uri.file(state.folder)],
            };
        }

        const rows: vscode.TreeItem[] = [folderRow];
        const problems = [
            ...(exists ? (state.scan?.problems ?? []) : []),
            ...(state.scan?.teamFile?.problems ?? []),
        ];
        problems.forEach((problem, index) => {
            const row = new vscode.TreeItem(problem, vscode.TreeItemCollapsibleState.None);
            row.id = `customSkills:problem:${index}`;
            row.iconPath = new vscode.ThemeIcon('warning');
            row.tooltip = problem;
            rows.push(row);
        });
        const skills = [...state.resolved].sort(
            (a, b) =>
                STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name)
        );
        for (const item of skills) {
            const blocked = item.status === 'active' ? state.blocked.get(item.name) : undefined;
            rows.push(skillRow(item, state.folder, blocked));
        }
        return rows;
    }

    public dispose(): void {
        this.subscription.dispose();
        this.emitter.dispose();
    }
}

function projectPath(): string | undefined {
    return StateManager.getInstance().getState().projectPath;
}

/** Same workspace root the agent file provisioner writes `.github` into. */
function skillsDir(): string | undefined {
    const project = projectPath();
    if (!project) {
        return undefined;
    }
    const root =
        vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project))?.uri.fsPath ??
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
        path.dirname(project);
    return path.join(root, '.github', 'skills');
}

/** Set up the custom skills service, its sidebar view and its commands. */
export function registerCustomSkills(context: vscode.ExtensionContext): vscode.Disposable {
    const service = CustomSkillsService.getInstance();
    let builtInNames: readonly string[] | undefined;
    service.initialize(context, {
        apply: async () => {
            const project = projectPath();
            if (project) {
                await AgentFileProvisioner.getInstance().provision(project);
            }
        },
        hasProject: () => !!projectPath(),
        skillsDir,
        isBusy: () => SourceFlowVisualizer.isAnyFlowBusy,
        builtInSkillNames: () =>
            (builtInNames ??= AgentFileProvisioner.getInstance()
                .getBuiltInSkills()
                .map((skill) => skill.name)),
        platform: () => AgentFileProvisioner.getInstance().getPlatformFolder(),
        flowsWithProgress: () =>
            DiscoveryCacheService.getInstance()
                .getFlowGroups()
                ?.groups.filter(
                    (group) =>
                        group.discovered || group.planned || group.tasksCreated || group.converted
                ).length ?? 0,
    });

    const provider = new CustomSkillsTreeProvider(service);
    const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: provider });
    const updateView = () => {
        const state = service.getViewState();
        if (!state.folder) {
            view.description = undefined;
            view.message = undefined;
            return;
        }
        const name = path.basename(state.folder);
        const active = state.resolved.filter(
            (item) => item.status === 'active' && !state.blocked.has(item.name)
        ).length;
        view.description = state.scan?.exists
            ? `${name} · ${active} active`
            : `${name} · not found`;
        view.message = state.pending
            ? 'Changes apply when the current run finishes.'
            : state.awaitingProject
              ? 'Skills are copied into the workspace after you select a source folder and discovery finishes.'
              : undefined;
    };
    updateView();

    return vscode.Disposable.from(
        service,
        provider,
        view,
        service.onDidChange(updateView),
        vscode.commands.registerCommand('logicAppsMigrationAgent.selectCustomSkillsFolder', () =>
            service.selectFolder()
        ),
        vscode.commands.registerCommand('logicAppsMigrationAgent.resyncCustomSkills', () =>
            service.resync()
        ),
        vscode.commands.registerCommand('logicAppsMigrationAgent.removeCustomSkillsFolder', () =>
            service.removeFolder()
        ),
        vscode.commands.registerCommand('logicAppsMigrationAgent.changeCustomSkillRole', (item) =>
            service.changeRole(item)
        )
    );
}
