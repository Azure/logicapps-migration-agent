import * as assert from 'assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createWorkspace, disposeWorkspace } from '../helpers/workspace';
import { IbmAceMapParser } from '../../parsers/ibmace/IbmAceMapParser';
import {
    IbmAceMessageFlowParser,
    parseEsqlReference,
} from '../../parsers/ibmace/IbmAceMessageFlowParser';
import { IbmAceProjectParser } from '../../parsers/ibmace/IbmAceProjectParser';
import { analyzeEsql } from '../../parsers/ibmace/IbmAceEsqlParser';
import { getNodeDefinition, resolveBuiltInNodeType } from '../../parsers/ibmace/IbmAceNodeCatalog';
import type {
    IbmAceEsqlExtension,
    IbmAceFlowExtension,
    IbmAceMapExtension,
    IbmAcePolicyExtension,
    IbmAceProjectExtension,
} from '../../parsers/ibmace/types';
import { ArtifactScanner } from '../../stages/discovery/ArtifactScanner';
import { PlatformDetector } from '../../stages/discovery/PlatformDetector';
import { ParsedArtifact, ScanResult } from '../../stages/discovery/types';

const fixtureRoot = path.resolve(__dirname, '../../../src/test/fixtures/ibmace');
const appPath = path.join(fixtureRoot, 'OrderApp');
const policyProjectPath = path.join(fixtureRoot, 'OrderPolicies');
const flowPath = path.join(appPath, 'com', 'acme', 'OrderFlow.msgflow');
const esqlPath = path.join(appPath, 'com', 'acme', 'OrderFlow.esql');

/** Literal secrets planted in the fixtures; none may leak into IR. */
const PLANTED_SECRETS = [
    'FixtureLiteral123',
    'LiteralKeyValue',
    'FixturePolicyLiteral',
    'FixtureTokenLiteral',
];

function artifactFor(scan: ScanResult, relativePath: string): ParsedArtifact {
    const found = scan.parsedArtifacts.find(
        (item) => item.sourcePath.split(path.sep).join('/') === relativePath
    );
    assert.ok(found, `artifact not found: ${relativePath}`);
    return found;
}

function ext<T>(artifact: ParsedArtifact): T {
    return artifact.ir.extensions?.['ibmace'] as unknown as T;
}

