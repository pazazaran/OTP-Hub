/**
 * Builds an OpenAPI 3.1.0 specification describing all OTP Hub endpoints.
 */
export function buildOpenApiSpec({ baseUrl = 'http://127.0.0.1:3847' } = {}) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'OTP Hub API',
      version: '1.0.0',
      description:
        '100% free, zero-dependency automated disposable email and public SMS OTP hub with paired identities, multilingual/WebOTP extraction, real-time SSE, and multi-visitor session isolation.',
    },
    servers: [{ url: baseUrl }],
    components: {
      securitySchemes: {
        BearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'ses_id.hmacSha256' },
        SessionHeader: { type: 'apiKey', in: 'header', name: 'X-Session-Token' },
        CookieAuth: { type: 'apiKey', in: 'cookie', name: 'tmh_sid' },
      },
    },
    security: [{ BearerAuth: [] }, { SessionHeader: [] }, { CookieAuth: [] }],
    paths: {
      '/api/session': {
        get: {
          summary: 'Ensure or mint an isolated visitor session',
          responses: { 200: { description: 'Session metadata & token' } },
        },
      },
      '/api/session/import': {
        post: {
          summary: 'Verify and bind an exported signed session token cookie in the current client',
          responses: {
            200: { description: 'Imported valid session' },
            400: { description: 'Malformed or invalid signature' },
          },
        },
      },
      '/api/health': {
        get: {
          summary: 'Hub health, session stats, provider status, and capacity summary',
          responses: { 200: { description: 'Health payload' } },
        },
      },
      '/api/metrics': {
        get: {
          summary: 'Rolling provider telemetry (success rates, EWMA latency), memory & SSE stats',
          responses: { 200: { description: 'Metrics payload' } },
        },
      },
      '/api/domains': {
        get: {
          summary: 'List all available email domains across healthy providers',
          responses: { 200: { description: 'Sorted list of clean domains' } },
        },
      },
      '/api/openapi.json': {
        get: {
          summary: 'Download OpenAPI 3.1.0 JSON schema',
          responses: { 200: { description: 'OpenAPI specification document' } },
        },
      },
      '/api/events': {
        get: {
          summary: 'Real-time Server-Sent Events stream scoped to sessionId',
          responses: { 200: { description: 'text/event-stream' } },
        },
      },
      '/api/pairs': {
        get: {
          summary: 'List paired Email + Free SMS identities',
          responses: { 200: { description: 'Pairs list & stats' } },
        },
        post: {
          summary: 'Mint a new Paired Email + Free SMS identity + localized QA persona',
          responses: { 201: { description: 'Created pair' } },
        },
      },
      '/api/pairs/batch': {
        post: {
          summary: 'Batch-mint 1 to 5 paired Email + Free SMS identities in parallel',
          responses: { 201: { description: 'Created batch of pairs' } },
        },
      },
      '/api/pairs/{pairId}': {
        get: { summary: 'Get pair details and messages', responses: { 200: { description: 'Pair details' } } },
        delete: { summary: 'Delete pair and channels', responses: { 200: { description: 'Deleted' } } },
      },
      '/api/pairs/{pairId}/poll': {
        post: { summary: 'Poll both Email & SMS channels in parallel', responses: { 200: { description: 'Poll result' } } },
      },
      '/api/pairs/{pairId}/rotate-email': {
        post: { summary: 'Swap pair to a fresh Email provider/domain', responses: { 200: { description: 'Updated pair' } } },
      },
      '/api/pairs/{pairId}/rotate-sms': {
        post: { summary: 'Swap pair to a fresh Free SMS number', responses: { 200: { description: 'Updated pair' } } },
      },
      '/api/pairs/{pairId}/wait': {
        get: {
          summary: 'Blocking long-poll for matching OTP/link on either channel (200 on match, 408 on timeout)',
          responses: { 200: { description: 'Matched message' }, 408: { description: 'Timeout' } },
        },
      },
      '/api/providers': {
        get: { summary: 'List email providers and telemetry', responses: { 200: { description: 'Providers list' } } },
      },
      '/api/providers/check': {
        post: { summary: 'Probe all email providers', responses: { 200: { description: 'Updated provider health' } } },
      },
      '/api/inboxes': {
        get: { summary: 'List email inboxes', responses: { 200: { description: 'Inboxes list' } } },
        post: { summary: 'Create a standalone email inbox (optionally specifying domain)', responses: { 201: { description: 'Created inbox' } } },
      },
      '/api/inboxes/poll-all': {
        post: { summary: 'Poll all active email inboxes', responses: { 200: { description: 'Poll summary' } } },
      },
      '/api/inboxes/{id}/poll': {
        post: { summary: 'Poll specific email inbox', responses: { 200: { description: 'Poll result' } } },
      },
      '/api/inboxes/{id}/messages': {
        get: { summary: 'List messages for inbox', responses: { 200: { description: 'Messages list' } } },
      },
      '/api/inboxes/{id}/wait': {
        get: { summary: 'Long-poll for matching email', responses: { 200: { description: 'Matched message' }, 408: { description: 'Timeout' } } },
      },
      '/api/messages': {
        get: { summary: 'List emails in session', responses: { 200: { description: 'Emails list' } } },
      },
      '/api/messages/mark-all-read': {
        post: { summary: 'Mark all unread Mail and/or SMS messages read for session', responses: { 200: { description: 'Counts updated' } } },
      },
      '/api/messages/{id}': {
        get: { summary: 'Get email detail', responses: { 200: { description: 'Email object' } } },
        patch: { summary: 'Mark email read/unread', responses: { 200: { description: 'Updated email' } } },
        delete: { summary: 'Delete email', responses: { 200: { description: 'Deleted' } } },
      },
      '/api/messages/{id}/raw': {
        get: { summary: 'Download RFC 5322 .eml representation of an email', responses: { 200: { description: 'message/rfc822 attachment' } } },
      },
      '/api/sms/providers': {
        get: { summary: 'List free SMS providers and telemetry', responses: { 200: { description: 'SMS providers list' } } },
      },
      '/api/sms/providers/check': {
        post: { summary: 'Probe all free SMS providers', responses: { 200: { description: 'Updated SMS provider health' } } },
      },
      '/api/sms/catalog': {
        get: { summary: 'Browse deduplicated live free SMS numbers with trust and recency metadata', responses: { 200: { description: 'Catalog numbers' } } },
      },
      '/api/sms/numbers': {
        get: { summary: 'List claimed SMS numbers', responses: { 200: { description: 'Claimed numbers' } } },
        post: { summary: 'Claim a free SMS number', responses: { 201: { description: 'Claimed number' } } },
      },
      '/api/sms/numbers/{id}/wait': {
        get: { summary: 'Long-poll for incoming SMS', responses: { 200: { description: 'Matched SMS' }, 408: { description: 'Timeout' } } },
      },
      '/api/sms/messages': {
        get: { summary: 'List SMS messages in session', responses: { 200: { description: 'SMS list' } } },
      },
      '/api/persona/generate': {
        post: { summary: 'Generate a country-localized synthetic QA persona', responses: { 200: { description: 'QA Persona object' } } },
      },
      '/api/extract': {
        post: { summary: 'Stateless OTP, WebOTP, multilingual code, recovery code, TOTP URI, service & tracker extractor', responses: { 200: { description: 'Extracted artifacts' } } },
      },
      '/api/export': {
        get: { summary: 'Download session channels & OTP messages as JSON (?format=json) or CSV (?format=csv)', responses: { 200: { description: 'Export file' } } },
      },
      '/api/settings': {
        get: { summary: 'Get session settings', responses: { 200: { description: 'Settings' } } },
        patch: { summary: 'Update session settings', responses: { 200: { description: 'Updated settings' } } },
      },
    },
  };
}
