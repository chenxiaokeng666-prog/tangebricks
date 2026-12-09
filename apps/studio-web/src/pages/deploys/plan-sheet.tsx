import { ArrowClockwiseIcon, ArrowSquareOutIcon, KeyIcon, RocketLaunchIcon, UserSwitchIcon, WrenchIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { PLAN_SHEET_COPY, environmentName } from "../../copy/deploys.ts";
import { describeError, errorCopy } from "../../copy/errors.ts";
import { readinessCopy, subjectOfIssue } from "../../copy/readiness.ts";
import { useCloudflareTokens, useRecheckCloudflareToken } from "../../data/cloudflare-tokens.ts";
import { deployPlanKey, useDeployEnvironment, useDeployInFlight, useDeployPlan } from "../../data/deploy-plan.ts";
import type { PlanEnvironment } from "../../data/deploy-plan.ts";
import { useCan } from "../../data/permissions.ts";
import { useReadinessIssues } from "../../data/readiness.ts";
import { useTryYourApp, useTryYourAppState } from "../../data/sandbox.ts";
import { sealNewSecret } from "../../data/secrets.ts";
import type { SidebarTarget } from "../../shell/sidebar-items.ts";
import { useStudioStore } from "../../store.ts";
import { BoundPlan, PlanCounts } from "../../ui/bound-plan.tsx";
import { Button } from "../../ui/button.tsx";
import { Callout } from "../../ui/callout.tsx";
import { CheckList } from "../../ui/check-list.tsx";
import type { CheckListItem } from "../../ui/check-list.tsx";
import { ErrorState } from "../../ui/error-state.tsx";
import { Field } from "../../ui/field.tsx";
import { Input } from "../../ui/input.tsx";
import { ProgressSteps } from "../../ui/progress-steps.tsx";
import type { ProgressStep } from "../../ui/progress-steps.tsx";
import { Sheet, SheetSection } from "../../ui/sheet.tsx";
import { Loading, Skeleton } from "../../ui/skeleton.tsx";
import { deployedSteps, fullPlanReason, planBlocked, planChecks, planParts, planTokenRef, tokenLine, issueTarget } from "./plan-face.ts";
import type { PlanCheck } from "./plan-face.ts";

// Story 11.3 (EXPERIENCE.md Deploys, deploy plan sheet; component-specs 12, 21; AD-7, AD-10, AD-13; R2, R17): the deploy
// plan sheet. The plan's create, change and remove counts; "Before you deploy", every check from an API answer (the
// plan's readiness needs, required secrets with an inline add and the stub-identity blocker; the Cloudflare token's last
// real check from the cloudflare-tokens API, with Re-check, and no token line for the sandbox); "What changes" as plain
// resources and the SQL in a code well, through the bound-plan view (8.5); a footer with the reason line, Cancel and
// Deploy to <environment>; then the deploy's progress. The shell opens it behind can('deploy'), and Deploy asks again.
// An unacknowledged major upgrade and a migration that deletes data stay in the full (legacy) plan until story 11.4:
// the sheet says so and opens it.

export type SheetEnvironment = PlanEnvironment | "sandbox";

export interface DeployPlanSheetProps {
  open: boolean;
  project: string;
  orgId: string | null;
  envName: SheetEnvironment;
  onClose: () => void;
  /** Opens the legacy full plan on this environment (upgrade acknowledgements, the destructive confirm). */
  onOpenFullPlan: (env: PlanEnvironment) => void;
  /** Goes to where a readiness need is fixed; the sheet closes first. */
  onFix: (target: SidebarTarget) => void;
}

/** Ticks once a minute while the sheet is open, so "5 min ago" stays true. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** A secret's handle: `sec_<name>`, or the next free one. */
function handleFor(name: string) {
  const base = `sec_${name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")}`;
  return (taken: readonly string[]) => {
    if (!taken.includes(base)) return base;
    let n = 2;
    while (taken.includes(`${base}_${n}`)) n += 1;
    return `${base}_${n}`;
  };
}

function SecretFix({ name, brick, onSaved }: { name: string; brick: string; onSaved: () => void }) {
  const gate = useCan("manage_secrets");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      const result = await sealNewSecret(handleFor(name), {
        kind: "brick_secret",
        label: name,
        appOrBrick: brick || "blueprint",
        value: value.trim(),
        ...(brick && brick !== "blueprint" ? { bindTarget: { targetKind: "brick" as const, targetId: brick, secretName: name } } : {}),
      });
      if (!result.ok) throw new Error(result.code ? errorCopy(result.code, { withDetails: false }).sentence : result.error);
    },
    onSuccess: () => {
      setValue("");
      setError(null);
      onSaved();
    },
    onError: (err) => setError(describeError(err).text),
  });
  const saveReason = gate.reason ?? (value.trim().length === 0 ? PLAN_SHEET_COPY.secretEmpty : null);
  return (
    <div className="flex min-w-0 items-end gap-2">
      <Field
        label={PLAN_SHEET_COPY.secretLabel(name)}
        helper={PLAN_SHEET_COPY.secretHelper}
        error={error}
        showError={error !== null}
        {...(gate.reason ? { disabledReason: gate.reason } : {})}
        className="min-w-0 flex-1"
      >
        <Input
          type="password"
          mono
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          data-testid={`deploy-plan-secret-input-${name}`}
        />
      </Field>
      <Button
        icon={KeyIcon}
        loading={save.isPending}
        onClick={() => save.mutate()}
        data-testid={`deploy-plan-secret-save-${name}`}
        disabled={Boolean(saveReason)}
        disabledReason={saveReason ?? ""}
        className="mb-6"
      >
        {PLAN_SHEET_COPY.secretSave}
      </Button>
    </div>
  );
}

