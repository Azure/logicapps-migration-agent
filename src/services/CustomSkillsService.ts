/**
 * Custom Skills Service
 *
 * Lets a team use its own Agent Skills in the migration. The selected folder
 * (setting `logicAppsMigrationAgent.customSkills.folder`) is scanned, each skill gets
 * a role (setting `logicAppsMigrationAgent.customSkills.roles`, the folder's
 * `migration-skills.json`, the skill header, or a default), and the agent file
 * provisioner copies the skills into the workspace's `.github/skills` folder.
 *
 * Changes made while a flow is running are applied when no flow is running, so a run
 * never sees its skills change halfway.
 *
 * @module services/CustomSkillsService
 */

import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LoggingService } from './LoggingService';
import { TelemetryService } from './TelemetryService';
import {
    countRoles,
    describeCounts,
    formatStages,
    isSameOrInsideReal,
    resolveCustomSkills,
    scanCustomSkillsFolder,
    SKILL_STAGES,
    SKILL_STAGE_LABELS,
    type CustomSkillRole,
    type ResolveOptions,
    type ResolvedSkill,
    type RoleSetting,
    type ScanResult,
    type ScannedSkill,
    type SkillStage,
    type SkillSyncResult,
} from './customSkills';

const SETTINGS_SECTION = 'logicAppsMigrationAgent';
const FOLDER_SETTING = 'customSkills.folder';
const ROLES_SETTING = 'customSkills.roles';
const FOLDER_SET_CONTEXT = 'logicAppsMigrationAgent.customSkills.folderSet';
const APPROVALS_KEY = 'logicAppsMigrationAgent.customSkills.approvedScripts';
const VIEW_FOCUS_COMMAND = 'logicAppsMigrationAgent.customSkills.focus';
const WATCH_DEBOUNCE_MS = 1500;
const BUSY_POLL_MS = 3000;

const RERUN_HINT =
    ' Flows already analysed, planned or converted keep their results; re-run the steps that should use the new skills.';

/** User-facing text of the custom skills feature. */
const Messages = {
    pickerTitle: 'Select Custom Skills Folder',
    openLabel: 'Use This Folder',
    destinationSelected:
        'This is the folder the extension writes skills to. Choose the folder where your team keeps its skills.',
    noFolder: 'No custom skills folder is selected.',
    selectFolder: 'Select Folder',
    remove: 'Remove',
    removed: 'Custom skills removed. The built-in skills are used again.',
    removedDeferred:
        'Custom skills removed. A flow is running, so the built-in skills are restored when it finishes.',
    nothingToChange: 'There are no custom skills to change.',
    pickSkillTitle: 'Change the role of a custom skill',
    copyScripts: 'Copy Skills With Scripts',
    skipScripts: 'Skip Those Skills',
    applied: (summary: string, rerunHint: boolean) =>
        `Custom skills applied: ${summary}.${rerunHint ? RERUN_HINT : ''}`,
    upToDate: (summary: string) => `Custom skills are up to date: ${summary}.`,
    awaitingDiscovery: (summary: string) =>
        `Custom skills saved: ${summary}. They are copied into the workspace when you select a source folder and discovery finishes.`,
    deferred: (summary: string) =>
        `Custom skills saved: ${summary}. A flow is running, so they are applied when it finishes.`,
    folderMissing: (folder: string) =>
        `Custom skills folder not found: ${folder}. The skills copied last time stay in use.`,
    folderProblem: (name: string, problem: string) => `Custom skills folder "${name}": ${problem}`,
    scanFailed: (error: unknown) =>
        `Could not read the custom skills folder: ${error instanceof Error ? error.message : String(error)}`,
    scriptsPrompt: (count: number) =>
        `${count} custom skill(s) include scripts or programs that Copilot can run. Copy them into the workspace?`,
    backedUp: (files: readonly string[]) =>
        `Skill files in .github/skills were edited by hand and saved as .bak before being updated: ${files.join(', ')}. Keep your team's rules in the custom skills folder instead.`,
    removeConfirm: (name: string) =>
        `Stop using the custom skills in "${name}"? The built-in skills are used again.`,
    roleTitle: (name: string) => `Role for ${name}`,
    roleCurrent: (role: string) => `Current: ${role}`,
    targetTitle: (role: 'override' | 'replace', name: string) =>
        `Built-in skill that ${name} ${role === 'replace' ? 'replaces' : 'overrides'}`,
    stagesTitle: (name: string) => `Steps that read ${name}`,
};

