import { AIProvider } from '../models/AIProvider.js';
import { encryptSecret, maskSecret } from '../utils/secretCrypto.js';
import {
  discoverProviderModels,
  ensureDefaultProviders,
  listDiscoverableModels,
  sanitizeProvider
} from '../services/benchmark/providerService.js';

export async function listProviders(req, res, next) {
  try {
    const refresh = req.query.refresh === 'true';
    const data = await listDiscoverableModels({ refresh });
    res.json({ success: true, ...data });
  } catch (err) {
    next(err);
  }
}

export async function listAvailableModels(req, res, next) {
  try {
    const refresh = req.query.refresh === 'true';
    const data = await listDiscoverableModels({ refresh });
    res.json({ success: true, count: data.models.length, models: data.models, providers: data.providers });
  } catch (err) {
    next(err);
  }
}

export async function createProvider(req, res, next) {
  try {
    const {
      name,
      type,
      baseUrl,
      apiKey = '',
      isLocal = false,
      maxConcurrency = 2,
      timeoutMs = 120000,
      currency = 'USD',
      defaultInputCostPer1M = null,
      defaultOutputCostPer1M = null,
      hardwareHourlyCost = null,
      configuredModels = []
    } = req.body;

    if (!name || !type || !baseUrl) {
      return res.status(400).json({
        success: false,
        error: { message: 'name, type, and baseUrl are required.' }
      });
    }

    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
    const provider = await AIProvider.create({
      name: name.trim(),
      slug,
      type,
      baseUrl: baseUrl.trim(),
      encryptedApiKey: apiKey ? encryptSecret(apiKey) : '',
      apiKeyMask: apiKey ? maskSecret(apiKey) : '',
      isLocal: Boolean(isLocal || type === 'ollama'),
      maxConcurrency: Number(maxConcurrency) || 2,
      timeoutMs: Number(timeoutMs) || 120000,
      currency,
      defaultInputCostPer1M: defaultInputCostPer1M !== null && defaultInputCostPer1M !== '' ? Number(defaultInputCostPer1M) : null,
      defaultOutputCostPer1M: defaultOutputCostPer1M !== null && defaultOutputCostPer1M !== '' ? Number(defaultOutputCostPer1M) : null,
      hardwareHourlyCost: hardwareHourlyCost !== null && hardwareHourlyCost !== '' ? Number(hardwareHourlyCost) : null,
      configuredModels: Array.isArray(configuredModels) ? configuredModels : []
    });

    const probed = await discoverProviderModels(provider);
    res.status(201).json({ success: true, provider: probed });
  } catch (err) {
    next(err);
  }
}

export async function updateProvider(req, res, next) {
  try {
    const { id } = req.params;
    const provider = await AIProvider.findById(id).select('+encryptedApiKey');
    if (!provider) {
      return res.status(404).json({ success: false, error: { message: 'Provider not found.' } });
    }

    const {
      name,
      baseUrl,
      apiKey,
      enabled,
      isLocal,
      maxConcurrency,
      timeoutMs,
      currency,
      defaultInputCostPer1M,
      defaultOutputCostPer1M,
      hardwareHourlyCost,
      configuredModels
    } = req.body;

    if (name) provider.name = name.trim();
    if (baseUrl) provider.baseUrl = baseUrl.trim();
    if (typeof apiKey === 'string' && apiKey.trim()) {
      provider.encryptedApiKey = encryptSecret(apiKey);
      provider.apiKeyMask = maskSecret(apiKey);
    }
    if (typeof enabled === 'boolean') provider.enabled = enabled;
    if (typeof isLocal === 'boolean') provider.isLocal = isLocal;
    if (maxConcurrency !== undefined) provider.maxConcurrency = Math.max(1, Number(maxConcurrency) || 1);
    if (timeoutMs !== undefined) provider.timeoutMs = Math.max(2000, Number(timeoutMs) || 120000);
    if (currency) provider.currency = currency;
    if (defaultInputCostPer1M !== undefined) {
      provider.defaultInputCostPer1M = defaultInputCostPer1M === null || defaultInputCostPer1M === '' ? null : Number(defaultInputCostPer1M);
    }
    if (defaultOutputCostPer1M !== undefined) {
      provider.defaultOutputCostPer1M = defaultOutputCostPer1M === null || defaultOutputCostPer1M === '' ? null : Number(defaultOutputCostPer1M);
    }
    if (hardwareHourlyCost !== undefined) {
      provider.hardwareHourlyCost = hardwareHourlyCost === null || hardwareHourlyCost === '' ? null : Number(hardwareHourlyCost);
    }
    if (Array.isArray(configuredModels)) {
      provider.configuredModels = configuredModels;
    }

    await provider.save();
    res.json({ success: true, provider: sanitizeProvider(provider) });
  } catch (err) {
    next(err);
  }
}

export async function deleteProvider(req, res, next) {
  try {
    const { id } = req.params;
    const deleted = await AIProvider.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ success: false, error: { message: 'Provider not found.' } });
    }
    res.json({ success: true, message: 'Provider removed.' });
  } catch (err) {
    next(err);
  }
}

export async function probeProvider(req, res, next) {
  try {
    await ensureDefaultProviders();
    const provider = await discoverProviderModels(req.params.id);
    res.json({ success: true, provider });
  } catch (err) {
    next(err);
  }
}
