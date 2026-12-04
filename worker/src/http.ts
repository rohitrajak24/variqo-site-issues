// JSON responses, security headers, and structured errors.

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  ...SECURITY_HEADERS,
} as const;

export const REQUEST_ID_HEADER = "x-request-id";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail?: string,
    readonly reason?: string,
  ) {
    super(detail === undefined ? code : `${code}: ${detail}`);
  }
}

export function jsonResponse(status: number, body: unknown, requestId: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, [REQUEST_ID_HEADER]: requestId },
  });
}

export function errorResponse(status: number, code: string, requestId: string, detail?: string): Response {
  const body = detail === undefined ? { error: code } : { error: code, detail };
  return jsonResponse(status, body, requestId);
}
