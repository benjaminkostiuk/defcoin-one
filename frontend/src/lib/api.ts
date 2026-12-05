// The only setup of the generated API client. Import it before the first request.
import { client } from "@/client/client.gen";

/** Every failed API call throws one of these. */
export class ApiError extends Error {
  /** null when no response arrived at all. */
  readonly status: number | null;
  readonly code: string;
  /** Seconds, from Retry-After. */
  readonly retryAfter: number | null;
  readonly fields: Record<string, string> | null;

  constructor(
    status: number | null,
    code: string,
    message: string,
    retryAfter: number | null = null,
    fields: Record<string, string> | null = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.fields = fields;
  }
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.code === "unauthenticated";
}

type ErrorBody = {
  error: { code: string; message: string; fields?: Record<string, string> | null };
};

// A proxy or CDN can answer instead of the backend, so the body's shape is not a given.
function isErrorBody(body: unknown): body is ErrorBody {
  const detail = (body as Partial<ErrorBody> | null | undefined)?.error;
  return typeof detail?.code === "string" && typeof detail.message === "string";
}

function toApiError(body: unknown, response: Response | undefined): ApiError {
  if (!response) return new ApiError(null, "network_error", "Can't reach the server");
  const retryAfter = Number(response.headers.get("Retry-After")) || null;
  if (!isErrorBody(body)) {
    return new ApiError(response.status, "unexpected_response", "Unexpected response", retryAfter);
  }
  const { code, message, fields } = body.error;
  return new ApiError(response.status, code, message, retryAfter, fields ?? null);
}

// Same origin: Vercel (or the Vite proxy) forwards /api, so no backend host appears here.
client.setConfig({ baseUrl: window.location.origin });
client.interceptors.error.use(toApiError);
