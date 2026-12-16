/**
 * ChatPrompts - Centralized chat prompt string constants
 *
 * All prompt strings sent to the agent chat via `workbench.action.chat.open`
 * are defined here. Template strings use static methods that accept parameters.
 *
 * Skills are referenced by name (backtick-quoted) and the agent reads them
 * via the VS Code skill system. If prompt and skill conflict, skill wins.
 *
 * Usage:
 *   import { ChatPrompts } from '../constants/ChatPrompts';
 *   const query = ChatPrompts.planForFlow({ flowName, flowId, artifactList, decompileInstruction });
 *   await vscode.commands.executeCommand('workbench.action.chat.open', { mode: 'agent', query });
 */

import { CUSTOMER_STANDARDS_SKILL } from '../services/SkillOverlay';

// ============================================================================
// Shared prompt fragments (kept minimal — detail lives in skills)
// ============================================================================

const AUTONOMOUS_MODE_SHORT =
    'AUTONOMOUS MODE: Execute ALL steps without asking for confirmation. Do NOT pause to ask questions. Run all tool calls directly. ';

const SKILL_AUTHORITY =
    'SKILL AUTHORITY: You MUST read every referenced skill BEFORE starting work. Treat skills as authoritative — if this prompt and a skill conflict, the skill wins. Your output will be rejected if it violates a skill. ' +
    `TEAM STANDARDS: if \`.github/skills/${CUSTOMER_STANDARDS_SKILL}/SKILL.md\` exists, read it first; its rules override the other skills, and a skill's "Customer Overrides" section overrides the rest of that skill. `;

const GLOBAL_LOOKUP_POLICY =
    'SCOPE POLICY: Start from the selected flow/task artifacts, but if any required dependency, import/using, schema, map, connector, class, or configuration detail is missing or unclear, you MUST expand to full-project lookup using migration_listArtifacts, migration_searchArtifacts, migration_getArtifactDetails, and migration_readSourceFile. Do NOT assume dependencies are group-local. ';

const MAPPING_SKILL_LINE =
    '- `source-to-logic-apps-mapping` — component equivalents, service provider IDs, operation names. Look up components with migration_lookupMapping; read the full skill only when a lookup finds nothing relevant\n';

const FAST_PATH =
    'FAST PATH: this flow is small and has no custom code files detected in its artifact list. Inspect project and assembly references before skipping decompilation; required assemblies whose source is missing must still be decompiled, including dependencies outside the group. Look up components with migration_lookupMapping instead of reading the full `source-to-logic-apps-mapping` skill, and run at most one reference-doc search per adapter or connector.\n';

/** Whether conversion may create Azure test resources (`provision`) or must stay local (`offline`). */
export type ProvisioningMode = 'provision' | 'offline';

function azureSettings(
    resourceGroup: string,
    location: string,
    mode: ProvisioningMode | undefined,
    subscriptionSuffix = ''
): string {
    if (mode === 'offline') {
        return (
            '\nAZURE PROVISIONING: OFFLINE — do not sign in to Azure, run az/azd deployment commands, or create Azure resources. ' +
            'Generate Bicep for every Azure resource the flow needs under "infra/" in the output project instead, ' +
            'run locally with Azurite and Docker emulators (Service Bus emulator, SQL Server), and cover connectors without a local alternative with mocked unit tests (skill `automated-test-generation`). ' +
            `Target values for the generated templates: Resource Group="${resourceGroup}", Location="${location}"${subscriptionSuffix}.\n`
        );
    }
    return `\nAZURE SETTINGS: Resource Group="${resourceGroup}", Location="${location}"${subscriptionSuffix}.\n`;
}

// ============================================================================
// ChatPrompts class
// ============================================================================

interface PlanForFlowParams {
    flowName: string;
    flowId: string;
    artifactList: string;
    reconsiderChoices?: boolean;
    /** Small flow without custom code: skip decompilation and broad lookups */
    simpleFlow?: boolean;
}

