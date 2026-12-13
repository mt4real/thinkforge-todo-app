import {
  apiRequest,
  clearAccessToken,
  setAccessToken,
} from "./client";

export const LIST_NAME_MAX_LENGTH = 120;
export const ITEM_TITLE_MAX_LENGTH = 255;

function requirePositiveId(value, label) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return num;
}

function validateAndTrimText(value, fieldName, maxLength) {
  if (typeof value !== "string") {
    throw new Error(`${fieldName} must be text`);
  }
  if (value.includes("\x00")) {
    throw new Error(`${fieldName} must not contain null bytes`);
  }
  const cleaned = value.trim();
  if (!cleaned) {
    throw new Error(`${fieldName} must not be empty`);
  }
  if (cleaned.length > maxLength) {
    throw new Error(`${fieldName} must be ${maxLength} characters or fewer`);
  }
  return cleaned;
}

function normalizeNonNegativeInt(value, fieldName) {
  if (value === null || value === undefined || typeof value === "boolean") {
    throw new Error(`${fieldName} must be a non-negative integer`);
  }
  const num = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(num) || num < 0) {
    throw new Error(`${fieldName} must be a non-negative integer`);
  }
  return num;
}

function normalizeBoolean(value, fieldName) {
  if (typeof value !== "boolean") {
    throw new Error(`${fieldName} must be true or false`);
  }
  return value;
}

function normalizeDueDate(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error("Due date must be a date string or null");
  }
  if (value.includes("\x00")) {
    throw new Error("Due date must not contain null bytes");
  }

  const cleaned = value.trim();
  if (!cleaned) {
    return null;
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleaned);
  if (!match) {
    throw new Error("Due date must be in YYYY-MM-DD format");
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error("Due date must be a valid calendar date");
  }

  return cleaned;
}

export function signupUser({ email, password } = {}, options = {}) {
  const cleanEmail = String(email ?? "").trim();
  const rawPassword = String(password ?? "");

  if (!cleanEmail) {
    throw new Error("Email is required");
  }
  if (!rawPassword) {
    throw new Error("Password is required");
  }

  return apiRequest("/api/auth/signup", {
    ...options,
    method: "POST",
    body: {
      email: cleanEmail,
      password: rawPassword,
    },
    auth: false,
  });
}

export async function loginUser({ email, password } = {}, options = {}) {
  const cleanEmail = String(email ?? "").trim();
  const rawPassword = String(password ?? "");

  if (!cleanEmail) {
    throw new Error("Email is required");
  }
  if (!rawPassword) {
    throw new Error("Password is required");
  }

  const data = await apiRequest("/api/auth/login", {
    ...options,
    method: "POST",
    body: {
      email: cleanEmail,
      password: rawPassword,
    },
    auth: false,
  });

  if (!data || typeof data.access_token !== "string" || !data.access_token.trim()) {
    clearAccessToken();
    throw new Error("Login response did not contain a valid access_token");
  }

  setAccessToken(data.access_token);
  return data;
}

export async function logoutUser(options = {}) {
  try {
    await apiRequest("/api/auth/logout", {
      ...options,
      method: "POST",
    });
  } finally {
    clearAccessToken();
  }
}

export function fetchLists(options = {}) {
  return apiRequest("/api/lists", {
    ...options,
    method: "GET",
  });
}

export function createList({ name } = {}, options = {}) {
  const cleanName = validateAndTrimText(name, "List name", LIST_NAME_MAX_LENGTH);
  return apiRequest("/api/lists", {
    ...options,
    method: "POST",
    body: {
      name: cleanName,
    },
  });
}

export function updateList(listId, payload = {}, options = {}) {
  const validListId = requirePositiveId(listId, "List ID");
  if (!payload || payload.name === undefined) {
    throw new Error("List name is required");
  }
  const cleanName = validateAndTrimText(
    payload.name,
    "List name",
    LIST_NAME_MAX_LENGTH,
  );

  return apiRequest(`/api/lists/${validListId}`, {
    ...options,
    method: "PATCH",
    body: {
      name: cleanName,
    },
  });
}

export function deleteList(listId, options = {}) {
  const validListId = requirePositiveId(listId, "List ID");
  return apiRequest(`/api/lists/${validListId}`, {
    ...options,
    method: "DELETE",
  });
}

export function fetchItems(listId, options = {}) {
  const validListId = requirePositiveId(listId, "List ID");
  return apiRequest(`/api/lists/${validListId}/items`, {
    ...options,
    method: "GET",
  });
}

export function createItem(
  listId,
  { title, position = 0, due_date = null } = {},
  options = {},
) {
  const validListId = requirePositiveId(listId, "List ID");
  const cleanTitle = validateAndTrimText(
    title,
    "Task title",
    ITEM_TITLE_MAX_LENGTH,
  );
  const safePosition = normalizeNonNegativeInt(position, "Position");
  const safeDueDate = normalizeDueDate(due_date);

  return apiRequest(`/api/lists/${validListId}/items`, {
    ...options,
    method: "POST",
    body: {
      title: cleanTitle,
      position: safePosition,
      due_date: safeDueDate,
    },
  });
}

export function updateItem(listId, itemId, payload = {}, options = {}) {
  const validListId = requirePositiveId(listId, "List ID");
  const validItemId = requirePositiveId(itemId, "Item ID");
  const body = {};

  if (payload && payload.title !== undefined) {
    body.title = validateAndTrimText(
      payload.title,
      "Task title",
      ITEM_TITLE_MAX_LENGTH,
    );
  }
  if (payload && payload.completed !== undefined) {
    body.completed = normalizeBoolean(payload.completed, "Completed status");
  }
  if (payload && payload.position !== undefined) {
    body.position = normalizeNonNegativeInt(payload.position, "Position");
  }
  if (payload && payload.due_date !== undefined) {
    body.due_date = normalizeDueDate(payload.due_date);
  }

  if (Object.keys(body).length === 0) {
    throw new Error("At least one updatable field is required");
  }

  return apiRequest(`/api/lists/${validListId}/items/${validItemId}`, {
    ...options,
    method: "PATCH",
    body,
  });
}

export function deleteItem(listId, itemId, options = {}) {
  const validListId = requirePositiveId(listId, "List ID");
  const validItemId = requirePositiveId(itemId, "Item ID");
  return apiRequest(`/api/lists/${validListId}/items/${validItemId}`, {
    ...options,
    method: "DELETE",
  });
}