describe('IBM ACE Discovery stage', () => {
    let workspace: string;
    let scan: ScanResult;
    beforeEach(async () => {
        workspace = createWorkspace();
        scan = await ArtifactScanner.getInstance().scan(fixtureRoot, 'ibmace');
    });
    afterEach(() => disposeWorkspace(workspace));

    it('detects IBM ACE from message flows, ESQL and policy projects', async () => {
        const detection = await PlatformDetector.getInstance().detect(fixtureRoot);
        assert.equal(detection.platform, 'ibmace');
        assert.equal(detection.version, 'ACE 11/12');
        assert.ok(
            detection.indicators.some((item) => item.match === '2 message flow/subflow file(s)')
        );
        assert.ok(detection.indicators.some((item) => item.match === '1 ESQL file(s)'));
        assert.ok(
            detection.indicators.some((item) => item.match === '2 IBM ACE Toolkit project(s)')
        );
    });

    it('scans every fixture artifact with the IBM ACE parsers and no parse errors', () => {
        assert.deepEqual(scan.parseErrors, []);
        const parsed = scan.parsedArtifacts
            .filter((item) => item.ir.metadata.source.platform === 'ibmace')
            .map((item) => item.sourcePath.split(path.sep).join('/'))
            .sort();
        for (const expected of [
            'OrderApp/.project',
            'OrderApp/com/acme/OrderFlow.esql',
            'OrderApp/com/acme/OrderFlow.msgflow',
            'OrderApp/com/acme/OrderTransform.map',
            'OrderApp/com/acme/common/ErrorHandler.subflow',
            'OrderPolicies/.project',
            'OrderPolicies/OrderEndpoints.policyxml',
        ]) {
            assert.ok(parsed.includes(expected), `missing parsed artifact ${expected}`);
        }
    });

    it('resolves XMI node classes through the built-in node catalog', () => {
        assert.equal(resolveBuiltInNodeType('ComIbmWSInput.msgnode'), 'HTTPInput');
        assert.equal(resolveBuiltInNodeType('ComIbmCompute.msgnode'), 'Compute');
        assert.equal(resolveBuiltInNodeType('AcmeAuditNode.msgnode'), undefined);
        assert.ok(getNodeDefinition('MQInput')?.trigger);
        assert.ok(getNodeDefinition('AggregateControl')?.blocker);
    });

    it('converts the message flow into a trigger and runAfter-wired actions', () => {
        const flow = artifactFor(scan, 'OrderApp/com/acme/OrderFlow.msgflow');
        const ir = flow.ir;
        assert.equal(ir.triggers.length, 1);
        assert.equal(ir.triggers[0]?.type, 'http');
        assert.equal(ir.triggers[0]?.config['relativePath'], '/orders');

        const byName = new Map(ir.actions.map((a) => [a.name, a]));
        assert.deepEqual([...byName.keys()].sort(), [
            'Aggregate',
            'Audit',
            'Handle Error',
            'Publish Order',
            'Reply',
            'Transform Order',
        ]);
        assert.deepEqual(byName.get('Publish Order')?.runAfter, { Transform_Order: ['Succeeded'] });
        assert.deepEqual(byName.get('Handle Error')?.runAfter, { Transform_Order: ['Failed'] });
        assert.equal(byName.get('Handle Error')?.type, 'call-workflow');

        const flowExt = ext<IbmAceFlowExtension>(flow);
        assert.equal(flowExt.flowRef, 'com/acme/OrderFlow.msgflow');
        assert.equal(flowExt.schema, 'com.acme');
        assert.equal(flowExt.transport, 'web');
        assert.deepEqual(flowExt.subflowRefs, ['com/acme/common/ErrorHandler.subflow']);
        assert.deepEqual(
            flowExt.esqlRefs.map((r) => `${r.schema}#${r.module}`),
            ['com.acme#OrderFlow_Compute']
        );
        assert.deepEqual(flowExt.unknownNodeTypes, ['AcmeAuditNode']);
        assert.ok(
            flowExt.externalDependencies.some(
                (d) => d.kind === 'mq-queue' && d.name === 'ORDERS.OUT'
            ),
            'MQ queue dependency recorded'
        );
        assert.ok(
            flowExt.unwiredTerminals.some(
                (t) => t.nodeLabel === 'Receive Order' && t.terminal === 'failure'
            ),
            'unwired HTTPInput failure terminal recorded'
        );
    });

    it('raises blocker, uninventoried node, ESQL and credential gaps for the flow', () => {
        const flow = artifactFor(scan, 'OrderApp/com/acme/OrderFlow.msgflow');
        const features = flow.ir.gaps.map((g) => g.sourceFeature?.feature);
        assert.ok(features.includes('AggregateControl'));
        assert.ok(features.includes('UNINVENTORIED_NODE'));
        assert.ok(features.includes('ESQL'));
        const credentialGaps = flow.ir.gaps.filter(
            (g) => g.sourceFeature?.feature === 'hardcoded-credential'
        );
        assert.equal(credentialGaps.length, 2);
        assert.ok(credentialGaps.every((g) => g.severity === 'critical'));
    });

    it('never captures planted credential values in any IR document', () => {
        const serialised = JSON.stringify(scan.parsedArtifacts.map((a) => a.ir));
        for (const secret of PLANTED_SECRETS) {
            assert.ok(!serialised.includes(secret), `credential value leaked: ${secret}`);
        }
    });

    it('expands subflows and resolves ESQL modules during post-enrichment', () => {
        const flowExt = ext<IbmAceFlowExtension>(
            artifactFor(scan, 'OrderApp/com/acme/OrderFlow.msgflow')
        );
        // 6 direct nodes + 3 nodes in the expanded ErrorHandler subflow
        assert.equal(flowExt.nodeCount, 7);
        assert.equal(flowExt.expandedNodeCount, 9);
        assert.deepEqual(flowExt.unresolvedSubflows, []);
        assert.deepEqual(flowExt.unresolvedEsqlModules, []);
        assert.ok(
            flowExt.resolvedEsqlModules?.['com.acme.OrderFlow_Compute']?.endsWith('OrderFlow.esql')
        );

        const flowGaps = artifactFor(scan, 'OrderApp/com/acme/OrderFlow.msgflow').ir.gaps;
        assert.ok(flowGaps.some((g) => g.id.includes('dynamic-sql') && g.severity === 'high'));
    });

    it('treats the subflow Input/Output terminals as trigger and output', () => {
        const subflow = artifactFor(scan, 'OrderApp/com/acme/common/ErrorHandler.subflow');
        const subExt = ext<IbmAceFlowExtension>(subflow);
        assert.equal(subExt.artifactKind, 'subflow');
        assert.deepEqual(
            subExt.nodes.map((n) => n.nodeType),
            ['Input', 'Trace', 'Output']
        );
        assert.equal(subflow.ir.triggers.length, 1);
    });

    it('analyses ESQL structure while ignoring comments and string literals', () => {
        const esql = ext<IbmAceEsqlExtension>(
            artifactFor(scan, 'OrderApp/com/acme/OrderFlow.esql')
        );
        assert.equal(esql.schema, 'com.acme');
        assert.deepEqual(esql.path, ['com.acme.common']);
        assert.deepEqual(
            esql.modules.map((m) => [m.name, m.moduleType]),
            [['OrderFlow_Compute', 'compute']]
        );
        assert.deepEqual(
            esql.routines.map((r) => r.name),
            ['Main', 'CallValidator']
        );
        assert.equal(esql.routines.find((r) => r.name === 'CallValidator')?.language, 'JAVA');
        assert.equal(esql.dynamicSql.length, 1);
        assert.equal(esql.handlers.length, 1);
        assert.equal(esql.throws.length, 1);
        assert.equal(esql.propagates.length, 1);
        assert.deepEqual(esql.externalVariables, ['dbPassword']);
        assert.deepEqual(esql.sharedVariables, ['orderCount']);
        assert.deepEqual(esql.databaseTables, ['ORDERS_AUDIT']);
        assert.deepEqual(
            esql.credentialFindings.map((f) => f.property),
            ['apiToken']
        );

        const features = artifactFor(scan, 'OrderApp/com/acme/OrderFlow.esql').ir.gaps.map(
            (g) => g.sourceFeature?.feature
        );
        assert.ok(features.includes('PASSTHRU/EVAL'));
        assert.ok(features.includes('LANGUAGE EXTERNAL'));
        assert.ok(features.includes('SHARED'));
        assert.ok(features.includes('hardcoded-credential'));
    });

    it('maps policies to IR connections with credentials masked', () => {
        const policy = artifactFor(scan, 'OrderPolicies/OrderEndpoints.policyxml');
        const policyExt = ext<IbmAcePolicyExtension>(policy);
        assert.equal(policyExt.policyProject, 'OrderPolicies');
        const connections = new Map(policy.ir.connections.map((c) => [c.name, c]));
        assert.equal(connections.get('OrdersQM')?.type, 'mq-series');
        assert.equal(
            (connections.get('OrdersDB')?.config as Record<string, unknown> | undefined)?.[
                'password'
            ],
            '***'
        );
        assert.equal(
            (connections.get('OrdersDB')?.config as Record<string, unknown> | undefined)?.[
                'securityIdentity'
            ],
            'ordersDbIdentity'
        );
        assert.equal(connections.get('Legacy')?.targetMapping?.gap, true);
        assert.equal(
            policy.ir.gaps.filter((g) => g.sourceFeature?.feature === 'hardcoded-credential')
                .length,
            1
        );
    });

    it('summarises graphical maps and flags custom code', () => {
        const map = ext<IbmAceMapExtension>(
            artifactFor(scan, 'OrderApp/com/acme/OrderTransform.map')
        );
        assert.deepEqual(map.inputs, [
            '/Order.xsd',
            '$var/mb:msg(Order,assembly,XMLNSC,Properties)',
        ]);
        assert.deepEqual(map.outputs, [
            '/Invoice.xsd',
            '$var1/mb:msg(Invoice,assembly,XMLNSC,Properties)',
        ]);
        assert.equal(map.transformCounts['move'], 2);
        assert.equal(map.transformCounts['foreach'], 1);
        assert.deepEqual(map.customCode, ['customFunction:java:com.acme.Pricing#calculate']);
    });

    it('classifies projects and reads their dependencies', async () => {
        const parser = new IbmAceProjectParser();
        assert.equal(parser.canParse(appPath), true);
        assert.equal(parser.canParse(path.join(appPath, '.project')), true);
        assert.deepEqual((await parser.getProjectDependencies(appPath)).sort(), [
            'CommonLib',
            'OrderPolicies',
        ]);
        assert.equal(await parser.detectVersion(policyProjectPath), 'ACE 11/12');

        const app = ext<IbmAceProjectExtension>(artifactFor(scan, 'OrderApp/.project'));
        assert.equal(app.projectKind, 'application');
        const policies = ext<IbmAceProjectExtension>(artifactFor(scan, 'OrderPolicies/.project'));
        assert.equal(policies.projectKind, 'policy-project');

        const projectFiles = await parser.getSupportedFiles(fixtureRoot);
        assert.equal(projectFiles.length, 2);
    });
});

