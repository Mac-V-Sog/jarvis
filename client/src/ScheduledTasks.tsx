import { useEffect, useState } from "react";
import {
  CalendarClock,
  Plus,
  Play,
  Pause,
  Trash2,
  Pencil,
  History,
  X,
  Save,
  Check,
  ExternalLink,
  Sliders,
  Sparkles,
} from "lucide-react";
import { Markdown } from "./Markdown";

export interface ScheduledTaskView {
  id: string;
  workspaceId: string;
  title: string;
  instructions: string;
  kind: string;
  status: "draft" | "scheduled" | "paused" | "archived";
  scheduleType: "one_off" | "daily" | "weekdays" | "weekly";
  scheduleTime: string;
  timezone: string;
  modelRole: "main" | "economy" | "briefing";
  maxRuntimeSeconds: number;
  maxToolSteps: number;
  maxSpendUsd: number;
  resultPolicy: "all" | "changes_only";
  notifyPolicy: "in_app" | "none";
  sources: Array<{
    id: string;
    label: string;
    url: string;
    sessionId: string;
    allowedOrigins: string[];
  }>;
  upstreamTaskIds: string[];
  revision: number;
  activeGrantRevision: number | null;
  nextRun: string | null;
  lastRun: string | null;
  lastStatus: string | null;
  createdAt: string;
}

export interface TaskRunView {
  id: string;
  taskId: string;
  triggerType: "scheduled" | "manual";
  status: "running" | "completed" | "interrupted" | "failed" | "cancelled";
  grantRevision: number;
  summary: string | null;
  findings: Array<{
    title: string;
    link?: string;
    snippet?: string;
    deadline?: string;
  }> | null;
  observations: Array<{
    url: string;
    title?: string;
    snippet?: string;
    observedAt: string;
  }> | null;
  changed: boolean;
  error: string | null;
  usagePence: number;
  startedAt: string;
  finishedAt: string | null;
}

export interface BrowserSessionView {
  id: string;
  workspaceId: string;
  label: string;
  channel: "chromium" | "msedge";
  startUrl: string;
  status: "needs_user" | "ready";
  lastLoginAt: string | null;
  createdAt: string;
}

