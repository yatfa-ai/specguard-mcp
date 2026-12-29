import {
  DEFAULT_ENDPOINT_VARIABLE,
  requireAgentApiConfig,
  requireApiConfig,
  requireEndpointApiConfig,
  requireUserApiConfig,
  requireUserOrAgentApiConfig,
  type ApiConfig,
  type Config,
  type CredentialledApiConfig,
} from "../config.js";
import { ApiError, ConfigError } from "../errors.js";

/**
 * The SpecGuard HTTP client — a Bearer key and a path, and nothing else.
 *
 * Authorization is enforced by the deployment (`Api::BaseController`), never
 * here: this carries the operator's key and reports what came back. The bridge
 * adds no credentials of its own and makes no access decisions, so there is no
 * second place for the permission model to be got wrong.
 *
 * The key is PRESENT-CONDITIONAL since SPGD-1200: every credentialled helper
 * binds one and it rides every request as before, while a credential-free ask
 * (`requireEndpointApiConfig` — the unauthenticated `/version`, and since
 * SPGD-1331 the schema mirror beside it) presents NO
 * `Authorization` header at all rather than `Bearer ` with nothing after it.
 */
export async function getJson(
  api: ApiConfig,
  path: string,
  query: Record<string, string | undefined>,
  fetchImpl: typeof globalThis.fetch,
): Promise<unknown> {
  const url = new URL(`${api.endpoint}${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }

  return requestJson(url, api, fetchImpl, { method: "GET" });
}

/**
 * `GET` that hands back the RAW BODY TEXT — the read half of `deleteJson`'s
 * argument, for a route whose bytes are the answer.
 *
 * `requestJson` JSON-parses every 2xx it sees and, when that parse fails,
 * throws a sentence telling the operator to check that the endpoint points at
 * a SpecGuard deployment "and not, say, a proxy or login page". That is the
 * right diagnosis for a body that should have been JSON and was not; it is the
 * WRONG one for a caller whose contract is the bytes themselves, because it
 * names a cause (misconfigured endpoint) that the correct response in hand
 * refutes. `deleteJson` already carries this shape for its own reason — its
 * `204` has no body at all — and the argument generalises: what a SUCCESS body
 * is for differs per caller, while the status check and the "reached and
 * refused" hand-off to `describeFailure` do not.
 *
 * So this shares through `requestText` — the one total deadline, the abort,
 * the reached-and-stopped vs could-not-reach split, and every crafted status
 * sentence — and differs from `getJson` in exactly one thing: it returns what
 * came back instead of what it parsed. A caller that wants a parsed value
 * parses it, and owns the diagnosis for its own body, which is the only place
 * that diagnosis can be correct.
 */
export async function getText(
  api: ApiConfig,
  path: string,
  fetchImpl: typeof globalThis.fetch,
): Promise<string> {
  return requestText(new URL(`${api.endpoint}${path}`), api, fetchImpl, { method: "GET" });
}

/**
 * `POST` with a JSON body — the write half of the transport, and deliberately
 * the SAME function underneath.
 *
 * It shares `fetchWithTimeout` rather than standing beside it. The one-total-
 * budget deadline, the explicit race, the `unref`'d timer, the abort and the
 * "reached and stopped" vs "could not reach" split are the expensive part of
 * this module and every argument for them is written above them — none of it is
 * about the verb. A second transport re-deriving them is how the two come to
 * disagree about what `SPECGUARD_TIMEOUT_MS` bounds, and the write path is the
 * one where a call that never returns costs the most: the agent has already
 * committed to a registration by the time it hangs.
 *
 * The body is serialized HERE rather than taken as a string, so no caller can
 * send a body whose `Content-Type` says JSON and whose bytes are not.
 */
export async function postJson(
  api: ApiConfig,
  path: string,
  body: Record<string, unknown>,
  fetchImpl: typeof globalThis.fetch,
): Promise<unknown> {
  return requestJson(new URL(`${api.endpoint}${path}`), api, fetchImpl, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * `PATCH` with a JSON body — the mutating-without-replacing half of the
 * transport, and deliberately the SAME function underneath `postJson`, for the
 * reason that header states: everything expensive about this module is about
 * the deadline, not the verb.
 *
 * Routed through `requestJson` rather than `deleteJson`'s raw-body handling,
 * because every PATCH this surface serves answers `200` WITH a JSON body —
 * `requestJson`'s parse is correct here, and re-deriving success handling would
 * be a third copy of the one status check.
 */
export async function patchJson(
  api: ApiConfig,
  path: string,
  body: Record<string, unknown>,
  fetchImpl: typeof globalThis.fetch,
): Promise<unknown> {
  return requestJson(new URL(`${api.endpoint}${path}`), api, fetchImpl, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

/**
 * `DELETE` — the destructive half of the transport, and deliberately the SAME
 * function underneath `postJson` rather than beside it, for the reason
 * `postJson`'s header states: everything expensive about this module is about
 * the deadline, not the verb.
 *
 * Returns the RAW BODY TEXT rather than a parsed value, because the endpoints
 * this serves answer `204` with NO body at all — the one response in the `sgu_`
 * surface that is deliberately not JSON. `requestJson` JSON-parses every 2xx it
 * sees, so routing a `204` through it would turn a successful delete into
 * "answered 204 but the body was not JSON" — the trap this verb specifically
 * introduces, and the reason the DELETE path has its own success handling
 * instead of sharing `requestJson`'s. The status check and the
 * "reached and refused" hand-off to `describeFailure` are still shared through
 * `requestText`: only what happens to a SUCCESS body differs.
 */
export async function deleteJson(
  api: ApiConfig,
  path: string,
  fetchImpl: typeof globalThis.fetch,
): Promise<string> {
  return requestText(new URL(`${api.endpoint}${path}`), api, fetchImpl, { method: "DELETE" });
}

/**
 * `DELETE` that answers with a JSON body — the destructive verb's one non-empty
 * answer, routed through `requestJson` rather than `deleteJson`'s raw-body
 * handling.
 *
 * Every DELETE this surface served until now answered `204` with NO body — the
 * reason `deleteJson` exists and returns raw text. The agent-key revoke
 * (`DELETE /api/v1/repositories/:repository_id/agent_keys/:id`) answers `200`
 * WITH a JSON disclosure body: the platform's substitute for the confirm dialog
 * the web face shows, naming the full stored set the cut just landed on. The
 * body is the point of the response, so this verb parses it — and re-deriving
 * the status check and the not-JSON diagnosis here would be a third copy of the
 * one check `requestJson` owns, which is exactly the argument `patchJson`'s
 * header makes for its own 200-with-body case. `deleteJson` stays exported and
 * byte-unchanged for the endpoints that legitimately answer empty.
 */
export async function deleteJsonObject(
  api: ApiConfig,
  path: string,
  fetchImpl: typeof globalThis.fetch,
): Promise<Record<string, unknown>> {
  return asJsonObject(
    await requestJson(new URL(`${api.endpoint}${path}`), api, fetchImpl, { method: "DELETE" }),
  );
}

/**
 * `postJson`, narrowed exactly as `getJsonObject` narrows `getJson`.
 *
 * The write path needs the same guard for the same reason, and the reason is not
 * about reading: `ToolResult.structured` is a `Record<string, unknown>`, so a
 * body that is an array or a bare scalar is not something a tool can pass
 * through whichever verb fetched it. Shipping only the raw `postJson` would
 * leave the first write tool to re-type the three-clause check and its sentence
 * — which is precisely the duplication `getJsonObject`'s header says no tool
 * should have to repeat.
 *
 * The pair is mirrored rather than collapsed for the reason the read pair is:
 * `postJson` stays exported un-narrowed for an endpoint that legitimately
 * answers with an array.
 */
export async function postJsonObject(
  api: ApiConfig,
  path: string,
  body: Record<string, unknown>,
  fetchImpl: typeof globalThis.fetch,
): Promise<Record<string, unknown>> {
  return asJsonObject(await postJson(api, path, body, fetchImpl));
}

/**
 * `patchJson`, narrowed exactly as `postJsonObject` narrows `postJson` — same
 * guard, same sentence, same reason: `ToolResult.structured` is a
 * `Record<string, unknown>`, so no tool should re-type the three-clause check
 * on this verb either.
 */
export async function patchJsonObject(
  api: ApiConfig,
  path: string,
  body: Record<string, unknown>,
  fetchImpl: typeof globalThis.fetch,
): Promise<Record<string, unknown>> {
  return asJsonObject(await patchJson(api, path, body, fetchImpl));
}

/**
 * Everything both verbs do with a response, in one place.
 *
 * Extracted when the write path landed rather than copied into it: the status
 * check, the "reached and refused" hand-off to `describeFailure` and the
 * not-JSON sentence are identical for a `GET` and a `POST`, and the not-JSON
 * sentence in particular is a diagnosis an operator acts on — a second copy is a
 * second wording waiting to drift from this one.
 */
async function requestJson(
  url: URL,
  api: ApiConfig,
  fetchImpl: typeof globalThis.fetch,
  request: RequestSpec,
): Promise<unknown> {
  const { response, body } = await fetchWithTimeout(url, api, fetchImpl, request);

  if (!response.ok) throw describeFailure(response.status, body, api);

  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new ApiError(
      `${api.endpoint} answered ${response.status} but the body was not JSON. ` +
        `Check that ${api.endpointVariable} points at a SpecGuard deployment and not, say, a proxy ` +
        "or login page.",
      response.status,
    );
  }
}

/**
 * The raw-body verbs' half of the response handling `requestJson` owns, in one
 * place.
 *
 * Extracted when `getText` needed a home beside the JSON verbs rather than
 * copied into it: the status check and the "reached and refused" hand-off to
 * `describeFailure` are identical for both raw-body verbs, and what a SUCCESS
 * body is for — the thing that differs per caller — stays out of here. There
 * is deliberately NO not-JSON branch: for a bytes-are-the-answer contract,
 * `requestJson`'s "was not JSON" diagnosis is wrong even when a parse would
 * fail, because it names a cause (misconfigured endpoint) the correct response
 * in hand refutes. A caller that wants a parsed value parses its own body and
 * owns that judgment.
 */
async function requestText(
  url: URL,
  api: ApiConfig,
  fetchImpl: typeof globalThis.fetch,
  request: RequestSpec,
): Promise<string> {
  const { response, body } = await fetchWithTimeout(url, api, fetchImpl, request);

  if (!response.ok) throw describeFailure(response.status, body, api);

  return body;
}

/** The three-clause guard both `*JsonObject` narrowings share. */
function asJsonObject(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ApiError("SpecGuard returned a JSON value that was not an object.");
  }

  return body as Record<string, unknown>;
}

/**
 * `getJson`, narrowed to the object every tool here actually asks it for.
 *
 * MCP hands a tool result back as an object, so an array or a bare JSON scalar
 * is not something a tool can pass through: it surfaces as a protocol error
 * rather than as something the agent can read. Every HTTP tool therefore
 * needed the same three-clause guard, and the same sentence, immediately after
 * its own `getJson` call — which made both the check and its wording the one
 * thing each new tool had to remember to write for itself, and get identical.
 *
 * It belongs here for the reason `requireApiConfig` parses the endpoint rather
 * than leaving that to callers: every HTTP-backed tool added later comes
 * through this function and inherits the check, the same way it inherits the
 * URL check and the 401 wording. `getJson` stays exported un-narrowed for an
 * endpoint that legitimately serves an array — the point is not that objects
 * are the only legal body, it is that no tool re-types this guard.
 */
export async function getJsonObject(
  api: ApiConfig,
  path: string,
  query: Record<string, string | undefined>,
  fetchImpl: typeof globalThis.fetch,
): Promise<Record<string, unknown>> {
  return asJsonObject(await getJson(api, path, query, fetchImpl));
}

/** A response and the body that came with it — never one without the other. */
interface FetchedBody {
  readonly response: Response;
  readonly body: string;
}

/**
 * Tells "the deadline won the race" apart from any value a phase could produce.
 *
 * A resolved sentinel rather than a rejecting deadline promise: a promise that
 * rejects has to be raced against every phase or its rejection is unhandled, and
 * an unhandled rejection on stdio takes the whole transport down — the failure
 * mode `errors.ts` exists to avoid.
 */
const TIMED_OUT = Symbol("specguard-api deadline");

/**
 * This bridge's wire identity, resolved at REQUEST time.
 *
 * `server.ts` owns `SERVER_VERSION` (manifest-derived since SPGD-1190) and this
 * transport needs it on every request — but a STATIC import would close the
 * graph's existing cycle the one way it cannot survive: `server.ts` imports the
 * tool registry, the tools import this transport, and the edge back would make
 * `tools/index.js` evaluate while whichever tool module started the load is
 * still mid-evaluation. `tools/index.js` builds its registry in its own module
 * body, dereferencing those in-flight tool bindings before they are
 * initialized — a TDZ ReferenceError at boot (`Cannot access 'addRepository'
 * before initialization`), hit the moment this import went static, in every
 * load order that enters through a tool module rather than through
 * `server.ts`. A lazy READ of the constant is not enough; the LOAD itself has
 * to wait until a request.
 *
 * Loading at request time is safe in every order: by the time any request can
 * run, the whole module graph has finished evaluating, so `import()` is a
 * module-cache hit that hands back the already-initialized export. The promise
 * is memoized — and the `import()` call kept inside this function, never at
 * module scope, where it would start the same evaluation re-entry at load
 * time. The per-request cost is one awaited, already-resolved promise.
 */
let serverIdentity: Promise<typeof import("../server.js")> | undefined;

async function requestUserAgent(): Promise<string> {
  serverIdentity ??= import("../server.js");
  const { SERVER_VERSION } = await serverIdentity;
  return `specguard-mcp/${SERVER_VERSION}`;
}

/**
 * The verb and body of one call — what differs between a read and a write, and
 * the whole of what differs.
 *
 * Deliberately narrow: everything else about a request (the deadline, the
 * credential, the `Accept` and `User-Agent` headers, the abort) is a property of
 * this transport rather than of an individual call, and stays where it is
 * argued for rather than becoming something each caller can vary.
 */
interface RequestSpec {
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly body?: string;
}

/**
 * Headers AND body under ONE deadline.
 *
 * `SPECGUARD_TIMEOUT_MS` is documented in `config.ts` as how long an HTTP call
 * to SpecGuard may take, and a call is not over when its headers arrive. An
 * `AbortController` armed only around `fetchImpl` is disarmed the moment the
 * response object resolves, so a deployment that answers `200 OK` and then
 * dribbles — or freezes — the body leaves the body read awaiting with no
 * deadline and no live signal. In an MCP server that is not a slow answer: it is
 * a tool call, and therefore the agent that called it, which never returns.
 *
 * ONE TOTAL BUDGET, not one per phase. `requestTimeoutMs` bounds the whole call:
 * headers and body share it, so a response whose headers took 29s of a 30s
 * budget has 1s left in which to deliver its body. The sibling transport in
 * `specguard-ruby` (`lib/specguard/client/transport.rb`) gives each phase its own
 * full `@timeout` because `Net::HTTP` exposes exactly that knob and no other;
 * here the deadline is ours to place, and a single total is both stricter and
 * the thing an operator who set one number actually meant.
 *
 * The race is explicit rather than left to the abort signal. Aborting is still
 * done — it tears a real connection down instead of leaking it — but WHETHER an
 * aborted signal also errors an already-delivered body stream is a property of
 * the fetch implementation, and this function takes `fetchImpl` from its caller.
 * Racing the deadline here is what makes the bound hold for any implementation
 * rather than for one in particular.
 *
 * The body is read HERE, inside the deadline, rather than by the caller one
 * frame later, so there is no window in which the read is awaiting somewhere the
 * timer does not reach.
 */
async function fetchWithTimeout(
  url: URL,
  api: ApiConfig,
  fetchImpl: typeof globalThis.fetch,
  request: RequestSpec,
): Promise<FetchedBody> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Assembled BEFORE the deadline is armed: the deadline bounds the network
  // call, not our own header assembly (which is a module-cache hit in every
  // real order — see `requestUserAgent`).
  const userAgent = await requestUserAgent();

  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(TIMED_OUT);
    }, api.requestTimeoutMs);
    // `unref` so a stalled body's timer cannot by itself hold the process open —
    // the same reason `run-command.ts` unrefs the timer that kills a hung child.
    timer.unref?.();
  });

  try {
    const response = await Promise.race([
      fetchImpl(url, {
        method: request.method,
        headers: {
          // What this bridge will accept, and every media type the deployment
          // actually serves it — the header is a CLAIM, so it must not exclude
          // a route this client calls. SpecGuard's own doctrine puts one read
          // outside the JSON surface: the schema mirror answers
          // `application/schema+json`, the media type draft-07 registers for a
          // schema document, and it is served by a `render plain:` with an
          // explicit content type, which does not negotiate. So the narrower
          // header happened to work — the request succeeded while announcing
          // it would not accept what came back. Widened rather than made
          // per-call: the `Accept` of this transport is a property of the
          // client, not of an individual call, which is the same argument
          // `RequestSpec` makes for staying narrow.
          Accept: "application/json, application/schema+json",
          // The version rides the identity the platform's rejection triage
          // stores verbatim (`specguard-mcp/<version>`), the same shape the
          // sibling clients already send. Resolved per request — see
          // `requestUserAgent` for why the load, not just the read, is lazy.
          "User-Agent": userAgent,
          // Sent only when there IS a key. The credential-free ask (SPGD-1200,
          // `requireEndpointApiConfig`) presents nothing rather than `Bearer `
          // with nothing after it — precisely the present-but-empty value
          // `presence()` refuses on the way in, because a header announcing a
          // key that is not there is a malformed request waiting for a proxy
          // to notice. This is `Content-Type`'s conditional-header pattern,
          // one key below, for the mirrored reason.
          ...(api.apiKey === undefined ? {} : { Authorization: `Bearer ${api.apiKey}` }),
          // Sent only when there IS a body. A `Content-Type` on a GET announces
          // a payload that is not there, and some deployments and proxies treat
          // that as a malformed request rather than as a harmless header.
          ...(request.body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(request.body === undefined ? {} : { body: request.body }),
        signal: controller.signal,
      }),
      deadline,
    ]);
    if (response === TIMED_OUT) throw timedOut(api);

    const body = await Promise.race([response.text(), deadline]);
    if (body === TIMED_OUT) throw timedOut(api);

    return { response, body };
  } catch (error) {
    // Already diagnosed above — a timeout, converted while the phase that hit it
    // was still known. Rethrown before the transport branch so a deadline can
    // never be re-described as "could not reach", which would name a cause that
    // is the opposite of what happened: the deployment was reached, and stopped.
    if (error instanceof ApiError) throw error;

    // A transport failure and a refusal are different problems with different
    // fixes, and "fetch failed" names neither. The endpoint is echoed because
    // the commonest cause by far is that it is wrong — and the variable is named
    // from the config rather than spelled out here, so an operator who set
    // SPECGUARD_URL is not sent to fix a variable they never set.
    if (controller.signal.aborted) throw timedOut(api);

    throw new ApiError(
      `Could not reach ${api.endpoint}: ${error instanceof Error ? error.message : String(error)}. ` +
        `Check ${api.endpointVariable} and that the deployment is reachable from this machine.`,
    );
  } finally {
    // Cleared on every exit — success, HTTP failure, transport failure and
    // timeout alike — because the timer now outlives the fetch call itself.
    clearTimeout(timer);
  }
}

/**
 * One sentence for both phases, because the operator's move is the same either
 * way: raise `SPECGUARD_TIMEOUT_MS` or find out why the deployment is slow.
 *
 * Deliberately an `ApiError` and deliberately WITHOUT a status. Letting an
 * `AbortError` escape instead would reach `describeError` in `server.ts` as a
 * non-`SpecGuardMcpError` and be reported to the agent as "a bug in the bridge,
 * not in your project or configuration" — exactly inverting the diagnosis for a
 * peer that stalled. And there was no response, so there is no status to carry.
 */
function timedOut(api: ApiConfig): ApiError {
  return new ApiError(`${api.endpoint} did not respond within ${api.requestTimeoutMs}ms.`);
}

/**
 * The status turned into something the agent can act on.
 *
 * 401 is called out by name because it is the one an operator will actually
 * hit. SpecGuard's 401 body is a contract — `{error: "unauthorized"}` plus a
 * `message` — in which `reason` appears on every ROUTED cause (SPGD-2154): a
 * token whose prefix or digest misses, a header that never arrived, a key of
 * the wrong kind, or a digest that resolves a REVOKED key each answers with a
 * `reason` in `revoked | missing | not_a_specguard_key | wrong_kind |
 * unrecognized` and a message naming the remedy, composed by the backend from
 * its declaration and the presented token's prefix alone. The backend licenses
 * those disclosures (the prefix and digest reads run on exactly what the
 * caller carried, and the sentences name no row), so where the body carries a
 * named cause this one stops discarding the body and hands the platform's
 * sentence through (`platformUnauthorizedMessage` below) — the same
 * surfacing-not-reshaping doctrine `refusalMessage` follows for 400/403. In
 * EVERY other case — no `reason` at all (the fail-closed body, and every 401
 * an older deployment renders), a `reason` outside that set, a blank or
 * non-string `message`, a body that does not parse — the body still names no
 * cause at all, so the useful half of the diagnosis is supplied from this side
 * and the key keeps reading as an unknown key.
 *
 * WHICH VARIABLE AND WHICH PREFIX ARE READ OFF `api.credential`, never spelled
 * out here. SpecGuard has three credential kinds that refuse each other's
 * tokens before any table is read, so this one branch is reached by tools
 * reading three different variables — and the sentence it used to hardcode
 * ("SPECGUARD_API_KEY must be an sgk_… key … keys are per-repository") is false
 * in all three of its claims for a user- or agent-scoped tool, naming a
 * variable its operator may never have touched. That is the same defect
 * `endpointVariable` fixes one branch down, and it gets the same remedy rather
 * than a second hardcoded string: a tool added later inherits correct naming
 * from the `require*` helper it already calls. That canned sentence is now the
 * FALLBACK for the bodies above, not the 401 answer in general: a deployment
 * on SPGD-2154 or newer answers most 401s with its own sentence, and this
 * side's wording only speaks when the body names no cause.
 *
 * The canned sentence is CREDENTIAL-CONDITIONAL since SPGD-1200: a
 * credential-free ask cannot have a KEY problem — it presented no key, and the
 * endpoint it reads (`/version`) never authenticates — so sentencing it to a
 * `must be an … key` lecture would name a variable its operator never needed
 * to set. With no credential bound the branch falls through to the generic
 * sentence below, which shows what actually came back. The platform-sentence
 * arm above stays unconditional on purpose: it is keyed on the BODY the
 * platform served, not on what this side sent, and surfacing the platform's
 * own sentence is never the wrong answer.
 */
function describeFailure(status: number, body: string, api: ApiConfig): ApiError {
  if (status === 401) {
    // Every 401 whose cause the platform names itself. Everything else —
    // including an unparseable body — must keep reading as an unknown key, so
    // the fallback below stays byte-identical to what it has always been.
    const platformMessage = platformUnauthorizedMessage(body);
    if (platformMessage !== undefined) return new ApiError(platformMessage, status);

    // A credential-free ask falls through to the generic sentence — see the
    // header above. This branch only speaks when there is a credential whose
    // variable and prefix a sentence about a key can truthfully name.
    if (api.credential !== undefined) {
      const { variable, prefix, rejection } = api.credential;

      return new ApiError(
        `SpecGuard rejected the API key (401). ${variable} must be an ${prefix}… key issued by ` +
          `${api.endpoint} ${rejection}.`,
        status,
      );
    }
  }

  if (status === 404) {
    // Order by certainty: a body that names its own cause beats the heuristic.
    // The platform's own `render_not_found` body is an in-contract answer with
    // a named cause — most commonly a stale or wrong key id on the
    // rotation/orphan-recovery arc (`repository.api_keys.find_by` raising into
    // it with "No API key with that id belongs to this repository.") — so it
    // is surfaced verbatim FIRST, exactly as the 401 branch does for a body
    // whose `reason` names its cause. Every body that is not that shape still
    // answers
    // the canned endpoint hint below, because for a 404 whose body is a
    // proxy's HTML (or nothing at all) endpoint misconfiguration remains the
    // likeliest cause and the hint is the right diagnosis for it.
    const notFound = notFoundMessage(body);
    if (notFound !== undefined) return new ApiError(notFound, status);

    return new ApiError(
      `${api.endpoint} has no such endpoint (404). Check that ${api.endpointVariable} is the ` +
        "deployment's root URL, without a path.",
      status,
    );
  }

  if (status === 400 || status === 403) {
    const message = refusalMessage(body, status);
    if (message !== undefined) return new ApiError(message, status);
  }

  return new ApiError(
    `SpecGuard answered ${status}${body.trim() === "" ? "" : `: ${body.trim().slice(0, 500)}`}`,
    status,
  );
}

/**
 * The sentence SpecGuard already wrote, or nothing.
 *
 * `Api::BaseController#render_bad_request` is a CONTRACT, not an ad-hoc body:
 * `{error:, message:, details:}`, where `details` carries every validation
 * failure and `message` repeats the first "so a client that reads only the two
 * conventional keys still learns which spec is at fault". Both callers of it on
 * `origin/main` route here, so this branch serves the API surface rather than
 * one tool.
 *
 * The 403 is the same shape under another status. `UserRepositoriesController#
 * render_not_granted` renders `{error: "not_granted", message:, grant:}` — the
 * `grant` block is simply ignored by the extractor, exactly as `details` is.
 * Same defect (the generic branch truncating the one sentence that names the
 * fix), same remedy — which is why the helper is ONE function parameterised on
 * the status rather than two copies beside each other.
 *
 * SURFACING IT IS THE OPPOSITE OF RESHAPING IT. The generic branch below turns
 * the most useful sentence in this direction —
 *
 *   "cannot be registered from an API key — SpecGuard has no current record of
 *    your GitHub permissions. Sign in to SpecGuard in a browser and reconnect
 *    GitHub, then try again."
 *
 * — into a JSON blob glued to "SpecGuard answered 400" and truncated at 500
 * characters. That sentence names the operator's exact next move, and it is the
 * MODAL first answer this endpoint gives: `GrantVerifier` fails closed on a
 * missing or stale grant, which is every person who has not opened SpecGuard in
 * a browser since the feature shipped. `:not_administered`, `:not_in_installation`
 * and "has already been taken" arrive the same way. This branch does not author
 * a sentence the way the 401 and 404 branches must — it stops DISCARDING one.
 *
 * Returns `undefined` rather than a fallback string, so the decision about what
 * to say when the body is not that shape stays in one place. A 400 from
 * somewhere that is not this contract — a proxy's HTML, a bare string, JSON
 * whose `message` is absent or is not a string — still gets the generic
 * sentence, which at least shows the operator what actually came back.
 */
function refusalMessage(body: string, status: number): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;

  const message = (parsed as Record<string, unknown>)["message"];
  if (typeof message !== "string" || message.trim() === "") return undefined;

  return `SpecGuard refused the request (${status}): ${message.trim()}`;
}

/**
 * The closed set of `reason` values `render_unauthorized` pairs with a
 * sentence, and the ONE input the 401 branch below keys on. Enumerated here
 * rather than tested against ad-hoc literals so the set and its prose live
 * together: a cause the deployment starts naming joins the list and is
 * surfaced by the same branch with no new code; anything outside it — today
 * the empty-declaration fail-closed body, which carries no `reason` at all —
 * keeps reading as an unknown key, exactly the fence the credential-seam spec
 * pins producer-side.
 */
const REASONED_UNAUTHORIZED_REASONS: ReadonlySet<string> = new Set([
  "revoked",
  "missing",
  "not_a_specguard_key",
  "wrong_kind",
  "unrecognized",
]);

/**
 * The 401 whose cause SpecGuard names itself, or nothing.
 *
 * `Api::BaseController#render_unauthorized` renders `{error: "unauthorized",
 * reason:, message:}` on every ROUTED cause (SPGD-2154), with `reason` drawn
 * from one closed set: a missing Bearer header (`missing`), a token that
 * matches none of the three minted prefixes (`not_a_specguard_key`), a known
 * prefix the endpoint does not accept (`wrong_kind`), a prefix hit whose
 * digest misses — a token that was never a key here, or a live key refused for
 * account state (`unrecognized`) — and the one arm the digest probe licenses,
 * a digest that resolves a REVOKED key (`revoked`). Each sentence names the
 * cause and the remedy — the revoked one forks to mint-a-replacement, the
 * wrong-kind one lists the kinds the endpoint accepts — which is the OPPOSITE
 * move from what the canned sentence in `describeFailure` prescribes (re-check
 * which variable holds which kind of key), which is why flattening any of
 * these arms back into that sentence sends an operator whose 401 names its own
 * fix to configuration instead.
 *
 * SURFACING IT IS THE OPPOSITE OF RESHAPING IT, the same doctrine
 * `refusalMessage` states one branch over: the platform's message is a
 * complete, operator-ready sentence, so it is handed through verbatim — no
 * prefix, no framing; only a whitespace-only `message` counts as absent. The
 * 401 status still rides the `ApiError`, so nothing downstream loses it.
 *
 * The discriminator is the `reason` FIELD, never the presence of a `message`:
 * the generic 401 body — the fail-closed arm, and every 401 an older
 * deployment renders — carries a message too and carries NO `reason`, and the
 * backend pins that an unknown token must keep reading as an unknown token —
 * the canned sentence stays the contract for everything that is not one of
 * these disclosures. Returns `undefined` rather than a fallback for the same
 * reason `refusalMessage` does, so the decision about what to say stays in one
 * place: a body that does not parse, is not an object, carries a `reason`
 * outside the set, or whose `message` is absent, blank or not a string falls
 * back to the canned sentence rather than to a thrown parse error or an
 * invented reading.
 */
function platformUnauthorizedMessage(body: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;

  const record = parsed as Record<string, unknown>;
  const reason = record["reason"];
  if (typeof reason !== "string" || !REASONED_UNAUTHORIZED_REASONS.has(reason)) return undefined;

  const message = record["message"];
  if (typeof message !== "string" || message.trim() === "") return undefined;

  return message;
}

/**
 * The 404 whose cause SpecGuard names itself, or nothing.
 *
 * `Api::BaseController` rescues `ActiveRecord::RecordNotFound` into
 * `render_not_found`, which renders `{error: "not_found", message:}` at 404 —
 * and the messages it carries are complete operator guidance ("No repository
 * with that id is available to this key."). On the endpoints this bridge
 * wraps, the most common of those is a stale or wrong key id on the
 * rotation/orphan-recovery arc the revoke tool itself prescribes (mint
 * replacement → deploy → revoke orphan), which reaches here through
 * `repository.api_keys.find_by` and its explicit raise:
 * "No API key with that id belongs to this repository."
 * Answering the canned endpoint hint to that body
 * sends the reader to debug `SPECGUARD_ENDPOINT` when the actual fix is
 * re-checking WHICH key it named — a fault-assigning message recruiting the
 * reader toward the wrong remedy, the same defect class the 401 branch's
 * wrong-kind sentence was.
 *
 * SURFACING IT IS THE OPPOSITE OF RESHAPING IT, the platform-sentence
 * doctrine verbatim: the platform's sentence is handed through with no
 * prefix and no framing, because it is already complete. The 404 status still
 * rides the `ApiError`.
 *
 * The discriminator is the `error` FIELD, never the presence of a `message` —
 * the same field-keyed doctrine the 401 arm applies to a body whose `reason`
 * names one of its causes:
 * a 404 from anything that is not this contract (a proxy's HTML, an empty
 * body, JSON with some other `error`) still names no cause at all, so the
 * canned endpoint-hint sentence stays the contract for everything that is not
 * this disclosure. Returns `undefined` rather than a fallback for the same
 * reason its two siblings do, so the decision about what to say stays in one
 * place: a body that does not parse, is not an object, carries any other
 * `error`, or whose `message` is absent, blank or not a string falls back to
 * the canned sentence rather than to a thrown parse error or an invented
 * reading.
 */
function notFoundMessage(body: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;

  const record = parsed as Record<string, unknown>;
  if (record["error"] !== "not_found") return undefined;

  const message = record["message"];
  if (typeof message !== "string" || message.trim() === "") return undefined;

  return message;
}

/**
 * The (credential, path) pair ONE repository ask must travel as — both arms
 * of the singular/plural branch, chosen together or not at all.
 *
 * A tool asks either the whole deployment — the `sgk_` slot
 * (`SPECGUARD_API_KEY`) against the singular `/api/v1/repository` — or one
 * repository inside it — either member credential (the agent key preferred,
 * the user key when no agent key is set; the SPGD-1106 widening; the route
 * has served both since SPGD-952) against the plural
 * `/api/v1/repositories/…`. The pair (path, credential) must not be mixable:
 * a plural path under the `sgk_` slot, or a singular path under a member
 * key, is a 401 at the deployment by design, and both mistakes are refused
 * HERE, legibly, instead of reaching the deployment. Holding the two
 * ternaries in one function is what keeps the two arms one branch point
 * rather than two lines a call site can re-pair — the module header's "no
 * second place for the permission model to be got wrong", applied to the
 * one branch that used to be carried as a copy in each of the two tools
 * that ask over this axis.
 *
 * The repository-less arm gained a middle branch, and it exists because the
 * slots now hold whatever kind their operator filed there: with prefix
 * classification in `loadConfig`, a valid agent or user key under ANY of the
 * three variables leaves the `sgk_` slot empty while a perfectly good member
 * key is held. Sending that operator to "set SPECGUARD_API_KEY" is false
 * advice — they HAVE a key; what they lack is a way to make a repository-less
 * ask name one repository. The member-key branch states the real cause (which
 * kind of key is configured, said from its prefix) and the real next step
 * (`repository`, a numeric id from `list_repositories`, which routes this ask
 * through the plural endpoint the key is served by) — and names no variable to
 * set and no key to mint, because neither is the fix. Only the nothing-set
 * case falls through to `requireApiConfig`, whose message — endpoint and
 * `SPECGUARD_API_KEY` missing together — is unchanged: an operator with no
 * key at all still needs to be told to mint one.
 *
 * The three tools that ask over this axis (`repository-overview.ts`,
 * `near-duplicate-clusters.ts`, `find-tests-near-behavior.ts`) call
 * `resolveRepositoryTarget` below, which is this function plus the one lookup
 * the member-key branch can now do for itself (SPGD-2169): their repository-less
 * member-key ask no longer ends in this branch's refusal. This function stays
 * the synchronous decision of every other branch, and a tool that grows a
 * `repository` argument joins by calling the resolver, not by re-spelling the
 * branch. Blank-string and
 * `optionalString` handling stays in the tools: this decides transport and
 * credential from the ask exactly as handed to it, `undefined` being the
 * one spelling of "no ask".
 */
export function repositoryTarget(
  config: Config,
  repository: string | undefined,
): { api: CredentialledApiConfig; path: string } {
  if (repository !== undefined) {
    return {
      api: requireUserOrAgentApiConfig(config),
      path: `/api/v1/repositories/${encodeURIComponent(repository)}`,
    };
  }
  if (config.apiKey !== undefined) {
    return { api: requireApiConfig(config), path: "/api/v1/repository" };
  }
  if (config.agentApiKey !== undefined || config.userApiKey !== undefined) {
    throw repositoryLessMemberKeyError(config);
  }
  return { api: requireApiConfig(config), path: "/api/v1/repository" };
}

/**
 * `repositoryTarget`, with the one branch it cannot take synchronously: a
 * repository-less ask holding only a member key (`sga_…` / `sgu_…`).
 *
 * Every other branch is `repositoryTarget`'s own, returned unchanged — a named
 * `repository` rides the plural path, a held `sgk_` slot the singular one, and
 * nothing held is the `requireApiConfig` message — so the requests and
 * messages those asks produce stay byte-identical. The member-key branch does
 * the lookup the old refusal used to hand to the caller as a two-call detour:
 * it reads `GET /api/v1/repositories` under the credential the plural request
 * would carry (`requireUserOrAgentApiConfig`, agent key preferred), and then
 *
 * - exactly ONE reachable repository is the answer: the target is
 *   `/api/v1/repositories/<id>` by NUMERIC id (the id works against deployments
 *   that predate `owner/name` addressing);
 * - SEVERAL is refused with every `full_name` listed and `repository` as the
 *   next step — it names no variable to set and no key to mint, because
 *   neither is the fix;
 * - NONE is refused stating that the key reaches no repository.
 *
 * The list's own 401/403/404 refusals travel the ordinary `describeFailure`
 * path, since the lookup is a plain `getJsonObject`.
 */
export async function resolveRepositoryTarget(
  config: Config,
  repository: string | undefined,
  fetchImpl: typeof globalThis.fetch,
): Promise<{ api: CredentialledApiConfig; path: string }> {
  const memberKeyOnly =
    repository === undefined &&
    config.apiKey === undefined &&
    (config.agentApiKey !== undefined || config.userApiKey !== undefined);
  if (!memberKeyOnly) return repositoryTarget(config, repository);

  const api = requireUserOrAgentApiConfig(config);
  const id = await soleReachableRepositoryId(api, fetchImpl, "repository");
  return { api, path: `/api/v1/repositories/${encodeURIComponent(id)}` };
}

/**
 * The repository id an administration LIST tool asks about — the one it was
 * handed, or, when it was handed none, the one repository its key reaches
 * (SPGD-2215).
 *
 * The four read-only administration lists (`list_repository_members`,
 * `list_repository_api_keys`, `list_repository_agent_keys`,
 * `list_repository_agent_keys_presented_revoked`) used to require
 * `repository_id`, which sent a single-repository key through a
 * `list_repositories` detour just to learn the one id it could pass. This is
 * the same one/several/none answer `resolveRepositoryTarget` gives the
 * analysis tools, for the tools whose path is built from a bare id.
 *
 * - `repositoryId` given: returned UNCHANGED with NO extra request, so every
 *   call that named a repository stays the single request it always was.
 * - omitted: `GET /api/v1/repositories` under the credential the member
 *   endpoint would carry (`requireUserOrAgentApiConfig`, agent key preferred),
 *   then the single reachable repository's NUMERIC id; several is refused with
 *   every `full_name` and `argName` as the next step; none says so. No request
 *   to the member endpoint is made in either refusal.
 *
 * The listing parse is `soleReachableRepositoryId`, shared with
 * `resolveRepositoryTarget` rather than copied. The destructive and write
 * administration tools deliberately do NOT call this: defaulting a
 * destructive action to "the only repository" is a different risk decision.
 */
export async function resolveAdminRepositoryId(
  config: Config,
  repositoryId: string | undefined,
  fetchImpl: typeof globalThis.fetch,
  argName = "repository_id",
): Promise<{ api: CredentialledApiConfig; repositoryId: string }> {
  const api = requireUserOrAgentApiConfig(config);
  if (repositoryId !== undefined) return { api, repositoryId };

  return { api, repositoryId: await soleReachableRepositoryId(api, fetchImpl, argName) };
}

/**
 * `GET /api/v1/repositories` read down to the ONE repository the key reaches,
 * as its numeric id (which works against deployments that predate `owner/name`
 * addressing) — or the refusal naming why there is not exactly one.
 *
 * Several is refused with every `full_name` listed and `argName` as the next
 * step, and none says the key reaches no repository; neither names a variable
 * to set or a key to mint, because neither is the fix. The list's own
 * 401/403/404 refusals travel the ordinary `describeFailure` path, since the
 * lookup is a plain `getJsonObject`.
 */
async function soleReachableRepositoryId(
  api: CredentialledApiConfig,
  fetchImpl: typeof globalThis.fetch,
  argName: string,
): Promise<string> {
  const listing = await getJsonObject(api, "/api/v1/repositories", {}, fetchImpl);
  const entries = Array.isArray(listing["repositories"]) ? listing["repositories"] : [];

  if (entries.length === 0) {
    throw new ConfigError(
      "This tool needs to know which repository to ask about, and the configured key reaches no " +
        "repository, so there is nothing to ask about. Check that the key was granted at least one " +
        "repository (`list_repositories` shows the set the key reaches).",
    );
  }

  if (entries.length === 1) {
    const only = entries[0] as Record<string, unknown> | null;
    const id = only?.["id"];
    if ((typeof id === "string" && id !== "") || typeof id === "number") return String(id);
    throw new ApiError(
      "`GET /api/v1/repositories` returned one repository with no `id`, so it cannot be addressed. " +
        `Pass \`${argName}\` explicitly.`,
    );
  }

  const names = entries.map((entry) => {
    const record = entry as Record<string, unknown> | null;
    const name = record?.["full_name"];
    return typeof name === "string" ? name : String(record?.["id"] ?? "(unnamed)");
  });
  throw new ConfigError(
    `The configured key reaches ${entries.length} repositories, so this tool cannot tell which one ` +
      `you mean: ${names.join(", ")}. ` +
      `Pass \`${argName}\` (its numeric id or \`owner/name\`, as \`list_repositories\` reports) to ask about one.`,
  );
}

/**
 * The `ConfigError` for a repository-less ask that holds only a member key —
 * the cause named from the key's prefix, the remedy the `repository`
 * argument, and neither a variable to set nor a key to mint.
 *
 * Which kind is described is the agent key first, then the user key — the
 * same precedence `requireUserOrAgentApiConfig` applies on the plural arm, so
 * the sentence always names the credential a `repository` ask would actually
 * travel under. The description reads the PREFIX, not the slot: a slot can
 * hold a value no prefix names (an operator's unprefixed token), and calling
 * that "an sga_… agent key" would be the same wrong-cause naming this error
 * exists to stop. For such a value the sentence says only what is true —
 * the configured key does not name a repository.
 *
 * A missing endpoint joins the sentence, in the shared body's one-message
 * spirit: an operator who set only an agent key and no endpoint should not
 * fix one problem, re-call, and meet the other.
 */
function repositoryLessMemberKeyError(config: Config): ConfigError {
  const endpointVariable = config.endpointVariable ?? DEFAULT_ENDPOINT_VARIABLE;

  let cause: string;
  if (config.agentApiKey !== undefined) {
    cause = config.agentApiKey.startsWith("sga_")
      ? "the configured key is an sga_… agent key; it reaches a set of repositories granted onto it and does not name one"
      : "the configured key is not a repository key; it does not name a repository";
  } else {
    cause = config.userApiKey?.startsWith("sgu_")
      ? "the configured key is an sgu_… user key; it speaks for a person and does not name a repository"
      : "the configured key is not a repository key; it does not name a repository";
  }

  const endpointClause =
    config.endpoint === undefined
      ? ` Also, ${endpointVariable} is not set in the MCP server's environment — ` +
        "set it in your MCP client's server config (it is your deployment's root URL)."
      : "";

  return new ConfigError(
    `This tool talks to a SpecGuard deployment, and ${cause}. ` +
      "Pass `repository` (a numeric id from `list_repositories`) to ask about one repository." +
      endpointClause +
      " Tools that do not reach the deployment are unaffected.",
  );
}

export {
  requireApiConfig,
  requireUserApiConfig,
  requireAgentApiConfig,
  requireUserOrAgentApiConfig,
  requireEndpointApiConfig,
};
