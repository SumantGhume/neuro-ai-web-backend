/**
 * API Key Scope Verification Middleware
 * 
 * Verifies that the authenticated API key possesses the required scope
 * to execute the requested AI service endpoint.
 * 
 * Supported Scopes:
 * - '*'     : Full wildcard access across all gateway services
 * - 'llm'   : Chat completions, text generation (alias: 'chat')
 * - 'vision': Image processing, background removal, face detection
 * - 'audio' : Speech-to-text, audio transcription
 * - 'ocr'   : Document parsing, optical character recognition
 * - 'nlp'   : Embeddings, text vectorization
 */

const SCOPE_ALIASES = {
  llm: ['llm', 'chat'],
  chat: ['llm', 'chat'],
  vision: ['vision'],
  audio: ['audio'],
  ocr: ['ocr'],
  nlp: ['nlp']
};

export function requireScope(serviceScope) {
  return (req, res, next) => {
    try {
      const apiKey = req.apiKey;

      if (!apiKey) {
        return res.status(401).json({
          error: {
            message: 'API Key missing or invalid.',
            type: 'authentication_error',
            code: 'api_key_missing'
          }
        });
      }

      const scopes = apiKey.scopes || ['*'];

      // Wildcard scope allows access to all endpoints
      if (scopes.includes('*')) {
        return next();
      }

      const allowedVariants = SCOPE_ALIASES[serviceScope] || [serviceScope];
      const hasPermission = allowedVariants.some((s) => scopes.includes(s));

      if (!hasPermission) {
        return res.status(403).json({
          error: {
            message: `Insufficient scope. This API key has scopes [${scopes.join(', ')}] and lacks permission for the '${serviceScope}' service.`,
            type: 'permission_error',
            code: 'insufficient_scope',
            required_scope: serviceScope,
            key_scopes: scopes
          }
        });
      }

      next();
    } catch (err) {
      console.error('[ScopeCheck Error]:', err);
      next(err);
    }
  };
}

export default requireScope;
