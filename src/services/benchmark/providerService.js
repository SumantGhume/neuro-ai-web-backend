import { AIProvider } from '../../models/AIProvider.js';
import { PlatformConfig } from '../../models/PlatformConfig.js';
import { decryptSecret, encryptSecret, maskSecret, redactSecrets } from '../../utils/secretCrypto.js';

/**
 * Ensures baseline providers (Local Ollama & FastAPI Gateway) exist without hardcoding models.
 */
export async function ensureDefaultProviders() {
  const count = await AIProvider.countDocuments();
  if (count > 0) return;

  const ollamaUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
  const fastApiUrl = process.env.FASTAPI_BASE_URL || 'http://127.0.0.1:8000/api/v1';
  const fastApiSecret = process.env.FASTAPI_INTERNAL_SECRET || 'neuroai_internal_microservice_secret_2026';

  await AIProvider.create([
    {
      name: 'Local Ollama',
      slug: 'ollama-local',
      type: 'ollama',
      baseUrl: ollamaUrl,
      isLocal: true,
      enabled: true,
      maxConcurrency: 1,
      timeoutMs: 180000,
      currency: 'USD',
      capabilities: {
        streaming: true,
        embeddings: true,
        structuredOutput: true,
        toolCalling: true
      }
    },
    {
      name: 'NeuroAI FastAPI Microservice',
      slug: 'neuroai-fastapi',
      type: 'fastapi',
      baseUrl: fastApiUrl,
      encryptedApiKey: encryptSecret(fastApiSecret),
      apiKeyMask: maskSecret(fastApiSecret),
      isLocal: true,
      enabled: true,
      maxConcurrency: 2,
      timeoutMs: 180000,
      currency: 'USD',
      capabilities: {
        streaming: true,
        embeddings: true,
        structuredOutput: true,
        toolCalling: false
      }
    }
  ]);
}

/**
 * Sanitizes provider document before returning to frontend (never exposes encryptedApiKey).
 */
export function sanitizeProvider(doc) {
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj.encryptedApiKey;
  return obj;
}

/**
 * Enriches discovered models with pricing from PlatformConfig if configured.
 */
async function getPlatformPricingMap() {
  try {
    const cfg = await PlatformConfig.findOne().lean();
    const map = new Map();
    for (const m of cfg?.models || []) {
      map.set(m.modelId, m);
    }
    return { map, cfg };
  } catch {
    return { map: new Map(), cfg: null };
  }
}

/**
 * Queries a provider live to discover actually available models and status.
 */
