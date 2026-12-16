"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  Coins,
  Gauge,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";

import { api, ApiError, errorMessage } from "@/lib/api";
import type { ModelsResponse, Team } from "@/lib/types";
import { compactNumber, formatCurrency, formatDate, formatNumber, formatPercent, relativeTime } from "@/lib/format";
import { budgetTone } from "@/lib/status";
import { useApi } from "@/lib/use-api";
import { useAdminSession, AdminGate } from "@/components/admin";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CopyButton,
  EmptyState,
  Field,
  Modal,
  PageHeader,
  ProgressBar,
  Skeleton,
} from "@/components/ui";

const ALL_MODELS = ["modelgate-fast", "modelgate-fallback", "modelgate-pro", "modelgate-sim-fail"];

interface TeamForm {
  name: string;
  slug: string;
  description: string;
  monthly_budget_usd: string;
  rpm_limit: string;
  burst_limit: string;
  daily_request_limit: string;
  daily_token_limit: string;
  max_output_tokens: string;
  allowed_models: string[];
}

const BLANK_FORM: TeamForm = {
  name: "",
  slug: "",
  description: "",
  monthly_budget_usd: "5",
  rpm_limit: "60",
  burst_limit: "10",
  daily_request_limit: "",
  daily_token_limit: "",
  max_output_tokens: "",
  allowed_models: [],
};

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function toNumber(value: string): number | null {
  if (value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formFromTeam(team: Team): TeamForm {
  return {
    name: team.name,
    slug: team.slug,
    description: team.description ?? "",
    monthly_budget_usd: String(team.budget.monthly_budget_usd),
    rpm_limit: String(team.limits.rpm),
    burst_limit: String(team.limits.burst),
    daily_request_limit: team.limits.daily_request_limit ? String(team.limits.daily_request_limit) : "",
    daily_token_limit: team.limits.daily_token_limit ? String(team.limits.daily_token_limit) : "",
    max_output_tokens: team.limits.max_output_tokens ? String(team.limits.max_output_tokens) : "",
    allowed_models: team.limits.allowed_models,
  };
}

export default function TeamsPage() {
  const admin = useAdminSession();
  const [version, setVersion] = useState(0);
  const teams = useApi<Team[]>((signal) => api<{ data: Team[] }>("/api/teams", { signal }).then((r) => r.data), [version], {
    intervalMs: 30_000,
  });
  const models = useApi<ModelsResponse>((signal) => api("/api/models", { signal }), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<TeamForm>(BLANK_FORM);
  const [editTeam, setEditTeam] = useState<Team | null>(null);
  const [editForm, setEditForm] = useState<TeamForm | null>(null);
  const [keyTeam, setKeyTeam] = useState<Team | null>(null);
  const [keyName, setKeyName] = useState("Dashboard key");
  const [revealed, setRevealed] = useState<{ key: string; prefix: string; teamName: string } | null>(null);
  const [revokeKey, setRevokeKey] = useState<{ id: string; prefix: string; teamName: string } | null>(null);

  const data = teams.data ?? [];
  const modelOptions = models.data?.models.map((model) => model.alias) ?? ALL_MODELS;
  const activeKeys = data.reduce((sum, team) => sum + team.keys.filter((key) => !key.revoked_at).length, 0);
  const totalBudget = data.reduce((sum, team) => sum + team.budget.monthly_budget_usd, 0);
  const totalSpend = data.reduce((sum, team) => sum + team.budget.month_spend_usd, 0);

  function handleError(error: unknown) {
    if (error instanceof ApiError && error.status === 401) {
      admin.logout();
      setActionError("Administrator session expired. Sign in again.");
      return;
    }
    setActionError(errorMessage(error));
  }

  async function createTeam() {
    setBusy("create");
    setActionError(null);
    try {
      const created = await api<Team>(
        "/api/teams",
        {
          method: "POST",
          body: JSON.stringify({
            name: createForm.name,
            slug: createForm.slug || slugify(createForm.name),
            description: createForm.description || null,
            monthly_budget_usd: Number(createForm.monthly_budget_usd) || 0,
            rpm_limit: Number(createForm.rpm_limit) || 60,
            burst_limit: Number(createForm.burst_limit) || 10,
            daily_request_limit: toNumber(createForm.daily_request_limit),
            daily_token_limit: toNumber(createForm.daily_token_limit),
            max_output_tokens: toNumber(createForm.max_output_tokens),
            allowed_models: createForm.allowed_models,
          }),
        },
        { admin: true },
      );
      setCreateOpen(false);
      setCreateForm(BLANK_FORM);
      setVersion((value) => value + 1);
      setKeyTeam(created);
      setKeyName("First key");
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function saveTeam() {
    if (!editTeam || !editForm) return;
    setBusy("edit");
    setActionError(null);
    try {
      await api(
        `/api/teams/${editTeam.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            name: editForm.name,
            description: editForm.description || null,
            monthly_budget_usd: Number(editForm.monthly_budget_usd) || 0,
            rpm_limit: Number(editForm.rpm_limit) || 1,
            burst_limit: Number(editForm.burst_limit) || 1,
            daily_request_limit: toNumber(editForm.daily_request_limit),
            daily_token_limit: toNumber(editForm.daily_token_limit),
            max_output_tokens: toNumber(editForm.max_output_tokens),
            allowed_models: editForm.allowed_models,
          }),
        },
        { admin: true },
      );
      setEditTeam(null);
      setEditForm(null);
      setVersion((value) => value + 1);
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function issueKey() {
    if (!keyTeam) return;
    setBusy("key");
    setActionError(null);
    try {
      const response = await api<{ key: string; prefix: string }>(
        `/api/teams/${keyTeam.id}/keys`,
        { method: "POST", body: JSON.stringify({ name: keyName || "Default key" }) },
        { admin: true },
      );
      setRevealed({ key: response.key, prefix: response.prefix, teamName: keyTeam.name });
      setKeyTeam(null);
      setKeyName("Dashboard key");
      setVersion((value) => value + 1);
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  async function revoke() {
    if (!revokeKey) return;
    setBusy("revoke");
    setActionError(null);
    try {
      await api(`/api/keys/${revokeKey.id}/revoke`, { method: "POST" }, { admin: true });
      setRevokeKey(null);
      setVersion((value) => value + 1);
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow={
          <>
            <Badge tone="accent" dot>
              TEAM-BASED
            </Badge>
            <span className="font-mono text-[10px] tracking-wide text-faint">
              KEYS HIDDEN · SHARED LIMITS · MONTHLY BUDGETS
            </span>
          </>
        }
        title="Teams & API keys"
        description="Every request is charged to a team through its own key. Each team has a request limit, a monthly budget, daily caps and an optional list of allowed models."
        actions={
          <>
            <Button size="sm" onClick={teams.refresh}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
            <Button size="sm" variant="primary" disabled={!admin.isAdmin} onClick={() => { setCreateForm(BLANK_FORM); setActionError(null); setCreateOpen(true); }}>
              <Plus className="h-3.5 w-3.5" /> New team
            </Button>
          </>
        }
      />

      <AdminGate
        isAdmin={admin.isAdmin}
        role={admin.role}
        expiry={admin.expiry}
        onLogin={admin.login}
        onLogout={admin.logout}
        title="Read-only view. Sign in as admin to manage teams and keys."
        description="Team names, the first characters of each key and budgets are visible to signed-in viewers. Creating teams, issuing keys, changing limits and revoking keys require the administrator password."
      />

      {actionError ? (
        <div className="mb-4 flex items-start justify-between gap-3 rounded-lg border border-danger/25 bg-danger/[0.05] px-3.5 py-2.5">
          <p className="text-[12px] text-danger">{actionError}</p>
          <button type="button" onClick={() => setActionError(null)} className="text-danger/70 hover:text-danger">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Summary label="Teams" value={data.length ? String(data.length) : "—"} hint={`${data.filter((team) => team.active).length} active`} icon={<Users className="h-3.5 w-3.5" />} />
        <Summary label="Active keys" value={data.length ? String(activeKeys) : "—"} hint="raw keys never stored" icon={<KeyRound className="h-3.5 w-3.5" />} />
        <Summary label="Month spend" value={data.length ? formatCurrency(totalSpend, 4) : "—"} hint={`of ${formatCurrency(totalBudget, 2)} allocated`} icon={<Coins className="h-3.5 w-3.5" />} />
        <Summary label="Demo team" value="demo-sandbox" hint="powers the public playground" icon={<ShieldCheck className="h-3.5 w-3.5" />} />
      </div>

      <div className="mt-4 space-y-4">
        {teams.loading && !teams.data ? (
          <>
            <Skeleton className="h-[320px]" />
            <Skeleton className="h-[280px]" />
          </>
        ) : null}
        {teams.error ? (
          <Card>
            <EmptyState
              title="Could not load teams"
              description={teams.error}
              icon={<AlertTriangle className="h-6 w-6" />}
              action={<Button size="sm" onClick={teams.refresh}>Retry</Button>}
            />
          </Card>
        ) : null}
        {data.map((team) => (
          <Card key={team.id} className="overflow-hidden">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3.5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[14px] font-semibold text-fg">{team.name}</h2>
                  {team.is_demo ? <Badge tone="warn">DEMO</Badge> : null}
                  {!team.active ? <Badge tone="danger">INACTIVE</Badge> : null}
                  <code className="rounded border border-line/70 bg-base/50 px-1.5 py-0.5 font-mono text-[10px] text-faint">
                    {team.slug}
                  </code>
                </div>
                <p className="mt-1 max-w-2xl text-[11.5px] leading-relaxed text-faint">
                  {team.description || "No description."}
                </p>
                <p className="mt-1.5 font-mono text-[9.5px] text-faint">
                  CREATED {formatDate(team.created_at)} · TEAM ID {team.id}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={budgetTone(team.budget.status)} dot>
                  BUDGET {team.budget.status.toUpperCase()}
                </Badge>
                <Button
                  size="sm"
                  disabled={!admin.isAdmin || !team.active}
                  onClick={() => {
                    setKeyTeam(team);
                    setKeyName("Dashboard key");
                    setActionError(null);
                  }}
                >
                  <KeyRound className="h-3.5 w-3.5" /> New key
                </Button>
                <Button
                  size="sm"
                  disabled={!admin.isAdmin}
                  onClick={() => {
                    setEditTeam(team);
                    setEditForm(formFromTeam(team));
                    setActionError(null);
                  }}
                >
                  Edit limits
                </Button>
              </div>
            </div>

            <div className="grid gap-px bg-line/60 lg:grid-cols-[1.15fr_1fr]">
              <div className="bg-panel px-4 py-3.5">
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <p className="label-mono">Monthly budget</p>
                    <p className="mt-1 font-mono text-[18px] font-semibold text-fg tabular">
                      {formatCurrency(team.budget.month_spend_usd, 4)}
                      <span className="ml-1 text-[11px] font-normal text-faint">
                        / {formatCurrency(team.budget.monthly_budget_usd, 2)}
                      </span>
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="font-mono text-[10px] text-faint">REMAINING</p>
                    <p className="font-mono text-[12px] text-muted">{formatCurrency(team.budget.remaining_usd, 4)}</p>
                  </div>
                </div>
                <div className="mt-2.5">
                  <ProgressBar value={team.budget.utilization} tone={team.budget.status === "exceeded" ? "danger" : team.budget.status === "warning" ? "warn" : "accent"} height="h-2" />
                </div>
                <div className="mt-2 flex items-center justify-between font-mono text-[9.5px] text-faint">
                  <span>{formatPercent(team.budget.utilization)} USED</span>
                  <span>RESETS MONTHLY</span>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <LimitCell label="Requests / min" value={formatNumber(team.limits.rpm)} />
                  <LimitCell label="Short burst" value={formatNumber(team.limits.burst)} />
                  <LimitCell label="Daily req" value={team.limits.daily_request_limit ? compactNumber(team.limits.daily_request_limit) : "∞"} />
                  <LimitCell label="Daily tok" value={team.limits.daily_token_limit ? compactNumber(team.limits.daily_token_limit) : "∞"} />
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <LimitCell label="Month req" value={formatNumber(team.usage.month_requests)} />
                  <LimitCell label="Month tok" value={compactNumber(team.usage.month_tokens)} />
                  <LimitCell label="Today req" value={formatNumber(team.usage.today_requests)} />
                  <LimitCell label="Max reply" value={team.limits.max_output_tokens ? compactNumber(team.limits.max_output_tokens) : "∞"} />
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[9px] tracking-[0.12em] text-faint uppercase">Models</span>
                  {team.limits.allowed_models.length ? (
                    team.limits.allowed_models.map((model) => (
                      <Badge key={model} tone="info">
                        {model}
                      </Badge>
                    ))
                  ) : (
                    <Badge tone="neutral">ALL MODELS</Badge>
                  )}
                </div>
              </div>

              <div className="bg-panel px-4 py-3.5">
                <div className="flex items-center justify-between">
                  <p className="label-mono">API keys</p>
                  <span className="font-mono text-[9.5px] text-faint">{team.keys.length} total</span>
                </div>
                {team.keys.length ? (
                  <div className="mt-2 space-y-1.5">
                    {team.keys.map((key) => {
                      const revoked = Boolean(key.revoked_at);
                      return (
                        <div
                          key={key.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/60 bg-base/30 px-2.5 py-1.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <code className={`font-mono text-[10.5px] ${revoked ? "text-faint line-through" : "text-muted"}`}>
                                {key.prefix}…
                              </code>
                              {revoked ? <Badge tone="danger">REVOKED</Badge> : <Badge tone="accent" dot>ACTIVE</Badge>}
                            </div>
                            <p className="mt-0.5 font-mono text-[9px] text-faint">
                              {key.name} · used {relativeTime(key.last_used_at)}
                            </p>
                          </div>
                          {!revoked ? (
                            <button
                              type="button"
                              disabled={!admin.isAdmin}
                              onClick={() => setRevokeKey({ id: key.id, prefix: key.prefix, teamName: team.name })}
                              className="focus-ring rounded border border-danger/20 px-1.5 py-0.5 font-mono text-[9.5px] text-danger/80 transition hover:bg-danger/10 hover:text-danger disabled:cursor-not-allowed disabled:opacity-30"
                            >
                              revoke
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="mt-3 rounded-lg border border-dashed border-line px-3 py-4 text-center text-[11px] text-faint">
                    No keys yet. Create one to let this team call the gateway.
                  </p>
                )}
                <p className="mt-2.5 font-mono text-[9px] leading-relaxed text-faint">
                  FULL KEY SHOWN ONCE · ONLY ITS START AND A FINGERPRINT ARE STORED
                </p>
              </div>
            </div>
          </Card>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-faint">
        <span className="flex items-center gap-1"><Activity className="h-3 w-3" /> Usage is credited to a team by its key, never by message text.</span>
        <span className="flex items-center gap-1"><Layers className="h-3 w-3" /> Request limits are shared by every app server.</span>
        <Link href="/usage" className="flex items-center gap-1 text-accent hover:underline">
          <Gauge className="h-3 w-3" /> View per-team analytics →
        </Link>
      </div>

      {/* Create team */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create team"
        description="Each team starts with a monthly budget and a request limit. Allowed models are optional."
        width="max-w-xl"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={busy === "create" || createForm.name.trim().length < 2} onClick={createTeam}>
              {busy === "create" ? "Creating…" : "Create team"}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Team name" htmlFor="team-name">
              <input
                id="team-name"
                className="input"
                value={createForm.name}
                onChange={(event) =>
                  setCreateForm((form) => ({
                    ...form,
                    name: event.target.value,
                    slug: form.slug === slugify(form.name) || form.slug === "" ? slugify(event.target.value) : form.slug,
                  }))
                }
                placeholder="Platform Engineering"
              />
            </Field>
            <Field label="Short name" htmlFor="team-slug" hint="Lowercase letters, numbers and dashes. Used in reports.">
              <input
                id="team-slug"
                className="input font-mono text-[12px]"
                value={createForm.slug}
                onChange={(event) => setCreateForm((form) => ({ ...form, slug: slugify(event.target.value) }))}
                placeholder="platform-engineering"
              />
            </Field>
          </div>
          <Field label="Description" htmlFor="team-description">
            <input
              id="team-description"
              className="input"
              value={createForm.description}
              onChange={(event) => setCreateForm((form) => ({ ...form, description: event.target.value }))}
              placeholder="Owns internal developer tooling"
            />
          </Field>
          <TeamLimitFields
            form={createForm}
            onChange={(patch) => setCreateForm((form) => ({ ...form, ...patch }))}
            modelOptions={modelOptions}
          />
        </div>
      </Modal>

      {/* Edit team */}
      <Modal
        open={Boolean(editTeam)}
        onClose={() => { setEditTeam(null); setEditForm(null); }}
        title={`Edit ${editTeam?.name ?? "team"}`}
        description="Budgets and limits apply to new requests immediately. Spend already recorded is unchanged."
        width="max-w-xl"
        footer={
          <>
            <Button variant="ghost" onClick={() => { setEditTeam(null); setEditForm(null); }}>Cancel</Button>
            <Button variant="primary" disabled={busy === "edit" || !editForm?.name.trim()} onClick={saveTeam}>
              {busy === "edit" ? "Saving…" : "Save changes"}
            </Button>
          </>
        }
      >
        {editForm ? (
          <div className="space-y-3">
            <Field label="Team name" htmlFor="edit-name">
              <input
                id="edit-name"
                className="input"
                value={editForm.name}
                onChange={(event) => setEditForm((form) => (form ? { ...form, name: event.target.value } : form))}
              />
            </Field>
            <Field label="Description" htmlFor="edit-description">
              <input
                id="edit-description"
                className="input"
                value={editForm.description}
                onChange={(event) => setEditForm((form) => (form ? { ...form, description: event.target.value } : form))}
              />
            </Field>
            <TeamLimitFields
              form={editForm}
              onChange={(patch) =>
                setEditForm((form) => (form ? { ...form, ...patch } : form))
              }
              modelOptions={modelOptions}
            />
          </div>
        ) : null}
      </Modal>

      {/* Create key */}
      <Modal
        open={Boolean(keyTeam)}
        onClose={() => setKeyTeam(null)}
        title={`Issue key for ${keyTeam?.name ?? ""}`}
        description="The full key is returned once. We store only its first characters and a scrambled fingerprint."
        footer={
          <>
            <Button variant="ghost" onClick={() => setKeyTeam(null)}>Cancel</Button>
            <Button variant="primary" disabled={busy === "key"} onClick={issueKey}>
              {busy === "key" ? "Issuing…" : "Issue key"}
            </Button>
          </>
        }
      >
        <Field label="Key name" htmlFor="key-name" hint="A label for operators, e.g. CI pipeline or Dashboard.">
          <input
            id="key-name"
            className="input"
            value={keyName}
            onChange={(event) => setKeyName(event.target.value)}
            placeholder="Dashboard key"
          />
        </Field>
      </Modal>

      {/* Reveal key */}
      <Modal
        open={Boolean(revealed)}
        onClose={() => setRevealed(null)}
        title="Copy the key now"
        description="This is the only time the full key is available. Store it in a password manager, never in source control."
        width="max-w-xl"
        footer={<Button variant="primary" onClick={() => setRevealed(null)}>I have stored it</Button>}
      >
        {revealed ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="warn">ONE-TIME REVEAL</Badge>
              <span className="font-mono text-[10px] text-faint">{revealed.teamName}</span>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-accent/25 bg-accent/[0.05] px-3 py-3">
              <code className="min-w-0 flex-1 overflow-x-auto font-mono text-[12px] whitespace-nowrap text-accent">
                {revealed.key}
              </code>
              <CopyButton value={revealed.key} />
            </div>
            <p className="text-[11.5px] leading-relaxed text-faint">
              Prefix stored: <code className="font-mono text-[10.5px] text-muted">{revealed.prefix}</code>. Use it as{" "}
              <code className="font-mono text-[10.5px] text-muted">Authorization: Bearer …</code> against{" "}
              <code className="font-mono text-[10.5px] text-muted">/v1/chat/completions</code>.
            </p>
          </div>
        ) : null}
      </Modal>

      {/* Revoke confirm */}
      <Modal
        open={Boolean(revokeKey)}
        onClose={() => setRevokeKey(null)}
        title="Revoke API key?"
        description="Requests using this key will stop working right away. This cannot be undone."
        footer={
          <>
            <Button variant="ghost" onClick={() => setRevokeKey(null)}>Keep key</Button>
            <Button variant="danger" disabled={busy === "revoke"} onClick={revoke}>
              {busy === "revoke" ? "Revoking…" : "Revoke key"}
            </Button>
          </>
        }
      >
        <div className="rounded-lg border border-danger/20 bg-danger/[0.04] px-3 py-2.5">
          <p className="font-mono text-[11px] text-danger">{revokeKey?.prefix}…</p>
          <p className="mt-1 text-[11.5px] text-muted">Team: {revokeKey?.teamName}</p>
        </div>
      </Modal>
    </div>
  );
}

function Summary({
  label,
  value,
  hint,
  icon,
}: {
  label: string;
  value: string;
  hint?: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="panel px-3.5 py-3">
      <div className="flex items-center justify-between">
        <p className="label-mono">{label}</p>
        <span className="text-faint">{icon}</span>
      </div>
      <p className="mt-1.5 truncate text-[17px] font-semibold text-fg">{value}</p>
      {hint ? <p className="mt-0.5 truncate font-mono text-[9.5px] text-faint">{hint}</p> : null}
    </div>
  );
}

function LimitCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-line/60 bg-base/30 px-2 py-1.5">
      <p className="font-mono text-[8.5px] tracking-[0.1em] text-faint uppercase">{label}</p>
      <p className="mt-0.5 font-mono text-[11px] text-muted tabular">{value}</p>
    </div>
  );
}

function TeamLimitFields({
  form,
  onChange,
  modelOptions,
}: {
  form: TeamForm;
  onChange: (patch: Partial<TeamForm>) => void;
  modelOptions: string[];
}) {
  const update = onChange;

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Monthly budget (USD)">
          <input
            type="number"
            min={0}
            step={0.5}
            className="input font-mono text-[12px]"
            value={form.monthly_budget_usd}
            onChange={(event) => update({ monthly_budget_usd: event.target.value })}
          />
        </Field>
        <Field label="Requests / minute" hint="Steady rate a team may send">
          <input
            type="number"
            min={1}
            className="input font-mono text-[12px]"
            value={form.rpm_limit}
            onChange={(event) => update({ rpm_limit: event.target.value })}
          />
        </Field>
        <Field label="Short burst allowance" hint="Extra requests allowed at once">
          <input
            type="number"
            min={1}
            className="input font-mono text-[12px]"
            value={form.burst_limit}
            onChange={(event) => update({ burst_limit: event.target.value })}
          />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Daily requests" hint="Blank = unlimited">
          <input
            type="number"
            min={1}
            className="input font-mono text-[12px]"
            value={form.daily_request_limit}
            onChange={(event) => update({ daily_request_limit: event.target.value })}
            placeholder="unlimited"
          />
        </Field>
        <Field label="Daily tokens" hint="Blank = unlimited">
          <input
            type="number"
            min={1}
            className="input font-mono text-[12px]"
            value={form.daily_token_limit}
            onChange={(event) => update({ daily_token_limit: event.target.value })}
            placeholder="unlimited"
          />
        </Field>
        <Field label="Max output tokens" hint="Caps per request">
          <input
            type="number"
            min={1}
            className="input font-mono text-[12px]"
            value={form.max_output_tokens}
            onChange={(event) => update({ max_output_tokens: event.target.value })}
            placeholder="provider default"
          />
        </Field>
      </div>
      <Field label="Allowed models" hint="Leave empty to allow every model.">
        <div className="flex flex-wrap gap-1.5">
          {modelOptions.map((alias) => {
            const selected = form.allowed_models.includes(alias);
            return (
              <button
                key={alias}
                type="button"
                onClick={() =>
                  update({
                    allowed_models: selected
                      ? form.allowed_models.filter((entry) => entry !== alias)
                      : [...form.allowed_models, alias],
                  })
                }
                className={`focus-ring rounded-md border px-2 py-1 font-mono text-[10px] transition ${
                  selected
                    ? "border-accent/40 bg-accent/10 text-accent"
                    : "border-line-strong/60 bg-base/40 text-faint hover:text-muted"
                }`}
              >
                {alias}
              </button>
            );
          })}
        </div>
      </Field>
    </div>
  );
}
