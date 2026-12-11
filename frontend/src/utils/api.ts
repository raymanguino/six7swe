const API_URL = import.meta.env.VITE_API_URL || '';

export class ApiError extends Error {
  readonly status: number;
  /** The parsed JSON error body, if there was one (e.g. the current state a 409 carries). */
  readonly body: unknown;

  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

/** The failed response as an `ApiError`: its `error` message (or the status line) and body. */
const toApiError = async (response: Response): Promise<ApiError> => {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    // Non-JSON error body; fall back to the status line.
  }
  if (typeof body === 'object' && body !== null && 'error' in body) {
    const { error } = body as { error: unknown };
    if (typeof error === 'string' && error) {
      return new ApiError(error, response.status, body);
    }
  }
  return new ApiError(`Request failed with status ${response.status}`, response.status, body);
};

type AccessTokenProvider = () => Promise<string | null>;

let accessTokenProvider: AccessTokenProvider | null = null;

/**
 * Registers the source of the current access token.
 *
 * The auth context installs itself here so any call can attach the token
 * without every caller having to thread it through.
 */
export const setAccessTokenProvider = (provider: AccessTokenProvider | null): void => {
  accessTokenProvider = provider;
};

/** The URL of an API path: `VITE_API_URL` when set, else the `/api` proxy prefix. */
export const apiUrl = (endpoint: string): string =>
  API_URL ? `${API_URL}${endpoint}` : `/api${endpoint}`;

/** The `fetch` of an API call: the URL, the JSON content type and the access token. */
const apiFetch = async (endpoint: string, options: RequestInit): Promise<Response> => {
  const url = apiUrl(endpoint);

  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };

  // Only declare a JSON body when there actually is one. Sending
  // `Content-Type: application/json` with an empty body makes Fastify reject
  // the request with FST_ERR_CTP_EMPTY_JSON_BODY, which broke bodyless POSTs
  // such as starting a job refresh. A caller-supplied Content-Type wins.
  // FormData is left alone: the browser sets multipart/form-data with its
  // boundary, which a hand-written header would lose.
  const hasBody = options.body !== undefined && options.body !== null;
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (hasBody && !isFormData && headers['Content-Type'] === undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (accessTokenProvider) {
    const token = await accessTokenProvider();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  return fetch(url, {
    ...options,
    headers,
  });
};

/**
 * A JSON API call. `T` is the response shape the caller expects; it is a compile-time claim
 * only (the frontend does no runtime validation), and defaults to `unknown` so an unannotated
 * call must narrow before use. A 204 resolves to `undefined`, so a caller whose endpoint can
 * answer 204 must include `undefined` in `T` (or use `void`).
 */
export const apiRequest = async <T = unknown>(
  endpoint: string,
  options: RequestInit = {},
): Promise<T> => {
  const response = await apiFetch(endpoint, options);

  if (!response.ok) {
    throw await toApiError(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
};

/**
 * The JSON values of a newline-delimited JSON body, one per line, as each line arrives. Blank
 * lines are skipped; a line that is not JSON throws.
 */
export async function* readNdjson(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split('\n');
      // The last piece is a partial line until the body ends.
      pending = done ? '' : (lines.pop() ?? '');
      for (const line of lines) {
        if (line.trim()) yield JSON.parse(line);
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * A request whose response is newline-delimited JSON (`POST /fitcheck`): `onEvent` is called
 * with each line as it arrives. Failures before the stream starts (validation, rate limits) are
 * thrown as an `ApiError`, like `apiRequest`.
 */
export const apiRequestStream = async (
  endpoint: string,
  options: RequestInit,
  onEvent: (event: unknown) => void,
): Promise<void> => {
  const response = await apiFetch(endpoint, options);
  if (!response.ok) {
    throw await toApiError(response);
  }
  if (!response.body) {
    throw new ApiError('The response had no body', response.status);
  }
  for await (const event of readNdjson(response.body)) {
    onEvent(event);
  }
};