const ROLE_OPTIONS: readonly {
    readonly role: CustomSkillRole | 'default';
    readonly label: string;
    readonly description: string;
}[] = [
    {
        role: 'override',
        label: 'Override',
        description: 'Team rules first; the built-in skill stays as fallback',
    },
    {
        role: 'replace',
        label: 'Replace',
        description: 'Team rules only; protected sections of the built-in skill are kept',
    },
    { role: 'add', label: 'Add', description: 'Extra skill for the steps you choose' },
    {
        role: 'global',
        label: 'Global standard',
        description: 'Read first in every step; wins over other skills',
    },
    { role: 'ignore', label: 'Ignore', description: "Don't use this skill" },
    {
        role: 'default',
        label: 'Use default',
        description: 'Use migration-skills.json, the skill header or the default',
    },
];

/** Extension services the custom skills feature relies on. */
export interface CustomSkillsHost {
    /** Write agent and skill files into the workspace */
    apply(): Promise<void>;
    /** Whether a source folder is selected (skills are written into its workspace) */
    hasProject(): boolean;
    /** The workspace `.github/skills` folder skills are written to */
    skillsDir(): string | undefined;
    /** Whether a flow is being analysed, planned, converted or executed */
    isBusy(): boolean;
    /** Names of the built-in skills */
    builtInSkillNames(): readonly string[];
    /** Current source platform: biztalk, mulesoft or tibco */
    platform(): string;
    /** Number of flows with analysis, planning or conversion results */
    flowsWithProgress(): number;
}

/** Team skills to write during provisioning. */
export interface TeamSkillsForProvisioning {
    readonly team: readonly ResolvedSkill[];
    /** Keep the team skills synced last time (folder unavailable, or a flow is running) */
    readonly keepPrevious: boolean;
    readonly sourceLabel: (team: ResolvedSkill) => string;
}

/** What the Custom Skills view shows. */
export interface CustomSkillsViewState {
    /** Configured folder (absolute), if any */
    readonly folder?: string;
    readonly scan?: ScanResult;
    readonly resolved: readonly ResolvedSkill[];
    /** Team skills that could not be written, with the reason */
    readonly blocked: ReadonlyMap<string, string>;
    /** Waiting for running flows to finish */
    readonly pending: boolean;
    /** Folder chosen before a source folder was selected */
    readonly awaitingProject: boolean;
}

type ApplyOutcome = 'applied' | 'deferred' | 'no-project';

export class CustomSkillsService implements vscode.Disposable {
    private static instance: CustomSkillsService | undefined;

    private readonly logger = LoggingService.getInstance();
    private readonly emitter = new vscode.EventEmitter<void>();
    public readonly onDidChange = this.emitter.event;

    private context: vscode.ExtensionContext | undefined;
    private host: CustomSkillsHost | undefined;
    private readonly disposables: vscode.Disposable[] = [];
    private watcher: vscode.FileSystemWatcher | undefined;
    private watchedFolder: string | undefined;
    private watchTimer: ReturnType<typeof setTimeout> | undefined;
    private busyTimer: ReturnType<typeof setInterval> | undefined;

    private scan: ScanResult | undefined;
    private resolved: ResolvedSkill[] = [];
    private blocked = new Map<string, string>();
    private pending = false;
    private updatingSettings = false;
    private interactive = 0;
    private lastSync: SkillSyncResult | undefined;
    private syncCount = 0;

    private constructor() {}