export function ScheduledTasks({
  workspace,
  request,
  act,
  busy,
  onFollowUpInChat,
}: {
  workspace: "personal" | "lunna";
  request: <Result>(
    path: string,
    body?: unknown,
    method?: string,
    signal?: AbortSignal,
  ) => Promise<Result>;
  act: (operation: () => Promise<unknown>) => Promise<void>;
  busy: boolean;
  onFollowUpInChat?: (message: string) => void;
}) {
  const [tasks, setTasks] = useState<ScheduledTaskView[]>([]);
  const [sessions, setSessions] = useState<BrowserSessionView[]>([]);
  const [editingTask, setEditingTask] = useState<Partial<ScheduledTaskView> | null>(
    null,
  );
  const [activeRunsTaskId, setActiveRunsTaskId] = useState<string | null>(null);
  const [runs, setRuns] = useState<TaskRunView[]>([]);
  const [selectedRun, setSelectedRun] = useState<TaskRunView | null>(null);

  // New browser session form state
  const [showSessionForm, setShowSessionForm] = useState(false);
  const [sessionLabel, setSessionLabel] = useState("");
  const [sessionUrl, setSessionUrl] = useState("");
  const [sessionChannel, setSessionChannel] = useState<"chromium" | "msedge">(
    "chromium",
  );

  async function loadData(signal?: AbortSignal) {
    const [taskList, sessionList] = await Promise.all([
      request<ScheduledTaskView[]>(
        `/tasks?workspaceId=${workspace}`,
        undefined,
        "GET",
        signal,
      ),
      request<BrowserSessionView[]>(
        `/browser-sessions?workspaceId=${workspace}`,
        undefined,
        "GET",
        signal,
      ),
    ]);
    setTasks(taskList);
    setSessions(sessionList);
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [workspace]);

  async function loadRuns(taskId: string) {
    setActiveRunsTaskId(taskId);
    setSelectedRun(null);
    const data = await request<TaskRunView[]>(
      `/tasks/${taskId}/runs?workspaceId=${workspace}&limit=10`,
    );
    setRuns(data);
    if (data.length > 0) setSelectedRun(data[0]);
  }

  function applyPreset(preset: "briefing" | "procurement") {
    if (preset === "briefing") {
      setEditingTask({
        title: "Daily Morning Briefing",
        instructions:
          "Review approved sources: examine recent task reports, upcoming agenda or calendar items, new emails, and active reminders. Highlight urgent items, deadlines today, and important changes.",
        scheduleType: "daily",
        scheduleTime: "08:00",
        timezone: "Europe/Oslo",
        modelRole: "briefing",
        resultPolicy: "all",
        notifyPolicy: "in_app",
        maxRuntimeSeconds: 300,
        maxToolSteps: 40,
        maxSpendUsd: 0.35,
        sources: [],
        upstreamTaskIds: tasks.map((t) => t.id),
      });
    } else {
      setEditingTask({
        title: "Defence Tenders Monitor",
        instructions:
          "Navigate to the search page, filter for defence procurement opportunities, and extract tender titles, buyer details, and submission deadlines. Report new or updated notices.",
        scheduleType: "weekdays",
        scheduleTime: "08:30",
        timezone: "Europe/Oslo",
        modelRole: "main",
        resultPolicy: "all",
        notifyPolicy: "in_app",
        maxRuntimeSeconds: 300,
        maxToolSteps: 40,
        maxSpendUsd: 0.25,
        sources: [],
        upstreamTaskIds: [],
      });
    }
  }

  return (
    <section className="content">
      <div className="section-heading">
        <div>
          <h2>Scheduled Tasks</h2>
          <p className="muted">
            {tasks.filter((t) => t.status === "scheduled").length} active /{" "}
            {tasks.length} total. Autonomous browser agents and morning briefings.
          </p>
        </div>
        <CalendarClock size={28} strokeWidth={1.2} />
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 20 }}>
        <div className="actions" style={{ margin: 0 }}>
          <button
            type="button"
            className="primary"
            onClick={() =>
              setEditingTask({
                title: "",
                instructions: "",
                scheduleType: "daily",
                scheduleTime: "08:00",
                timezone: "Europe/Oslo",
                modelRole: "main",
                maxRuntimeSeconds: 300,
                maxToolSteps: 40,
                maxSpendUsd: 0.25,
                resultPolicy: "all",
                notifyPolicy: "in_app",
                sources: [],
                upstreamTaskIds: [],
              })
            }
          >
            <Plus size={17} />
            New Task
          </button>
        </div>
      </div>

      {/* Task Create / Edit Modal */}
      {editingTask && (
        <div className="modal" role="dialog" aria-modal="true">
          <div className="modal-content" style={{ maxWidth: 640 }}>
            <div className="modal-heading">
              <h2>
                {editingTask.id ? "Edit Scheduled Task" : "Create Scheduled Task"}
              </h2>
              <button
                type="button"
                className="icon-button"
                onClick={() => setEditingTask(null)}
              >
                <X size={18} />
              </button>
            </div>

            {!editingTask.id && (
              <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                <button
                  type="button"
                  onClick={() => applyPreset("briefing")}
                  style={{ display: "flex", alignItems: "center", gap: 6 }}
                >
                  <Sparkles size={15} />
                  Morning Briefing Preset
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset("procurement")}
                  style={{ display: "flex", alignItems: "center", gap: 6 }}
                >
                  <Sliders size={15} />
                  Tenders/Web Search Preset
                </button>
              </div>
            )}

            <form
              className="setup-form"
              style={{ maxWidth: "100%", padding: 0 }}
              onSubmit={(e) => {
                e.preventDefault();
                void act(async () => {
                  if (editingTask.id) {
                    await request(
                      `/tasks/${editingTask.id}`,
                      {
                        workspaceId: workspace,
                        ...editingTask,
                        expectedRevision: editingTask.revision,
                        reapprove: true,
                      },
                      "PUT",
                    );
                  } else {
                    await request("/tasks", {
                      workspaceId: workspace,
                      ...editingTask,
                      activate: true,
                    });
                  }
                  setEditingTask(null);
                  await loadData();
                });
              }}
            >
              <label>
                Title
                <input
                  aria-label="Title"
                  required
                  maxLength={120}
                  value={editingTask.title || ""}
                  onChange={(e) =>
                    setEditingTask({ ...editingTask, title: e.target.value })
                  }
                />
              </label>

              <label>
                Task Instructions
                <textarea
                  aria-label="Task Instructions"
                  required
                  rows={4}
                  maxLength={8000}
                  value={editingTask.instructions || ""}
                  onChange={(e) =>
                    setEditingTask({
                      ...editingTask,
                      instructions: e.target.value,
                    })
                  }
                  placeholder="Describe what the agent should open, search for, or summarize..."
                />
              </label>

              <div className="details" style={{ margin: "10px 0" }}>
                <div>
                  <dt>Schedule Type</dt>
                  <dd>
                    <select
                      value={editingTask.scheduleType || "daily"}
                      onChange={(e) =>
                        setEditingTask({
                          ...editingTask,
                          scheduleType: e.target
                            .value as ScheduledTaskView["scheduleType"],
                        })
                      }
                    >
                      <option value="daily">Daily</option>
                      <option value="weekdays">Weekdays (Mon-Fri)</option>
                      <option value="weekly">Weekly</option>
                      <option value="one_off">One-off</option>
                    </select>
                  </dd>
                </div>
                <div>
                  <dt>Schedule Time</dt>
                  <dd>
                    <input
                      type="time"
                      required
                      value={editingTask.scheduleTime || "08:00"}
                      onChange={(e) =>
                        setEditingTask({
                          ...editingTask,
                          scheduleTime: e.target.value,
                        })
                      }
                    />
                  </dd>
                </div>
                <div>
                  <dt>Model Role</dt>
                  <dd>
                    <select
                      value={editingTask.modelRole || "main"}
                      onChange={(e) =>
                        setEditingTask({
                          ...editingTask,
                          modelRole: e.target
                            .value as ScheduledTaskView["modelRole"],
                        })
                      }
                    >
                      <option value="main">Main (Default)</option>
                      <option value="economy">Economy (Cheap)</option>
                      <option value="briefing">Briefing (Capable)</option>
                    </select>
                  </dd>
                </div>
                <div>
                  <dt>Max Spend per Run (USD)</dt>
                  <dd>
                    <select
                      value={editingTask.maxSpendUsd ?? 0.25}
                      onChange={(e) =>
                        setEditingTask({
                          ...editingTask,
                          maxSpendUsd: Number(e.target.value),
                        })
                      }
                    >
                      <option value={0.1}>$0.10</option>
                      <option value={0.25}>$0.25 (Default)</option>
                      <option value={0.5}>$0.50</option>
                      <option value={1.0}>$1.00</option>
                    </select>
                  </dd>
                </div>
              </div>

              {/* Browser Sources Selection */}
              <div>
                <h4>Attached Browser Sessions & Websites</h4>
                {sessions.length === 0 ? (
                  <p className="muted" style={{ fontSize: 12 }}>
                    No browser sessions saved yet. Create one below to give the
                    agent an authenticated profile.
                  </p>
                ) : (
                  <div style={{ display: "grid", gap: 6, margin: "8px 0" }}>
                    {sessions.map((sess) => {
                      const isSelected = editingTask.sources?.some(
                        (s) => s.sessionId === sess.id,
                      );
                      return (
                        <label
                          key={sess.id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            fontSize: 12,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(isSelected)}
                            onChange={(e) => {
                              const currentSources = editingTask.sources || [];
                              if (e.target.checked) {
                                setEditingTask({
                                  ...editingTask,
                                  sources: [
                                    ...currentSources,
                                    {
                                      id: crypto.randomUUID(),
                                      label: sess.label,
                                      url: sess.startUrl,
                                      sessionId: sess.id,
                                      allowedOrigins: [
                                        new URL(sess.startUrl).origin,
                                      ],
                                    },
                                  ],
                                });
                              } else {
                                setEditingTask({
                                  ...editingTask,
                                  sources: currentSources.filter(
                                    (s) => s.sessionId !== sess.id,
                                  ),
                                });
                              }
                            }}
                          />
                          <span>
                            <strong>{sess.label}</strong> ({sess.startUrl}) -{" "}
                            <span className={`badge ${sess.status}`}>
                              {sess.status}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="actions">
                <button type="submit" className="primary" disabled={busy}>
                  <Save size={16} />
                  Save and Activate
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditingTask(null)}
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Task Run History Modal */}
      {activeRunsTaskId && (
        <div className="modal" role="dialog" aria-modal="true">
          <div className="modal-content" style={{ maxWidth: 740 }}>
            <div className="modal-heading">
              <h2>Execution History & Reports</h2>
              <button
                type="button"
                className="icon-button"
                onClick={() => setActiveRunsTaskId(null)}
              >
                <X size={18} />
              </button>
            </div>

            {runs.length === 0 ? (
              <p className="empty">No runs recorded for this task yet.</p>
            ) : (
              <div style={{ display: "grid", gap: 16 }}>
                <div style={{ display: "flex", gap: 8, overflowX: "auto" }}>
                  {runs.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className={selectedRun?.id === r.id ? "primary" : ""}
                      onClick={() => setSelectedRun(r)}
                      style={{ fontSize: 11, padding: "6px 10px" }}
                    >
                      <span className={`badge ${r.status}`}>{r.status}</span>{" "}
                      {new Date(r.startedAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </button>
                  ))}
                </div>

                {selectedRun && (
                  <article className="notice" style={{ padding: 16 }}>
                    <div className="notice-heading">
                      <div>
                        <h3>Run Report</h3>
                        <time>{new Date(selectedRun.startedAt).toLocaleString()}</time>
                      </div>
                      <span className={`badge ${selectedRun.status}`}>
                        {selectedRun.status}
                      </span>
                    </div>

                    {selectedRun.summary && (
                      <div
                        className="mail-preview"
                        style={{ margin: "14px 0", fontSize: 13 }}
                      >
                        <Markdown content={selectedRun.summary} />
                      </div>
                    )}

                    {selectedRun.error && (
                      <p className="error">{selectedRun.error}</p>
                    )}

                    {selectedRun.findings && selectedRun.findings.length > 0 && (
                      <div style={{ marginTop: 12 }}>
                        <h4>Observed Findings ({selectedRun.findings.length})</h4>
                        <ul>
                          {selectedRun.findings.map((f, idx) => (
                            <li key={idx} style={{ margin: "6px 0", fontSize: 12 }}>
                              {f.link ? (
                                <a
                                  href={f.link}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {f.title}
                                </a>
                              ) : (
                                <strong>{f.title}</strong>
                              )}
                              {f.deadline && (
                                <span className="muted">
                                  {" "}
                                  (Deadline: {f.deadline})
                                </span>
                              )}
                              {f.snippet && (
                                <p className="muted" style={{ margin: "2px 0" }}>
                                  {f.snippet}
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="actions" style={{ marginTop: 16 }}>
                      {onFollowUpInChat && selectedRun.summary && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveRunsTaskId(null);
                            onFollowUpInChat(
                              `Regarding the report from '${tasks.find((t) => t.id === activeRunsTaskId)?.title}':\n\n${selectedRun.summary}`,
                            );
                          }}
                        >
                          Follow up in chat
                        </button>
                      )}
                    </div>
                  </article>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tasks List Cards */}
      <div style={{ display: "grid", gap: 16 }}>
        {tasks.length === 0 ? (
          <p className="empty">
            No scheduled tasks configured yet. You can create one using the button
            above or ask Jarvis in chat (e.g. &quot;schedule a daily briefing at
            08:00&quot;).
          </p>
        ) : (
          tasks.map((task) => (
            <article className="integration" key={task.id}>
              <div className="integration-heading">
                <h2>{task.title}</h2>
                <span className={`badge ${task.status}`}>{task.status}</span>
              </div>
              <p style={{ margin: "8px 0" }}>{task.instructions}</p>

              <dl className="details" style={{ margin: "14px 0" }}>
                <div>
                  <dt>Schedule</dt>
                  <dd>
                    {task.scheduleType} at {task.scheduleTime} ({task.timezone})
                  </dd>
                </div>
                <div>
                  <dt>Model & Budget</dt>
                  <dd>
                    {task.modelRole} role / max ${task.maxSpendUsd.toFixed(2)}
                  </dd>
                </div>
                <div>
                  <dt>Next Run</dt>
                  <dd>
                    {task.nextRun
                      ? new Date(task.nextRun).toLocaleString()
                      : "Not scheduled"}
                  </dd>
                </div>
                <div>
                  <dt>Last Status</dt>
                  <dd>{task.lastStatus || "Never run"}</dd>
                </div>
              </dl>

              <div className="actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await request(`/tasks/${task.id}/run`, {
                        workspaceId: workspace,
                      });
                      await loadData();
                    })
                  }
                >
                  <Play size={16} />
                  Run Now
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const endpoint =
                        task.status === "paused"
                          ? `/tasks/${task.id}/resume`
                          : `/tasks/${task.id}/pause`;
                      await request(endpoint, { workspaceId: workspace });
                      await loadData();
                    })
                  }
                >
                  {task.status === "paused" ? (
                    <>
                      <Play size={16} /> Resume
                    </>
                  ) : (
                    <>
                      <Pause size={16} /> Pause
                    </>
                  )}
                </button>

                <button type="button" onClick={() => void loadRuns(task.id)}>
                  <History size={16} />
                  Reports & History
                </button>

                <button
                  type="button"
                  onClick={() => setEditingTask({ ...task })}
                >
                  <Pencil size={16} />
                  Edit
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await request(
                        `/tasks/${task.id}?workspaceId=${workspace}`,
                        undefined,
                        "DELETE",
                      );
                      await loadData();
                    })
                  }
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </article>
          ))
        )}
      </div>

      {/* Browser Sessions Sub-section */}
      <details className="fixture-tools" style={{ marginTop: 32 }}>
        <summary style={{ fontWeight: 600 }}>
          Manage Browser Sessions ({sessions.length})
        </summary>
        <p className="muted" style={{ margin: "10px 0", fontSize: 12 }}>
          Dedicated persistent browser profiles used by scheduled tasks. Log into
          external websites (e.g. procurement portals, tools) once so tasks can
          browse them autonomously.
        </p>

        {showSessionForm ? (
          <form
            className="setup-form"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await request("/browser-sessions", {
                  workspaceId: workspace,
                  label: sessionLabel,
                  startUrl: sessionUrl,
                  channel: sessionChannel,
                });
                setSessionLabel("");
                setSessionUrl("");
                setShowSessionForm(false);
                await loadData();
              });
            }}
          >
            <label>
              Session Label
              <input
                required
                maxLength={100}
                placeholder="e.g. Mercell Portal, Company Wiki"
                value={sessionLabel}
                onChange={(e) => setSessionLabel(e.target.value)}
              />
            </label>
            <label>
              Website Start URL
              <input
                type="url"
                required
                placeholder="https://example.com/login"
                value={sessionUrl}
                onChange={(e) => setSessionUrl(e.target.value)}
              />
            </label>
            <label>
              Browser Channel
              <select
                value={sessionChannel}
                onChange={(e) =>
                  setSessionChannel(
                    e.target.value as "chromium" | "msedge",
                  )
                }
              >
                <option value="chromium">Bundled Chromium</option>
                <option value="msedge">Microsoft Edge (installed)</option>
              </select>
            </label>
            <div className="actions">
              <button type="submit" className="primary" disabled={busy}>
                <Plus size={16} />
                Create Session
              </button>
              <button
                type="button"
                onClick={() => setShowSessionForm(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setShowSessionForm(true)}
            style={{ margin: "10px 0" }}
          >
            <Plus size={16} />
            Add Browser Session
          </button>
        )}

        <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
          {sessions.map((sess) => (
            <div
              key={sess.id}
              className="integration"
              style={{ padding: "12px 0" }}
            >
              <div className="integration-heading">
                <h4>{sess.label}</h4>
                <span className={`badge ${sess.status}`}>{sess.status}</span>
              </div>
              <p style={{ margin: "4px 0", fontSize: 12 }}>{sess.startUrl}</p>
              <p className="muted" style={{ fontSize: 11 }}>
                Channel: {sess.channel} / Last login:{" "}
                {sess.lastLoginAt
                  ? new Date(sess.lastLoginAt).toLocaleString()
                  : "Never"}
              </p>
              <div className="actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await request(`/browser-sessions/${sess.id}/login`, {
                        workspaceId: workspace,
                      });
                      await loadData();
                    })
                  }
                >
                  <ExternalLink size={15} />
                  Open Login Window
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await request(`/browser-sessions/${sess.id}/complete`, {
                        workspaceId: workspace,
                      });
                      await loadData();
                    })
                  }
                >
                  <Check size={15} />
                  Complete Sign-in
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await request(
                        `/browser-sessions/${sess.id}?workspaceId=${workspace}`,
                        undefined,
                        "DELETE",
                      );
                      await loadData();
                    })
                  }
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
