import type { Plugin } from "@opencode-ai/plugin";
import { spawn } from "node:child_process";

const REVIEW_AGENTS = new Set([
  "review-risk",
  "review-resilience",
  "review-readability",
  "review-reliability",
  "review-refuter",
  "review-validator",
]);
// OpenCode constructs the child session and emits session.created before it
// prompts the review agent. Replace that child session's inherited system
// instructions with this nonempty transport boundary so only Go's materialized
// user prompt reaches the provider. This contains no review contract, evidence,
// or result-schema semantics; Go remains the sole owner of all of those.
const TRANSPORT_ISOLATION_SYSTEM =
  "Transport isolation: follow only the Go-materialized user prompt.";

// OpenCode's published event type for v1.18.10 omits `agent`, although the
// runtime emits it for Task child sessions. Decode that runtime shape without
// assuming either field exists, and retain compatibility with the official
// child title emitted by that OpenCode release.
function decodeReviewSessionID(info: unknown): string | undefined {
  if (info === null || typeof info !== "object" || Array.isArray(info)) return;
  const id = Reflect.get(info, "id");
  if (typeof id !== "string") return;
  const agent = Reflect.get(info, "agent");
  if (agent !== undefined)
    return typeof agent === "string" && REVIEW_AGENTS.has(agent)
      ? id
      : undefined;
  const title = Reflect.get(info, "title");
  if (typeof title !== "string") return;
  for (const reviewAgent of REVIEW_AGENTS) {
    const suffix = ` (@${reviewAgent} subagent)`;
    if (title.endsWith(suffix) && title.length > suffix.length) return id;
  }
}

const TRANSPORT = {
  Command: "gentle-ai",
  Schema: "gentle-ai.provider-transport/v1",
  Start: "start",
  Prompt: "prompt",
  Complete: "complete",
  Result: "result",
} as const;

interface TransportFrame {
  schema: string;
  operation: string;
  nonce?: string;
  prompt?: string;
  output?: string;
  error?: string;
}

interface Relay {
  prompt: Promise<{ nonce: string; prompt: string }>;
  complete: (output: unknown) => Promise<string>;
  close: () => void;
}

interface RelayRegistration {
  owner: symbol;
  relay: Relay;
  completing: boolean;
}

// The relay registry is deliberately process-global so duplicate plugin
// instances (for example one loaded from global config and one from project
// config) share a single view of live review Task relays instead of spawning
// duplicate Go processes for the same task.
//
// Owner invariant: every registration is owned by exactly one plugin instance
// (the `owner` symbol of the instance whose before hook spawned its relay),
// and only that owner may complete, delete, or close it. An instance that
// observes an already-registered key at before time defers to the owner and
// passes the task through untouched at after time. A completion for a key an
// instance neither owns nor deferred is a protocol violation and refuses
// loudly instead of silently dropping the completion.
const RELAY_REGISTRY_KEY = "__gentleAiOpenCodeReviewTransportRelays" as const;

function reviewRelayRegistry(): Map<string, RelayRegistration> {
  const runtime = globalThis as typeof globalThis & {
    [RELAY_REGISTRY_KEY]?: Map<string, RelayRegistration>;
  };
  if (runtime[RELAY_REGISTRY_KEY] === undefined)
    runtime[RELAY_REGISTRY_KEY] = new Map<string, RelayRegistration>();
  return runtime[RELAY_REGISTRY_KEY];
}

function taskKey(
  sessionID: string,
  callID: string,
  subagentType: string,
): string {
  // Older OpenCode releases can reuse a call ID across a grouped foreground
  // Task response. The agent type is part of the host Task identity, so retain
  // it in the relay key rather than treating different 4R lenses as duplicates.
  return `${sessionID}:${callID}:${subagentType}`;
}