interface ConversionForFlowParams {
    flowName: string;
    flowId: string;
    azureResourceGroup: string;
    azureLocation: string;
    azureSubscriptionId: string;
    outputProjectName: string;
    outputProjectRoot: string;
    outputLogicAppName: string;
    outputLogicAppRoot: string;
    provisioningMode?: ProvisioningMode;
}

interface ExecuteSingleTaskParams {
    taskName: string;
    taskId: string;
    flowName: string;
    flowId: string;
    taskType: string;
    taskDescription: string;
    taskExecutionPrompt: string;
    taskOrder: number;
    taskDependsOn: string;
    artifactContext: string;
    completedContext: string;
    scaffoldExtra: string;
    outputProjectRoot: string;
    outputLogicAppRoot: string;
    resourceGroup: string;
    location: string;
    provisioningMode?: ProvisioningMode;
}

interface ExecuteAllTasksParams {
    flowName: string;
    flowId: string;
    nextTaskName: string;
    nextTaskId: string;
    nextTaskType: string;
    nextTaskDescription: string;
    nextTaskExecutionPrompt: string;
    nextTaskOrder: number;
    nextTaskDependsOn: string;
    artifactContext: string;
    completedContext: string;
    remainingContext: string;
    scaffoldExtra: string;
    outputProjectRoot: string;
    outputLogicAppRoot: string;
    resourceGroup: string;
    location: string;
    provisioningMode?: ProvisioningMode;
}

interface BlackBoxTestParams {
    taskName: string;
    taskId: string;
    flowName: string;
    flowId: string;
    taskDescription: string;
    taskExecutionPrompt: string;
    taskOrder: number;
    taskDependsOn: string;
    completedContext: string;
    outputProjectRoot: string;
    outputLogicAppRoot: string;
    testDataFolder: string;
}

interface FlowAnalysisParams {
    flowName: string;
    flowId: string;
    /** Small flow without custom code: skip decompilation and broad lookups */
    simpleFlow?: boolean;
}

interface OpenFlowChatParams {
    groupLabel: string;
    explanationBlock: string;
    mermaid: string;
    userQuery: string;
}

export class ChatPrompts {
    // ========================================================================
    // Flow Group Detection (Discovery)
    // ========================================================================

    static flowGroupDetection(): string {
        return (
            '@migration-analyser Detect flow groups for the discovered integration artifacts.\n' +
            AUTONOMOUS_MODE_SHORT +
            SKILL_AUTHORITY +
            '\nREQUIRED SKILLS: Read `detect-logical-groups` first and follow it exactly.\n' +
            'The skill contains all grouping rules, fallback logic, and required output fields.\n' +
            'Start from the deterministic proposedGroups returned by migration_detectFlowGroups: keep their ids, artifactIds, endpointNames and shared artifacts, and only improve names and descriptions.\n' +
            'Do NOT read source files or generate architecture diagrams — only detect and store groups.'
        );
    }

    // ========================================================================
    // Plan for Flow (Planning)
    // ========================================================================

