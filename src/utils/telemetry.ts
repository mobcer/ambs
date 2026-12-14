import type {
  CaseResult,
  StreamTelemetry,
  VerdictResult,
  VerdictThresholds,
} from '../types/ambs';

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.round(trimmed.length / 4));
}

export function computePercentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function buildStreamTelemetry(params: {
  startTimeMs: number;
  firstTokenTimeMs: number | null;
  endTimeMs: number;
  chunkTimestampsMs: number[];
  outputText: string;
  promptText: string;
  reportedCompletionTokens?: number;
  reportedPromptTokens?: number;
  reportedTotalTokens?: number;
  toolCalls?: number;
  finishReason?: string | null;
}): StreamTelemetry {
  const {
    startTimeMs,
    firstTokenTimeMs,
    endTimeMs,
    chunkTimestampsMs,
    outputText,
    promptText,
    reportedCompletionTokens,
    reportedPromptTokens,
    reportedTotalTokens,
    toolCalls = 0,
    finishReason = null,
  } = params;

  const totalLatencyMs = Math.max(1, endTimeMs - startTimeMs);
  const streaming = chunkTimestampsMs.length > 0 && firstTokenTimeMs !== null;
  const ttftMs =
    streaming && firstTokenTimeMs !== null
      ? Math.max(1, firstTokenTimeMs - startTimeMs)
      : totalLatencyMs;
  const decodeTimeMs = streaming && firstTokenTimeMs !== null
    ? Math.max(1, endTimeMs - firstTokenTimeMs)
    : totalLatencyMs;

  const hasReportedCompletion =
    typeof reportedCompletionTokens === 'number' && reportedCompletionTokens > 0;
  const hasReportedPrompt =
    typeof reportedPromptTokens === 'number' && reportedPromptTokens > 0;
  const hasReportedTotal =
    typeof reportedTotalTokens === 'number' && reportedTotalTokens > 0;

  const completionTokens = hasReportedCompletion
    ? reportedCompletionTokens!
    : estimateTokenCount(outputText);

  const promptTokens = hasReportedPrompt
    ? reportedPromptTokens!
    : estimateTokenCount(promptText);

  const totalTokens = hasReportedTotal
    ? reportedTotalTokens!
    : promptTokens + completionTokens;

  const usageEstimated = !(hasReportedCompletion || hasReportedTotal);

  const decodeTps =
    decodeTimeMs > 0 && completionTokens > 0
      ? completionTokens / (decodeTimeMs / 1000)
      : 0;
  const wallTps = completionTokens / (totalLatencyMs / 1000);
  const chunkThroughput = chunkTimestampsMs.length / (totalLatencyMs / 1000);

  const interTokenLatencies: number[] = [];
  for (let i = 1; i < chunkTimestampsMs.length; i++) {
    interTokenLatencies.push(Math.max(0, chunkTimestampsMs[i] - chunkTimestampsMs[i - 1]));
  }

  const meanItlMs =
    interTokenLatencies.length > 0
      ? interTokenLatencies.reduce((sum, v) => sum + v, 0) / interTokenLatencies.length
      : 0;
  const p95ItlMs = computePercentile(interTokenLatencies, 95);

  return {
    ttftMs,
    totalLatencyMs,
    decodeTimeMs,
    decodeTps,
    wallTps,
    chunkThroughput,
    completionTokens,
    promptTokens,
    totalTokens,
    usageEstimated,
    streaming,
    finishReason,
    toolCalls,
    chunkCount: chunkTimestampsMs.length,
    meanItlMs,
    p95ItlMs,
    chunkLatenciesMs: interTokenLatencies,
  };
}

/**
 * AMBS v1.1 Performance Score P (0-100):
 * Measures responsiveness & speed only (does NOT penalize token quantity).
 *   S_ttft   = clamp(100 - ttft_ms / 50, 0, 100)
 *   S_tps    = clamp((decode_tps / 50) * 100, 0, 100)
 *   S_chunks = streaming ? clamp(chunk_tps * 2, 0, 100) : S_tps
 *   tool_penalty = min(20, tool_calls * 5)
 *   P = clamp(0.40 * S_ttft + 0.45 * S_tps + 0.15 * S_chunks - tool_penalty, 0, 100)
 */
export function scoreCasePerformance(t: StreamTelemetry): number {
  const sTtft = clamp(100 - t.ttftMs / 50, 0, 100);
  const sTps = clamp((t.decodeTps / 50) * 100, 0, 100);
  const sChunks = t.streaming ? clamp(t.chunkThroughput * 2, 0, 100) : sTps;
  const toolPenalty = Math.min(20, t.toolCalls * 5);
  return clamp(0.40 * sTtft + 0.45 * sTps + 0.15 * sChunks - toolPenalty, 0, 100);
}

