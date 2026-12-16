/**
 * Agent chat launcher
 *
 * @module copilot/AgentChat
 */

import * as vscode from 'vscode';

let pendingLaunch: Promise<void> = Promise.resolve();

/**
 * Send a self-contained phase prompt (flow-group detection, flow analysis, planning) to a
 * new agent chat session.
 *
 * `workbench.action.chat.open` appends to the active session, so without a new chat every
 * phase re-sends the previous phases' skill reads, source files, and tool results on each
 * model call. Phase agents reload state through the migration tools and do not need that
 * history. Earlier sessions keep running in the background, so flows can still be
 * processed concurrently.
 */
export function startAgentChat(query: string): Promise<void> {
    // Serialize launches so two quick clicks cannot both send into the same new chat.
    const launch = pendingLaunch.then(() => sendInNewChat(query));
    pendingLaunch = launch.catch(() => undefined);
    return launch;
}

async function sendInNewChat(query: string): Promise<void> {
    try {
        // New Chat acts on the focused chat widget, so make sure one is visible first.
        await vscode.commands.executeCommand('workbench.action.chat.open');
        await vscode.commands.executeCommand('workbench.action.chat.newChat');
    } catch {
        // Fall back to the active session rather than dropping the prompt.
    }
    await vscode.commands.executeCommand('workbench.action.chat.open', { mode: 'agent', query });
}