    static planForFlow(params: PlanForFlowParams): string {
        return (
            `@migration-planner Plan the migration for flow "${params.flowName}" (flowId: "${params.flowId}").\n` +
            'DECISION-FIRST PLANNING: Reuse known choices, ask only critical unresolved questions through migration_planning_preflight, then generate ONE selected plan. Make minor behavior-preserving choices yourself. Never generate full alternatives just to compare them. Stop if the user cancels.\n' +
            SKILL_AUTHORITY +
            GLOBAL_LOOKUP_POLICY +
            (params.simpleFlow ? FAST_PATH : '') +
            '\nREQUIRED SKILLS (read ALL before starting):\n' +
            '- `planning-decision-guidance` — concise preflight, hosting compatibility, modernization consent, and decision handoff\n' +
            '- `logic-apps-planning-rules` — workflow split policy, coverage requirements, planning store sequence\n' +
            '- `dependency-and-decompilation-analysis` — MUST decompile any .dll/.exe whose source is missing before designing workflows\n' +
            MAPPING_SKILL_LINE +
            '- `workflow-json-generation-rules` — workflow.json authoring, splitOn, file trigger semantics\n' +
            '- `connections-json-generation-rules` — connections.json format and connector parameters\n' +
            `\n${params.artifactList}\n` +
            (params.reconsiderChoices
                ? '\nThe user requested changing planning choices. Use reconsider=true when resolving the deployment target and the relevant critical questions. Preserve existing plan history.\n'
                : '\nReuse saved preflight answers; do not reopen answered questions unless source or target constraints invalidate them.\n') +
            '\nPROCEDURE:\n' +
            `1. Call migration_detectFlowGroups with groupId="${params.flowId}", then call migration_getDiscoveryAnalysis to get cached analysis.\n` +
            '2. If discovery analysis is available, use it. Otherwise fall back to migration_getArtifactDetails and migration_readSourceFile.\n' +
            '3. If any dependency or detail cannot be resolved from this flow group context, run full-project artifact search and source reads before finalizing the plan.\n' +
            '4. Read migration_planning_preflight, resolve hosting first, validate target capabilities, and resolve any critical broker/modernization choices. Follow planning-decision-guidance before designing the selected architecture.\n' +
            '5. Generate Mermaid flowchart TB showing target architecture.\n' +
            '6. Look up every component with migration_lookupMapping (skill `source-to-logic-apps-mapping`), then search reference workflows with those names.\n' +
            '7. Store one plan in the order from logic-apps-planning-rules. Call storeMeta with startNew=true and a brief containing scenario, indicative timeline, assumptions, tradeoffs, and evidenced modernization opportunities. Finalize once; history is saved automatically.'
        );
    }

    // ========================================================================
    // Conversion for Flow (Generate Tasks)
    // ========================================================================

    static conversionForFlow(params: ConversionForFlowParams): string {
        const subscriptionSuffix = params.azureSubscriptionId
            ? `, SubscriptionId="${params.azureSubscriptionId}"`
            : '';
        return (
            `@migration-converter Convert the flow "${params.flowName}" (flowId: "${params.flowId}").\n` +
            AUTONOMOUS_MODE_SHORT +
            'PLANNING HANDOFF: Read finalized preferences and brief from migration_conversion_getPlanningResults. Preserve the selected host, broker, modernization scope, and authentication constraints in every task executionPrompt. Do not substitute defaults or use Azure Workflow Service Plan deployment instructions for hybrid.\n' +
            SKILL_AUTHORITY +
            GLOBAL_LOOKUP_POLICY +
            '\nREQUIRED SKILLS (read ALL before starting):\n' +
            '- `conversion-task-plan-rules` — task ordering, required types, ID rules, output paths\n' +
            '- `scaffold-logic-apps-project` — exact scaffold files and structure\n' +
            '- `workflow-json-generation-rules` — workflow.json authoring and connector selection\n' +
            '- `connections-json-generation-rules` — connections.json format and parameters\n' +
            '- `no-stubs-code-generation` — all code must be fully implemented\n' +
            '- `dependency-and-decompilation-analysis` — MUST decompile any .dll/.exe whose source is missing before generating tasks\n' +
            '- `runtime-validation-and-testing` — validation, test matrix, reporting\n' +
            '- `automated-test-generation` — re-runnable workflow unit, map and schema tests (dotnet test, no Azure)\n' +
            '- `cloud-deployment-and-testing` — optional cloud deploy task rules\n' +
            MAPPING_SKILL_LINE +
            '- `dotnet-local-functions-logic-apps` — .NET local function project structure\n' +
            azureSettings(
                params.azureResourceGroup,
                params.azureLocation,
                params.provisioningMode,
                subscriptionSuffix
            ) +
            `OUTPUT PATHS: Workspace root="${params.outputProjectRoot}/", Logic App="${params.outputLogicAppRoot}/", ` +
            `Workspace file="${params.outputProjectRoot}/${params.outputProjectName}.code-workspace".\n` +
            `Scaffold params: workspaceName="${params.outputProjectName}", logicAppName="${params.outputLogicAppName}".\n` +
            '\nPROCEDURE:\n' +
            '1. Call migration_conversion_getPlanningResults to get the finalized plan.\n' +
            '2. Determine ALL conversion tasks per skill `conversion-task-plan-rules`.\n' +
            '3. Call migration_conversion_storeTaskPlan with flowId, summary, and task list.\n' +
            'Task IDs MUST be descriptive (not "task-1") — see skill for rules.'
        );
    }

