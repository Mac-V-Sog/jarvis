import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Send,
  Square,
  Plus,
  MessageSquare,
  Brain,
  Mail,
  Activity,
  Settings,
  Search,
  Pencil,
  Trash2,
  X,
  Check,
  RefreshCw,
  Pause,
  Play,
  Plug,
  LogOut,
  ExternalLink,
  ShieldCheck,
  ArrowRight,
  Volume2,
  CalendarClock,
} from "lucide-react";
import "./desk.css";
import { VoiceControls } from "./VoiceControls";
import { GraphPanel } from "./GraphPanel";
import { BrowserPanel } from "./BrowserPanel";
import { MonitorSettings, ReminderForm } from "./JobControls";
import { ScheduledTasks } from "./ScheduledTasks";
import { Markdown } from "./Markdown";

type Workspace = "personal" | "lunna";
type View = "chat" | "memory" | "mailbox" | "tasks" | "activity" | "settings";
type Session = {
  authenticated: boolean;
  csrf: string;
  mode: string;
  owner: string | null;
};
type Turn = {
  id: string;
  conversation_id: string;
  status: string;
  answer: string;
  error: string | null;
};
type Conversation = {
  id: string;
  messages: { id: string; role: string; content: string }[];
  turns: Turn[];
};
type Memory = {
  id: string;
  kind: string;
  text: string;
  subjects: string[];
  occurredAt: string | null;
  sourceRefs: string[];
  evidenceClass: string;
  status: string;
  revision: number;
};
type Integration = {
  id: string;
  provider: string;
  accountLabel: string;
  route: "api" | "browser";
  status: string;
  coverage: string;
  lastSuccessfulTest: string | null;
  lastError: string | null;
  lastCheck: string | null;
  nextRun: string | null;
  accountId: string;
  grantedOperations: string[];
};
type Notice = {
  id: string;
  text: string;
  created_at: string;
  read_at: string | null;
};
type Job = {
  id: string;
  text?: string | null;
  status: string;
  last_run: string | null;
  next_run: string | null;
  result: string | null;
};
type Configuration = {
  mode: string;
  runtime: string;
  model: string | null;
  timezone: string;
  embeddings: boolean;
  execution: string;
  graphConfigured: boolean;
  browserConfigured: boolean;
  voice: {
    enabled: boolean;
    workspaces: string[];
    model: string;
    voice: string;
  };
  usage: {
    used: number;
    uncertain: number;
    capPence: number;
    optionalPaused: boolean;
    gbpPerUsd: number;
  };
};
type Submission = {
  workspaceId: Workspace;
  conversationId?: string;
  turnId: string;
  message: string;
  integrationId?: string;
  allowPreparation?: boolean;
  allowMarkRead?: boolean;
};
let csrf = "";
async function api<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    signal,
    credentials: "same-origin",
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(method !== "GET" ? { "x-jarvis-csrf": csrf } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok)
    throw new Error(value.error ?? `Request failed (${response.status})`);
  return value as T;
}
const date = (value: string | null) =>
  value
    ? new Date(value).toLocaleString([], {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "Not yet";
const money = (pence: number) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(
    pence / 100,
  );
function IconButton({
  label,
  children,
  onClick,
  disabled = false,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="icon-button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function App() {
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState("");
  const [workspace, setWorkspace] = useState<Workspace>(() =>
    localStorage.getItem("jarvis:workspace") === "lunna" ? "lunna" : "personal",
  );
  useEffect(() => {
    const controller = new AbortController();
    void api<Session>("/auth/session", undefined, "GET", controller.signal)
      .then((value) => {
        csrf = value.csrf;
        setSession(value);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, []);
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    try {
      const value = await api<{ csrf: string }>("/auth/login", {
        owner: form.get("owner"),
        password: form.get("password"),
      });
      csrf = value.csrf;
      setSession(await api<Session>("/auth/session"));
    } catch (failure) {
      setError((failure as Error).message);
    }
  }
  if (!session?.authenticated)
    return (
      <main className="login">
        <div className="wordmark">
          Jarvis<span>Private desk</span>
        </div>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {session ? (
          <form onSubmit={(event) => void login(event)}>
            <h1>Owner sign-in</h1>
            <label>
              Owner
              <input
                name="owner"
                autoComplete="username"
                required
                defaultValue="owner"
              />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                autoComplete="current-password"
                required
              />
            </label>
            <button className="primary">
              <ArrowRight size={18} />
              Sign in
            </button>
          </form>
        ) : (
          <p>Connecting...</p>
        )}
      </main>
    );
  return (
    <Desk
      key={workspace}
      workspace={workspace}
      session={session}
      changeWorkspace={(value) => {
        localStorage.setItem("jarvis:workspace", value);
        setWorkspace(value);
      }}
      logout={async () => {
        await api("/auth/logout", {});
        location.reload();
      }}
    />
  );
}

function Desk({
  workspace,
  session,
  changeWorkspace,
  logout,
}: {
  workspace: Workspace;
  session: Session;
  changeWorkspace: (value: Workspace) => void;
  logout: () => Promise<void>;
}) {
  const [view, setView] = useState<View>("chat");
  const [conversationId, setConversationId] = useState<string | undefined>(
    () => localStorage.getItem(`jarvis:conversation:${workspace}`) ?? undefined,
  );
  const [conversations, setConversations] = useState<
    { id: string; created_at: string }[]
  >([]);
  const [conversation, setConversation] = useState<Conversation>();
  const [memories, setMemories] = useState<Memory[]>([]);
  const [conflicts, setConflicts] = useState<string[][]>([]);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [config, setConfig] = useState<Configuration>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [message, setMessage] = useState("");
  const [grant, setGrant] = useState("");
  const [allowPreparation, setAllowPreparation] = useState(false);
  const [allowMarkRead, setAllowMarkRead] = useState(false);
  const [selectedSpeechTurnId, setSelectedSpeechTurnId] = useState<string>();
  const [contextVersion, setContextVersion] = useState(0);
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Memory[] | null>(null);
  const [semantic, setSemantic] = useState("");
  const [editing, setEditing] = useState<Partial<Memory> | null>(null);
  const [source, setSource] = useState<unknown>();
  const [screen, setScreen] = useState<string>();
  const [accountLabel, setAccountLabel] = useState("Inbox");
  const [route, setRoute] = useState<"api" | "browser">("api");
  const alive = useRef(true);
  const generation = useRef(0);
  const selectedId = useRef(conversationId);
  const bottom = useRef<HTMLDivElement>(null);
  const retry = useRef<Submission | null>(null);
  const scoped = `workspaceId=${workspace}`;
  const running = conversation?.turns.find((turn) => turn.status === "running");
  const lastTurn = conversation?.turns.at(-1);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  function chooseConversation(id?: string) {
    selectedId.current = id;
    generation.current++;
    setConversation(undefined);
    setConversationId(id);
    setMessage("");
    setSelectedSpeechTurnId(undefined);
    retry.current = null;
    if (id) localStorage.setItem(`jarvis:conversation:${workspace}`, id);
    else localStorage.removeItem(`jarvis:conversation:${workspace}`);
  }
  async function refresh(signal?: AbortSignal) {
    const version = ++generation.current;
    const selected = selectedId.current;
    const [
      sessions,
      cards,
      accounts,
      notifications,
      tasks,
      settings,
      history,
      maintenance,
    ] = await Promise.all([
      api<typeof conversations>(
        `/conversations?${scoped}`,
        undefined,
        "GET",
        signal,
      ),
      api<Memory[]>(`/memory?${scoped}`, undefined, "GET", signal),
      api<Integration[]>(`/integrations?${scoped}`, undefined, "GET", signal),
      api<Notice[]>(`/notifications?${scoped}`, undefined, "GET", signal),
      api<Job[]>(`/jobs?${scoped}`, undefined, "GET", signal),
      api<Configuration>("/settings", undefined, "GET", signal),
      selected
        ? api<Conversation>(
            `/conversations/${selected}?${scoped}`,
            undefined,
            "GET",
            signal,
          )
        : Promise.resolve(undefined),
      api<{ contradictionCandidates: string[][] }>(
        `/memory/maintenance?${scoped}`,
        undefined,
        "GET",
        signal,
      ),
    ]);
    if (!alive.current || signal?.aborted || version !== generation.current)
      return;
    setConversations(sessions);
    setMemories(cards);
    setConflicts(maintenance.contradictionCandidates ?? []);
    setIntegrations(accounts);
    setNotices(notifications);
    setJobs(tasks);
    setConfig(settings);
    setConversation(history);
  }
  useEffect(() => {
    const controller = new AbortController();
    const reload = () => {
      void refresh(controller.signal).catch((failure) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    };
    const events = new EventSource(`/api/events?${scoped}`);
    events.onopen = () => setConnected(true);
    events.onerror = () => setConnected(false);
    events.onmessage = (event) => {
      const update = JSON.parse(event.data) as {
        type: string;
        turnId?: string;
        text?: string;
      };
      if (update.type === "delta")
        setConversation((current) =>
          current
            ? {
                ...current,
                turns: current.turns.map((turn) =>
                  turn.id === update.turnId
                    ? { ...turn, answer: turn.answer + (update.text ?? "") }
                    : turn,
                ),
              }
            : current,
        );
      else {
        if (update.type === "invalidate") {
          setContextVersion((version) => version + 1);
          setScreen(undefined);
          setSearchResults(null);
          setConflicts([]);
          setSource(undefined);
          retry.current = null;
        }
        reload();
      }
    };
    reload();
    return () => {
      controller.abort();
      events.close();
    };
  }, [workspace, conversationId]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [conversation?.messages.length, running?.answer]);
  async function act(operation: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await operation();
      if (alive.current) await refresh();
    } catch (failure) {
      if (alive.current) setError((failure as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function send() {
    if (!message.trim() || running || busy) return;
    const pending = retry.current ?? {
      workspaceId: workspace,
      conversationId,
      turnId: crypto.randomUUID(),
      message: message.trim(),
      allowPreparation,
      ...(grant ? { integrationId: grant, allowMarkRead } : {}),
    };
    retry.current = pending;
    sessionStorage.setItem(`jarvis:pending:${workspace}`, pending.turnId);
    await act(async () => {
      const turn = await api<Turn>("/chat", pending);
      if (!alive.current) return;
      chooseConversation(turn.conversation_id);
      sessionStorage.removeItem(`jarvis:pending:${workspace}`);
    });
  }
  useEffect(() => {
    const pending = sessionStorage.getItem(`jarvis:pending:${workspace}`);
    if (pending)
      void api<Turn>(`/chat/${pending}?${scoped}`)
        .then((turn) => {
          if (alive.current) chooseConversation(turn.conversation_id);
          sessionStorage.removeItem(`jarvis:pending:${workspace}`);
        })
        .catch(() => {
          sessionStorage.removeItem(`jarvis:pending:${workspace}`);
        });
  }, [workspace]);
  async function saveMemory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = {
      workspaceId: workspace,
      kind: form.get("kind"),
      text: form.get("text"),
      subjects: String(form.get("subjects"))
        .split(",")
        .map((subject) => subject.trim())
        .filter(Boolean),
      occurredAt: form.get("occurredAt")
        ? new Date(String(form.get("occurredAt"))).toISOString()
        : null,
      ...(editing?.id ? { expectedRevision: editing.revision } : {}),
    };
    await act(async () => {
      await api(
        editing?.id ? `/memory/${editing.id}` : "/memory",
        payload,
        editing?.id ? "PUT" : "POST",
      );
      setEditing(null);
      setSearchResults(null);
    });
  }
  const tabs = [
    { id: "chat" as const, title: "Chat", icon: MessageSquare },
    { id: "memory" as const, title: "Memory", icon: Brain },
    { id: "mailbox" as const, title: "Mailbox", icon: Mail },
    { id: "tasks" as const, title: "Tasks", icon: CalendarClock },
    { id: "activity" as const, title: "Activity", icon: Activity },
    { id: "settings" as const, title: "Settings", icon: Settings },
  ];
  return (
    <main className="desk">
      <aside className="sidebar">
        <div className="wordmark">
          Jarvis<span>Private desk</span>
        </div>
        <label className="workspace-label">
          Workspace
          <select
            aria-label="Workspace"
            value={workspace}
            onChange={(event) =>
              changeWorkspace(event.target.value as Workspace)
            }
          >
            <option value="personal">Personal</option>
            <option value="lunna">Lunna</option>
          </select>
        </label>
        <nav aria-label="Views">
          {tabs.map(({ id, title, icon: Icon }) => (
            <button
              key={id}
              aria-current={view === id ? "page" : undefined}
              onClick={() => setView(id)}
            >
              <Icon size={18} />
              <span>{title}</span>
              {id === "activity" &&
                notices.some((notice) => !notice.read_at) && (
                  <span className="unread-dot" />
                )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <ShieldCheck size={17} />
          <span>
            {session.mode === "development"
              ? "Local fixture mode"
              : "Owner session"}
          </span>
          <IconButton label="Sign out" onClick={() => void act(logout)}>
            <LogOut size={16} />
          </IconButton>
        </div>
      </aside>
      <section className="workspace">
        <header className="topbar">
          <h1>{tabs.find((tab) => tab.id === view)?.title}</h1>
          <div className="connection">
            <span className={connected ? "status online" : "status"} />
            {connected
              ? workspace === "personal"
                ? "Personal"
                : "Lunna"
              : "Reconnecting"}
            <small>{config?.runtime === "mock" ? "MOCK" : "CLAUDE SDK"}</small>
          </div>
        </header>
        {error && (
          <div className="error" role="alert">
            <span>{error}</span>
            <IconButton label="Dismiss error" onClick={() => setError("")}>
              <X size={16} />
            </IconButton>
          </div>
        )}
        {view === "chat" && (
          <section className="chat">
            <div className="conversation-bar">
              <select
                aria-label="Conversation"
                value={conversationId ?? ""}
                onChange={(event) =>
                  chooseConversation(event.target.value || undefined)
                }
              >
                <option value="">New conversation</option>
                {conversations.map((item) => (
                  <option key={item.id} value={item.id}>
                    {date(item.created_at)}
                  </option>
                ))}
              </select>
              <IconButton
                label="New conversation"
                onClick={() => chooseConversation()}
              >
                <Plus size={18} />
              </IconButton>
              <label className="grant">
                Mailbox grant
                <select
                  aria-label="Mailbox grant"
                  value={grant}
                  onChange={(event) => {
                    setGrant(event.target.value);
                    setAllowPreparation(false);
                    setAllowMarkRead(false);
                    retry.current = null;
                  }}
                >
                  <option value="">None</option>
                  {integrations.map((integration) => (
                    <option key={integration.id} value={integration.id}>
                      {integration.accountLabel} ({integration.status})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="messages" aria-live="polite">
              {!conversation?.messages.length && (
                <div className="empty-chat">
                  <span className="desk-rule" />
                  <h2>Good day.</h2>
                  <p>What shall we attend to?</p>
                </div>
              )}
              {conversation?.messages.map((item) => (
                <article key={item.id} className={`message ${item.role}`}>
                  <div className="message-label">
                    {item.role === "user" ? "You" : "Jarvis"}
                  </div>
                  <Markdown content={item.content} />
                  {item.role === "assistant" &&
                    item.id.startsWith("assistant:") && (
                      <button
                        type="button"
                        className="message-action"
                        onClick={() =>
                          setSelectedSpeechTurnId(
                            item.id.slice("assistant:".length),
                          )
                        }
                      >
                        <Volume2 size={14} />
                        Speak this reply
                      </button>
                    )}
                </article>
              ))}
              {running && (
                <article className="message assistant">
                  <div className="message-label">
                    Jarvis <span className="working">Working</span>
                  </div>
                  <Markdown content={running.answer || "..."} />
                </article>
              )}
              {lastTurn &&
                !["completed", "running"].includes(lastTurn.status) && (
                  <p className="turn-status" role="status">
                    {lastTurn.status}:{" "}
                    {lastTurn.error ?? "No further response saved"}
                  </p>
                )}
              <div ref={bottom} />
            </div>
              <label className="preparation-grant">
                <input
                  type="checkbox"
                  checked={allowPreparation}
                  onChange={(event) => {
                    setAllowPreparation(event.target.checked);
                    retry.current = null;
                  }}
                />
                Allow mailbox setup and adapter preparation
              </label>
            {integrations.find((integration) => integration.id === grant)?.provider === "outlook-browser" && (
              <label className="preparation-grant"><input type="checkbox" checked={allowMarkRead} onChange={(event) => { setAllowMarkRead(event.target.checked); retry.current = null; }} />Allow opening messages, which may mark them read</label>
            )}
            <VoiceControls
              key={`${conversationId ?? "new"}:${contextVersion}`}
              workspace={workspace}
              csrf={csrf}
              enabled={Boolean(
                config?.voice.enabled &&
                config.voice.workspaces.includes(workspace),
              )}
              turnId={
                selectedSpeechTurnId ??
                (lastTurn?.status === "completed" ? lastTurn.id : undefined)
              }
              onTranscript={setMessage}
              onError={setError}
            />
            <form
              className="composer"
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <textarea
                aria-label="Message"
                maxLength={8000}
                value={message}
                placeholder="Ask Jarvis..."
                onChange={(event) => {
                  setMessage(event.target.value);
                  if (
                    retry.current &&
                    event.target.value.trim() !== retry.current.message
                  )
                    retry.current = null;
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              {running ? (
                <IconButton
                  label="Stop reply"
                  onClick={() =>
                    void act(() =>
                      api(`/chat/${running.id}/stop`, {
                        workspaceId: workspace,
                      }),
                    )
                  }
                >
                  <Square size={20} />
                </IconButton>
              ) : (
                <button
                  type="submit"
                  className="icon-button primary"
                  aria-label="Send message"
                  title="Send message"
                  disabled={busy || !message.trim()}
                >
                  <Send size={20} />
                </button>
              )}
            </form>
          </section>
        )}
        {view === "memory" && (
          <section className="content">
            {conflicts.length > 0 && (
              <details className="conflicts">
                <summary>
                  Possible numeric or negation conflicts ({conflicts.length})
                </summary>
                {conflicts.map((ids, index) => (
                  <ul key={index}>
                    {ids.map((id) => (
                      <li key={id}>
                        {memories.find((record) => record.id === id)?.text ??
                          id}
                      </li>
                    ))}
                  </ul>
                ))}
              </details>
            )}
            <div className="toolbar">
              <form
                className="search"
                onSubmit={(event) => {
                  event.preventDefault();
                  void act(async () => {
                    if (!query.trim()) {
                      setSearchResults(null);
                      return;
                    }
                    const found = await api<{
                      records: Memory[];
                      semantic: { enabled: boolean; reason?: string };
                    }>(
                      `/memory/search?${scoped}&q=${encodeURIComponent(query)}`,
                    );
                    setSearchResults(found.records);
                    setSemantic(
                      found.semantic.enabled
                        ? "Hybrid recall"
                        : (found.semantic.reason ?? "Keyword fallback"),
                    );
                  });
                }}
              >
                <input
                  aria-label="Search memory"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search memory"
                />
                <button
                  className="icon-button"
                  title="Search"
                  aria-label="Search"
                >
                  <Search size={18} />
                </button>
              </form>
              <IconButton
                label="Add memory"
                onClick={() =>
                  setEditing({ kind: "fact", text: "", subjects: [] })
                }
              >
                <Plus size={18} />
              </IconButton>
            </div>
            {semantic && <p className="muted">{semantic}</p>}
            {(searchResults ?? memories).length === 0 && (
              <p className="empty">No accepted or tentative memories.</p>
            )}
            {(searchResults ?? memories).map((memory) => (
              <article className="memory-row" key={memory.id}>
                <div>
                  <div className="meta">
                    <span>{memory.kind}</span>
                    <span className={`badge ${memory.status}`}>
                      {memory.status}
                    </span>
                    <span>
                      {memory.evidenceClass} / r{memory.revision}
                    </span>
                  </div>
                  <p>{memory.text}</p>
                  <div className="tags">{memory.subjects.join(" / ")}</div>
                  <div className="source-links">
                    {memory.sourceRefs.map((reference, index) => (
                      <button
                        key={reference}
                        onClick={() =>
                          void act(async () =>
                            setSource(
                              await api(
                                `/sources/${encodeURIComponent(reference)}?${scoped}`,
                              ),
                            ),
                          )
                        }
                      >
                        <ExternalLink size={13} />
                        Source {index + 1}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="row-actions">
                  {memory.kind !== "summary" && (
                    <IconButton
                      label={
                        memory.status === "tentative"
                          ? "Review memory"
                          : "Correct memory"
                      }
                      onClick={() => setEditing(memory)}
                    >
                      <Pencil size={16} />
                    </IconButton>
                  )}
                  <IconButton
                    label="Forget memory"
                    onClick={() => {
                      if (
                        confirm(
                          "Forget this memory, its correction history, derived summaries and affected retained conversations?",
                        )
                      )
                        void act(async () => {
                          await api(
                            `/memory/${memory.id}`,
                            {
                              workspaceId: workspace,
                              expectedRevision: memory.revision,
                            },
                            "DELETE",
                          );
                          setSearchResults(null);
                        });
                    }}
                  >
                    <Trash2 size={16} />
                  </IconButton>
                </div>
              </article>
            ))}
          </section>
        )}
        {view === "mailbox" && (
          <section className="content">
            <div className="section-heading">
              <div>
                <h2>Mailboxes</h2>
                <p className="muted">
                  {integrations.length} configured /{" "}
                  {
                    integrations.filter(
                      (integration) => integration.status === "active",
                    ).length
                  }{" "}
                  active
                </p>
              </div>
              <Mail size={28} strokeWidth={1.2} />
            </div>
            <BrowserPanel key={contextVersion} workspace={workspace} configured={Boolean(config?.browserConfigured)} accounts={integrations} request={api} act={act} busy={busy} useAccount={(id) => { setGrant(id); setAllowPreparation(false); setAllowMarkRead(false); retry.current = null; setView("chat"); }} />
            <GraphPanel workspace={workspace} configured={Boolean(config?.graphConfigured)} accounts={integrations} request={api} act={act} />
            {session.mode === "development" && <details className="fixture-tools"><summary>Test mailbox</summary>
            {!integrations.some(
              (integration) => integration.provider === "fixture",
            ) && (
              <form
                className="setup-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void act(() =>
                    api("/integrations/mailbox", {
                      workspaceId: workspace,
                      accountLabel,
                      route,
                    }),
                  );
                }}
              >
                <label>
                  Fixture account label
                  <input
                    value={accountLabel}
                    onChange={(event) => setAccountLabel(event.target.value)}
                    required
                    maxLength={100}
                  />
                </label>
                <label>
                  Route
                  <select
                    value={route}
                    onChange={(event) =>
                      setRoute(event.target.value as typeof route)
                    }
                  >
                    <option value="api">API fixture</option>
                    <option value="browser">Managed browser fixture</option>
                  </select>
                </label>
                <button className="primary" disabled={busy}>
                  <Plus size={17} />
                  Prepare mailbox
                </button>
              </form>
            )}
            {integrations
              .filter((integration) => integration.provider === "fixture")
              .map((integration) => (
                <article className="integration" key={integration.id}>
                  <div className="integration-heading">
                    <h2>{integration.accountLabel}</h2>
                    <span className={`badge ${integration.status}`}>
                      {integration.status === "active" &&
                      integration.nextRun &&
                      integration.nextRun < new Date().toISOString()
                        ? "check due"
                        : integration.status}
                    </span>
                  </div>
                  <p>{integration.coverage}</p>
                  <dl className="details">
                    <div>
                      <dt>Route</dt>
                      <dd>{integration.route}</dd>
                    </div>
                    <div>
                      <dt>Last test</dt>
                      <dd>{date(integration.lastSuccessfulTest)}</dd>
                    </div>
                    <div>
                      <dt>Last check</dt>
                      <dd>{date(integration.lastCheck)}</dd>
                    </div>
                    <div>
                      <dt>Next check</dt>
                      <dd>{date(integration.nextRun)}</dd>
                    </div>
                    <div>
                      <dt>Scope</dt>
                      <dd>{integration.grantedOperations.join(", ")}</dd>
                    </div>
                    <div>
                      <dt>Identity</dt>
                      <dd>{integration.accountId}</dd>
                    </div>
                  </dl>
                  {integration.lastError && (
                    <p className="error">{integration.lastError}</p>
                  )}
                  <div className="actions">
                    <button
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          api(
                            `/integrations/${integration.id}/authorise-fixture`,
                            {
                              workspaceId: workspace,
                              route: integration.route,
                              approveRead: true,
                            },
                          ),
                        )
                      }
                    >
                      <Plug size={17} />
                      Authorise fixture & test
                    </button>
                    <button
                      disabled={
                        busy ||
                        !["active", "degraded"].includes(integration.status)
                      }
                      onClick={() =>
                        void act(() =>
                          api(`/integrations/${integration.id}/check`, {
                            workspaceId: workspace,
                          }),
                        )
                      }
                    >
                      <RefreshCw size={17} />
                      Check now
                    </button>
                    <IconButton
                      label="Pause monitor"
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          api(`/integrations/${integration.id}/pause`, {
                            workspaceId: workspace,
                          }),
                        )
                      }
                    >
                      <Pause size={18} />
                    </IconButton>
                    {integration.status === "paused" && (
                      <IconButton
                        label="Resume monitor"
                        disabled={busy}
                        onClick={() =>
                          void act(() =>
                            api(`/integrations/${integration.id}/resume`, {
                              workspaceId: workspace,
                            }),
                          )
                        }
                      >
                        <Play size={18} />
                      </IconButton>
                    )}
                    <button
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          api(
                            `/integrations/${integration.id}/authorise-fixture`,
                            {
                              workspaceId: workspace,
                              route:
                                integration.route === "api" ? "browser" : "api",
                              approveRead: true,
                            },
                          ),
                        )
                      }
                    >
                      <ArrowRight size={17} />
                      Test {integration.route === "api"
                        ? "browser"
                        : "API"}{" "}
                      route
                    </button>
                    {integration.route === "browser" && (
                      <button
                        onClick={() =>
                          setScreen(
                            `/api/integrations/${integration.id}/screenshot?${scoped}&v=${Date.now()}`,
                          )
                        }
                      >
                        <ExternalLink size={17} />
                        Browser capture
                      </button>
                    )}
                  </div>
                </article>
              ))}
            {session.mode === "development" && integrations.length > 0 && (
              <button
                disabled={busy}
                onClick={() =>
                  void act(() =>
                    api("/fixture/deliver", { workspaceId: workspace }),
                  )
                }
              >
                <Plus size={17} />
                Add fixture arrival
              </button>
            )}
            </details>}
          </section>
        )}
        {view === "tasks" && (
          <ScheduledTasks
            key={`${workspace}:${contextVersion}`}
            workspace={workspace}
            request={api}
            act={act}
            busy={busy}
            onFollowUpInChat={(followUp) => {
              setMessage(followUp);
              setView("chat");
            }}
          />
        )}
        {view === "activity" && (
          <section className="content">
            <h2>Reminders</h2>
            <ReminderForm
              workspace={workspace}
              request={api}
              act={act}
              busy={busy}
            />
            <h2>Notifications</h2>
            {notices.length === 0 && <p className="empty">No notifications.</p>}
            {notices.map((notice) => (
              <article className="notice" key={notice.id}>
                <div className="notice-heading">
                  <time>{date(notice.created_at)}</time>
                  {!notice.read_at && (
                    <IconButton
                      label="Mark notification read"
                      onClick={() =>
                        void act(() =>
                          api(`/notifications/${notice.id}/read`, {
                            workspaceId: workspace,
                          }),
                        )
                      }
                    >
                      <Check size={17} />
                    </IconButton>
                  )}
                </div>
                <Markdown content={notice.text} />
              </article>
            ))}
            <h2>Jobs</h2>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Status</th>
                    <th>Last run</th>
                    <th>Next run</th>
                    <th>Result</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((job) => (
                    <tr key={job.id}>
                      <td>{job.text ?? "Mailbox monitor"}</td>
                      <td>{job.status}</td>
                      <td>{date(job.last_run)}</td>
                      <td>{date(job.next_run)}</td>
                      <td>
                        <code>{job.result ?? "Awaiting first check"}</code>
                      </td>
                      <td>
                        {job.text &&
                          ["scheduled", "paused"].includes(job.status) && (
                            <div className="actions">
                              <IconButton
                                label={
                                  job.status === "paused"
                                    ? "Resume reminder"
                                    : "Pause reminder"
                                }
                                disabled={busy}
                                onClick={() =>
                                  void act(() =>
                                    api(`/jobs/${job.id}/control`, {
                                      workspaceId: workspace,
                                      action:
                                        job.status === "paused"
                                          ? "resume"
                                          : "pause",
                                    }),
                                  )
                                }
                              >
                                {job.status === "paused" ? (
                                  <Play size={17} />
                                ) : (
                                  <Pause size={17} />
                                )}
                              </IconButton>
                              <IconButton
                                label="Cancel reminder"
                                disabled={busy}
                                onClick={() =>
                                  void act(() =>
                                    api(`/jobs/${job.id}/control`, {
                                      workspaceId: workspace,
                                      action: "cancel",
                                    }),
                                  )
                                }
                              >
                                <X size={17} />
                              </IconButton>
                            </div>
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {view === "settings" && (
          <section className="content settings">
            <h2>Runtime</h2>
            <dl className="details">
              <div>
                <dt>Mode</dt>
                <dd>{config?.mode}</dd>
              </div>
              <div>
                <dt>Engine</dt>
                <dd>{config?.runtime}</dd>
              </div>
              <div>
                <dt>Model</dt>
                <dd>{config?.model ?? "Not configured"}</dd>
              </div>
              <div>
                <dt>Timezone</dt>
                <dd>{config?.timezone}</dd>
              </div>
              <div>
                <dt>Generated code</dt>
                <dd>{config?.execution}</dd>
              </div>
              <div>
                <dt>Embeddings</dt>
                <dd>
                  {config?.embeddings
                    ? "Provider configured"
                    : "Keyword fallback"}
                </dd>
              </div>
            </dl>
            <h2>Metered allowance</h2>
            {config && (
              <>
                <div className="budget-heading">
                  <strong>{money(config.usage.used)}</strong>
                  <span>of {money(config.usage.capPence)} this month</span>
                </div>
                <meter
                  min={0}
                  max={config.usage.capPence || 1}
                  value={config.usage.used}
                />
                <dl className="details">
                  <div>
                    <dt>Uncertain billing</dt>
                    <dd>{money(config.usage.uncertain)}</dd>
                  </div>
                  <div>
                    <dt>Assumed GBP / USD</dt>
                    <dd>{config.usage.gbpPerUsd}</dd>
                  </div>
                  <div>
                    <dt>Optional work</dt>
                    <dd>
                      {config.usage.optionalPaused
                        ? "Paused at allowance threshold"
                        : "Within allowance"}
                    </dd>
                  </div>
                </dl>
              </>
            )}
            <h2>Voice</h2>
            <p className="muted">
              {config?.voice.enabled
                ? `${config.voice.model} / ${config.voice.voice}`
                : "Not configured"}
            </p>
            <h2>Monitoring</h2>
            {integrations.length === 0 && (
              <p className="muted">No mailbox configured.</p>
            )}
            {integrations.map((integration) => (
              <MonitorSettings
                key={integration.id}
                id={integration.id}
                label={integration.accountLabel}
                workspace={workspace}
                request={api}
                act={act}
                busy={busy}
              />
            ))}
            <button onClick={() => void act(logout)}>
              <LogOut size={17} />
              Sign out
            </button>
            <button
              disabled={busy || !config?.embeddings}
              onClick={() =>
                void act(() =>
                  api("/memory/reindex", { workspaceId: workspace }),
                )
              }
            >
              <RefreshCw size={17} />
              Rebuild memory index
            </button>
          </section>
        )}
      </section>
      {editing && (
        <div className="modal-backdrop">
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="memory-title"
          >
            <div className="modal-heading">
              <h2 id="memory-title">
                {editing.id
                  ? editing.status === "tentative"
                    ? "Review memory"
                    : "Correct memory"
                  : "Remember"}
              </h2>
              <IconButton
                label="Close memory editor"
                onClick={() => setEditing(null)}
              >
                <X size={18} />
              </IconButton>
            </div>
            <form onSubmit={(event) => void saveMemory(event)}>
              <label>
                Record
                <textarea
                  name="text"
                  defaultValue={editing.text}
                  maxLength={2000}
                  required
                  autoFocus
                />
              </label>
              <label>
                Kind
                <select name="kind" defaultValue={editing.kind}>
                  <option value="fact">Fact</option>
                  <option value="preference">Preference</option>
                  <option value="event">Event</option>
                </select>
              </label>
              <label>
                Subjects
                <input
                  name="subjects"
                  defaultValue={editing.subjects?.join(", ")}
                />
              </label>
              <label>
                Occurred at
                <input
                  type="datetime-local"
                  name="occurredAt"
                  defaultValue={editing.occurredAt?.slice(0, 16)}
                />
              </label>
              <button className="primary" disabled={busy}>
                <Check size={18} />
                {editing.status === "tentative"
                  ? "Accept as my statement"
                  : "Save memory"}
              </button>
            </form>
          </section>
        </div>
      )}
      {(source !== undefined || screen) && (
        <div className="modal-backdrop">
          <section
            className="modal wide"
            role="dialog"
            aria-modal="true"
            aria-label={screen ? "Managed browser capture" : "Memory source"}
          >
            <div className="modal-heading">
              <h2>{screen ? "Managed browser" : "Source evidence"}</h2>
              <IconButton
                label="Close inspection"
                onClick={() => {
                  setSource(undefined);
                  setScreen(undefined);
                }}
              >
                <X size={18} />
              </IconButton>
            </div>
            {screen ? (
              <img
                className="browser-capture"
                src={screen}
                alt="Last managed fixture mailbox capture"
              />
            ) : (
              <pre>{JSON.stringify(source, null, 2)}</pre>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