/**
 * AMBS v1.1 Cost Factor C and Efficiency E (0-100):
 *   C = clamp(100 * total_tokens / (2 * cost_reference_tokens), 0, 100)
 *   E = clamp(100 - C, 0, 100)
 */
export function scoreCostFactor(totalTokens: number, costReferenceTokens: number): number {
  const ref = Math.max(1, costReferenceTokens);
  return clamp((100 * totalTokens) / (2 * ref), 0, 100);
}

export function computeRunVerdict(
  caseResults: CaseResult[],
  weights: number[],
  thresholds: VerdictThresholds,
): VerdictResult {
  const scoredCases = caseResults.filter((c) => c.judge !== null);
  const validResults = caseResults.filter((c) => !c.streamError);

  const performanceScore =
    validResults.length > 0
      ? Math.round(
          validResults.reduce((s, r) => s + scoreCasePerformance(r.telemetry), 0) /
            validResults.length,
        )
      : 0;

  const avgTotalTokens =
    validResults.length > 0
      ? validResults.reduce((s, r) => s + r.telemetry.totalTokens, 0) / validResults.length
      : 0;

  const costFactor =
    validResults.length > 0
      ? Math.round(scoreCostFactor(avgTotalTokens, thresholds.costReferenceTokens))
      : 0;
  const efficiencyScore = Math.round(clamp(100 - costFactor, 0, 100));

  let accuracyScore = 0;
  if (scoredCases.length > 0) {
    let weightedSum = 0;
    let totalW = 0;
    caseResults.forEach((c, idx) => {
      if (c.judge) {
        const w = weights[idx] ?? 1;
        weightedSum += clamp(c.judge.accuracy_score, 0, 100) * w;
        totalW += w;
      }
    });
    accuracyScore = totalW > 0 ? Math.round(weightedSum / totalW) : 0;
  }

  const wSum =
    Math.max(0.0001, thresholds.wAccuracy + thresholds.wPerformance + thresholds.wEfficiency);
  const nA = thresholds.wAccuracy / wSum;
  const nP = thresholds.wPerformance / wSum;
  const nE = thresholds.wEfficiency / wSum;

  const rawV =
    scoredCases.length > 0
      ? nA * accuracyScore + nP * performanceScore + nE * efficiencyScore
      : 0;
  const compositeScore = Number(clamp(rawV, 0, 100).toFixed(1));

  const formulaText = `V = ${nA.toFixed(2)}·${accuracyScore} + ${nP.toFixed(2)}·${performanceScore} + ${nE.toFixed(2)}·${efficiencyScore} = ${compositeScore.toFixed(1)}`;

  const warnings: string[] = [];
  if (validResults.some((r) => r.telemetry.usageEstimated)) {
    warnings.push('Token usage was omitted by the endpoint on one or more cases and estimated (~len/4).');
  }
  if (validResults.some((r) => r.telemetry.finishReason === 'length')) {
    warnings.push('At least one response hit the max_tokens limit (finish_reason = "length").');
  }
  if (validResults.some((r) => !r.telemetry.streaming)) {
    warnings.push('Non-streaming response detected; TTFT equals total request latency.');
  }

  const accuracyGateFailed =
    scoredCases.length > 0 && accuracyScore < thresholds.minAccuracyFloor;

  let label: VerdictResult['label'] = 'Not Worth Using';
  let rationale = '';

  if (scoredCases.length === 0) {
    label = 'Not Worth Using';
    rationale = 'No completed judge accuracy scores were recorded for this evaluation run.';
  } else if (accuracyGateFailed) {
    label = 'Not Worth Using';
    rationale = `Failed minimum accuracy floor (${accuracyScore}/100 < ${thresholds.minAccuracyFloor}). Speed and efficiency cannot redeem inaccurate outputs.`;
    warnings.push(`Failed minimum accuracy floor (< ${thresholds.minAccuracyFloor}).`);
  } else if (compositeScore >= thresholds.thresholdWorth) {
    label = 'Worth Using';
    rationale = `Verdict score ${compositeScore.toFixed(1)}/100 cleared the ${thresholds.thresholdWorth} threshold with ${accuracyScore}/100 accuracy and ${performanceScore}/100 stream speed.`;
  } else if (compositeScore >= thresholds.thresholdMarginal) {
    label = 'Marginal';
    rationale = `Verdict score ${compositeScore.toFixed(1)}/100 fell between ${thresholds.thresholdMarginal} and ${thresholds.thresholdWorth} (Accuracy ${accuracyScore}, Performance ${performanceScore}, Efficiency ${efficiencyScore}).`;
  } else {
    label = 'Not Worth Using';
    rationale = `Verdict score ${compositeScore.toFixed(1)}/100 fell below the ${thresholds.thresholdMarginal} minimum threshold.`;
  }

  return {
    label,
    compositeScore,
    accuracyScore,
    performanceScore,
    costFactor,
    efficiencyScore,
    accuracyGateFailed,
    formulaText,
    rationale,
    warnings,
  };
}