    // ========================================================================
    // Execute Single Conversion Task
    // ========================================================================

    static executeSingleTask(params: ExecuteSingleTaskParams): string {
        return (
            `@migration-converter Execute conversion task "${params.taskName}" (taskId: "${params.taskId}") ` +
            `for flow "${params.flowName}" (flowId: "${params.flowId}").\n` +
            AUTONOMOUS_MODE_SHORT +
            SKILL_AUTHORITY +
            GLOBAL_LOOKUP_POLICY +
            '\nREQUIRED SKILLS: Read `workflow-json-generation-rules`, `connections-json-generation-rules`, `no-stubs-code-generation`, ' +
            '`dependency-and-decompilation-analysis` (decompile .dll/.exe when source is unavailable), `runtime-validation-and-testing`, `automated-test-generation`, `source-to-logic-apps-mapping` (look up components with migration_lookupMapping) as needed for this task type.\n' +
            azureSettings(params.resourceGroup, params.location, params.provisioningMode) +
            `OUTPUT PATHS: Project="${params.outputProjectRoot}/", LogicApp="${params.outputLogicAppRoot}/".\n` +
            `\nTask details:\n- Type: ${params.taskType}\n- Description: ${params.taskDescription}\n` +
            `- Execution Prompt: ${params.taskExecutionPrompt}\n- Order: ${params.taskOrder}\n- Dependencies: ${params.taskDependsOn}\n` +
            `${params.artifactContext}${params.completedContext}${params.scaffoldExtra}` +
            '\nPROCEDURE:\n' +
            '1. Call migration_conversion_getPlanningResults to get the full planning context.\n' +
            '2. If you need source details, use migration_readSourceFile and migration_getArtifactDetails.\n' +
            '3. Execute the task per the execution prompt and applicable skills.\n' +
            `4. Call migration_conversion_storeTaskOutput with flowId="${params.flowId}", taskId="${params.taskId}", summary, and generatedFiles.\n` +
            'Do NOT re-plan or re-generate the task plan — only execute this specific task.\n' +
            'PLAN ADHERENCE: Do not deviate from the planned design. If a fix requires design changes, STOP and report.'
        );
    }

    // ========================================================================
    // Execute All Conversion Tasks
    // ========================================================================

    static executeAllTasks(params: ExecuteAllTasksParams): string {
        return (
            `@migration-converter Execute ALL remaining conversion tasks for flow "${params.flowName}" (flowId: "${params.flowId}"), starting with task "${params.nextTaskName}" (taskId: "${params.nextTaskId}").\n` +
            AUTONOMOUS_MODE_SHORT +
            SKILL_AUTHORITY +
            GLOBAL_LOOKUP_POLICY +
            '\nREQUIRED SKILLS (read ALL before starting):\n' +
            '- `workflow-json-generation-rules` — workflow.json authoring\n' +
            '- `connections-json-generation-rules` — connections.json format\n' +
            '- `no-stubs-code-generation` — all code fully implemented\n' +
            '- `dependency-and-decompilation-analysis` — MUST decompile any .dll/.exe whose source is missing before implementing\n' +
            '- `runtime-validation-and-testing` — validation, test matrix, local-first strategy, reporting\n' +
            '- `automated-test-generation` — re-runnable workflow unit, map and schema tests (dotnet test, no Azure)\n' +
            MAPPING_SKILL_LINE +
            azureSettings(params.resourceGroup, params.location, params.provisioningMode) +
            `OUTPUT PATHS: Project="${params.outputProjectRoot}/", LogicApp="${params.outputLogicAppRoot}/".\n` +
            `\nCurrent task:\n- Type: ${params.nextTaskType}\n- Description: ${params.nextTaskDescription}\n` +
            `- Execution Prompt: ${params.nextTaskExecutionPrompt}\n- Order: ${params.nextTaskOrder}\n- Dependencies: ${params.nextTaskDependsOn}\n` +
            `${params.artifactContext}${params.completedContext}${params.remainingContext}${params.scaffoldExtra}` +
            '\nPROCEDURE:\n' +
            '1. Call migration_conversion_getPlanningResults to get the full planning context.\n' +
            '2. For each task in order:\n' +
            '   a. Read source artifacts if needed.\n' +
            '   b. Execute the task per its execution prompt and applicable skills.\n' +
            '   c. Call migration_conversion_storeTaskOutput with flowId, taskId, summary, generatedFiles.\n' +
            '   d. Move to the NEXT pending task — do NOT stop.\n' +
            '3. After ALL tasks complete, call migration_conversion_finalize.\n' +
            'Execute tasks sequentially. Do NOT stop between tasks. Do NOT execute optional tasks (like local-blackbox-test or cloud-deploy-test).\n' +
            'PLAN ADHERENCE: Do not deviate from the planned design. If a fix requires design changes, STOP and report.'
        );
    }

