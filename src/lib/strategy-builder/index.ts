/**
 * Phase 13 — Strategy Builder public surface (pure logic).
 */
export * from "./types";
export {
  CONDITION_CATALOG,
  getCondition,
  catalogList,
  catalogSize,
  buildAnalysisBundle,
} from "./catalog";
export type {
  CondDef,
  CondContext,
  CondResult,
  ParamSpec,
  AnalysisBundle,
  NewsGateInfo,
  RiskGateInfo,
} from "./catalog";
export { evaluateGroup, EVAL_WINDOW } from "./evaluate";
export type { EvalSideInput, EvalSideOutput } from "./evaluate";
export { validateDefinition } from "./validate";
export type { ValidationIssue, ValidationResult, ValidationStatus } from "./validate";
export { generateExplanation } from "./explain";
export type { StrategyExplanationDoc } from "./explain";
export {
  builtinTemplates,
  instantiateTemplate,
  templateEmaTrend,
  templateBreakout,
  templateRangeReversal,
  templateLiquiditySweepReversal,
  templateMssFvgContinuation,
  templateIctSmc,
} from "./templates";
export { compileStrategy, registerCompiledStrategy, unregisterCompiledStrategy } from "./compile";
export type { CompileOptions } from "./compile";