export async function discoverProviderModels(providerIdOrDoc) {
  const provider =
    typeof providerIdOrDoc === 'string' || providerIdOrDoc?._bsontype
      ? await AIProvider.findById(providerIdOrDoc).select('+encryptedApiKey')
      : await AIProvider.findById(providerIdOrDoc._id).select('+encryptedApiKey');

  if (!provider) {
    throw new Error('AI Provider not found');
  }

  const { map: pricingMap } = await getPlatformPricingMap();
  const baseUrl = provider.baseUrl.replace(/\/+$/, '');
  const apiKey = decryptSecret(provider.encryptedApiKey);
  const discovered = [];
  let status = 'offline';
  let lastError = null;

  try {
    if (provider.type === 'ollama') {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
      clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`Ollama returned HTTP ${res.status}`);
      }
      const data = await res.json();
      const rawModels = Array.isArray(data.models) ? data.models : [];

      for (const m of rawModels) {
        const modelId = m.name || m.model;
        if (!modelId) continue;

        let contextWindow = Number(m.details?.context_length) || null;
        if (!contextWindow) {
          try {
            const showCtrl = new AbortController();
            const showTimer = setTimeout(() => showCtrl.abort(), 2500);
            const showRes = await fetch(`${baseUrl}/api/show`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: modelId }),
              signal: showCtrl.signal
            });
            clearTimeout(showTimer);
            if (showRes.ok) {
              const showData = await showRes.json();
              const info = showData.model_info || {};
              const ctxKey = Object.keys(info).find((k) => k.endsWith('.context_length'));
              if (ctxKey && Number(info[ctxKey])) {
                contextWindow = Number(info[ctxKey]);
              }
            }
          } catch {
            // Optional metadata lookup
          }
        }

        const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
        const isEmbed = caps.includes('embedding') || modelId.toLowerCase().includes('embed') || modelId.toLowerCase().includes('bge');
        const supportsTools = caps.length > 0
          ? caps.includes('tools')
          : modelId.includes('qwen') || modelId.includes('llama3') || modelId.includes('mistral');
        const pricing = pricingMap.get(modelId);
        discovered.push({
          modelId,
          name: pricing?.name || modelId,
          modelType: isEmbed ? 'embedding' : 'chat',
          contextWindow,
          parameterSize: m.details?.parameter_size || null,
          quantization: m.details?.quantization_level || null,
          isLocal: true,
          available: pricing ? pricing.enabled !== false : true,
          inputCostPer1M: provider.defaultInputCostPer1M ?? null,
          outputCostPer1M: provider.defaultOutputCostPer1M ?? null,
          supportsStreaming: true,
          supportsStructuredOutput: true,
          supportsToolCalling: supportsTools
        });
      }
      status = 'online';
    } else if (provider.type === 'openai-compatible') {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const modelsEndpoint = baseUrl.endsWith('/v1') ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const res = await fetch(modelsEndpoint, { headers, signal: controller.signal });
      clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`Provider returned HTTP ${res.status}`);
      }
      const data = await res.json();
      const rawModels = Array.isArray(data.data) ? data.data : [];

      for (const m of rawModels) {
        const modelId = m.id;
        if (!modelId) continue;
        const existingManual = (provider.configuredModels || []).find((cm) => cm.modelId === modelId);
        discovered.push({
          modelId,
          name: existingManual?.name || modelId,
          modelType: modelId.includes('embed') ? 'embedding' : 'chat',
          contextWindow: m.context_window || existingManual?.contextWindow || null,
          parameterSize: existingManual?.parameterSize || null,
          isLocal: provider.isLocal,
          available: true,
          inputCostPer1M: existingManual?.inputCostPer1M ?? provider.defaultInputCostPer1M ?? null,
          outputCostPer1M: existingManual?.outputCostPer1M ?? provider.defaultOutputCostPer1M ?? null,
          supportsStreaming: provider.capabilities?.streaming ?? true,
          supportsStructuredOutput: provider.capabilities?.structuredOutput ?? true,
          supportsToolCalling: provider.capabilities?.toolCalling ?? false
        });
      }

      // Preserve manually declared models if /models returned empty
      if (discovered.length === 0 && provider.configuredModels?.length > 0) {
        for (const cm of provider.configuredModels) {
          discovered.push({ ...cm.toObject(), available: true });
        }
      }
      status = 'online';
    } else if (provider.type === 'fastapi') {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(`${baseUrl}/health`, { signal: controller.signal });
      clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`FastAPI health returned HTTP ${res.status}`);
      }
      const health = await res.json();
      status = health.status === 'ok' ? 'online' : 'degraded';

      // Dynamically discover LLM models exposed by FastAPI (/llm/models)
      let rawFastApiModels = [];
      try {
        const modCtrl = new AbortController();
        const modTimer = setTimeout(() => modCtrl.abort(), 4000);
        const modHeaders = {};
        if (apiKey) modHeaders['X-Internal-Token'] = apiKey;
        const modRes = await fetch(`${baseUrl}/llm/models`, { headers: modHeaders, signal: modCtrl.signal });
        clearTimeout(modTimer);
        if (modRes.ok) {
          const modData = await modRes.json();
          rawFastApiModels = Array.isArray(modData.data) ? modData.data : [];
        }
      } catch {
        // Fallback below
      }

      if (rawFastApiModels.length > 0) {
        for (const m of rawFastApiModels) {
          const modelId = m.id;
          if (!modelId) continue;
          const pricing = pricingMap.get(modelId);
          const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
          discovered.push({
            modelId,
            name: pricing?.name || modelId,
            modelType: caps.includes('embedding') || modelId.toLowerCase().includes('embed') ? 'embedding' : 'chat',
            contextWindow: Number(m.details?.context_length) || null,
            parameterSize: m.details?.parameter_size || null,
            quantization: m.details?.quantization_level || null,
            isLocal: provider.isLocal,
            available: health.models_ready?.llm ?? true,
            inputCostPer1M: provider.defaultInputCostPer1M ?? null,
            outputCostPer1M: provider.defaultOutputCostPer1M ?? null,
            supportsStreaming: true,
            supportsStructuredOutput: true,
            supportsToolCalling: caps.includes('tools')
          });
        }
      } else {
        for (const cm of provider.configuredModels || []) {
          discovered.push({ ...cm.toObject(), available: health.models_ready?.llm ?? true });
        }
      }
    }
  } catch (err) {
    status = 'offline';
    lastError = redactSecrets(err.name === 'AbortError' ? 'Connection timed out' : err.message);
    // Keep configuredModels marked unavailable when offline so admin sees error
    for (const cm of provider.configuredModels || []) {
      discovered.push({ ...cm.toObject(), available: false });
    }
  }

  provider.status = status;
  provider.lastError = lastError;
  provider.lastCheckedAt = new Date();
  if (discovered.length > 0 || status === 'online') {
    provider.configuredModels = discovered;
  }
  await provider.save();

  return sanitizeProvider(provider);
}

