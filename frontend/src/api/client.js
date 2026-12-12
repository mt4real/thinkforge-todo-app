const RAW_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "";
const BASE_URL = RAW_BASE_URL.trim().replace(/\/+$/, "");
const DEFAULT_TIMEOUT_MS = 10_000;

let inMemoryToken = null;
let unauthorizedHandler = null;
let tokenChangeHandler = null;

function notifyTokenChange() {
  if (typeof tokenChangeHandler === "function") {
    tokenChangeHandler(Boolean(inMemoryToken));
  }
}

export function setTokenChangeHandler(handler) {
  tokenChangeHandler = typeof handler === "function" ? handler : null;
  notifyTokenChange();
}

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === "function" ? handler : null;
}

export function getAccessToken() {
  return inMemoryToken;
}

export function setAccessToken(token) {
  inMemoryToken =
    typeof token === "string" && token.trim() ? token.trim() : null;
  notifyTokenChange();
}

export function clearAccessToken() {
  inMemoryToken = null;
  notifyTokenChange();
}

export class ApiError extends Error {
  constructor(message, { status = 0, detail = null, code = "API_ERROR" } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.code = code;
  }
}

function formatFastApiDetail(detail) {
  if (!detail) return null;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) =>
        typeof item === "object" && item?.msg
          ? Array.isArray(item.loc)
            ? `${item.loc.join(".")}: ${item.msg}`
            : item.msg
          : String(item),
      )
      .join("; ");
  }
  return JSON.stringify(detail);
}

function buildCombinedSignal(externalSignal, timeoutMs) {
  const controller = new AbortController();
  const timeoutError = new ApiError("Request timed out", {
    status: 408,
    code: "TIMEOUT",
  });

  const timeoutId = setTimeout(() => {
    controller.abort(timeoutError);
  }, timeoutMs);

  const onExternalAbort = () => {
    const reason = externalSignal?.reason;
    controller.abort(
      reason instanceof ApiError
        ? reason
        : new ApiError("Request cancelled", { status: 0, code: "CANCELLED" }),
    );
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const cleanup = () => {
    clearTimeout(timeoutId);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  };

  return { signal: controller.signal, cleanup };
}

async function parseResponseBody(response) {
  if (response.status === 204 || response.status === 205) {
    return null;
  }

  const rawText = await response.text();
  if (!rawText) {
    return null;
  }

  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("application/json")) {
    try {
      return JSON.parse(rawText);
    } catch {
      return rawText;
    }
  }

  return rawText;
}

function handleUnauthorizedSession() {
  clearAccessToken();
  if (typeof unauthorizedHandler === "function") {
    unauthorizedHandler();
  }
}

function buildRequestUrl(path) {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  if (!BASE_URL) {
    return normalizedPath;
  }
  if (BASE_URL.endsWith("/api") && normalizedPath.startsWith("/api/")) {
    return `${BASE_URL}${normalizedPath.slice(4)}`;
  }
  return `${BASE_URL}${normalizedPath}`;
}

export async function apiRequest(
  path,
  {
    method = "GET",
    body,
    auth = true,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal,
  } = {},
) {
  const headers = {
    Accept: "application/json",
  };

  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let usedToken = null;
  if (auth) {
    usedToken = getAccessToken();
    if (!usedToken) {
      handleUnauthorizedSession();
      throw new ApiError("Authentication required", {
        status: 401,
        code: "MISSING_TOKEN",
      });
    }
    headers.Authorization = `Bearer ${usedToken}`;
  }

  const { signal: requestSignal, cleanup } = buildCombinedSignal(signal, timeoutMs);

  let response;
  try {
    response = await fetch(buildRequestUrl(path), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: requestSignal,
    });
  } catch (err) {
    cleanup();
    if (err instanceof ApiError) {
      throw err;
    }
    if (err?.name === "AbortError") {
      throw new ApiError("Request was aborted", {
        status: 0,
        code: "ABORTED",
      });
    }
    throw new ApiError("Network error while reaching the API server", {
      status: 0,
      code: "NETWORK_ERROR",
    });
  }

  cleanup();

  const data = await parseResponseBody(response);

  if (response.status === 401 && auth) {
    // Only clear if the failing request used the currently active token
    if (getAccessToken() === usedToken) {
      handleUnauthorizedSession();
    }
  }

  if (!response.ok) {
    const detail = typeof data === "object" && data !== null ? data.detail : null;
    const formattedDetail = formatFastApiDetail(detail);
    const message =
      formattedDetail ||
      (typeof data === "string" && data.trim()) ||
      `Request failed with status ${response.status}`;

    throw new ApiError(message, {
      status: response.status,
      detail,
      code: `HTTP_${response.status}`,
    });
  }

  return data;
}