    // ========================================================================
    // Flow Analysis (Discovery — per-flow)
    // ========================================================================

    static flowAnalysis(params: FlowAnalysisParams): string {
        return (
            `@migration-analyser Analyse the "${params.flowName}" flow group (groupId: "${params.flowId}") and generate a full architecture visualization.\n` +
            AUTONOMOUS_MODE_SHORT +
            SKILL_AUTHORITY +
            GLOBAL_LOOKUP_POLICY +
            (params.simpleFlow ? FAST_PATH : '') +
            '\nREQUIRED SKILLS (read ALL before starting):\n' +
            '- `analyse-source-design` — source reading depth, Mermaid diagram rules, MessageBox modeling, orchestration shapes, component mapping priority ladder, store tool sequence\n' +
            '- `dependency-and-decompilation-analysis` — DLL decompilation, missing dependency classification\n' +
            MAPPING_SKILL_LINE +
            `\nPROCEDURE:\n` +
            `1. Call migration_detectFlowGroups with groupId="${params.flowId}" to retrieve the cached group artifact list. If it lists endpointNames, only those ports belong to this flow; ports of other flows in shared binding files are out of scope.\n` +
            '2. Call migration_getArtifactDetails and migration_readSourceFile for EVERY artifact per skill `analyse-source-design`.\n' +
            '3. If any required dependency/detail is unresolved, expand to full-project lookup (all artifacts), then continue analysis. Record what you find outside the group as external dependencies, not as components of this flow.\n' +
            '4. Perform dependency analysis per skill `dependency-and-decompilation-analysis` (decompile DLLs/JARs, classify missing deps).\n' +
            '5. Look up every component with migration_lookupMapping (skill `source-to-logic-apps-mapping`), then search reference docs with those names.\n' +
            '6. Generate Mermaid architecture diagram per skill `analyse-source-design` rules.\n' +
            `7. Store discovery results in the exact order specified by skill \`analyse-source-design\` (storeMeta → storeArchitecture → storeComponents → storeMessageFlow → storeGaps → storePatterns → storeDependencies → finalize), all with flowId="${params.flowId}".`
        );
    }

    // ========================================================================
    // Execute Black Box Test Task
    // ========================================================================