    public static getInstance(): CustomSkillsService {
        if (!CustomSkillsService.instance) {
            CustomSkillsService.instance = new CustomSkillsService();
        }
        return CustomSkillsService.instance;
    }

    public initialize(context: vscode.ExtensionContext, host: CustomSkillsHost): void {
        this.context = context;
        this.host = host;
        this.disposables.push(
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (
                    !this.updatingSettings &&
                    event.affectsConfiguration(`${SETTINGS_SECTION}.customSkills`)
                ) {
                    this.scheduleBackgroundSync(0);
                }
            }),
            vscode.workspace.onDidGrantWorkspaceTrust(() => this.scheduleBackgroundSync(0))
        );
        this.refresh();
        // Pick up changes made while VS Code was closed
        if (this.getFolder()) {
            this.scheduleBackgroundSync(WATCH_DEBOUNCE_MS);
        }
    }

    // ─── Settings ────────────────────────────────────────────────────────────

    private configuration(): vscode.WorkspaceConfiguration {
        return vscode.workspace.getConfiguration(SETTINGS_SECTION);
    }

    private settingsTarget(): vscode.ConfigurationTarget {
        return vscode.workspace.workspaceFolders?.length
            ? vscode.ConfigurationTarget.Workspace
            : vscode.ConfigurationTarget.Global;
    }

    private async updateSetting(key: string, value: unknown): Promise<void> {
        this.updatingSettings = true;
        try {
            await this.configuration().update(key, value, this.settingsTarget());
        } finally {
            this.updatingSettings = false;
        }
    }

    /** Absolute path of the configured custom skills folder. */
    public getFolder(): string | undefined {
        const raw = (this.configuration().get<string>(FOLDER_SETTING) ?? '').trim();
        if (!raw) {
            return undefined;
        }
        const expanded = /^~(?=$|[\\/])/.test(raw) ? path.join(os.homedir(), raw.slice(1)) : raw;
        if (path.isAbsolute(expanded)) {
            return path.normalize(expanded);
        }
        const base = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
        return path.resolve(base, expanded);
    }

    /** Store the folder relative to the workspace when it is inside it. */
    private async saveFolder(folder: string | undefined): Promise<void> {
        let value = '';
        if (folder) {
            const base = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            const relative = base ? path.relative(base, folder) : '';
            value =
                relative && !relative.startsWith('..') && !path.isAbsolute(relative)
                    ? relative.split(path.sep).join('/')
                    : folder;
        }
        await this.updateSetting(FOLDER_SETTING, value);
    }

    private roleSettings(): Record<string, RoleSetting> {
        const value = this.configuration().get<unknown>(ROLES_SETTING);
        return typeof value === 'object' && value !== null && !Array.isArray(value)
            ? (value as Record<string, RoleSetting>)
            : {};
    }

    private async saveRole(name: string, entry: RoleSetting | undefined): Promise<void> {
        const inspected = this.configuration().inspect<Record<string, RoleSetting>>(ROLES_SETTING);
        const current =
            (this.settingsTarget() === vscode.ConfigurationTarget.Workspace
                ? inspected?.workspaceValue
                : inspected?.globalValue) ?? {};
        const next: Record<string, RoleSetting> = { ...current };
        if (entry) {
            next[name] = entry;
        } else {
            delete next[name];
        }
        await this.updateSetting(ROLES_SETTING, next);
    }

    // ─── Script approvals ────────────────────────────────────────────────────

    private approvals(): Record<string, string> {
        return this.context?.workspaceState.get<Record<string, string>>(APPROVALS_KEY) ?? {};
    }

    private scriptFingerprint(skill: ScannedSkill): string {
        const hash = crypto.createHash('sha256');
        for (const script of skill.scripts) {
            hash.update(script);
            try {
                hash.update(fs.readFileSync(path.join(skill.dir, ...script.split('/'))));
            } catch {
                hash.update('unreadable');
            }
        }
        return hash.digest('hex');
    }

    private scriptsApproved(skill: ScannedSkill): boolean {
        return this.approvals()[skill.dir] === this.scriptFingerprint(skill);
    }

    /** Ask before copying skills whose scripts Copilot could run. */
    private async reviewScripts(): Promise<void> {
        if (!this.scan || !this.host || !vscode.workspace.isTrusted) {
            return;
        }
        // Skills that would be used if their scripts were approved
        const waiting = resolveCustomSkills(this.scan, {
            ...this.resolveOptions(),
            scriptsApproved: () => true,
        }).filter(
            (item) =>
                item.status === 'active' &&
                item.skill.scripts.length > 0 &&
                !this.scriptsApproved(item.skill)
        );
        if (waiting.length === 0) {
            return;
        }
        const detail = waiting
            .map((item) => {
                const shown = item.skill.scripts.slice(0, 5).join(', ');
                const more =
                    item.skill.scripts.length > 5
                        ? ` (+${item.skill.scripts.length - 5} more)`
                        : '';
                return `${item.name}: ${shown}${more}`;
            })
            .join('\n');
        const choice = await vscode.window.showWarningMessage(
            Messages.scriptsPrompt(waiting.length),
            { modal: true, detail },
            Messages.copyScripts,
            Messages.skipScripts
        );
        if (choice !== Messages.copyScripts || !this.context) {
            return;
        }
        const approvals = { ...this.approvals() };
        for (const item of waiting) {
            approvals[item.skill.dir] = this.scriptFingerprint(item.skill);
        }
        await this.context.workspaceState.update(APPROVALS_KEY, approvals);
    }

    // ─── Scanning ────────────────────────────────────────────────────────────

    private destinationSkillsDir(): string | undefined {
        const fromHost = this.host?.skillsDir();
        if (fromHost) {
            return fromHost;
        }
        const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        return root ? path.join(root, '.github', 'skills') : undefined;
    }

    private resolveOptions(): ResolveOptions {
        return {
            builtInNames: new Set(this.host?.builtInSkillNames() ?? []),
            settings: this.roleSettings(),
            platform: this.host?.platform() ?? 'biztalk',
            trusted: vscode.workspace.isTrusted,
            scriptsApproved: (skill) => this.scriptsApproved(skill),
        };
    }

    /** Rescan the folder and resolve roles without writing anything. */
    public refresh(skillsDir?: string): void {
        const folder = this.getFolder();
        void vscode.commands.executeCommand('setContext', FOLDER_SET_CONTEXT, !!folder);
        if (!folder || !this.host) {
            this.scan = undefined;
            this.resolved = [];
            this.restartWatcher(undefined);
            this.emitter.fire();
            return;
        }
        const destination = skillsDir ?? this.destinationSkillsDir();
        try {
            this.scan = scanCustomSkillsFolder(folder, destination ? [destination] : []);
            this.resolved = resolveCustomSkills(this.scan, this.resolveOptions());
        } catch (error) {
            this.logger.warn(`[CustomSkills] ${Messages.scanFailed(error)}`);
            this.scan = {
                folder,
                exists: fs.existsSync(folder),
                roots: [],
                skills: [],
                problems: [Messages.scanFailed(error)],
            };
            this.resolved = [];
        }
        this.restartWatcher(this.scan.exists ? folder : undefined);
        this.emitter.fire();
    }

    private restartWatcher(folder: string | undefined): void {
        if (folder && this.watchedFolder === folder && this.watcher) {
            return;
        }
        this.watcher?.dispose();
        this.watcher = undefined;
        this.watchedFolder = folder;
        if (!folder) {
            return;
        }
        const watcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(vscode.Uri.file(folder), '**/*')
        );
        const onEvent = (uri: vscode.Uri) => {
            const destination = this.destinationSkillsDir();
            if (destination && isSameOrInsideReal(uri.fsPath, destination)) {
                return;
            }
            const roots = this.scan?.roots ?? [];
            const teamFile = path.join(folder, 'migration-skills.json');
            if (
                roots.length > 0 &&
                !roots.some((root) => isSameOrInsideReal(uri.fsPath, root)) &&
                path.resolve(uri.fsPath) !== path.resolve(teamFile)
            ) {
                return;
            }
            this.scheduleBackgroundSync(WATCH_DEBOUNCE_MS);
        };
        watcher.onDidChange(onEvent);
        watcher.onDidCreate(onEvent);
        watcher.onDidDelete(onEvent);
        this.watcher = watcher;
    }

    private scheduleBackgroundSync(delay: number): void {
        if (this.watchTimer) {
            clearTimeout(this.watchTimer);
        }
        this.watchTimer = setTimeout(() => {
            this.watchTimer = undefined;
            this.refresh();
            void this.applyChanges().catch((error: unknown) =>
                this.logger.warn(
                    `[CustomSkills] Failed to apply custom skills: ${error instanceof Error ? error.message : String(error)}`
                )
            );
        }, delay);
    }

    // ─── Applying ────────────────────────────────────────────────────────────

    private async applyChanges(): Promise<ApplyOutcome> {
        if (!this.host?.hasProject()) {
            this.emitter.fire();
            return 'no-project';
        }
        if (this.host.isBusy()) {
            this.pending = true;
            this.waitUntilIdle();
            this.emitter.fire();
            return 'deferred';
        }
        await this.host.apply();
        return 'applied';
    }

    private waitUntilIdle(): void {
        if (this.busyTimer) {
            return;
        }
        this.busyTimer = setInterval(() => {
            if (!this.pending) {
                this.stopWaiting();
                return;
            }
            if (this.host?.isBusy()) {
                return;
            }
            this.stopWaiting();
            this.pending = false;
            void this.applyChanges().catch((error: unknown) =>
                this.logger.warn(
                    `[CustomSkills] Failed to apply custom skills: ${error instanceof Error ? error.message : String(error)}`
                )
            );
        }, BUSY_POLL_MS);
    }

    private stopWaiting(): void {
        if (this.busyTimer) {
            clearInterval(this.busyTimer);
            this.busyTimer = undefined;
        }
    }

    /**
     * Team skills to write into `skillsDir`, called by the agent file provisioner just
     * before it writes the skills. While a flow is running, the skills synced last time
     * are kept so the run never sees its skills change; changes apply when it finishes.
     */
    public prepareProvisioning(skillsDir: string): TeamSkillsForProvisioning {
        const label = (team: ResolvedSkill) => team.name;
        if (!this.host || this.host.isBusy()) {
            if (this.pending) {
                this.waitUntilIdle();
            }
            return { team: [], keepPrevious: true, sourceLabel: label };
        }
        this.pending = false;
        this.stopWaiting();
        this.refresh(skillsDir);
        const scan = this.scan;
        return {
            team: this.resolved,
            keepPrevious: !!this.getFolder() && !scan?.exists,
            sourceLabel: (team) => {
                if (!scan) {
                    return team.name;
                }
                const relative = path
                    .relative(scan.folder, team.skill.dir)
                    .split(path.sep)
                    .join('/');
                return relative
                    ? `${path.basename(scan.folder)}/${relative}`
                    : path.basename(scan.folder);
            },
        };
    }

    /** Record what the provisioner wrote into `.github/skills`. */
    public recordApplied(result: SkillSyncResult): void {
        this.lastSync = result;
        this.syncCount += 1;
        this.blocked = new Map(result.blocked.map((item) => [item.name, item.reason]));
        if (result.backedUp.length > 0) {
            void vscode.window.showWarningMessage(Messages.backedUp(result.backedUp));
        }
        if (result.teamChanged) {
            const counts = countRoles(this.resolved);
            TelemetryService.getInstance().sendEvent(
                'customSkills.synced',
                { interactive: String(this.interactive > 0) },
                { ...counts, applied: result.applied.length, blocked: result.blocked.length }
            );
            if (this.interactive === 0) {
                this.notifyApplied(describeCounts(counts));
            }
        }
        this.emitter.fire();
    }

    private notifyApplied(summary: string): void {
        const progress = this.host?.flowsWithProgress() ?? 0;
        void vscode.window.showInformationMessage(Messages.applied(summary, progress > 0));
    }

    public getViewState(): CustomSkillsViewState {
        const folder = this.getFolder();
        return {
            folder,
            scan: this.scan,
            resolved: this.resolved,
            blocked: this.blocked,
            pending: this.pending,
            awaitingProject: !!folder && !this.host?.hasProject(),
        };
    }

    // ─── Commands ────────────────────────────────────────────────────────────

    private async runInteractive<T>(work: () => Promise<T>): Promise<T> {
        this.interactive += 1;
        try {
            return await work();
        } finally {
            this.interactive -= 1;
        }
    }

    private async syncAndReport(): Promise<void> {
        await this.runInteractive(async () => {
            this.refresh();
            const scan = this.scan;
            if (!scan) {
                return;
            }
            if (!scan.exists) {
                void vscode.window.showWarningMessage(Messages.folderMissing(scan.folder));
                return;
            }
            if (scan.problems.length > 0) {
                void vscode.window.showWarningMessage(
                    Messages.folderProblem(path.basename(scan.folder), scan.problems[0])
                );
            }
            await this.reviewScripts();
            this.refresh();
            const summary = describeCounts(countRoles(this.resolved));
            const syncsBefore = this.syncCount;
            const outcome = await this.applyChanges();
            const synced = this.syncCount !== syncsBefore ? this.lastSync : undefined;
            if (outcome === 'no-project') {
                void vscode.window.showInformationMessage(Messages.awaitingDiscovery(summary));
            } else if (outcome === 'deferred') {
                void vscode.window.showInformationMessage(Messages.deferred(summary));
            } else if (synced?.teamChanged) {
                this.notifyApplied(summary);
            } else {
                void vscode.window.showInformationMessage(Messages.upToDate(summary));
            }
        });
    }

    /** Pick the folder with the team's skills and apply it. */
    public async selectFolder(): Promise<void> {
        const current = this.getFolder();
        const picked = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            defaultUri: current
                ? vscode.Uri.file(current)
                : vscode.workspace.workspaceFolders?.[0]?.uri,
            openLabel: Messages.openLabel,
            title: Messages.pickerTitle,
        });
        if (!picked || picked.length === 0) {
            return;
        }
        const folder = picked[0].fsPath;
        const destination = this.destinationSkillsDir();
        if (destination && isSameOrInsideReal(folder, destination)) {
            void vscode.window.showErrorMessage(Messages.destinationSelected);
            return;
        }
        await this.saveFolder(folder);
        await this.syncAndReport();
        void vscode.commands.executeCommand(VIEW_FOCUS_COMMAND).then(undefined, () => undefined);
    }

    /** Scan the folder again, review new scripts and apply. */
    public async resync(): Promise<void> {
        if (!this.getFolder()) {
            const choice = await vscode.window.showInformationMessage(
                Messages.noFolder,
                Messages.selectFolder
            );
            if (choice === Messages.selectFolder) {
                await this.selectFolder();
            }
            return;
        }
        await this.syncAndReport();
    }

    /** Stop using the custom skills folder and restore the built-in skills. */
    public async removeFolder(): Promise<void> {
        const folder = this.getFolder();
        if (!folder) {
            void vscode.window.showInformationMessage(Messages.noFolder);
            return;
        }
        const confirm = await vscode.window.showWarningMessage(
            Messages.removeConfirm(path.basename(folder)),
            { modal: true },
            Messages.remove
        );
        if (confirm !== Messages.remove) {
            return;
        }
        await this.runInteractive(async () => {
            await this.saveFolder(undefined);
            this.refresh();
            const outcome = await this.applyChanges();
            void vscode.window.showInformationMessage(
                outcome === 'deferred' ? Messages.removedDeferred : Messages.removed
            );
        });
    }

    /** Choose how a team skill is used (from the view's skill row or the Command Palette). */
    public async changeRole(arg?: unknown): Promise<void> {
        const item = await this.pickSkill(arg);
        if (!item) {
            return;
        }
        const choice = await this.pickRole(item, this.host?.builtInSkillNames() ?? []);
        if (!choice) {
            return;
        }
        await this.saveRole(item.name, choice.entry);
        await this.syncAndReport();
    }

    private async pickSkill(arg: unknown): Promise<ResolvedSkill | undefined> {
        const name =
            typeof arg === 'object' && arg !== null && 'skillName' in arg
                ? String((arg as { skillName: unknown }).skillName)
                : undefined;
        const candidates = this.resolved.filter((item) => item.status !== 'invalid');
        if (candidates.length === 0) {
            void vscode.window.showInformationMessage(Messages.nothingToChange);
            return undefined;
        }
        const named = name ? candidates.find((candidate) => candidate.name === name) : undefined;
        if (named) {
            return named;
        }
        const picked = await vscode.window.showQuickPick(
            candidates.map((candidate) => ({
                label: candidate.name,
                description: this.describeRole(candidate),
                candidate,
            })),
            { title: Messages.pickSkillTitle }
        );
        return picked?.candidate;
    }

    /** Ask for a role (and its target or steps); an undefined entry means "use the default". */
    private async pickRole(
        item: ResolvedSkill,
        builtInNames: readonly string[]
    ): Promise<{ entry: RoleSetting | undefined } | undefined> {
        const isBuiltInName = builtInNames.includes(item.name);
        const choice = await vscode.window.showQuickPick(
            // A skill named after a built-in skill can only override, replace or be ignored
            ROLE_OPTIONS.filter(
                (option) => !isBuiltInName || (option.role !== 'add' && option.role !== 'global')
            ).map((option) => ({
                ...option,
                label:
                    option.role === item.role && item.source === 'settings'
                        ? `$(check) ${option.label}`
                        : option.label,
            })),
            {
                title: Messages.roleTitle(item.name),
                placeHolder: Messages.roleCurrent(this.describeRole(item)),
            }
        );
        if (!choice) {
            return undefined;
        }
        if (choice.role === 'default') {
            return { entry: undefined };
        }
        if (choice.role === 'override' || choice.role === 'replace') {
            if (isBuiltInName) {
                return { entry: { role: choice.role } };
            }
            const target = await vscode.window.showQuickPick(
                builtInNames.map((builtIn) => ({
                    label: builtIn,
                    picked: builtIn === item.target,
                })),
                { title: Messages.targetTitle(choice.role, item.name) }
            );
            return target ? { entry: { role: choice.role, target: target.label } } : undefined;
        }
        if (choice.role === 'add') {
            const picked = await vscode.window.showQuickPick(
                SKILL_STAGES.map((stage) => ({
                    label: SKILL_STAGE_LABELS[stage],
                    stage,
                    picked: item.role === 'add' && item.stages.includes(stage),
                })),
                { canPickMany: true, title: Messages.stagesTitle(item.name) }
            );
            if (!picked) {
                return undefined;
            }
            const stages: SkillStage[] =
                picked.length > 0 ? picked.map((option) => option.stage) : [...SKILL_STAGES];
            return { entry: { role: 'add', stages } };
        }
        return { entry: { role: choice.role } };
    }

    private describeRole(item: ResolvedSkill): string {
        switch (item.role) {
            case 'override':
                return `Override ${item.target}`;
            case 'replace':
                return `Replace ${item.target}`;
            case 'add':
                return `Add (${formatStages(item.stages)})`;
            case 'global':
                return 'Global standard';
            default:
                return 'Ignore';
        }
    }

    public dispose(): void {
        if (this.watchTimer) {
            clearTimeout(this.watchTimer);
        }
        this.stopWaiting();
        this.watcher?.dispose();
        this.emitter.dispose();
        this.disposables.forEach((disposable) => disposable.dispose());
        this.disposables.length = 0;
        CustomSkillsService.instance = undefined;
    }
}
