import { useEffect, useRef, useState } from "react";
import { BellPlus, Save } from "lucide-react";

type Request = <Result>(
  path: string,
  body?: unknown,
  method?: string,
  signal?: AbortSignal,
) => Promise<Result>;
type Shared = {
  workspace: "personal" | "lunna";
  request: Request;
  act: (operation: () => Promise<unknown>) => Promise<void>;
  busy: boolean;
};
type Monitoring = {
  pollMinutes: number;
  startHour: number;
  endHour: number;
  keywords: string[];
};

export function ReminderForm({ workspace, request, act, busy }: Shared) {
  const [text, setText] = useState("");
  const [due, setDue] = useState("");
  const requestId = useRef(crypto.randomUUID());
  return (
    <form
      className="job-form"
      onSubmit={(event) => {
        event.preventDefault();
        void act(async () => {
          await request("/jobs/reminder", {
            workspaceId: workspace,
            id: requestId.current,
            text,
            due: new Date(due).toISOString(),
          });
          requestId.current = crypto.randomUUID();
          setText("");
          setDue("");
        });
      }}
    >
      <label>
        Reminder
        <input
          required
          maxLength={1000}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            requestId.current = crypto.randomUUID();
          }}
        />
      </label>
      <label>
        Due (local time)
        <input
          type="datetime-local"
          required
          value={due}
          onChange={(event) => {
            setDue(event.target.value);
            requestId.current = crypto.randomUUID();
          }}
        />
      </label>
      <button disabled={busy} type="submit">
        <BellPlus size={17} />
        Create reminder
      </button>
    </form>
  );
}

export function MonitorSettings({
  workspace,
  request,
  act,
  busy,
  id,
  label,
}: Shared & { id: string; label: string }) {
  const [settings, setSettings] = useState<Monitoring>();
  const [keywords, setKeywords] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void request<Monitoring>(
      `/integrations/${id}/monitoring?workspaceId=${workspace}`,
      undefined,
      "GET",
      controller.signal,
    )
      .then((value) => {
        setSettings(value);
        setKeywords(value.keywords.join(", "));
      })
      .catch((failure: Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [id, workspace, request]);
  if (!settings) return <p role="status">{error || "Loading schedule..."}</p>;
  return (
    <form
      className="monitor-form"
      onSubmit={(event) => {
        event.preventDefault();
        void act(() =>
          request(
            `/integrations/${id}/monitoring`,
            {
              workspaceId: workspace,
              settings: {
                ...settings,
                keywords: keywords
                  .split(",")
                  .map((keyword) => keyword.trim())
                  .filter(Boolean),
              },
            },
            "PUT",
          ),
        );
      }}
    >
      <h3>{label}</h3>
      <div className="job-fields">
        <label>
          Check interval
          <select
            value={settings.pollMinutes}
            onChange={(event) =>
              setSettings({
                ...settings,
                pollMinutes: Number(event.target.value),
              })
            }
          >
            <option value={15}>15 minutes</option>
            <option value={30}>30 minutes</option>
            <option value={60}>Hourly</option>
          </select>
        </label>
        <label>
          Start hour (Oslo)
          <input
            type="number"
            min={0}
            max={23}
            required
            value={settings.startHour}
            onChange={(event) =>
              setSettings({
                ...settings,
                startHour: Number(event.target.value),
              })
            }
          />
        </label>
        <label>
          End hour (Oslo)
          <input
            type="number"
            min={settings.startHour + 1}
            max={24}
            required
            value={settings.endHour}
            onChange={(event) =>
              setSettings({ ...settings, endHour: Number(event.target.value) })
            }
          />
        </label>
      </div>
      <label>
        Highlight keywords (comma-separated)
        <input
          maxLength={609}
          value={keywords}
          onChange={(event) => setKeywords(event.target.value)}
        />
      </label>
      <button type="submit" disabled={busy}>
        <Save size={17} />
        Save monitor settings
      </button>
    </form>
  );
}
