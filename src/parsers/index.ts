/**
 * Source Parsers Module
 *
 * Provides parsing capabilities for various integration platforms:
 * - BizTalk Server (fully implemented)
 * - MuleSoft (fully implemented)
 * - TIBCO BusinessWorks (basic implementation)
 * - IBM Integration Bus / App Connect Enterprise (message flows, ESQL, maps, projects, policies)
 *
 * @module parsers
 */

// Core types
export * from './types';

// Interfaces
export * from './IParser';

// Base classes
export { AbstractParser, ParseErrorAccumulator } from './AbstractParser';

// Registry and Factory
export { ParserRegistry, defaultParserRegistry } from './ParserRegistry';
export { ParserFactory, defaultParserFactory } from './ParserFactory';

// Plugin Loader (for external parsers)
export {
    ParserPluginLoader,
    createExtensionAPI,
    type logicAppsMigrationAgentAPI,
    type ParserRegistrationOptions,
    type ParserRegistrationResult,
    type ExternalParserInfo,
} from './ParserPluginLoader';

// XML utilities
export * as xmlUtils from './utils/xml';

// BizTalk Parsers (fully implemented)
export {
    BizTalkProjectParser,
    BizTalkOrchestrationParser,
    BizTalkMapParser,
    BizTalkSchemaParser,
    BizTalkPipelineParser,
    BizTalkBindingsParser,
    BizTalkHidxParser,
    BizTalkRulesParser,
    BizTalkAsmxParser,
} from './biztalk';

// MuleSoft Parsers (fully implemented)
export { MuleSoftFlowParser, MuleSoftDataWeaveParser, MuleSoftProjectParser } from './mulesoft';

// TIBCO Parsers (basic implementation)
export { TIBCOProjectParser, TIBCOProcessParser } from './tibco';

// IBM IIB / ACE Parsers
export {
    IIBProjectParser,
    IIBMessageFlowParser,
    IIBEsqlParser,
    IIBMapParser,
    IIBPolicyParser,
} from './iib';

// Stub Parsers (work in progress)
export { MuleSoftAPISpecParser, GenericXMLParser } from './stubs';

// Parser registration
import { defaultParserRegistry } from './ParserRegistry';
import {
    BizTalkProjectParser,
    BizTalkOrchestrationParser,
    BizTalkMapParser,
    BizTalkSchemaParser,
    BizTalkPipelineParser,
    BizTalkBindingsParser,
    BizTalkHidxParser,
    BizTalkRulesParser,
    BizTalkAsmxParser,
} from './biztalk';
import { MuleSoftFlowParser, MuleSoftDataWeaveParser, MuleSoftProjectParser } from './mulesoft';
import { TIBCOProjectParser, TIBCOProcessParser } from './tibco';
import {
    IIBProjectParser,
    IIBMessageFlowParser,
    IIBEsqlParser,
    IIBMapParser,
    IIBPolicyParser,
} from './iib';
import { MuleSoftAPISpecParser, GenericXMLParser } from './stubs';

/**
 * Initialize all parsers and register them with the default registry.
 * Call this during extension activation.
 */
export function initializeParsers(): void {
    // BizTalk parsers (fully implemented)
    defaultParserRegistry.register(new BizTalkProjectParser());
    defaultParserRegistry.register(new BizTalkOrchestrationParser());
    defaultParserRegistry.register(new BizTalkMapParser());
    defaultParserRegistry.register(new BizTalkSchemaParser());
    defaultParserRegistry.register(new BizTalkPipelineParser());
    defaultParserRegistry.register(new BizTalkBindingsParser());
    defaultParserRegistry.register(new BizTalkHidxParser());
    defaultParserRegistry.register(new BizTalkRulesParser());
    defaultParserRegistry.register(new BizTalkAsmxParser());

    // MuleSoft parsers (fully implemented)
    defaultParserRegistry.register(new MuleSoftProjectParser());
    defaultParserRegistry.register(new MuleSoftFlowParser());
    defaultParserRegistry.register(new MuleSoftDataWeaveParser());

    // TIBCO parsers (basic implementation)
    defaultParserRegistry.register(new TIBCOProjectParser());
    defaultParserRegistry.register(new TIBCOProcessParser());

    // IBM IIB / ACE parsers. Registered after BizTalk/MuleSoft/TIBCO and only
    // claim IIB-specific extensions (.msgflow, .subflow, .esql, .descriptor,
    // .policyxml, and .map files whose content is an IBM mappingRoot).
    defaultParserRegistry.register(new IIBProjectParser());
    defaultParserRegistry.register(new IIBMessageFlowParser());
    defaultParserRegistry.register(new IIBEsqlParser());
    defaultParserRegistry.register(new IIBMapParser());
    defaultParserRegistry.register(new IIBPolicyParser());

    // MuleSoft API spec parser (stub — RAML/OAS parsing planned)
    defaultParserRegistry.register(new MuleSoftAPISpecParser());

    // Generic XML parser (stub)
    defaultParserRegistry.register(new GenericXMLParser());
}