/**
 * Discovers models across all enabled providers and returns a flat selectable catalog.
 */
export async function listDiscoverableModels({ refresh = false } = {}) {
  await ensureDefaultProviders();
  const providers = await AIProvider.find().sort({ isLocal: -1, name: 1 });

  const updatedProviders = [];
  for (const p of providers) {
    if (refresh && p.enabled) {
      updatedProviders.push(await discoverProviderModels(p));
    } else {
      updatedProviders.push(sanitizeProvider(p));
    }
  }

  const models = [];
  for (const p of updatedProviders) {
    for (const m of p.configuredModels || []) {
      models.push({
        modelKey: `${p._id}::${m.modelId}`,
        providerId: p._id,
        providerName: p.name,
        providerType: p.type,
        providerStatus: p.status,
        providerError: p.lastError,
        isLocal: m.isLocal ?? p.isLocal,
        modelId: m.modelId,
        modelName: m.name || m.modelId,
        modelType: m.modelType || 'chat',
        contextWindow: m.contextWindow,
        parameterSize: m.parameterSize,
        quantization: m.quantization,
        available: p.enabled && p.status === 'online' && m.available !== false,
        inputCostPer1M: m.inputCostPer1M ?? p.defaultInputCostPer1M ?? null,
        outputCostPer1M: m.outputCostPer1M ?? p.defaultOutputCostPer1M ?? null,
        currency: p.currency || 'USD',
        capabilities: {
          streaming: m.supportsStreaming ?? p.capabilities?.streaming ?? true,
          structuredOutput: m.supportsStructuredOutput ?? p.capabilities?.structuredOutput ?? true,
          toolCalling: m.supportsToolCalling ?? p.capabilities?.toolCalling ?? false
        }
      });
    }
  }

  return { providers: updatedProviders, models };
}

/**
 * Calculates accurate cost for a single execution. Returns { cost: null, costAvailable: false }
 * when pricing/hardware estimates are not configured (never invents costs).
 */