export function DeployPlanSheet(props: DeployPlanSheetProps) {
  return props.envName === "sandbox" ? <SandboxSheet {...props} /> : <PlanSheet {...props} envName={props.envName} />;
}

// ---------------------------------------------------------------------------------------------------------------------
// Preview and production: the plan, its checks and the deploy.

function PlanSheet({ open, project, orgId, envName, onClose, onOpenFullPlan, onFix }: DeployPlanSheetProps & { envName: PlanEnvironment }) {
  const env = environmentName(envName);
  const now = useNow();
  const reasonId = useId();
  const deployGate = useCan("deploy");
  const editGate = useCan("edit_blueprint");
  const recheckGate = useCan("manage_connections");
  const projectState = useStudioStore((s) => s.projectState);
  const commitOps = useStudioStore((s) => s.commitOps);

  const plan = useDeployPlan(project, envName, { orgId, enabled: open });
  const tokens = useCloudflareTokens(orgId, open);
  const recheck = useRecheckCloudflareToken(orgId);
  const deploy = useDeployEnvironment(project, envName, orgId);
  // A deploy of this environment still running from a sheet closed since: its progress shows here, and no second starts.
  const inFlight = useDeployInFlight(project, envName);
  const queryClient = useQueryClient();

  // The stub-identity fix: core-auth on (its "paid" profile without an email sender), and the identity set to it.
  const switchIdentity = useMutation({
    mutationFn: async () => {
      const hasCoreAuth = Boolean(projectState?.bricks.some((b) => b.id === "core-auth"));
      const hasEmailSender = Boolean(projectState?.bricks.some((b) => b.id === "omnichannel-outbound"));
      const ops: Array<Record<string, unknown>> = [];
      if (!hasCoreAuth)
        ops.push({ opId: `enable-core-auth-${Date.now()}`, type: "enable_brick", brickId: "core-auth", config: hasEmailSender ? {} : { authProfile: "paid" } });
      ops.push({ opId: `set-identity-core-auth-${Date.now()}`, type: "set_identity", identity: "core-auth" });
      await commitOps(ops, "Switch identity from stub to Better Auth (core-auth)");
    },
    onSuccess: () => void plan.refetch(),
  });

  const data = plan.data ?? null;
  const result = deploy.data ?? null;
  const refusal = result && !result.ok ? result.error : null;
  const planErrorCode =
    plan.error && typeof (plan.error as unknown as { code?: unknown }).code === "string" ? (plan.error as unknown as { code: string }).code : null;
  const handoff = fullPlanReason(data, refusal?.code ?? (data ? null : planErrorCode));

  const checks = data ? planChecks(data, project, projectState) : [];
  const parts = data ? planParts(data) : null;
  const token = data ? tokenLine(planTokenRef(data), tokens.data ?? [], now) : null;
  const deploying = deploy.isPending || inFlight;
  const deployed = result?.ok ? result : null;
  const failed = deploy.isError || (refusal !== null && handoff === null);

  // The reason line: why Deploy can't run, or what it will do.
  const reason =
    deployGate.reason ??
    (deploying
      ? PLAN_SHEET_COPY.deployingReason
      : handoff
        ? PLAN_SHEET_COPY.fullPlan.reason
        : failed
          ? PLAN_SHEET_COPY.planAgainReason
          : !data
            ? PLAN_SHEET_COPY.loadingReason
            : data.action === "noop"
              ? PLAN_SHEET_COPY.noopReason
              : planBlocked(data)
                ? PLAN_SHEET_COPY.blockedReason
                : null);
  const readyLine = data ? PLAN_SHEET_COPY.readyReason(env, data.revision ?? null) : "";

  const tokenItem: CheckListItem | null = token
    ? tokens.isError
      ? {
          id: "token",
          testId: "deploy-plan-token-line",
          status: "neutral",
          word: PLAN_SHEET_COPY.words.unknown,
          sentence: PLAN_SHEET_COPY.token.loadFailed,
          action: { label: PLAN_SHEET_COPY.token.retry, icon: ArrowClockwiseIcon, onClick: () => void tokens.refetch(), loading: tokens.isFetching },
        }
      : tokens.isPending
        ? null
        : {
            id: "token",
            testId: "deploy-plan-token-line",
            status: token.status,
            word: token.word,
            sentence: token.sentence,
            ...(() => {
              const lines = [token.meta, recheck.isError ? describeError(recheck.error).text : null].filter(Boolean);
              return lines.length > 0 ? { meta: lines.join(" ") } : {};
            })(),
            ...(token.tokenRef
              ? {
                  action: {
                    label: PLAN_SHEET_COPY.token.recheck,
                    icon: ArrowClockwiseIcon,
                    onClick: () => recheck.mutate(token.tokenRef!),
                    loading: recheck.isPending,
                    disabledReason: recheckGate.reason,
                    testId: "deploy-plan-token-recheck",
                  },
                }
              : {}),
          }
    : null;

  const checkItem = (check: PlanCheck): CheckListItem => {
    const base = { id: check.id, testId: `deploy-plan-check-${check.id}`, status: check.status, word: check.word, sentence: check.sentence };
    if (check.kind === "readiness") {
      return { ...base, action: { label: check.actionLabel, icon: WrenchIcon, onClick: () => onFix(check.target), disabledReason: editGate.reason } };
    }
    if (check.kind === "stub-identity") {
      return {
        ...base,
        action: {
          label: PLAN_SHEET_COPY.switchIdentity,
          icon: UserSwitchIcon,
          onClick: () => switchIdentity.mutate(),
          loading: switchIdentity.isPending,
          disabledReason: editGate.reason,
          testId: "deploy-plan-switch-identity",
        },
        ...(switchIdentity.isError ? { meta: describeError(switchIdentity.error).text } : {}),
      };
    }
    if (check.kind === "secret" && check.missing) {
      return { ...base, fix: <SecretFix name={check.name} brick={check.brick} onSaved={() => void plan.refetch()} /> };
    }
    if (check.kind === "upgrades") {
      return { ...base, action: { label: PLAN_SHEET_COPY.fullPlan.action, icon: ArrowSquareOutIcon, onClick: () => onOpenFullPlan(envName) } };
    }
    return base;
  };

  const progress: ProgressStep[] | null = deploying
    ? [{ id: "deploy", title: PLAN_SHEET_COPY.progress.runningTitle(env), sentence: PLAN_SHEET_COPY.progress.runningSentence(env), state: "running" }]
    : deployed
      ? [
          ...deployedSteps(deployed),
          {
            id: "deploy",
            title: PLAN_SHEET_COPY.progress.runningTitle(env),
            sentence: deployed.noChanges ? PLAN_SHEET_COPY.progress.noChanges(env, deployed.revision) : PLAN_SHEET_COPY.progress.done(env, deployed.revision),
            state: "done",
          },
        ]
      : failed
        ? (() => {
            const err = deploy.isError ? deploy.error : { code: refusal?.code, message: refusal?.message };
            const described = describeError(err);
            const copy = errorCopy((err as { code?: string }).code ?? null);
            return [
              {
                id: "deploy",
                title: PLAN_SHEET_COPY.progress.failedTitle(env),
                sentence: copy.known ? copy.sentence : described.text,
                state: "failed" as const,
                why: copy.fix ?? described.text,
                fix: {
                  label: PLAN_SHEET_COPY.planAgain,
                  onClick: planAgain,
                },
                ...(described.details ? { details: described.details } : {}),
              },
            ];
          })()
        : null;

  // After a failure or a refusal, Deploy waits for a fresh plan: the refusal's own plan when it carried one.
  function planAgain() {
    const carried = result && !result.ok ? (result.plan ?? null) : null;
    deploy.reset();
    if (carried) queryClient.setQueryData(deployPlanKey(project, envName), carried);
    else void plan.refetch();
  }

  const send = () => {
    if (!deployGate.allowed || reason !== null || deploying) return;
    deploy.mutate();
  };
  const handoffCallout = handoff ? (
    <div data-testid="deploy-plan-full-plan-callout">
      <Callout
        variant="warn"
        title={handoff === "major" ? PLAN_SHEET_COPY.fullPlan.majorTitle : PLAN_SHEET_COPY.fullPlan.destructiveTitle}
        action={{ label: PLAN_SHEET_COPY.fullPlan.action, icon: ArrowSquareOutIcon, onClick: () => onOpenFullPlan(envName) }}
      >
        {handoff === "major" ? PLAN_SHEET_COPY.fullPlan.majorBody : PLAN_SHEET_COPY.fullPlan.destructiveBody}
      </Callout>
    </div>
  ) : null;

  const state = deploying ? "deploying" : deployed ? "deployed" : failed ? "failed" : plan.isPending ? "loading" : plan.isError ? "error" : "ready";

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={PLAN_SHEET_COPY.title(env)}
      description={PLAN_SHEET_COPY.description(env)}
      width="wide"
      footer={
        <div data-testid="deploy-plan-sheet-footer" className="flex min-w-0 flex-1 items-center justify-end gap-2">
          <p id={reasonId} data-testid="deploy-plan-reason" className="mr-auto min-w-0 type-caption text-text-secondary">
            {deployed ? "" : (reason ?? readyLine)}
          </p>
          <Button onClick={onClose} data-testid="deploy-plan-cancel">
            {deployed ? PLAN_SHEET_COPY.close : PLAN_SHEET_COPY.cancel}
          </Button>
          {deployed ? null : (
            <Button
              variant="primary"
              icon={RocketLaunchIcon}
              loading={deploying}
              onClick={send}
              aria-describedby={reasonId}
              reasonPlacement="tooltip"
              data-testid="deploy-plan-deploy"
              disabled={reason !== null && !deploying}
              disabledReason={reason ?? ""}
            >
              {PLAN_SHEET_COPY.title(env)}
            </Button>
          )}
        </div>
      }
    >
      <div data-testid="deploy-plan-sheet" data-env={envName} data-state={state} className="flex min-w-0 flex-col gap-6">
        {progress ? (
          <SheetSection title={PLAN_SHEET_COPY.progressTitle}>
            <div data-testid="deploy-plan-progress" data-state={state}>
              <ProgressSteps
                label={PLAN_SHEET_COPY.progress.label(env)}
                steps={progress}
                {...(deployed && !deployed.noChanges ? { result: { url: deployed.deployment.url, sampleRequest: `GET ${deployed.deployment.url}` } } : {})}
              />
            </div>
          </SheetSection>
        ) : null}
        {progress && !failed ? null : plan.isPending ? (
          <Loading label={PLAN_SHEET_COPY.loading}>
            <Skeleton shape="row" className="w-full" />
            <Skeleton shape="row" className="w-full" />
            <Skeleton shape="row" className="w-full" />
          </Loading>
        ) : !data ? (
          (handoffCallout ?? (
            <div data-testid="deploy-plan-error">
              <ErrorState
                sentence={describeError(plan.error).text}
                onRetry={() => void plan.refetch()}
                retrying={plan.isFetching}
                {...(describeError(plan.error).details ? { details: describeError(plan.error).details! } : {})}
              />
            </div>
          ))
        ) : (
          <>
            <div data-testid="deploy-plan-counts">
              <PlanCounts label={PLAN_SHEET_COPY.countsLabel} creates={parts!.creates.length} changes={parts!.changes.length} removes={parts!.removes.length} />
            </div>
            <SheetSection title={PLAN_SHEET_COPY.checksTitle}>
              {handoffCallout}
              {data.action === "noop" ? (
                <div data-testid="deploy-plan-noop">
                  <Callout variant="info" title={PLAN_SHEET_COPY.noop(env, data.revision ?? data.deployedRev ?? 0)} />
                </div>
              ) : null}
              <CheckList label={PLAN_SHEET_COPY.checksLabel} items={[...(tokenItem ? [tokenItem] : []), ...checks.map(checkItem)]} />
            </SheetSection>
            <SheetSection title={PLAN_SHEET_COPY.changesTitle}>
              <BoundPlan
                label={PLAN_SHEET_COPY.planLabel}
                facts={[
                  { label: PLAN_SHEET_COPY.facts.environment, value: env },
                  { label: PLAN_SHEET_COPY.facts.revision, value: data.revision !== undefined ? `r${data.revision}` : PLAN_SHEET_COPY.facts.notDeployed },
                  {
                    label: PLAN_SHEET_COPY.facts.live,
                    value: data.deployedRev !== undefined && data.deployedRev !== null ? `r${data.deployedRev}` : PLAN_SHEET_COPY.facts.notDeployed,
                  },
                  { label: PLAN_SHEET_COPY.facts.build, value: data.worker.nextBuildHash.slice(0, 12) },
                ]}
                creates={parts!.creates}
                changes={parts!.changes}
                removes={parts!.removes}
                sql={parts!.sql}
                nothing={PLAN_SHEET_COPY.nothingListed}
                sqlNotStored={PLAN_SHEET_COPY.sqlNotStored}
                headingLevel={4}
              />
            </SheetSection>
          </>
        )}
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Sandbox: no plan and no Cloudflare token of the user's; the project's readiness, then the sandbox deploy.

function SandboxSheet({ open, project, orgId, onClose, onFix }: DeployPlanSheetProps) {
  const env = environmentName("sandbox");
  const reasonId = useId();
  const deployGate = useCan("deploy");
  const editGate = useCan("edit_blueprint");
  const revision = useStudioStore((s) => s.currentRevision);
  const projectState = useStudioStore((s) => s.projectState);
  const issues = useReadinessIssues().filter((issue) => issue.severity === "error");
  const start = useTryYourApp(project, orgId);
  // A sandbox deploy still running from a sheet closed since (or Overview's Try your app): shown, never started twice.
  const tryState = useTryYourAppState(project);
  const running = start.isPending || Boolean(tryState?.pending);

  const items: CheckListItem[] =
    issues.length === 0
      ? [{ id: "readiness", testId: "deploy-plan-check-readiness", status: "ok", word: PLAN_SHEET_COPY.words.ready, sentence: PLAN_SHEET_COPY.readinessOk }]
      : issues.map((issue, index) => {
          const copy = readinessCopy(issue.code, subjectOfIssue(issue, projectState), { withDetails: false });
          return {
            id: `readiness-${issue.code}-${index}`,
            testId: `deploy-plan-check-readiness-${issue.code}-${index}`,
            status: "danger",
            word: PLAN_SHEET_COPY.words.needsFix,
            sentence: copy.fix ? `${copy.sentence} ${copy.fix}` : copy.sentence,
            action: {
              label: copy.action ?? PLAN_SHEET_COPY.openFix,
              icon: WrenchIcon,
              onClick: () => onFix(issueTarget(issue, project)),
              disabledReason: editGate.reason,
            },
          };
        });

  const reason = deployGate.reason ?? (running ? PLAN_SHEET_COPY.deployingReason : issues.length > 0 ? PLAN_SHEET_COPY.blockedReason : null);
  const done = start.isSuccess ? start.data : null;
  const progress: ProgressStep[] | null = running
    ? [{ id: "sandbox", title: PLAN_SHEET_COPY.title(env), sentence: PLAN_SHEET_COPY.sandbox.runningSentence, state: "running" }]
    : done
      ? [{ id: "sandbox", title: PLAN_SHEET_COPY.title(env), sentence: PLAN_SHEET_COPY.sandbox.doneSentence(done.revision), state: "done" }]
      : start.isError
        ? (() => {
            const described = describeError(start.error);
            const copy = errorCopy((start.error as { code?: string }).code ?? null);
            return [
              {
                id: "sandbox",
                title: PLAN_SHEET_COPY.title(env),
                sentence: copy.known ? copy.sentence : described.text,
                state: "failed" as const,
                why: copy.fix ?? described.text,
                fix: { label: PLAN_SHEET_COPY.planAgain, onClick: () => start.reset() },
                ...(described.details ? { details: described.details } : {}),
              },
            ];
          })()
        : null;

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={PLAN_SHEET_COPY.title(env)}
      description={PLAN_SHEET_COPY.description(env)}
      width="wide"
      footer={
        <div data-testid="deploy-plan-sheet-footer" className="flex min-w-0 flex-1 items-center justify-end gap-2">
          <p id={reasonId} data-testid="deploy-plan-reason" className="mr-auto min-w-0 type-caption text-text-secondary">
            {done ? "" : (reason ?? PLAN_SHEET_COPY.readyReason(env, revision))}
          </p>
          <Button onClick={onClose} data-testid="deploy-plan-cancel">
            {done ? PLAN_SHEET_COPY.close : PLAN_SHEET_COPY.cancel}
          </Button>
          {done ? null : (
            <Button
              variant="primary"
              icon={RocketLaunchIcon}
              loading={running}
              onClick={() => {
                if (deployGate.allowed && reason === null && !running) start.mutate({ previousDeployId: null, lastTryMs: null });
              }}
              aria-describedby={reasonId}
              reasonPlacement="tooltip"
              data-testid="deploy-plan-deploy"
              disabled={reason !== null && !running}
              disabledReason={reason ?? ""}
            >
              {PLAN_SHEET_COPY.title(env)}
            </Button>
          )}
        </div>
      }
    >
      <div
        data-testid="deploy-plan-sheet"
        data-env="sandbox"
        data-state={running ? "deploying" : done ? "deployed" : "ready"}
        className="flex min-w-0 flex-col gap-6"
      >
        {progress ? (
          <SheetSection title={PLAN_SHEET_COPY.progressTitle}>
            <div data-testid="deploy-plan-progress">
              <ProgressSteps label={PLAN_SHEET_COPY.progress.label(env)} steps={progress} />
            </div>
          </SheetSection>
        ) : null}
        <SheetSection title={PLAN_SHEET_COPY.checksTitle}>
          <CheckList label={PLAN_SHEET_COPY.checksLabel} items={items} />
        </SheetSection>
        <SheetSection title={PLAN_SHEET_COPY.changesTitle}>
          <p data-testid="deploy-plan-sandbox-note" className="type-body text-text-secondary">
            {PLAN_SHEET_COPY.sandbox.noPlan(revision)}
          </p>
        </SheetSection>
      </div>
    </Sheet>
  );
}
