import { useEffect, useRef, useState } from "react";
import {
  clearAccessToken,
  getAccessToken,
  setTokenChangeHandler,
  setUnauthorizedHandler,
} from "./api/client";
import {
  createItem,
  createList,
  deleteItem,
  deleteList,
  fetchItems,
  fetchLists,
  ITEM_TITLE_MAX_LENGTH,
  LIST_NAME_MAX_LENGTH,
  loginUser,
  logoutUser,
  signupUser,
  updateItem,
  updateList,
} from "./api/todoApi";

function formatDueDate(dueDate) {
  if (!dueDate) return "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dueDate));
  const parsed = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(dueDate);
  if (Number.isNaN(parsed.getTime())) return String(dueDate);
  return parsed.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function isTaskOverdue(item) {
  if (!item?.due_date || Boolean(item.completed)) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(item.due_date));
  const due = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(item.due_date);
  if (Number.isNaN(due.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  due.setHours(0, 0, 0, 0);
  return due < today;
}

function computeReorderedItems(sourceList, sourceId, targetId) {
  if (sourceId === targetId) return sourceList;
  const fromIndex = sourceList.findIndex((item) => item.id === sourceId);
  const toIndex = sourceList.findIndex((item) => item.id === targetId);
  if (fromIndex === -1 || toIndex === -1) return sourceList;

  const updated = [...sourceList];
  const [moved] = updated.splice(fromIndex, 1);
  updated.splice(toIndex, 0, moved);

  return updated.map((item, idx) => ({
    ...item,
    position: idx,
  }));
}

export default function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(() =>
    Boolean(getAccessToken()),
  );
  const [authMode, setAuthMode] = useState("login"); // "login" | "signup"
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const [lists, setLists] = useState([]);
  const [selectedListId, setSelectedListId] = useState(null);
  const [mobilePane, setMobilePane] = useState("lists"); // "lists" | "tasks" on mobile
  const [items, setItems] = useState([]);
  const [itemFilter, setItemFilter] = useState("all"); // "all" | "open" | "done"

  const [newListName, setNewListName] = useState("");
  const [editingListId, setEditingListId] = useState(null);
  const [editingListName, setEditingListName] = useState("");
  const [confirmDeleteListId, setConfirmDeleteListId] = useState(null);

  const [newItemTitle, setNewItemTitle] = useState("");
  const [newItemDueDate, setNewItemDueDate] = useState("");
  const [editingDueItemId, setEditingDueItemId] = useState(null);
  const [editingDueDate, setEditingDueDate] = useState("");

  const [draggedItemId, setDraggedItemId] = useState(null);
  const [dragOverItemId, setDragOverItemId] = useState(null);

  const [isAuthSubmitting, setIsAuthSubmitting] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isCreatingList, setIsCreatingList] = useState(false);
  const [isSavingList, setIsSavingList] = useState(false);
  const [isCreatingItem, setIsCreatingItem] = useState(false);
  const [isClearingCompleted, setIsClearingCompleted] = useState(false);
  const [busyItemIds, setBusyItemIds] = useState(() => new Set());
  const [isLoadingLists, setIsLoadingLists] = useState(false);
  const [isLoadingItems, setIsLoadingItems] = useState(false);

  const listsRequestSeq = useRef(0);
  const itemsRequestSeq = useRef(0);

  function resetWorkspaceState() {
    setLists([]);
    setSelectedListId(null);
    setMobilePane("lists");
    setItems([]);
    setItemFilter("all");
    setEditingListId(null);
    setEditingListName("");
    setConfirmDeleteListId(null);
    setNewItemDueDate("");
    setEditingDueItemId(null);
    setEditingDueDate("");
    setDraggedItemId(null);
    setDragOverItemId(null);
  }

  useEffect(() => {
    setTokenChangeHandler((hasToken) => {
      setIsAuthenticated(hasToken);
      if (!hasToken) {
        resetWorkspaceState();
      }
    });

    setUnauthorizedHandler(() => {
      clearAccessToken();
      setIsAuthenticated(false);
      resetWorkspaceState();
      setErrorMessage("Your session expired or was revoked. Please sign in again.");
    });

    return () => {
      setTokenChangeHandler(null);
      setUnauthorizedHandler(null);
    };
  }, []);

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key !== "Escape") return;
      if (editingListId !== null) {
        setEditingListId(null);
        setEditingListName("");
      }
      if (confirmDeleteListId !== null) {
        setConfirmDeleteListId(null);
      }
      if (editingDueItemId !== null) {
        setEditingDueItemId(null);
        setEditingDueDate("");
      }
      setDraggedItemId(null);
      setDragOverItemId(null);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [editingListId, confirmDeleteListId, editingDueItemId]);

  async function refreshLists(signal) {
    const seq = ++listsRequestSeq.current;
    setIsLoadingLists(true);
    try {
      const data = await fetchLists({ signal });
      if (seq !== listsRequestSeq.current) return;
      const rows = Array.isArray(data) ? data : [];
      setLists(rows);
      setSelectedListId((prevId) => {
        if (rows.length === 0) return null;
        return rows.some((list) => list.id === prevId) ? prevId : rows[0].id;
      });
    } catch (err) {
      if (seq !== listsRequestSeq.current) return;
      if (err?.code === "ABORTED" || err?.code === "CANCELLED") return;
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Failed to load lists");
      }
    } finally {
      if (seq === listsRequestSeq.current) {
        setIsLoadingLists(false);
      }
    }
  }

  async function refreshItems(listId, signal) {
    const seq = ++itemsRequestSeq.current;
    if (listId === null || listId === undefined) {
      setItems([]);
      setIsLoadingItems(false);
      return;
    }
    setIsLoadingItems(true);
    try {
      const data = await fetchItems(listId, { signal });
      if (seq !== itemsRequestSeq.current) return;
      setItems(Array.isArray(data) ? data : []);
    } catch (err) {
      if (seq !== itemsRequestSeq.current) return;
      if (err?.code === "ABORTED" || err?.code === "CANCELLED") return;
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Failed to load tasks");
      }
    } finally {
      if (seq === itemsRequestSeq.current) {
        setIsLoadingItems(false);
      }
    }
  }

  useEffect(() => {
    if (!isAuthenticated) return;
    const controller = new AbortController();
    refreshLists(controller.signal);
    return () => controller.abort();
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated || selectedListId === null) {
      setItems([]);
      setEditingDueItemId(null);
      setEditingDueDate("");
      setDraggedItemId(null);
      setDragOverItemId(null);
      return;
    }
    setEditingDueItemId(null);
    setEditingDueDate("");
    setDraggedItemId(null);
    setDragOverItemId(null);
    const controller = new AbortController();
    refreshItems(selectedListId, controller.signal);
    return () => controller.abort();
  }, [isAuthenticated, selectedListId]);

  async function handleAuthSubmit(event) {
    event.preventDefault();
    setErrorMessage("");
    setAuthNotice("");
    setIsAuthSubmitting(true);

    try {
      if (authMode === "signup") {
        await signupUser({ email, password });
        setAuthMode("login");
        setPassword("");
        setAuthNotice("Account created. Sign in with your email and password.");
      } else {
        await loginUser({ email, password });
        setPassword("");
        setMobilePane("lists");
      }
    } catch (err) {
      setErrorMessage(err?.message || "Authentication failed");
    } finally {
      setIsAuthSubmitting(false);
    }
  }

  async function handleLogout() {
    setErrorMessage("");
    setIsLoggingOut(true);
    try {
      await logoutUser();
    } catch (err) {
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Logout completed locally");
      }
    } finally {
      clearAccessToken();
      setIsAuthenticated(false);
      resetWorkspaceState();
      setIsLoggingOut(false);
    }
  }

  async function handleCreateList(event) {
    event.preventDefault();
    const cleaned = newListName.trim();
    if (!cleaned) return;

    setErrorMessage("");
    setIsCreatingList(true);
    try {
      const created = await createList({ name: cleaned });
      setNewListName("");
      await refreshLists();
      if (created?.id !== undefined && created?.id !== null) {
        setSelectedListId(created.id);
        setMobilePane("tasks");
      }
    } catch (err) {
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Could not create list");
      }
    } finally {
      setIsCreatingList(false);
    }
  }

  function startRenameList(list) {
    setConfirmDeleteListId(null);
    setEditingListId(list.id);
    setEditingListName(list.name);
  }

  async function handleSaveListRename(event, listId) {
    event.preventDefault();
    const cleaned = editingListName.trim();
    if (!cleaned) return;

    setErrorMessage("");
    setIsSavingList(true);
    try {
      await updateList(listId, { name: cleaned });
      setEditingListId(null);
      setEditingListName("");
      await refreshLists();
    } catch (err) {
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Could not rename list");
      }
    } finally {
      setIsSavingList(false);
    }
  }

  async function handleDeleteList(listId) {
    setErrorMessage("");
    setConfirmDeleteListId(null);
    try {
      await deleteList(listId);
      if (editingListId === listId) {
        setEditingListId(null);
      }
      await refreshLists();
    } catch (err) {
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Could not delete list");
      }
    }
  }

  async function handleCreateItem(event) {
    event.preventDefault();
    const cleaned = newItemTitle.trim();
    if (!cleaned || selectedListId === null) return;

    setErrorMessage("");
    setIsCreatingItem(true);
    try {
      await createItem(selectedListId, {
        title: cleaned,
        position: items.length,
        due_date: newItemDueDate || null,
      });
      setNewItemTitle("");
      setNewItemDueDate("");
      await Promise.all([refreshItems(selectedListId), refreshLists()]);
    } catch (err) {
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Could not add task");
      }
    } finally {
      setIsCreatingItem(false);
    }
  }

  function startEditDueDate(item) {
    setEditingDueItemId(item.id);
    setEditingDueDate(item.due_date ? String(item.due_date).slice(0, 10) : "");
  }

  async function handleSaveDueDate(itemId, nextDueDate) {
    if (selectedListId === null) return;

    setErrorMessage("");
    setItemBusy(itemId, true);
    try {
      await updateItem(selectedListId, itemId, {
        due_date: nextDueDate ? nextDueDate : null,
      });
      setEditingDueItemId(null);
      setEditingDueDate("");
      await refreshItems(selectedListId);
    } catch (err) {
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Could not update due date");
      }
    } finally {
      setItemBusy(itemId, false);
    }
  }

  function setItemBusy(itemId, busy) {
    setBusyItemIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(itemId);
      else next.delete(itemId);
      return next;
    });
  }

  async function handleToggleItem(item) {
    if (selectedListId === null || !item) return;

    setErrorMessage("");
    setItemBusy(item.id, true);
    try {
      await updateItem(selectedListId, item.id, {
        completed: !Boolean(item.completed),
      });
      await Promise.all([refreshItems(selectedListId), refreshLists()]);
    } catch (err) {
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Could not update task");
      }
    } finally {
      setItemBusy(item.id, false);
    }
  }

  async function handleDeleteItem(itemId) {
    if (selectedListId === null) return;

    setErrorMessage("");
    setItemBusy(itemId, true);
    try {
      await deleteItem(selectedListId, itemId);
      await Promise.all([refreshItems(selectedListId), refreshLists()]);
    } catch (err) {
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Could not delete task");
      }
    } finally {
      setItemBusy(itemId, false);
    }
  }

  async function handleClearCompleted() {
    if (selectedListId === null || isClearingCompleted) return;
    const completedItems = items.filter((item) => Boolean(item.completed));
    if (completedItems.length === 0) return;

    setErrorMessage("");
    setIsClearingCompleted(true);
    completedItems.forEach((item) => setItemBusy(item.id, true));

    try {
      const results = await Promise.allSettled(
        completedItems.map(async (item) => {
          await deleteItem(selectedListId, item.id);
          return item.id;
        }),
      );

      const succeededCount = results.filter(
        (r) => r.status === "fulfilled",
      ).length;
      const failedCount = results.filter((r) => r.status === "rejected").length;

      if (succeededCount > 0) {
        await Promise.all([refreshItems(selectedListId), refreshLists()]);
      }

      if (failedCount > 0) {
        setErrorMessage(
          `Cleared ${succeededCount} task(s), but ${failedCount} could not be deleted.`,
        );
      }
    } catch (err) {
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Could not clear completed tasks");
      }
    } finally {
      completedItems.forEach((item) => setItemBusy(item.id, false));
      setIsClearingCompleted(false);
    }
  }

  const canDragReorder =
    itemFilter === "all" &&
    !isLoadingItems &&
    !isClearingCompleted &&
    busyItemIds.size === 0;

  async function persistReorderedPositions(previousItems, nextItems) {
    if (selectedListId === null) return;
    const prevById = new Map(previousItems.map((item) => [item.id, item]));
    const changed = nextItems.filter((item) => {
      const prev = prevById.get(item.id);
      return prev && prev.position !== item.position;
    });

    if (changed.length === 0) return;

    setErrorMessage("");
    setItems(nextItems);
    changed.forEach((item) => setItemBusy(item.id, true));

    try {
      await Promise.all(
        changed.map((item) =>
          updateItem(selectedListId, item.id, { position: item.position }),
        ),
      );
      await refreshItems(selectedListId);
    } catch (err) {
      setItems(previousItems);
      if (err?.status !== 401) {
        setErrorMessage(err?.message || "Could not save task order");
      }
    } finally {
      changed.forEach((item) => setItemBusy(item.id, false));
    }
  }

  function handleDragStart(event, item) {
    if (!canDragReorder || Boolean(item.completed)) {
      event.preventDefault();
      return;
    }
    setDraggedItemId(item.id);
    setDragOverItemId(item.id);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", String(item.id));
    }
  }

  function handleDragOver(event, targetItem) {
    if (
      !canDragReorder ||
      draggedItemId === null ||
      Boolean(targetItem.completed)
    ) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "move";
    }
    if (dragOverItemId !== targetItem.id) {
      setDragOverItemId(targetItem.id);
    }
  }

  async function handleDrop(event, targetItem) {
    event.preventDefault();
    const rawId =
      draggedItemId ?? Number(event.dataTransfer?.getData("text/plain") || NaN);
    setDraggedItemId(null);
    setDragOverItemId(null);

    if (
      !canDragReorder ||
      Number.isNaN(rawId) ||
      rawId === targetItem.id ||
      Boolean(targetItem.completed)
    ) {
      return;
    }

    const baseList = [...items].sort(
      (a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id,
    );
    const reordered = computeReorderedItems(baseList, rawId, targetItem.id);
    await persistReorderedPositions(items, reordered);
  }

  function handleDragEnd() {
    setDraggedItemId(null);
    setDragOverItemId(null);
  }

  if (!isAuthenticated) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center px-4 py-6 sm:p-6">
        <div className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-800 p-5 sm:p-6 shadow-xl">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight mb-1">
            Todo Workspace
          </h1>
          <p className="text-sm text-slate-400 mb-5">
            {authMode === "login"
              ? "Sign in to manage your lists and tasks."
              : "Create an account (password must be at least 15 characters)."}
          </p>

          <div
            role="tablist"
            aria-label="Authentication mode"
            className="grid grid-cols-2 gap-2 bg-slate-800/70 p-1 rounded-xl mb-5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "login"}
              onClick={() => {
                setAuthMode("login");
                setErrorMessage("");
                setAuthNotice("");
              }}
              className={`min-h-[44px] py-2 text-sm font-medium rounded-lg transition ${
                authMode === "login"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              Login
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "signup"}
              onClick={() => {
                setAuthMode("signup");
                setErrorMessage("");
                setAuthNotice("");
              }}
              className={`min-h-[44px] py-2 text-sm font-medium rounded-lg transition ${
                authMode === "signup"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              Sign Up
            </button>
          </div>

          {authNotice && (
            <div
              role="status"
              className="mb-4 rounded-lg bg-emerald-950/70 border border-emerald-800 px-3.5 py-2.5 text-sm text-emerald-300 break-words"
            >
              {authNotice}
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="mb-4 rounded-lg bg-rose-950/70 border border-rose-800 px-3.5 py-2.5 text-sm text-rose-300 break-words"
            >
              {errorMessage}
            </div>
          )}

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="auth-email"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full min-h-[46px] rounded-xl bg-slate-800 border border-slate-700 px-3.5 py-2.5 text-base sm:text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label
                htmlFor="auth-password"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                autoComplete={authMode === "login" ? "current-password" : "new-password"}
                required
                minLength={authMode === "signup" ? 15 : 1}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  authMode === "signup"
                    ? "At least 15 characters (passphrases welcome)"
                    : "Enter your password"
                }
                className="w-full min-h-[46px] rounded-xl bg-slate-800 border border-slate-700 px-3.5 py-2.5 text-base sm:text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <button
              type="submit"
              disabled={isAuthSubmitting}
              className="w-full min-h-[48px] rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 py-2.5 text-base sm:text-sm font-semibold text-white transition"
            >
              {isAuthSubmitting
                ? "Please wait..."
                : authMode === "login"
                  ? "Sign In"
                  : "Create Account"}
            </button>
          </form>
        </div>
      </main>
    );
  }

  const activeList = lists.find((list) => list.id === selectedListId) || null;
  const completedCount = items.filter((item) => Boolean(item.completed)).length;
  const openCount = items.length - completedCount;
  const orderedItems = [...items].sort((a, b) => {
    const doneDiff = Number(Boolean(a.completed)) - Number(Boolean(b.completed));
    if (doneDiff !== 0) return doneDiff;
    return (a.position ?? 0) - (b.position ?? 0) || a.id - b.id;
  });
  const filteredItems = orderedItems.filter((item) => {
    if (itemFilter === "open") return !Boolean(item.completed);
    if (itemFilter === "done") return Boolean(item.completed);
    return true;
  });

  const filterTabs = [
    { key: "all", label: `All (${items.length})` },
    { key: "open", label: `Open (${openCount})` },
    { key: "done", label: `Done (${completedCount})` },
  ];

  const emptyMessage =
    items.length === 0
      ? "No tasks in this list yet."
      : itemFilter === "open"
        ? "No open tasks in this list."
        : itemFilter === "done"
          ? "No completed tasks in this list."
          : "No tasks to display.";

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-10 border-b border-slate-800 bg-slate-900/95 backdrop-blur">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
          <h1 className="text-base sm:text-lg font-bold tracking-tight truncate">
            Todo Workspace
          </h1>
          <button
            type="button"
            onClick={handleLogout}
            disabled={isLoggingOut}
            className="shrink-0 min-h-[42px] rounded-lg bg-slate-800 hover:bg-rose-600 disabled:opacity-50 px-3.5 py-1.5 text-sm font-medium text-slate-200 hover:text-white transition"
          >
            {isLoggingOut ? "Signing out..." : "Logout"}
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto min-w-0 px-4 sm:px-6 py-4 sm:py-6 grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6 items-start">
        {errorMessage && (
          <div
            role="alert"
            className="md:col-span-3 rounded-lg bg-rose-950/70 border border-rose-800 px-3.5 py-2.5 text-sm text-rose-300 break-words"
          >
            {errorMessage}
          </div>
        )}

        <section
          className={`${
            mobilePane === "tasks" ? "hidden md:block" : "block"
          } md:col-span-1 min-w-0 rounded-2xl bg-slate-900 border border-slate-800 p-4 sm:p-5 space-y-4`}
        >
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Your Lists
            </h2>
            <span className="text-xs text-slate-500">{lists.length}</span>
          </div>

          <form onSubmit={handleCreateList} className="flex flex-col sm:flex-row gap-2">
            <label htmlFor="new-list-name" className="sr-only">
              New list name
            </label>
            <input
              id="new-list-name"
              type="text"
              maxLength={LIST_NAME_MAX_LENGTH}
              value={newListName}
              onChange={(e) => setNewListName(e.target.value)}
              placeholder="New list name..."
              className="flex-1 min-w-0 min-h-[44px] rounded-xl bg-slate-800 border border-slate-700 px-3.5 py-2 text-base sm:text-sm text-white focus:outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={isCreatingList}
              className="shrink-0 min-h-[44px] rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-sm font-medium text-white transition"
            >
              {isCreatingList ? "Adding..." : "Add"}
            </button>
          </form>

          <ul className="space-y-2">
            {lists.map((list) => {
              const isSelected = list.id === selectedListId;
              const isEditing = editingListId === list.id;
              const isConfirmingDelete = confirmDeleteListId === list.id;

              return (
                <li
                  key={list.id}
                  className={`rounded-xl p-3 transition ${
                    isSelected
                      ? "bg-indigo-600/20 border border-indigo-500/40"
                      : "bg-slate-800/60 border border-transparent"
                  }`}
                >
                  {isEditing ? (
                    <form
                      onSubmit={(e) => handleSaveListRename(e, list.id)}
                      className="space-y-2"
                    >
                      <label htmlFor={`rename-list-${list.id}`} className="sr-only">
                        Rename list {list.name}
                      </label>
                      <input
                        id={`rename-list-${list.id}`}
                        type="text"
                        maxLength={LIST_NAME_MAX_LENGTH}
                        value={editingListName}
                        onChange={(e) => setEditingListName(e.target.value)}
                        className="w-full min-h-[42px] rounded-lg bg-slate-900 border border-slate-700 px-3 py-1.5 text-base sm:text-sm text-white focus:outline-none focus:border-indigo-500"
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          disabled={isSavingList}
                          className="flex-1 min-w-[80px] min-h-[40px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-white"
                        >
                          {isSavingList ? "Saving..." : "Save"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingListId(null);
                            setEditingListName("");
                          }}
                          className="min-h-[40px] rounded-lg bg-slate-700 hover:bg-slate-600 px-3 py-1.5 text-xs text-slate-200"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : isConfirmingDelete ? (
                    <div className="space-y-2">
                      <p className="text-xs text-rose-300 break-words">
                        Delete &ldquo;{list.name}&rdquo; and all its tasks?
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleDeleteList(list.id)}
                          className="min-h-[38px] rounded-lg bg-rose-600 hover:bg-rose-500 px-3 py-1 text-xs font-medium text-white"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteListId(null)}
                          className="min-h-[38px] rounded-lg bg-slate-700 hover:bg-slate-600 px-3 py-1 text-xs text-slate-200"
                        >
                          Keep
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedListId(list.id);
                          setMobilePane("tasks");
                        }}
                        className={`w-full min-h-[40px] text-left px-1.5 py-1 rounded text-sm font-medium break-words flex items-center justify-between gap-2 ${
                          isSelected
                            ? "text-indigo-200"
                            : "text-slate-200 hover:text-white"
                        }`}
                      >
                        <span className="min-w-0 break-words">{list.name}</span>
                        <span className="shrink-0 rounded-full bg-slate-900 px-2 py-0.5 text-xs text-slate-400">
                          {list.open_count} open
                        </span>
                      </button>

                      <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-slate-700/50">
                        <button
                          type="button"
                          onClick={() => startRenameList(list)}
                          aria-label={`Rename ${list.name}`}
                          className="min-h-[36px] rounded-md px-2.5 text-xs text-slate-300 hover:bg-slate-700/70 hover:text-white transition"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteListId(list.id)}
                          aria-label={`Delete ${list.name}`}
                          className="min-h-[36px] rounded-md px-2.5 text-xs text-rose-400 hover:bg-rose-950/60 hover:text-rose-300 transition"
                        >
                          Del
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
            {!isLoadingLists && lists.length === 0 && (
              <p className="text-xs text-slate-500 py-2">No lists yet.</p>
            )}
          </ul>
        </section>

        <section
          className={`${
            mobilePane === "lists" ? "hidden md:block" : "block"
          } md:col-span-2 min-w-0 rounded-2xl bg-slate-900 border border-slate-800 p-4 sm:p-5 space-y-4`}
        >
          <div className="flex items-center justify-between gap-2 md:hidden border-b border-slate-800 pb-2.5">
            <button
              type="button"
              onClick={() => setMobilePane("lists")}
              className="shrink-0 min-h-[38px] rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 transition"
            >
              ← All Lists ({lists.length})
            </button>
            {activeList && (
              <span className="text-xs text-slate-400 truncate min-w-0">
                {activeList.name}
              </span>
            )}
          </div>

          {activeList ? (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 border-b border-slate-800 pb-3">
                <h2 className="text-lg sm:text-xl font-semibold min-w-0 break-words">
                  {activeList.name}
                </h2>
                <span className="text-xs text-slate-400 shrink-0">
                  {completedCount} / {items.length} done ({activeList.open_count} open)
                </span>
              </div>

              <form onSubmit={handleCreateItem} className="flex flex-col sm:flex-row gap-2">
                <label htmlFor="new-item-title" className="sr-only">
                  Add a task
                </label>
                <input
                  id="new-item-title"
                  type="text"
                  maxLength={ITEM_TITLE_MAX_LENGTH}
                  value={newItemTitle}
                  onChange={(e) => setNewItemTitle(e.target.value)}
                  placeholder="Add a task..."
                  className="flex-1 min-w-0 min-h-[44px] rounded-xl bg-slate-800 border border-slate-700 px-3.5 py-2 text-base sm:text-sm text-white focus:outline-none focus:border-indigo-500"
                />
                <label htmlFor="new-item-due-date" className="sr-only">
                  Due date
                </label>
                <input
                  id="new-item-due-date"
                  type="date"
                  value={newItemDueDate}
                  onChange={(e) => setNewItemDueDate(e.target.value)}
                  aria-label="Task due date"
                  className="w-full sm:w-auto min-w-0 min-h-[44px] rounded-xl bg-slate-800 border border-slate-700 px-3 py-2 text-base sm:text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="submit"
                  disabled={isCreatingItem}
                  className="w-full sm:w-auto shrink-0 min-h-[44px] rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white transition"
                >
                  {isCreatingItem ? "Adding..." : "Add Task"}
                </button>
              </form>

              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div
                  role="group"
                  aria-label="Filter tasks by status"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {filterTabs.map((tab) => {
                    const isActive = itemFilter === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => setItemFilter(tab.key)}
                        className={`min-h-[38px] rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                          isActive
                            ? "bg-indigo-600 text-white"
                            : "bg-slate-800/80 text-slate-300 hover:bg-slate-800 hover:text-white"
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={handleClearCompleted}
                  disabled={completedCount === 0 || isClearingCompleted}
                  className="w-full sm:w-auto min-h-[38px] rounded-lg bg-slate-800/80 hover:bg-rose-950/60 disabled:opacity-40 disabled:pointer-events-none px-3 py-1.5 text-xs font-medium text-rose-300 hover:text-rose-200 transition"
                >
                  {isClearingCompleted
                    ? "Clearing..."
                    : `Clear completed (${completedCount})`}
                </button>
              </div>

              {isLoadingItems ? (
                <p className="text-sm text-slate-400 py-4 text-center">
                  Loading tasks...
                </p>
              ) : (
                <ul className="space-y-2">
                  {filteredItems.map((item) => {
                    const isBusy = busyItemIds.has(item.id);
                    const isDone = Boolean(item.completed);
                    const isOverdue = isTaskOverdue(item);
                    const isEditingDue = editingDueItemId === item.id;
                    const allowRowDrag = canDragReorder && !isDone && !isBusy;
                    const isBeingDragged = draggedItemId === item.id;
                    const isDropTarget =
                      dragOverItemId === item.id &&
                      draggedItemId !== null &&
                      draggedItemId !== item.id &&
                      !isDone;

                    return (
                      <li
                        key={item.id}
                        draggable={allowRowDrag}
                        onDragStart={(e) => handleDragStart(e, item)}
                        onDragOver={(e) => handleDragOver(e, item)}
                        onDrop={(e) => handleDrop(e, item)}
                        onDragEnd={handleDragEnd}
                        className={`flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 sm:gap-3 rounded-xl border px-3.5 py-2.5 transition ${
                          isDropTarget
                            ? "border-indigo-400 bg-indigo-950/30"
                            : isBeingDragged
                              ? "border-indigo-500/60 bg-slate-800/90 opacity-70"
                              : isDone
                                ? "bg-slate-900/60 border-slate-800/70 opacity-80"
                                : "bg-slate-800/60 border-slate-800"
                        } ${allowRowDrag ? "cursor-grab active:cursor-grabbing" : ""}`}
                      >
                        <div className="flex-1 min-w-0 space-y-1.5">
                          <label className="flex items-start gap-3 cursor-pointer py-0.5">
                            <input
                              type="checkbox"
                              disabled={isBusy}
                              checked={isDone}
                              onChange={() => handleToggleItem(item)}
                              className="mt-0.5 h-5 w-5 shrink-0 rounded accent-indigo-500"
                            />
                            <span
                              className={`text-sm min-w-0 break-words ${
                                isDone
                                  ? "line-through text-slate-500"
                                  : "text-slate-100"
                              }`}
                            >
                              {item.title}
                            </span>
                          </label>

                          {isEditingDue ? (
                            <div className="flex flex-wrap items-center gap-2 pl-0 sm:pl-8">
                              <input
                                type="date"
                                disabled={isBusy}
                                value={editingDueDate}
                                onChange={(e) => setEditingDueDate(e.target.value)}
                                aria-label={`Edit due date for ${item.title}`}
                                className="min-w-0 min-h-[36px] rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1 text-sm sm:text-xs text-white focus:outline-none focus:border-indigo-500"
                              />
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  handleSaveDueDate(item.id, editingDueDate)
                                }
                                className="min-h-[36px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-2.5 py-1 text-xs font-medium text-white"
                              >
                                Save
                              </button>
                              {item.due_date && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSaveDueDate(item.id, "")}
                                  className="min-h-[36px] rounded-lg bg-rose-950/70 hover:bg-rose-900/70 disabled:opacity-50 px-2.5 py-1 text-xs text-rose-300"
                                >
                                  Clear
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setEditingDueItemId(null);
                                  setEditingDueDate("");
                                }}
                                className="min-h-[36px] rounded-lg bg-slate-700 hover:bg-slate-600 disabled:opacity-50 px-2.5 py-1 text-xs text-slate-200"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-0 sm:pl-8">
                              {item.due_date ? (
                                <span
                                  className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs ${
                                    isOverdue
                                      ? "bg-rose-950/80 text-rose-300 border border-rose-800/70"
                                      : "bg-slate-900/90 text-slate-400"
                                  }`}
                                >
                                  Due {formatDueDate(item.due_date)}
                                  {isOverdue ? " · Overdue" : ""}
                                </span>
                              ) : (
                                <span className="text-xs text-slate-500">
                                  No due date
                                </span>
                              )}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => startEditDueDate(item)}
                                className="min-h-[32px] text-xs text-indigo-400 hover:text-indigo-300 disabled:opacity-50"
                              >
                                {item.due_date ? "Edit date" : "Set date"}
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-end gap-1.5 shrink-0 border-t sm:border-t-0 border-slate-700/40 pt-1.5 sm:pt-0">
                          {allowRowDrag && (
                            <span
                              title="Drag to reorder"
                              aria-hidden="true"
                              className="inline-flex items-center justify-center min-h-[38px] px-1.5 text-xs text-slate-500 select-none"
                            >
                              ⋮⋮
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDeleteItem(item.id)}
                            aria-label={`Delete task ${item.title}`}
                            className="min-h-[38px] rounded-md px-2.5 text-xs text-rose-400 hover:bg-rose-950/60 hover:text-rose-300 disabled:opacity-50 transition"
                          >
                            Delete
                          </button>
                        </div>
                      </li>
                    );
                  })}
                  {filteredItems.length === 0 && (
                    <p className="text-sm text-slate-500 py-4 text-center">
                      {emptyMessage}
                    </p>
                  )}
                </ul>
              )}
            </>
          ) : (
            <p className="text-sm text-slate-400 py-8 text-center">
              {isLoadingLists
                ? "Loading lists..."
                : "Create or select a list to view tasks."}
            </p>
          )}
        </section>
      </main>
    </div>
  );
}