export function computeExecutionCost({ provider, modelConfig, promptTokens, completionTokens, latencyMs }) {
  const inputRate = modelConfig?.inputCostPer1M ?? provider?.defaultInputCostPer1M;
  const outputRate = modelConfig?.outputCostPer1M ?? provider?.defaultOutputCostPer1M;

  if (typeof inputRate === 'number' && typeof outputRate === 'number') {
    const cost = (promptTokens / 1_000_000) * inputRate + (completionTokens / 1_000_000) * outputRate;
    return { cost: Number(cost.toFixed(8)), costAvailable: true, currency: provider?.currency || 'USD' };
  }

  if (typeof provider?.hardwareHourlyCost === 'number' && provider.hardwareHourlyCost >= 0) {
    const cost = (latencyMs / 3_600_000) * provider.hardwareHourlyCost;
    return { cost: Number(cost.toFixed(8)), costAvailable: true, currency: provider?.currency || 'USD' };
  }

  return { cost: null, costAvailable: false, currency: provider?.currency || 'USD' };
}

function estimateTokens(text = '') {
  return Math.max(1, Math.ceil(String(text).length / 4));
}

/**
 * Executes a real prompt against a configured AI provider (Ollama / OpenAI-compatible / FastAPI),
 * measuring total latency, Time To First Token (TTFT), generation time, and accurate token usage.
 */
