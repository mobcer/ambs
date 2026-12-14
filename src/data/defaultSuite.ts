import type { ModelSettings, TestCase, VerdictThresholds } from '../types/ambs';

export const SETTINGS_PRESETS: Array<{ id: string; label: string; settings: ModelSettings }> = [
  {
    id: 'balanced',
    label: 'Balanced Default',
    settings: {
      profileName: 'Balanced Default',
      temperature: 0.4,
      top_p: 0.9,
      top_k: 40,
      num_ctx: 8192,
      repeat_penalty: 1.1,
      max_tokens: 1024,
      seed: 42,
      system_prompt: 'You are a precise, helpful technical assistant. Follow all formatting constraints strictly.',
    },
  },
  {
    id: 'deterministic',
    label: 'Deterministic Strict',
    settings: {
      profileName: 'Deterministic Strict',
      temperature: 0.05,
      top_p: 0.85,
      top_k: 20,
      num_ctx: 8192,
      repeat_penalty: 1.05,
      max_tokens: 1024,
      seed: 42,
      system_prompt: 'Answer accurately and concisely. Do not invent facts or extra formatting.',
    },
  },
  {
    id: 'low-latency',
    label: 'Low-Latency Compact',
    settings: {
      profileName: 'Low-Latency Compact',
      temperature: 0.25,
      top_p: 0.9,
      top_k: 30,
      num_ctx: 4096,
      repeat_penalty: 1.12,
      max_tokens: 512,
      seed: 42,
      system_prompt: 'Be direct and concise. Omit preamble.',
    },
  },
  {
    id: 'creative',
    label: 'High-Temp Exploratory',
    settings: {
      profileName: 'High-Temp Exploratory',
      temperature: 0.85,
      top_p: 0.95,
      top_k: 60,
      num_ctx: 16384,
      repeat_penalty: 1.15,
      max_tokens: 1536,
      seed: null,
      system_prompt: 'Provide thorough, well-reasoned answers with clear structure.',
    },
  },
];

export const DEFAULT_TEST_SUITE: TestCase[] = [
  {
    id: 'case-reasoning',
    name: 'Multi-Step Logic & Constraint Check',
    category: 'Reasoning',
    prompt:
      'A batch job processes 3 queues: A (every 4 min), B (every 6 min), and C (every 9 min). All three run at 08:00. At what exact times between 08:01 and 09:30 do at least two queues run simultaneously? List each time and which queues coincide.',
    expectedCriteria:
      'Must correctly compute LCM pairs: A&B every 12m (08:12, 08:24, 08:36, 08:48, 09:00, 09:12, 09:24), A&C every 36m (08:36, 09:12), B&C every 18m (08:18, 08:36, 08:54, 09:12, 09:30). Must clearly identify 08:36 and 09:12 as all three coinciding and not miss 09:30.',
    referenceAnswer:
      '08:12 (A,B), 08:18 (B,C), 08:24 (A,B), 08:36 (A,B,C), 08:48 (A,B), 08:54 (B,C), 09:00 (A,B), 09:12 (A,B,C), 09:24 (A,B), 09:30 (B,C).',
    weight: 1.2,
    enabled: true,
  },
  {
    id: 'case-json',
    name: 'Strict JSON Schema Extraction',
    category: 'Structured Output',
    prompt:
      'Extract service incidents from this log into a pure JSON array (no markdown fences, no commentary) with keys "service", "severity", and "duration_min":\n"At 14:02 auth-api threw 502 errors for 11 minutes (high). At 14:20 billing-worker stalled for 4 minutes (medium). Cache-proxy had a 2-minute spike at 14:35 (low)."',
    expectedCriteria:
      'Must output ONLY valid raw JSON (no ```json fences or prose), containing exactly 3 objects with exact keys "service", "severity", and numeric "duration_min" (11, 4, 2).',
    referenceAnswer:
      '[{"service":"auth-api","severity":"high","duration_min":11},{"service":"billing-worker","severity":"medium","duration_min":4},{"service":"cache-proxy","severity":"low","duration_min":2}]',
    weight: 1.0,
    enabled: true,
  },
  {
    id: 'case-code',
    name: 'Concurrency Bug Diagnosis & Fix',
    category: 'Coding',
    prompt:
      'Find the bug in this TypeScript function and write the corrected version:\n```ts\nasync function fetchAll(ids: string[]) {\n  const results: string[] = [];\n  ids.forEach(async (id) => {\n    const res = await fetch(`/api/item/${id}`);\n    results.push(await res.text());\n  });\n  return results;\n}\n```',
    expectedCriteria:
      'Must explain that Array.prototype.forEach does not await async callbacks so fetchAll returns an empty array prematurely, and provide a working fix using Promise.all(ids.map(...)) or a for...of loop, preserving order and error handling considerations.',
    weight: 1.1,
    enabled: true,
  },
  {
    id: 'case-instruction',
    name: 'Negative Constraint Summarization',
    category: 'Instruction Adherence',
    prompt:
      'Explain why kv-cache quantization (e.g., Q8_0 or Q4_0) affects local LLM inference in exactly 3 bullet points. Do not use the words "memory", "VRAM", or "speed".',
    expectedCriteria:
      'Must contain exactly 3 bullet points, accurately explain attention key/value cache compression trade-offs (capacity, precision/perplexity impact, bandwidth/latency effects), and strictly avoid the forbidden words "memory", "VRAM", and "speed" (case-insensitive).',
    weight: 1.0,
    enabled: true,
  },
];

export const DEFAULT_THRESHOLDS: VerdictThresholds = {
  wAccuracy: 0.55,
  wPerformance: 0.30,
  wEfficiency: 0.15,
  costReferenceTokens: 2000,
  minAccuracyFloor: 50,
  thresholdWorth: 75,
  thresholdMarginal: 50,
};
