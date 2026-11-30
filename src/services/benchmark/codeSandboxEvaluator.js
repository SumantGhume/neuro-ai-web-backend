import vm from 'vm';

/**
 * Extracts code block from markdown fences if present.
 */
export function extractCodeBlock(responseText = '') {
  const fenceMatch = String(responseText).match(/```(?:javascript|js|typescript|ts|python|py|sql)?\s*\r?\n([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    return fenceMatch[1].trim();
  }
  return String(responseText).trim();
}

/**
 * Checks bracket/brace/parenthesis balance as a baseline syntax indicator.
 */
function hasBalancedDelimiters(code) {
  const stack = [];
  const pairs = { ')': '(', ']': '[', '}': '{' };
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let prev = '';

  for (const ch of code) {
    if (ch === "'" && !inDouble && !inTemplate && prev !== '\\') inSingle = !inSingle;
    else if (ch === '"' && !inSingle && !inTemplate && prev !== '\\') inDouble = !inDouble;
    else if (ch === '`' && !inSingle && !inDouble && prev !== '\\') inTemplate = !inTemplate;
    else if (!inSingle && !inDouble && !inTemplate) {
      if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
      else if (ch === ')' || ch === ']' || ch === '}') {
        if (stack.pop() !== pairs[ch]) return false;
      }
    }
    prev = ch;
  }
  return stack.length === 0;
}

/**
 * Isolated JavaScript sandbox execution using Node vm.createContext with zero host globals,
 * strict timeout (1000ms), and disabled dynamic code generation.
 */
function runIsolatedJsTests(code, functionName, testAssertions = []) {
  const issues = [];
  let passedCount = 0;

  // Strip ESM export / CommonJS module.exports safely so plain functions run inside VM
  const sanitizedCode = code
    .replace(/\bexport\s+default\s+/g, '')
    .replace(/\bexport\s+(?=(?:async\s+)?function\b|const\b|let\b)/g, '')
    .replace(/module\.exports\s*=\s*[^;]+;?/g, '');

  // Reject attempts to access Node process/require
  if (/\b(process|require|child_process|fs|globalThis)\b/.test(sanitizedCode)) {
    return {
      executed: false,
      score: 20,
      passed: false,
      issues: ['Restricted host identifier detected in generated code; blocked by sandbox policy.']
    };
  }

  for (let i = 0; i < testAssertions.length; i++) {
    const tc = testAssertions[i];
    const sandbox = Object.create(null);
    const context = vm.createContext(sandbox, {
      codeGeneration: { strings: false, wasm: false }
    });

    try {
      const argsJson = JSON.stringify(tc.args || []);
      const runnerScript = `
        "use strict";
        ${sanitizedCode}
        if (typeof ${functionName} !== 'function') {
          throw new Error("Expected function '${functionName}' was not defined.");
        }
        ${functionName}.apply(null, ${argsJson});
      `;
      const result = vm.runInContext(runnerScript, context, { timeout: 1000 });
      const actualJson = JSON.stringify(result);
      const expectedJson = JSON.stringify(tc.expected);
      if (actualJson === expectedJson) {
        passedCount++;
      } else {
        issues.push(`Test ${i + 1}: expected ${expectedJson}, got ${actualJson}`);
      }
    } catch (err) {
      issues.push(`Test ${i + 1} runtime error: ${err.message}`);
    }
  }

  const score = testAssertions.length > 0 ? Math.round((passedCount / testAssertions.length) * 100) : 0;
  return {
    executed: true,
    score,
    passed: passedCount === testAssertions.length,
    issues
  };
}

/**
 * Evaluates coding responses safely.
 * Executes JS unit assertions in isolated Node VM when configured; uses structural,
 * required-construct, and security checks for Python / SQL / TypeScript / React.
 */
export function evaluateCodingResponse(responseText, evalConfig = {}) {
  const code = extractCodeBlock(responseText);
  if (!code || code.length < 10) {
    return {
      score: 0,
      passed: false,
      issues: ['No valid code output detected'],
      details: 'Empty or non-code response'
    };
  }

  const language = (evalConfig.language || 'javascript').toLowerCase();
  const issues = [];
  let score = 100;

  if (!hasBalancedDelimiters(code)) {
    score -= 35;
    issues.push('Unbalanced brackets, braces, or parentheses detected');
  }

  // Required constructs (keywords/patterns expected in solution)
  const requiredPatterns = evalConfig.requiredPatterns || [];
  if (requiredPatterns.length > 0) {
    let matched = 0;
    for (const pat of requiredPatterns) {
      const re = new RegExp(pat, 'i');
      if (re.test(code)) matched++;
      else issues.push(`Missing expected construct: ${pat}`);
    }
    const ratio = matched / requiredPatterns.length;
    if (ratio < 1) {
      score = Math.min(score, Math.round(ratio * 100));
    }
  }

  // Forbidden anti-patterns (e.g., eval(, innerHTML, hardcoded secrets, SQL injection concatenation)
  const forbiddenPatterns = evalConfig.forbiddenPatterns || [];
  for (const fpat of forbiddenPatterns) {
    const re = new RegExp(fpat, 'i');
    if (re.test(code)) {
      score -= 25;
      issues.push(`Security/quality anti-pattern found matching: ${fpat}`);
    }
  }

  // Isolated VM test execution for JS assertions
  if ((language === 'javascript' || language === 'js') && evalConfig.functionName && Array.isArray(evalConfig.unitTests)) {
    const vmRes = runIsolatedJsTests(code, evalConfig.functionName, evalConfig.unitTests);
    issues.push(...vmRes.issues);
    score = Math.round(score * 0.25 + vmRes.score * 0.75);
    return {
      score: Math.max(0, Math.min(100, score)),
      passed: vmRes.passed && issues.length === 0,
      issues,
      details: `Isolated JS sandbox executed ${evalConfig.unitTests.length} assertions (VM score: ${vmRes.score}/100)`
    };
  }

  const finalScore = Math.max(0, Math.min(100, score));
  return {
    score: finalScore,
    passed: finalScore >= 70 && issues.length === 0,
    issues,
    details: `Static syntax, construct & security check completed for ${language}`
  };
}