export async function executeProviderPrompt({
  providerDoc,
  modelId,
  systemPrompt = '',
  userPrompt = '',
  temperature = 0.2,
  maxTokens = 1024,
  timeoutMs = 120000,
  tools = null,
  seed = null,
  signal = null
}) {
  const startNs = process.hrtime.bigint();
  const baseUrl = providerDoc.baseUrl.replace(/\/+$/, '');
  const apiKey = decryptSecret(providerDoc.encryptedApiKey);

  const messages = [];
  if (systemPrompt && systemPrompt.trim()) {
    messages.push({ role: 'system', content: systemPrompt.trim() });
  }
  messages.push({ role: 'user', content: userPrompt });

  const combinedController = new AbortController();
  const timer = setTimeout(() => combinedController.abort(new Error('Request timed out')), timeoutMs);
  if (signal) {
    if (signal.aborted) combinedController.abort(signal.reason);
    else signal.addEventListener('abort', () => combinedController.abort(signal.reason), { once: true });
  }

  try {
    let responseText = '';
    let toolCalls = [];
    let ttftMs = null;
    let promptTokens = 0;
    let completionTokens = 0;
    let tokenSource = 'estimated';
    let finishReason = 'stop';

    if (providerDoc.type === 'ollama') {
      const ollamaBody = {
        model: modelId,
        messages,
        stream: true,
        keep_alive: '10m',
        options: {
          temperature,
          num_predict: maxTokens,
          num_ctx: 4096,
          repeat_penalty: 1.12,
          ...(typeof seed === 'number' ? { seed } : {})
        }
      };
      if (Array.isArray(tools) && tools.length > 0) {
        ollamaBody.tools = tools;
      }

      // Stream from Ollama /api/chat so we measure true TTFT and exact eval counts
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ollamaBody),
        signal: combinedController.signal
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`Ollama HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.trim()) continue;
          const chunk = JSON.parse(line);
          const tokenText = chunk.message?.content || '';
          if (Array.isArray(chunk.message?.tool_calls) && chunk.message.tool_calls.length > 0) {
            toolCalls.push(...chunk.message.tool_calls);
            if (ttftMs === null) {
              ttftMs = Number(process.hrtime.bigint() - startNs) / 1e6;
            }
          }
          if (tokenText && ttftMs === null) {
            ttftMs = Number(process.hrtime.bigint() - startNs) / 1e6;
          }
          responseText += tokenText;
          if (chunk.done) {
            finishReason = chunk.done_reason || 'stop';
            if (typeof chunk.prompt_eval_count === 'number' && chunk.prompt_eval_count > 0) {
              promptTokens = chunk.prompt_eval_count;
              completionTokens = chunk.eval_count || estimateTokens(responseText);
              tokenSource = 'provider_reported';
            }
          }
        }
      }

      if (!responseText && toolCalls.length > 0) {
        responseText = JSON.stringify(toolCalls.length === 1 ? toolCalls[0] : toolCalls);
      }
    } else if (providerDoc.type === 'openai-compatible') {
      const endpoint = baseUrl.endsWith('/v1') ? `${baseUrl}/chat/completions` : `${baseUrl}/v1/chat/completions`;
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const openaiBody = {
        model: modelId,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: false,
        ...(typeof seed === 'number' ? { seed } : {})
      };
      if (Array.isArray(tools) && tools.length > 0) {
        openaiBody.tools = tools;
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(openaiBody),
        signal: combinedController.signal
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`Provider HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      }
      const data = await res.json();
      const msg = data.choices?.[0]?.message || {};
      toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      responseText = msg.content || (toolCalls.length > 0 ? JSON.stringify(toolCalls.length === 1 ? toolCalls[0] : toolCalls) : '');
      finishReason = data.choices?.[0]?.finish_reason || 'stop';
      if (data.usage?.prompt_tokens && data.usage?.completion_tokens) {
        promptTokens = data.usage.prompt_tokens;
        completionTokens = data.usage.completion_tokens;
        tokenSource = 'provider_reported';
      }
    } else if (providerDoc.type === 'fastapi') {
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers['X-Internal-Token'] = apiKey;

      const res = await fetch(`${baseUrl}/llm/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: modelId,
          messages,
          temperature,
          max_tokens: maxTokens,
          stream: false,
          bypass_guidelines: true
        }),
        signal: combinedController.signal
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`FastAPI HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      }
      const data = await res.json();
      if (data.provider === 'fallback-simulator') {
        throw new Error('Upstream LLM daemon offline behind FastAPI');
      }
      responseText = data.choices?.[0]?.message?.content || '';
      finishReason = data.choices?.[0]?.finish_reason || 'stop';
      if (data.usage?.prompt_tokens && data.usage?.completion_tokens) {
        promptTokens = data.usage.prompt_tokens;
        completionTokens = data.usage.completion_tokens;
        tokenSource = 'provider_reported';
      }
    }

    const latencyMs = Math.max(1, Math.round(Number(process.hrtime.bigint() - startNs) / 1e6));
    const roundedTtft = ttftMs !== null ? Math.round(ttftMs) : null;
    const generationMs = roundedTtft !== null ? Math.max(1, latencyMs - roundedTtft) : null;

    if (tokenSource !== 'provider_reported') {
      promptTokens = estimateTokens(`${systemPrompt}\n${userPrompt}`);
      completionTokens = estimateTokens(responseText);
    }

    const totalTokens = promptTokens + completionTokens;
    const activeGenSec = (generationMs || latencyMs) / 1000;
    const tokensPerSec = activeGenSec > 0 ? Number((completionTokens / activeGenSec).toFixed(2)) : 0;

    const modelConfig = (providerDoc.configuredModels || []).find((m) => m.modelId === modelId);
    const costInfo = computeExecutionCost({
      provider: providerDoc,
      modelConfig,
      promptTokens,
      completionTokens,
      latencyMs
    });

    return {
      response: responseText,
      toolCalls,
      finishReason,
      latencyMs,
      ttftMs: roundedTtft,
      generationMs,
      promptTokens,
      completionTokens,
      totalTokens,
      tokensPerSec,
      tokenSource,
      ...costInfo
    };
  } catch (err) {
    throw new Error(redactSecrets(err.message || 'Provider execution error'));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Generates embeddings via local Ollama if an embedding model is available; returns null otherwise.
 */
export async function fetchEmbeddingVector(text, ollamaBaseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434') {
  try {
    const provider = await AIProvider.findOne({ type: 'ollama', status: 'online' }).lean();
    const url = (provider?.baseUrl || ollamaBaseUrl).replace(/\/+$/, '');
    const embedModel = (provider?.configuredModels || []).find((m) => m.modelType === 'embedding')?.modelId;
    if (!embedModel) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`${url}/api/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: embedModel, prompt: text }),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data.embedding) ? data.embedding : null;
  } catch {
    return null;
  }
}
