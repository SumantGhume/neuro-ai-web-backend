import { executeProviderPrompt } from './providerService.js';

const JUDGE_PROMPT_VERSION = 'v1.0';

function extractJsonObject(text = '') {
  const trimmed = String(text).trim();
  const fenced = trimmed.match(/```(?:json)?\s*\r?\n([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Judge response did not contain valid JSON');
  }
}

function clampScore(v) {
  const num = Number(v);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

/**
 * Executes optional LLM-as-Judge evaluation against a candidate response.
 * Enforces structured JSON output and prevents self-judging unless explicitly permitted.
 */
export async function runLlmJudge({
  judgeProviderDoc,
  judgeModelId,
  candidateModelKey,
  testCase,
  candidateResponse,
  allowSelfJudge = false,
  timeoutMs = 90000
}) {
  const judgeKey = `${judgeProviderDoc._id}::${judgeModelId}`;
  if (!allowSelfJudge && judgeKey === candidateModelKey) {
    return {
      skipped: true,
      reason: 'Self-judging skipped by policy (judge model matches candidate model).'
    };
  }

  const judgeSystemPrompt =
    'You are a strict, objective AI benchmark evaluator. Evaluate the candidate model response against the rubric and return ONLY valid JSON matching the exact schema.';

  const judgeUserPrompt = `Evaluate the following candidate response.

Test Case: ${testCase.name} (${testCase.category})
Original System Prompt: ${testCase.systemPrompt || '(none)'}
Original User Prompt: ${testCase.userPrompt}
${testCase.contextDocument ? `Context Document:\n${testCase.contextDocument.slice(0, 2000)}\n` : ''}
Reference Answer: ${testCase.referenceAnswer || testCase.expectedOutput || '(No single fixed reference; judge strictly on accuracy, adherence, and completeness)'}

Candidate Response:
"""
${String(candidateResponse).slice(0, 6000)}
"""

Return strictly valid JSON with scores from 0 to 100 matching this schema:
{
  "scores": {
    "accuracy": 0,
    "instruction_following": 0,
    "relevance": 0,
    "hallucination": 0,
    "completeness": 0
  },
  "pass": false,
  "issues": [],
  "reason": "Short explanation"
}`;

  try {
    const res = await executeProviderPrompt({
      providerDoc: judgeProviderDoc,
      modelId: judgeModelId,
      systemPrompt: judgeSystemPrompt,
      userPrompt: judgeUserPrompt,
      temperature: 0.1,
      maxTokens: 600,
      timeoutMs
    });

    const parsed = extractJsonObject(res.response);
    if (!parsed || typeof parsed !== 'object' || !parsed.scores) {
      throw new Error('Missing scores object in judge JSON');
    }

    const normalizedScores = {
      accuracy: clampScore(parsed.scores.accuracy),
      instructionFollowing: clampScore(parsed.scores.instruction_following),
      relevance: clampScore(parsed.scores.relevance),
      hallucination: clampScore(parsed.scores.hallucination),
      completeness: clampScore(parsed.scores.completeness)
    };

    return {
      skipped: false,
      isAutomatedAssessment: true,
      judgeModelId,
      judgeProviderName: judgeProviderDoc.name,
      judgePromptVersion: JUDGE_PROMPT_VERSION,
      scores: normalizedScores,
      pass: Boolean(parsed.pass),
      issues: Array.isArray(parsed.issues) ? parsed.issues.map(String) : [],
      reason: String(parsed.reason || ''),
      rawOutput: res.response,
      judgeCost: res.cost,
      judgeTokens: res.totalTokens,
      evaluatedAt: new Date()
    };
  } catch (err) {
    return {
      skipped: false,
      error: err.message || 'Judge evaluation failed',
      isAutomatedAssessment: true,
      judgeModelId,
      judgeProviderName: judgeProviderDoc.name,
      judgePromptVersion: JUDGE_PROMPT_VERSION,
      evaluatedAt: new Date()
    };
  }
}