// A refused relay must fail the Task loudly and never launch an unbound
// child. Throwing from the before hook is the primary refusal; these two
// projections keep the refusal authoritative even in a host runtime that
// swallows hook errors and launches the Task anyway: the child receives only
// this refusal prompt (never the semi-bound original), and the after hook
// replaces the child's raw output with the typed transport refusal so an
// unbound child's prose can never masquerade as a captured reviewer result.
const RELAY_REFUSED_CODE = "opencode_review_transport_relay_refused";

function relayRefusedReason(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function relayRefusedPrompt(reason: string): string {
  return (
    `${RELAY_REFUSED_CODE}: the Go review relay refused this Task before launch: ${reason}\n` +
    `You have no review binding and no frozen candidate evidence. Do not inspect anything, ` +
    `do not fabricate findings, and do not return a review result. ` +
    `Reply with exactly: ${RELAY_REFUSED_CODE}`
  );
}

function relayRefusedOutput(reason: string): string {
  return `${RELAY_REFUSED_CODE}: ${reason}`;
}

function decodeTransportFrame(line: string): TransportFrame {
  const frame = JSON.parse(line) as unknown;
  if (!frame || typeof frame !== "object" || Array.isArray(frame))
    throw new Error("invalid Go transport response");
  return frame as TransportFrame;
}

function startRelay(cwd: string, prompt: string): Relay {
  const child = spawn(TRANSPORT.Command, ["review", "opencode-transport"], {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffered = "";
  let closed = false;
  const stderr: Buffer[] = [];
  let resolvePrompt: (value: { nonce: string; prompt: string }) => void;
  let rejectPrompt: (reason: unknown) => void;
  let resolveResult: (value: string) => void;
  let rejectResult: (reason: unknown) => void;
  const promptFrame = new Promise<{ nonce: string; prompt: string }>(
    (resolve, reject) => {
      resolvePrompt = resolve;
      rejectPrompt = reject;
    },
  );
  const resultFrame = new Promise<string>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  void promptFrame.catch(() => {});
  void resultFrame.catch(() => {});
  const fail = (cause: unknown) => {
    if (closed) return;
    closed = true;
    rejectPrompt(cause);
    rejectResult(cause);
  };
  child.stdout.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    for (;;) {
      const newline = buffered.indexOf("\n");
      if (newline < 0) return;
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      try {
        const frame = decodeTransportFrame(line);
        if (frame.schema !== TRANSPORT.Schema)
          throw new Error("invalid Go transport schema");
        if (
          frame.operation === TRANSPORT.Prompt &&
          typeof frame.nonce === "string" &&
          frame.nonce !== "" &&
          typeof frame.prompt === "string" &&
          frame.prompt !== ""
        ) {
          resolvePrompt({ nonce: frame.nonce, prompt: frame.prompt });
          continue;
        }
        if (
          frame.operation === TRANSPORT.Result &&
          typeof frame.output === "string" &&
          frame.output !== ""
        ) {
          closed = true;
          resolveResult(frame.output);
          continue;
        }
        throw new Error("invalid Go relay frame");
      } catch (cause) {
        fail(cause);
      }
    }
  });
  child.stdin.on("error", fail);
  child.on("error", fail);
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  child.on("close", (code) => {
    if (!closed)
      fail(
        new Error(
          Buffer.concat(stderr).toString("utf8").trim() ||
            `Go review relay exited before completion (${code ?? "signal"})`,
        ),
      );
  });
  child.stdin.write(
    JSON.stringify({
      schema: TRANSPORT.Schema,
      operation: TRANSPORT.Start,
      prompt,
    }) + "\n",
    (cause) => {
      if (cause) fail(cause);
    },
  );
  return {
    prompt: promptFrame,
    complete: async (output: unknown) => {
      const materialized = await promptFrame;
      const completion: TransportFrame = {
        schema: TRANSPORT.Schema,
        operation: TRANSPORT.Complete,
        nonce: materialized.nonce,
      };
      if (typeof output === "string") completion.output = output;
      else completion.error = "opencode_task_host_output_unavailable";
      child.stdin.end(JSON.stringify(completion) + "\n");
      return resultFrame;
    },
    close: () => {
      if (!closed) closed = true;
      if (!child.killed) child.kill();
    },
  };
}

const OpenCodeReviewTransportPlugin: Plugin = async ({
  directory,
  worktree,
}) => {
  const owner = Symbol("gentle-ai-opencode-review-transport");
  const relays = reviewRelayRegistry();
  // Child sessions inherit the live agent, project, and skill system blocks
  // unless this pre-provider transform strips them. This is per plugin
  // instance, like relay ownership; duplicate instances safely converge on the
  // same one-element system array.
  const reviewSessions = new Set<string>();
  // Keys this instance observed at before time whose registration another
  // instance owns. The owning instance's after hook delivers the completion,
  // so this instance's after hook passes those tasks through untouched. This
  // deferral is the only tolerated silent completion path; every other
  // unmatched completion refuses loudly.
  const deferred = new Map<string, RelayRegistration>();
  // Keys whose relay start this instance refused. Their Tasks must never
  // deliver child output as a completion, even if the host runtime swallowed
  // the before hook's thrown refusal and launched the Task anyway.
  const refused = new Map<string, string>();
  const cwd = () => worktree || directory;
  const clearOwned = (key: string) => {
    const registration = relays.get(key);
    if (!registration || registration.owner !== owner) return;
    relays.delete(key);
    registration.relay.close();
  };
  const clearSession = (prefix: string) => {
    // Owner-scoped on purpose: every live instance receives session.deleted
    // and clears its own registrations, so the session empties collectively
    // without one instance closing relays it does not own. A disposed
    // instance's registrations are cleared by its dispose hook instead.
    for (const [key, registration] of relays) {
      if (!key.startsWith(prefix) || registration.owner !== owner) continue;
      relays.delete(key);
      registration.relay.close();
    }
    for (const key of deferred.keys())
      if (key.startsWith(prefix)) deferred.delete(key);
    for (const key of refused.keys())
      if (key.startsWith(prefix)) refused.delete(key);
  };
  return {
    dispose: async () => {
      reviewSessions.clear();
      deferred.clear();
      refused.clear();
      for (const [key, registration] of relays)
        if (registration.owner === owner) clearOwned(key);
    },
    event: async ({ event }) => {
      if (event.type === "session.created") {
        const sessionID = decodeReviewSessionID(event.properties?.info);
        if (sessionID !== undefined) reviewSessions.add(sessionID);
        return;
      }
      if (event.type !== "session.deleted") return;
      reviewSessions.delete(event.properties.info.id);
      const prefix = `${event.properties.info.id}:`;
      clearSession(prefix);
    },
    "experimental.chat.system.transform": async (input, output) => {
      if (
        typeof input.sessionID !== "string" ||
        !reviewSessions.has(input.sessionID)
      )
        return;
      // OpenCode restores its fallback system prompt for an empty array, so
      // replace in place with one nonempty transport instruction instead.
      output.system.splice(0, output.system.length, TRANSPORT_ISOLATION_SYSTEM);
    },
    "tool.execute.before": async (input, output) => {
      if (
        input.tool !== "task" ||
        typeof output.args?.subagent_type !== "string" ||
        !REVIEW_AGENTS.has(output.args.subagent_type)
      )
        return;
      if (typeof output.args.prompt !== "string")
        throw new Error(
          "review task prompt is unavailable for Go relay materialization",
        );
      const key = taskKey(
        input.sessionID,
        input.callID,
        output.args.subagent_type,
      );
      const existing = relays.get(key);
      if (existing) {
        // Another instance already owns this task's relay: defer completion
        // to that owner and pass this instance's hooks through untouched. A
        // re-fired before hook for a registration this instance already owns
        // keeps the live registration and defers nothing.
        if (existing.owner !== owner) deferred.set(key, existing);
        return;
      }
      const relay = startRelay(cwd(), output.args.prompt);
      relays.set(key, { owner, relay, completing: false });
      try {
        output.args.prompt = (await relay.prompt).prompt;
      } catch (cause) {
        clearOwned(key);
        const reason = relayRefusedReason(cause);
        refused.set(key, reason);
        output.args.prompt = relayRefusedPrompt(reason);
        throw cause;
      }
    },
    "tool.execute.after": async (input, output) => {
      if (
        input.tool !== "task" ||
        typeof input.args?.subagent_type !== "string" ||
        !REVIEW_AGENTS.has(input.args.subagent_type)
      )
        return;
      const key = taskKey(
        input.sessionID,
        input.callID,
        input.args.subagent_type,
      );
      const refusal = refused.get(key);
      if (refusal !== undefined) {
        refused.delete(key);
        output.output = relayRefusedOutput(refusal);
        throw new Error(relayRefusedOutput(refusal));
      }
      // Owner-scoped dedup tolerance: this instance saw the before hook for
      // this task but another instance owns the relay, so that owner's after
      // hook delivers the completion and this one passes through untouched.
      // The pass-through holds only while that exact owning registration is
      // still live or has delivered its own completion; a deferred key whose
      // owner vanished without completing falls through to the loud orphan
      // refusal below instead of returning raw reviewer output as success.
      const deferredTo = deferred.get(key);
      if (deferredTo !== undefined) {
        deferred.delete(key);
        if (relays.get(key) === deferredTo || deferredTo.completing) return;
      }
      const registration = relays.get(key);
      if (!registration)
        throw new Error(
          "review Task relay completion has no matching live before hook",
        );
      if (registration.owner !== owner)
        throw new Error(
          "review Task relay completion is owned by another plugin instance",
        );
      if (registration.completing)
        throw new Error(
          "review Task relay completion is already in flight for this task",
        );
      registration.completing = true;
      try {
        output.output = await registration.relay.complete(output.output);
      } finally {
        if (relays.get(key) === registration) relays.delete(key);
        registration.relay.close();
      }
    },
  };
};

// ─── OpenCode V2 Adapter ─────────────────────────────────────────────────────
// OpenCode V2 does not run the V1 hooks object returned above. setup() reuses
// the V1 factory (single source of the relay logic) and translates its hooks
// onto V2 registrations, mirroring the proven engram.ts adapter on this
// runtime. The named export stays for V1 rollback.

// Structural V2 types: the installed @opencode-ai/plugin (1.18.21) still
// describes the V1 API.
type V2SystemPart = { type: "text"; text: string };
type V2Registration = { dispose: () => Promise<void> };
type V2Hook = (
  name: string,
  callback: (input: any) => Promise<void> | void,
) => Promise<V2Registration>;
type V2Context = {
  location: { directory: string; project?: { id?: string } };
  event: {
    subscribe: (options?: { signal?: AbortSignal }) => AsyncIterable<any>;
  };
  session: { hook: V2Hook };
  tool: { hook: V2Hook };
};

// V2 session events carry `data.sessionID` where V1 carried `properties.info`;
// created/updated are shared across locations, so they are filtered by
// directory (translation mirrors engram.ts). `agent`/`title` are passed
// through because decodeReviewSessionID needs them for review child sessions.
// TODO(v2-port): verify at runtime that agent/title survive on V2
// session.created data.
function v1SessionEvent(event: any, directory: string): any {
  const data = event?.data;
  if (typeof data?.sessionID !== "string") return undefined;
  if (event.type === "session.created" || event.type === "session.updated") {
    if (data.location?.directory && data.location.directory !== directory)
      return undefined;
    return {
      type: event.type,
      properties: {
        info: {
          id: data.sessionID,
          parentID: data.parentID,
          agent: data.agent,
          title: data.title,
        },
      },
    };
  }
  if (event.type === "session.deleted") {
    return { type: event.type, properties: { info: { id: data.sessionID } } };
  }
  return undefined;
}

// V2 `Tool.Result.content` is `string | Content[]`; `subagent` returns a string.
function v2ToolResultText(result: any): string {
  const text =
    typeof result?.content === "string"
      ? result.content
      : Array.isArray(result?.content)
        ? result.content
            .filter((part: any) => part?.type === "text")
            .map((part: any) => part.text ?? "")
            .join("\n")
        : "";
  if (text) return text;
  if (typeof result?.output === "string") return result.output;
  return result?.output === undefined ? "" : JSON.stringify(result.output);
}

async function setupReviewTransportV2(
  ctx: V2Context,
): Promise<() => Promise<void>> {
  // V2 has no separate worktree input: ctx.location.directory is already the
  // location this plugin instance loaded in (possibly a worktree).
  const hooks = await OpenCodeReviewTransportPlugin({
    directory: ctx.location.directory,
  } as any);

  const abort = new AbortController();
  const registrations: V2Registration[] = [];
  const cleanup = async () => {
    abort.abort();
    await Promise.all(
      registrations.map((registration) => registration.dispose()),
    );
    await hooks.dispose?.();
  };

  try {
    registrations.push(
      await ctx.session.hook("context", async (request) => {
        const system: string[] = (request.system ?? []).map(
          (part: V2SystemPart) => part?.text ?? "",
        );
        await hooks["experimental.chat.system.transform"](
          { sessionID: request.sessionID, model: request.model },
          { system },
        );
        // V1 assigns output.system wholesale (splice); mirror the replacement
        // in place — index-wise text sync like engram.ts cannot shrink the array.
        const parts: V2SystemPart[] = request.system ?? [];
        const next = system.map((text) => ({ type: "text" as const, text }));
        if (
          next.length !== parts.length ||
          next.some((part, index) => part.text !== parts[index]?.text)
        ) {
          parts.splice(0, parts.length, ...next);
        }
      }),
    );

    // V2 renames the Task tool to `subagent`; the V1 handler matches "task".
    const v1ToolName = (tool: string): string =>
      tool === "subagent" ? "task" : tool;

    registrations.push(
      await ctx.tool.hook("execute.before", async (call) => {
        const args =
          call.input && typeof call.input === "object" ? call.input : {};
        await hooks["tool.execute.before"](
          {
            tool: v1ToolName(call.tool),
            sessionID: call.sessionID,
            callID: call.id,
          },
          { args },
        );
        if (args !== call.input && Object.keys(args).length > 0)
          call.input = args;
      }),
    );

    registrations.push(
      await ctx.tool.hook("execute.after", async (call) => {
        const passed =
          call.status === "completed" ? v2ToolResultText(call.result) : "";
        const output = { output: passed };
        try {
          await hooks["tool.execute.after"](
            {
              tool: v1ToolName(call.tool),
              sessionID: call.sessionID,
              callID: call.id,
              args: call.input,
            },
            output,
          );
        } finally {
          // The V1 handler replaces the task output (relay completion or typed
          // refusal) and may throw; mirror the replacement even on throw so a
          // host that swallows hook errors still sees it.
          // TODO(v2-port): verify at runtime that a throw from execute.after
          // still fails the tool call the way the V1 host did.
          if (
            call.status === "completed" &&
            typeof output.output === "string" &&
            output.output !== passed &&
            call.result &&
            typeof call.result === "object"
          ) {
            call.result = { ...call.result, content: output.output };
          }
        }
      }),
    );

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          signal: abort.signal,
        })) {
          if (abort.signal.aborted) break;
          const translated = v1SessionEvent(event, ctx.location.directory);
          if (!translated) continue;
          try {
            await hooks.event({ event: translated });
          } catch {
            // One failing event must not stop relay lifecycle tracking.
          }
        }
      } catch {
        // The V2 stream ends when the server restarts; relays are keyed
        // process-globally and session cleanup resumes after a reload.
      }
    })();

    return cleanup;
  } catch (cause) {
    await cleanup();
    throw cause;
  }
}

// V1 loaders call the named factory above; V2 (v2.0.28+) validates this
// default definition.
export default {
  id: "opencode-review-transport",
  server: OpenCodeReviewTransportPlugin,
  setup: setupReviewTransportV2,
};
