/**
 * Global Error Handlers
 * 
 * Secure error handling middleware following OWASP standards:
 * - Maps database validation & cast errors to HTTP 400
 * - Maps JWT errors to HTTP 401
 * - Prevents stack trace disclosure to API clients
 */

export function notFoundHandler(req, res, next) {
  res.status(404).json({
    success: false,
    error: {
      message: `Endpoint ${req.method} ${req.originalUrl} not found.`,
      type: 'invalid_request_error',
      code: 'route_not_found'
    }
  });
}

export function globalErrorHandler(err, req, res, next) {
  console.error(`[Server Error] ${req.method} ${req.originalUrl}:`, err.message || err);

  let statusCode = err.statusCode || 500;
  let message = err.message || 'An unexpected internal server error occurred.';
  let code = err.code || 'internal_server_error';
  let type = err.type || (statusCode >= 500 ? 'api_error' : 'invalid_request_error');

  // Handle MongoDB CastError (malformed ObjectId in URL path)
  if (err.name === 'CastError') {
    statusCode = 400;
    message = `Invalid ID format for path '${err.path}'. Expected a 24-character hexadecimal identifier.`;
    code = 'invalid_id_format';
    type = 'invalid_request_error';
  } else if (err.name === 'ValidationError') {
    statusCode = 400;
    message = Object.values(err.errors).map((e) => e.message).join('. ');
    code = 'validation_error';
    type = 'invalid_request_error';
  } else if (err.name === 'JsonWebTokenError') {
    statusCode = 401;
    message = 'Invalid authentication token.';
    code = 'invalid_token';
    type = 'authentication_error';
  } else if (err.name === 'TokenExpiredError') {
    statusCode = 401;
    message = 'Authentication token has expired. Please sign in again.';
    code = 'token_expired';
    type = 'authentication_error';
  }

  res.status(statusCode).json({
    success: false,
    error: {
      message,
      type,
      code
    }
  });
}
export default { notFoundHandler, globalErrorHandler };