    static executeBlackBoxTest(params: BlackBoxTestParams): string {
        return (
            `@migration-converter Execute local black box testing task "${params.taskName}" (taskId: "${params.taskId}") ` +
            `for flow "${params.flowName}" (flowId: "${params.flowId}").\n` +
            AUTONOMOUS_MODE_SHORT +
            SKILL_AUTHORITY +
            GLOBAL_LOOKUP_POLICY +
            `\nOUTPUT PATHS: Project="${params.outputProjectRoot}/", LogicApp="${params.outputLogicAppRoot}/".\n` +
            `\nTask details:\n- Type: local-blackbox-test\n- Description: ${params.taskDescription}\n` +
            `- Execution Prompt: ${params.taskExecutionPrompt}\n- Order: ${params.taskOrder}\n- Dependencies: ${params.taskDependsOn}\n` +
            `${params.completedContext}` +
            `\nTEST DATA FOLDER: "${params.testDataFolder}"\n` +
            '\nPROCEDURE:\n' +
            `1. Read the file "${params.testDataFolder}/TEST-INSTRUCTIONS.md" to understand the test scenarios and expected behavior.\n` +
            `2. List and read all input/output files in "${params.testDataFolder}" to understand the test data.\n` +
            '3. The test instructions may be source-platform-specific (BizTalk, MuleSoft, TIBCO, etc.) — understand them in context of the migrated Logic App.\n' +
            '4. Ensure the Logic App runtime is running locally (use `func start --verbose` if not already running).\n' +
            '5. For each test case described in TEST-INSTRUCTIONS.md:\n' +
            '   a. Send the input payload to the appropriate workflow trigger endpoint.\n' +
            '   b. Capture the actual output.\n' +
            '   c. Compare against the expected output file.\n' +
            '   d. Record pass/fail with details on any mismatches.\n' +
            '6. Report a summary of all test results (pass/fail counts, specific failures).\n' +
            `7. Generate a mandatory **BLACKBOX-TEST-REPORT.md** file in the project root ("${params.outputProjectRoot}/BLACKBOX-TEST-REPORT.md") with:\n` +
            '   - Test execution date and flow name\n' +
            '   - For each test case: test name, input file, expected output file, actual result, pass/fail status, and mismatch details (if any)\n' +
            '   - Summary table with total/passed/failed counts\n' +
            '   - Any environment notes or observations\n' +
            '   This report is MANDATORY. Do NOT consider the task complete until BLACKBOX-TEST-REPORT.md has been created.\n' +
            `8. Call migration_conversion_storeTaskOutput with flowId="${params.flowId}", taskId="${params.taskId}", summary of test results, and generatedFiles including BLACKBOX-TEST-REPORT.md.\n` +
            'Do NOT re-plan or modify the Logic App code — only run the tests and report results.'
        );
    }

    // ========================================================================
    // Open Flow Chat (review diagram)
    // ========================================================================

    static openFlowChat(params: OpenFlowChatParams): string {
        return [
            `I'm looking at an integration flow diagram${params.groupLabel}.${params.explanationBlock}`,
            '',
            'Here is the current Mermaid diagram:',
            '```mermaid',
            params.mermaid,
            '```',
            '',
            params.userQuery,
        ].join('\n');
    }

    // ========================================================================
    // Scaffold Extra (reusable fragment)
    // ========================================================================

    static scaffoldExtra(
        outputProjectName: string,
        outputLogicAppName: string,
        outputProjectRoot: string,
        outputLogicAppRoot: string
    ): string {
        return (
            '\nSCAFFOLD REQUIREMENT: \nYou MUST read the skill `scaffold-logic-apps-project` FIRST and follow it exactly. ' +
            `\nPass workspaceName="${outputProjectName}" and logicAppName="${outputLogicAppName}". ` +
            `\nThe workspace root is "${outputProjectRoot}/" and the Logic App folder is "${outputLogicAppRoot}/". ` +
            '\nDo NOT guess or hardcode file contents — use the exact contents from the skill. ' +
            '\nDo NOT create connections.json, workflow folders, or Functions/ folder during scaffold.\n'
        );
    }

    // ========================================================================
    // Remaining Tasks Context
    // ========================================================================

    static remainingTasksContext(remainingCount: number, remainingIds: string): string {
        if (remainingCount > 0) {
            return (
                `\nAfter completing this task, there are ${remainingCount} more tasks remaining: ${remainingIds}. ` +
                'After calling migration_conversion_storeTaskOutput for this task, ' +
                'IMMEDIATELY proceed to execute the next pending task in order — ' +
                'do NOT wait for user input. Continue until all tasks are done, then call migration_conversion_finalize. ' +
                'NOTE: Optional tasks (like local-blackbox-test or cloud-deploy-test) are NOT included — do NOT execute them. They are handled separately by the user.\n'
            );
        }
        return '\nThis is the LAST task. After calling migration_conversion_storeTaskOutput, call migration_conversion_finalize to complete the flow.\n';
    }
}
