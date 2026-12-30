import * as path from 'path';
import mock from 'mock-require';
import type * as vscode from 'vscode';
import type { FlowGroupsResult } from '../services/LLMFlowGenerator';

class TestEventEmitter<T> {
    private readonly listeners = new Set<(event: T) => unknown>();

    public readonly event = (
        listener: (event: T) => unknown,
        thisArgs?: unknown,
        disposables?: vscode.Disposable[]
    ): vscode.Disposable => {
        const boundListener = listener.bind(thisArgs);
        this.listeners.add(boundListener);
        const disposable = {
            dispose: () => {
                this.listeners.delete(boundListener);
            },
        };
        disposables?.push(disposable);
        return disposable;
    };

    public fire(event: T): void {
        for (const listener of this.listeners) {
            listener(event);
        }
    }

    public dispose(): void {
        this.listeners.clear();
    }
}

export const testHost = {
    workspaceFolders: [] as { uri: { fsPath: string }; name: string; index: number }[],
    flowGroups: undefined as FlowGroupsResult | undefined,
    analyzedFlowIds: new Set<string>(),
    logs: [] as { level: string; message: string }[],
    tools: new Map<string, vscode.LanguageModelTool<unknown>>(),
};

mock('vscode', {
    EventEmitter: TestEventEmitter,
    LanguageModelTextPart: class {
        constructor(public readonly value: string) {}
    },
    LanguageModelToolResult: class {
        constructor(public readonly content: unknown[]) {}
    },
    Uri: {
        joinPath: (uri: { fsPath: string }, ...segments: string[]) => ({
            fsPath: path.join(uri.fsPath, ...segments),
        }),
    },
    extensions: {
        getExtension: () => ({
            extensionUri: { fsPath: path.resolve(__dirname, '..', '..') },
        }),
    },
    lm: {
        registerTool: (name: string, tool: vscode.LanguageModelTool<unknown>) => {
            testHost.tools.set(name, tool);
            return { dispose: () => testHost.tools.delete(name) };
        },
    },
    workspace: {
        get workspaceFolders() {
            return testHost.workspaceFolders;
        },
        getConfiguration: () => ({
            get: (_key: string, defaultValue?: unknown) => defaultValue,
        }),
    },
});

// Keep UI/LLM and telemetry boundaries out of the Node unit-test process.
mock(path.resolve(__dirname, '../views/discovery/SourceFlowVisualizer.js'), {
    SourceFlowVisualizer: {
        getStaticCachedFlowGroups: () => testHost.flowGroups,
        getGroupAnalysis: (flowId: string) => testHost.analyzedFlowIds.has(flowId),
        applyFlowGroups: async (result: FlowGroupsResult) => {
            testHost.flowGroups = result;
        },
    },
});
mock(path.resolve(__dirname, '../services/TelemetryService.js'), {
    TelemetryService: {
        getInstance: () => ({
            sendLog: (level: string, message: string) => {
                testHost.logs.push({ level, message });
            },
            logStep: () => undefined,
        }),
    },
});
