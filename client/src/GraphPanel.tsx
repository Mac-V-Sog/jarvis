import { useEffect, useState } from "react";
import { Plug, RefreshCw, Pause, Play } from "lucide-react";
type Account = {
  id: string;
  provider: string;
  accountLabel: string;
  status: string;
  coverage: string;
  lastCheck: string | null;
  lastError: string | null;
};
type Handoff = {
  status: string;
  userCode?: string;
  verificationUri?: string;
  expiresAt?: number;
  error?: string;
};
export function GraphPanel({
  workspace,
  configured,
  accounts,
  request,
  act,
}: {
  workspace: string;
  configured: boolean;
  accounts: Account[];
  request: <T>(
    path: string,
    body?: unknown,
    method?: string,
    signal?: AbortSignal,
  ) => Promise<T>;
  act: (operation: () => Promise<unknown>) => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [handoff, setHandoff] = useState<Handoff>();
  const account = accounts.find((item) => item.provider === "graph");
  useEffect(() => {
    if (!account) return;
    const controller = new AbortController();
    const check = () => {
      void request<Handoff>(
        `/integrations/${account.id}/handoff?workspaceId=${workspace}`,
        undefined,
        "GET",
        controller.signal,
      )
        .then((value) => {
          if (!controller.signal.aborted) setHandoff(value);
        })
        .catch(() => {});
    };
    check();
    const timer = setInterval(check, 3000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [account?.id, workspace]);
  return (
    <section className="graph-panel">
      <h2>Microsoft API</h2>
      {!configured ? (
        <p className="muted">
          Microsoft API registration is not configured. The Outlook browser option does not require API registration.
        </p>
      ) : !account ? (
        <form
          className="setup-form"
          onSubmit={(event) => {
            event.preventDefault();
            void act(() =>
              request("/integrations/mailbox", {
                workspaceId: workspace,
                accountLabel: email,
                route: "api",
                provider: "graph",
              }),
            );
          }}
        >
          <label>
            Microsoft account email
            <input
              type="email"
              value={email}
              required
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <button>
            <Plug size={17} />
            Prepare Microsoft connection
          </button>
        </form>
      ) : (
        <>
          <div className="integration-heading">
            <h2>{account.accountLabel}</h2>
            <span className={`badge ${account.status}`}>{account.status}</span>
          </div>
          <p>{account.coverage}</p>
          <p className="muted">
            Last check:{" "}
            {account.lastCheck
              ? new Date(account.lastCheck).toLocaleString()
              : "Not yet"}
          </p>
          {(account.lastError || handoff?.error) && (
            <p className="error">{handoff?.error ?? account.lastError}</p>
          )}
          <div className="actions">
            <button
              onClick={() =>
                void act(async () =>
                  setHandoff(
                    await request(
                      `/integrations/${account.id}/authorise-graph`,
                      { workspaceId: workspace, approveRead: true },
                    ),
                  ),
                )
              }
            >
              <Plug size={17} />
              Authorise Microsoft read access
            </button>
            {(account.lastError?.toLowerCase().includes("rescan") ||
              handoff?.error?.toLowerCase().includes("rescan")) && (
              <button
                onClick={() =>
                  void act(async () =>
                    setHandoff(
                      await request(
                        `/integrations/${account.id}/authorise-graph`,
                        {
                          workspaceId: workspace,
                          approveRead: true,
                          rescan: true,
                        },
                      ),
                    ),
                  )
                }
              >
                <RefreshCw size={17} />
                Rescan mailbox
              </button>
            )}
            <button
              disabled={!["active", "degraded"].includes(account.status)}
              onClick={() =>
                void act(() =>
                  request(`/integrations/${account.id}/check`, {
                    workspaceId: workspace,
                  }),
                )
              }
            >
              <RefreshCw size={17} />
              Check Microsoft inbox
            </button>
            <button
              onClick={() =>
                void act(() =>
                  request(`/integrations/${account.id}/${account.status === "paused" ? "resume" : "pause"}`, {
                    workspaceId: workspace,
                  }),
                )
              }
            >
              {account.status === "paused" ? <Play size={17} /> : <Pause size={17} />}
              {account.status === "paused" ? "Resume" : "Pause"}
            </button>
          </div>
          {handoff?.userCode &&
            handoff.expiresAt &&
            handoff.expiresAt > Date.now() && (
              <div className="consent">
                <h3>Microsoft consent</h3>
                <code>{handoff.userCode}</code>
                {handoff.verificationUri?.startsWith(
                  "https://microsoft.com/",
                ) ||
                handoff.verificationUri?.startsWith(
                  "https://login.microsoftonline.com/",
                ) ? (
                  <a
                    href={handoff.verificationUri}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open Microsoft sign-in
                  </a>
                ) : (
                  <p>{handoff.verificationUri}</p>
                )}
                <small>
                  Expires {new Date(handoff.expiresAt).toLocaleTimeString()}
                </small>
              </div>
            )}
        </>
      )}
    </section>
  );
}
