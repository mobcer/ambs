export type TransportMode = 'proxy' | 'browser';

export type JudgeProvider = 'gemini' | 'openai-compatible';

export interface OpenWebUIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  transport: TransportMode;
}

export interface ModelSettings {
  profileName: string;
  temperature: number;
  top_p: number;
  top_k: number;
  num_ctx: number;
  repeat_penalty: number;
  max_tokens: number;
  seed: number | null;
  system_prompt: string;
}

export interface JudgeConfig {
  provider: JudgeProvider;
  openaiBaseUrl: string;
  openaiApiKey: string;
  openaiModel: string;
  openaiBrowserDirect: boolean;
}

export interface TestCase {
  id: string;
  name: string;
  category: string;
  prompt: string;
  expectedCriteria: string;
  referenceAnswer?: string;
  weight: number;
  enabled: boolean;
}

export interface StreamTelemetry {
  ttftMs: number;
  totalLatencyMs: number;
  decodeTimeMs: number;
  decodeTps: number;
  wallTps: number;
  chunkThroughput: number;
  completionTokens: number;
  promptTokens: number;
  totalTokens: number;
  usageEstimated: boolean;
  streaming: boolean;
  finishReason: string | null;
  toolCalls: number;
  chunkCount: number;
  meanItlMs: number;
  p95ItlMs: number;
  chunkLatenciesMs: number[];
}

export interface JudgeScore {
  accuracy_score: number;
  factuality: number;
  completeness: number;
  instruction_following: number;
  reason: string;
}

export interface CaseResult {
  caseId: string;
  caseName: string;
  category: string;
  prompt: string;
  output: string;
  telemetry: StreamTelemetry;
  judge: JudgeScore | null;
  judgeError?: string;
  streamError?: string;
}

export type VerdictLabel = 'Worth Using' | 'Marginal' | 'Not Worth Using';

export interface VerdictThresholds {
  wAccuracy: number; // default 0.55
  wPerformance: number; // default 0.30
  wEfficiency: number; // default 0.15
  costReferenceTokens: number; // default 2000
  minAccuracyFloor: number; // default 50
  thresholdWorth: number; // default 75
  thresholdMarginal: number; // default 50
}

export interface VerdictResult {
  label: VerdictLabel;
  compositeScore: number; // V (0-100)
  accuracyScore: number; // A (0-100)
  performanceScore: number; // P (0-100)
  costFactor: number; // C (0-100)
  efficiencyScore: number; // E = 100 - C (0-100)
  accuracyGateFailed: boolean;
  formulaText: string;
  rationale: string;
  warnings: string[];
}

export interface EvaluationRun {
  id: string;
  createdAt: string;
  model: string;
  baseUrl: string;
  transport: TransportMode;
  judgeProvider: JudgeProvider;
  settings: ModelSettings;
  thresholds: VerdictThresholds;
  caseResults: CaseResult[];
  avgTtftMs: number;
  avgDecodeTps: number;
  avgWallTps: number;
  avgP95ItlMs: number;
  totalTokens: number;
  verdict: VerdictResult;
}
