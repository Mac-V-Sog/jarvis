import { useState } from "react";
import {
  Monitor,
  ShieldCheck,
  RefreshCw,
  Pause,
  Play,
  MessageSquare,
  Search,
  MailOpen,
  Pencil,
  Save,
  X,
} from "lucide-react";

type Account = {
  id: string;
  provider: string;
  accountLabel: string;
  status: string;
  coverage: string;
  lastCheck: string | null;
  lastError: string | null;
  nextRun: string | null;
  lastSuccessfulTest: string | null;
  checkpoint?: string | null;
  allowedDestinations?: string[];
  browserChannel?: "chromium" | "msedge";
};
type Observation = {
  account: string;
  items?: { id: string; subject: string; from: string; preview: string }[];
  text?: string;
  coverage?: string;
  effect?: string;
};

export function BrowserPanel({
  workspace,
  configured,
  accounts,
  request,
  act,
  busy,
  useAccount: onSelectAccount,
}: {
  workspace: string;
  configured: boolean;
  accounts: Account[];
  busy: boolean;
  request: <Result>(
    path: string,
    body?: unknown,
    method?: string,
    signal?: AbortSignal,
  ) => Promise<Result>;
  act: (operation: () => Promise<unknown>) => Promise<void>;
  useAccount: (id: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [personal, setPersonal] = useState(false);
  const [browserChannel, setBrowserChannel] = useState<"chromium" | "msedge">(
    "chromium",
  );
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const [allowMarkRead, setAllowMarkRead] = useState(false);
  const [observation, setObservation] = useState<Observation>();
  const account = accounts.find(
    (entry) => entry.provider === "outlook-browser",
  );
  const ready = account && ["active", "degraded"].includes(account.status);
  const identityLocked = Boolean(
    account?.lastSuccessfulTest || account?.checkpoint,
  );
  const command = (action: string, body = {}) =>
    request(`/integrations/${account!.id}/${action}`, {
      workspaceId: workspace,
      ...body,
    });
  async function browse(action: string, value = "") {
    setObservation(undefined);
    setObservation(
      await request<Observation>(
        `/integrations/${account!.id}/browser-browse`,
        { workspaceId: workspace, action, value, allowMarkRead },
      ),
    );
  }
  return (
    <section className="graph-panel browser-panel">
      <h2>Outlook browser</h2>
      {!configured ? (
        <p className="muted">
          Owner-authenticated live mode required. No real browser account is
          connected in development mode.
        </p>
      ) : !account || editing ? (
        <form
          className="setup-form"
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              if (account) {
                await request(
                  `/integrations/${account.id}/browser-setup`,
                  {
                    workspaceId: workspace,
                    accountLabel: email,
                    personal,
                    browserChannel,
                  },
                  "PUT",
                );
                setEditing(false);
                setObservation(undefined);
                setAllowMarkRead(false);
                return;
              }
              const created = await request<Account>("/integrations/mailbox", {
                workspaceId: workspace,
                accountLabel: email,
                provider: "outlook-browser",
                route: "browser",
                personal,
                browserChannel,
              });
              await request(`/integrations/${created.id}/browser-login`, {
                workspaceId: workspace,
              });
            });
          }}
        >
          <label>
            Email address
            <input
              type="email"
              required
              maxLength={100}
              disabled={identityLocked}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label>
            Account type
            <select
              aria-label="Account type"
              value={personal ? "personal" : "work"}
              disabled={identityLocked}
              onChange={(event) =>
                setPersonal(event.target.value === "personal")
              }
            >
              <option value="work">Microsoft work or school</option>
              <option value="personal">Outlook.com / Hotmail</option>
            </select>
          </label>
          <label>
            Browser
            <select
              aria-label="Browser"
              value={browserChannel}
              onChange={(event) =>
                setBrowserChannel(event.target.value as typeof browserChannel)
              }
            >
              <option value="chromium">Bundled Chromium</option>
              <option value="msedge">Microsoft Edge (installed)</option>
            </select>
          </label>
          {account && (
            <p className="muted">
              Changes pause monitoring and require verification again. Changing
              an unverified account identity clears its saved browser login.
            </p>
          )}
          {identityLocked && (
            <p className="muted">
              Verified account identity is fixed to preserve its history. The
              browser can still be changed.
            </p>
          )}
          <button disabled={busy}>
            {account ? <Save size={17} /> : <Monitor size={17} />}
            {account ? "Save setup" : "Open desktop sign-in"}
          </button>
          {account && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setEditing(false)}
            >
              <X size={17} />
              Cancel
            </button>
          )}
        </form>
      ) : (
        <>
          <div className="integration-heading">
            <h3>{account.accountLabel}</h3>
            <span className={`badge ${account.status}`}>{account.status}</span>
          </div>
          <dl className="details">
            <div>
              <dt>Account type</dt>
              <dd>
                {account.allowedDestinations?.[0] === "https://outlook.live.com"
                  ? "Outlook.com / Hotmail"
                  : "Microsoft work or school"}
              </dd>
            </div>
            <div>
              <dt>Browser</dt>
              <dd>
                {account.browserChannel === "msedge"
                  ? "Microsoft Edge (installed)"
                  : "Bundled Chromium"}
              </dd>
            </div>
          </dl>
          <p>{account.coverage}</p>
          <p className="muted">
            Last check:{" "}
            {account.lastCheck
              ? new Date(account.lastCheck).toLocaleString()
              : "Not yet"}{" "}
            / Next:{" "}
            {account.nextRun
              ? new Date(account.nextRun).toLocaleString()
              : "Not scheduled"}
          </p>
          {account.lastError && <p className="error">{account.lastError}</p>}
          <div className="actions">
            <button
              disabled={busy || account.status === "testing"}
              onClick={() => {
                setEmail(account.accountLabel);
                setPersonal(
                  account.allowedDestinations?.[0] ===
                    "https://outlook.live.com",
                );
                setBrowserChannel(account.browserChannel ?? "chromium");
                setEditing(true);
              }}
            >
              <Pencil size={17} />
              Edit setup
            </button>
            <button
              disabled={busy}
              onClick={() => void act(() => command("browser-login"))}
            >
              <Monitor size={17} />
              Open desktop sign-in
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void act(() => command("browser-verify", { approveRead: true }))
              }
            >
              <ShieldCheck size={17} />
              Verify session & monitor
            </button>
            <button
              disabled={busy || !ready}
              onClick={() => void act(() => command("check"))}
            >
              <RefreshCw size={17} />
              Check now
            </button>
            <button
              disabled={busy && account.status === "paused"}
              onClick={() =>
                void act(async () => {
                  setObservation(undefined);
                  return command(
                    account.status === "paused" ? "resume" : "pause",
                  );
                })
              }
            >
              {account.status === "paused" ? (
                <Play size={17} />
              ) : (
                <Pause size={17} />
              )}
              {account.status === "paused" ? "Resume" : "Pause"}
            </button>
            <button
              disabled={!ready}
              onClick={() => onSelectAccount(account.id)}
            >
              <MessageSquare size={17} />
              Use in chat
            </button>
          </div>
          <form
            className="setup-form"
            onSubmit={(event) => {
              event.preventDefault();
              void act(() => browse("search", query));
            }}
          >
            <label>
              Search mailbox
              <input
                value={query}
                maxLength={300}
                onChange={(event) => setQuery(event.target.value)}
                required
              />
            </label>
            <button disabled={busy || !ready}>
              <Search size={17} />
              Search
            </button>
            <button
              type="button"
              disabled={busy || !ready}
              onClick={() => void act(() => browse("inbox"))}
            >
              <RefreshCw size={17} />
              Inbox
            </button>
          </form>
          <label className="preparation-grant">
            <input
              type="checkbox"
              checked={allowMarkRead}
              onChange={(event) => setAllowMarkRead(event.target.checked)}
            />
            Allow opening messages, which may mark them read
          </label>
          {observation?.coverage && (
            <p className="muted">{observation.coverage}</p>
          )}
          {ready &&
            observation?.items?.map((item) => (
              <article className="notice" key={item.id}>
                <h3>{item.subject}</h3>
                <p className="muted">{item.from}</p>
                <p className="mail-preview">{item.preview}</p>
                <button
                  disabled={busy || !allowMarkRead}
                  onClick={() => void act(() => browse("open", item.id))}
                >
                  <MailOpen size={17} />
                  Open message
                </button>
              </article>
            ))}
          {ready && observation?.text && (
            <div className="mail-preview">
              <p className="muted">{observation.effect}</p>
              {observation.text}
            </div>
          )}
        </>
      )}
    </section>
  );
}