describe('IBM ACE parser edge cases', () => {
    let tempDir: string;
    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ibmace-'));
    });
    afterEach(() => fs.rmSync(tempDir, { recursive: true, force: true }));

    it('inventories XPath expressions and casts without treating them as custom code', async () => {
        const mapPath = path.join(tempDir, 'ConvertReading.map');
        fs.writeFileSync(
            mapPath,
            `<mappingRoot xmlns="http://www.ibm.com/2008/ccl/Mapping">
                <generation engine="xquery"/>
                <mappingDeclaration name="ConvertReading">
                    <input path="/Reading.xsd" var="input"/>
                    <output path="/Result.xsd"/>
                    <expression>
                        <input path="$input/amount"/>
                        <output path="adjusted"/>
                        <code lang="xpath">$input/amount + 1</code>
                        <cast ref="var" qualifier="amount" path="AdjustedAmount"/>
                    </expression>
                    <function ref="fn:upper-case">
                        <param name="arg" value="$input/unit"/>
                        <output path="normalizedUnit"/>
                    </function>
                </mappingDeclaration>
            </mappingRoot>`
        );

        const result = await new IbmAceMapParser().parse(mapPath);
        assert.ok(result.success && result.ir);
        const map = result.ir.extensions?.['ibmace'];
        assert.ok(map);
        assert.deepEqual(map['inputs'], ['/Reading.xsd']);
        assert.deepEqual(map['outputs'], ['/Result.xsd']);
        assert.deepEqual(map['transformCounts'], { expression: 1, cast: 1, function: 1 });
        assert.deepEqual(map['customCode'], []);
        assert.deepEqual(result.ir.gaps, []);
    });

    it('distinguishes qualified TCP/IP policy references from literal endpoints', async () => {
        const flowPath = path.join(tempDir, 'SocketReader.msgflow');
        fs.writeFileSync(
            flowPath,
            `<ecore:EPackage xmlns:xmi="http://www.omg.org/XMI"
                xmlns:ecore="http://www.eclipse.org/emf/2002/Ecore"
                xmlns:eflow="http://www.ibm.com/wbi/2005/eflow"
                xmlns:ComIbmTCPIPClientInput.msgnode="ComIbmTCPIPClientInput.msgnode"
                xmlns:ComIbmTCPIPServerOutput.msgnode="ComIbmTCPIPServerOutput.msgnode"
                nsURI="SocketReader.msgflow">
                <eClassifiers xmi:type="eflow:FCMComposite">
                    <composition>
                        <nodes xmi:type="ComIbmTCPIPClientInput.msgnode:FCMComposite_1"
                            xmi:id="input" connectionDetails="{RelayPolicies}:Reader"/>
                        <nodes xmi:type="ComIbmTCPIPServerOutput.msgnode:FCMComposite_1"
                            xmi:id="output" connectionDetails="relay.example:9999"/>
                        <connections sourceNode="input" sourceTerminalName="OutTerminal.out"
                            targetNode="output" targetTerminalName="InTerminal.in"/>
                    </composition>
                </eClassifiers>
            </ecore:EPackage>`
        );

        const result = await new IbmAceMessageFlowParser().parse(flowPath);
        assert.ok(result.success && result.ir);
        const flow = result.ir.extensions?.['ibmace'];
        assert.ok(flow);
        assert.deepEqual(flow['externalDependencies'], [
            {
                kind: 'policy',
                name: '{RelayPolicies}:Reader',
                nodeId: 'input',
                nodeType: 'TCPIPClientInput',
                details: { property: 'connectionDetails' },
            },
            {
                kind: 'tcpip',
                name: 'relay.example:9999',
                nodeId: 'output',
                nodeType: 'TCPIPServerOutput',
                details: { property: 'connectionDetails' },
            },
        ]);
        assert.ok(result.ir.gaps.some((gap) => gap.sourceFeature?.feature === 'TCPIPClientInput'));
    });

    it('rejects JavaScript source maps that share the .map extension', async () => {
        const sourceMap = path.join(tempDir, 'bundle.js.map');
        fs.writeFileSync(
            sourceMap,
            JSON.stringify({ version: 3, sources: ['a.ts'], mappings: 'AAAA' })
        );
        const parser = new IbmAceMapParser();
        assert.equal(parser.canParse(sourceMap), false);
        assert.deepEqual(await parser.getSupportedFiles(tempDir), []);
    });

    it('ignores Eclipse projects without an IBM ACE nature', () => {
        const projectFile = path.join(tempDir, '.project');
        fs.writeFileSync(
            projectFile,
            '<projectDescription><name>Plain</name><natures><nature>org.eclipse.jdt.core.javanature</nature></natures></projectDescription>'
        );
        assert.equal(new IbmAceProjectParser().canParse(projectFile), false);
    });

    it('reports unresolved subflows instead of dropping them', async () => {
        const content = fs
            .readFileSync(flowPath, 'utf-8')
            .replace(/com\/acme\/common\/ErrorHandler\.subflow/g, 'com/acme/missing/Gone.subflow');
        const lonely = path.join(tempDir, 'OrderFlow.msgflow');
        fs.writeFileSync(lonely, content);
        const result = await ArtifactScanner.getInstance().scan(tempDir, 'ibmace');
        const flow = result.parsedArtifacts.find((a) => a.sourcePath === 'OrderFlow.msgflow');
        assert.ok(flow);
        const flowExt = ext<IbmAceFlowExtension>(flow);
        assert.deepEqual(flowExt.unresolvedSubflows, ['com/acme/missing/Gone.subflow']);
        assert.deepEqual(flowExt.unresolvedEsqlModules, ['com.acme.OrderFlow_Compute']);
        const features = flow.ir.gaps.map((g) => g.sourceFeature?.feature);
        assert.ok(features.includes('UNEXPANDED_SUBFLOW'));
    });

    it('treats externalised credentials as safe', () => {
        const analysis = analyzeEsql(esqlPath, "DECLARE password CHARACTER '${DB_PASSWORD}';\n");
        assert.deepEqual(analysis.credentialFindings, []);
    });

    it('parses ESQL routine references in both qualified and plain forms', () => {
        assert.deepEqual(parseEsqlReference('esql://routine/com.acme#OrderFlow_Compute.Main'), {
            raw: 'esql://routine/com.acme#OrderFlow_Compute.Main',
            schema: 'com.acme',
            module: 'OrderFlow_Compute',
            routine: 'Main',
        });
        assert.equal(parseEsqlReference('Simple_Compute')?.module, 'Simple_Compute');
    });

    it('fails cleanly on non-XMI content', async () => {
        const bad = path.join(tempDir, 'Bad.msgflow');
        fs.writeFileSync(bad, '<root/>');
        const result = await new IbmAceMessageFlowParser().parse(bad);
        assert.equal(result.success, false);
        assert.ok(result.errors.length > 0);
    });
});
