import { ConfigError } from "./errors.js";

/**
 * Where configuration comes from, and — more importantly — WHEN it is read.
 *
 * == Nothing is required to start the server
 *
 * The bootstrap ships two tools with genuinely different needs: the lint tool
 * shells out to a local binary and needs no SpecGuard deployment at all, while
 * the repository tool needs both an endpoint and a key. A server that validated
 * everything at boot would refuse to start for someone who installed it purely
 * to lint — and MCP's failure mode for that is not a helpful message, it is a
 * client reporting "server exited" with the reason buried in a log nobody
 * reads.
 *
 * So `loadConfig` never throws. Each tool asks for what it needs, at call time,
 * through the `require*` helpers below, and a missing variable comes back as one
 * legible sentence in a tool result the agent can act on. This is also the
 * property that keeps the toolset growable: a tool added later that needs a
 * third variable adds a `require*` helper and changes nothing about startup.
 *
 * == SPECGUARD_ENDPOINT, with SPECGUARD_URL as an accepted alias
 *
 * `SPECGUARD_ENDPOINT` is the name the shipped `specguard-ruby` gem already
 * reads, so a repository whose CI posts runs to SpecGuard has it set — that is
 * the whole reason this server borrows the name rather than coining one. The
 * SPGD-310 brief writes it as `SPECGUARD_URL`, so that spelling is accepted
 * too rather than left as a silent no-op for anyone who follows the ticket.
 * `SPECGUARD_ENDPOINT` wins when both are set and disagree, because it is the
 * one the rest of the toolchain is already reading.
 *
 * == THREE KEY VARIABLES, because SpecGuard has three credentials that refuse
 * == each other
 *
 * `Api::BaseController` discriminates on the token's PREFIX *before any table is
 * read*, and answers 401 on a mismatch without a lookup: `sgk_` names ONE
 * repository (`GET /api/v1/repository`, `POST /api/v1/ingest`), `sgu_` names a
 * PERSON (`GET /api/v1/repositories` and its writes), and — SPGD-952 — `sga_`
 * names AN AGENT: nobody's account and no single repository, but an explicit
 * set of repositories with a permission set, both fixed at mint time
 * (`AgentApiKey::TOKEN_PREFIX` says all three prefixes are deliberately the same
 * length so neither can be a prefix of another — the mutual refusal is designed,
 * not incidental).
 *
 * Three variables, because three kinds of key coexist. Each value is CLASSIFIED
 * BY ITS PREFIX when it is read: an `sgk_` value is filed into the repository
 * slot, an `sgu_` value into the user slot, an `sga_` value into the agent
 * slot, whatever variable it was set in; a value no prefix names stays in the
 * slot of the variable it was set in. Two rules govern the filing, and
 * together they keep every existing setup byte-identical: a key in its own
 * canonical variable always wins its slot, and a key set under the wrong
 * variable fills its kind's slot only when that slot is otherwise empty. The
 * practical property is the one the variables were split for — an operator
 * wanting several kinds of key present at once still gets all of them, each in
 * its own slot — while the single-key operator who put a valid key under any
 * of the three names now works everywhere that key's kind is served, instead
 * of being told to move it.
 *
 * Which variable a tool reads is then carried onto `ApiConfig` alongside the
 * value — see `Credential` — for the same reason `endpointVariable` is: a
 * diagnostic that names the wrong variable sends an operator to fix something
 * they never set.
 */
export interface Config {
  /** SpecGuard deployment root, trailing slash stripped. `undefined` when unset. */
  readonly endpoint: string | undefined;
  /**
   * WHICH variable the endpoint was read from — so a message about a bad value
   * can name the variable the operator actually set.
   *
   * Without this, someone who followed the brief and set `SPECGUARD_URL` to a
   * malformed value would be told to go and fix `SPECGUARD_ENDPOINT`, which they
   * never set. Accepting two spellings is only a kindness if the diagnostics
   * speak the one that was used.
   */
  readonly endpointVariable: EndpointVariable | undefined;
  /**
   * An `sgk_…` repository key — from `SPECGUARD_API_KEY`, or from whichever
   * other key variable an `sgk_` value was set under. `undefined` when no
   * `sgk_` value is held. See the note at the top of this file: the value is
   * classified by its prefix at read time, so this slot holds a repository key
   * however it arrived.
   */
  readonly apiKey: string | undefined;
  /**
   * An `sgu_…` user API key — from `SPECGUARD_USER_API_KEY`, or from whichever
   * other key variable an `sgu_` value was set under. `undefined` when no
   * `sgu_` value is held.
   *
   * A SECOND slot rather than a second meaning for the first one — see the note
   * at the top of this file. It is minted from the account page
   * (`/account`) and speaks for a person; the repository key is minted per
   * repository and speaks for one repository. Neither deployment endpoint will
   * accept the other's token, so the two values live in two places here too.
   */
  readonly userApiKey: string | undefined;
  /**
   * An `sga_…` agent API key — from `SPECGUARD_AGENT_API_KEY`, or from
   * whichever other key variable an `sga_` value was set under. `undefined`
   * when no `sga_` value is held.
   *
   * A THIRD slot, and the same argument as the second one — see the note at the
   * top of this file. It is minted from the account page's Agent keys panel
   * (`/account`) and speaks for NOBODY: its reach is the repository set and
   * permission set granted onto it at mint time, which is what makes it the
   * credential an automated agent can hold without borrowing a person's rights.
   * Neither deployment endpoint will accept the other token's kind, so the
   * three values live in three places here too.
   */
  readonly agentApiKey: string | undefined;
  /**
   * The command that runs the `@intent` linter, already tokenised.
   *
   * Defaults to `["specguard-lint"]` (the Ruby client; a JS/TS project sets
   * `npx -p @yatfa/specguard specguard lint`). Most Ruby projects need the gem resolved
   * through their bundle, which is a deployment fact this server cannot guess —
   * set `SPECGUARD_LINT_COMMAND="bundle exec specguard-lint"` for those. It is
   * tokenised here rather than handed to a shell, so nothing an agent passes as
   * a tool argument can reach one.
   */
  readonly lintCommand: readonly string[];
  /** How long an HTTP call to SpecGuard may take, in milliseconds. */
  readonly requestTimeoutMs: number;
}

export const DEFAULT_LINT_COMMAND: readonly string[] = ["specguard-lint"];
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/** Reads config from an environment. Never throws — see the note above. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const lintCommand = tokenise(env["SPECGUARD_LINT_COMMAND"]);
  // WHICH variable is in play is decided ONCE, and the value is then read from
  // the variable that answer names. An earlier version derived the two
  // separately — the name via `presence()` (blank is unset) and the value via
  // `??` (blank is a value) — and the two rules disagreed on exactly one input:
  // a blank `SPECGUARD_ENDPOINT` alongside a good `SPECGUARD_URL` made `??`
  // return the empty string, so the alias was never consulted and the operator
  // was told the endpoint was unset while looking at the one they had set. That
  // is the silent no-op the alias exists to prevent, and a templated MCP client
  // `env` block with every key present and only some filled in is the ordinary
  // way to produce it. Reading through the chosen name makes the two
  // structurally incapable of disagreeing, rather than agreeing by coincidence.
  const endpointVariable =
    presence(env["SPECGUARD_ENDPOINT"]) !== undefined
      ? "SPECGUARD_ENDPOINT"
      : presence(env["SPECGUARD_URL"]) !== undefined
        ? "SPECGUARD_URL"
        : undefined;

  return {
    endpoint: endpointVariable === undefined ? undefined : normaliseEndpoint(env[endpointVariable]),
    endpointVariable,
    ...readKeySlots(env),
    lintCommand: lintCommand.length > 0 ? lintCommand : DEFAULT_LINT_COMMAND,
    requestTimeoutMs: positiveInteger(env["SPECGUARD_TIMEOUT_MS"]) ?? DEFAULT_REQUEST_TIMEOUT_MS,
  };
}

type KeySlot = "apiKey" | "userApiKey" | "agentApiKey";

/**
 * The three key variables in canonical order, each with the slot it is the
 * HOME of — the slot a correctly-placed key always fills, and the tie-break
 * order for two misplaced keys of the same kind.
 */
const KEY_SLOTS: readonly { readonly variable: ApiKeyVariable; readonly slot: KeySlot }[] = [
  { variable: "SPECGUARD_API_KEY", slot: "apiKey" },
  { variable: "SPECGUARD_USER_API_KEY", slot: "userApiKey" },
  { variable: "SPECGUARD_AGENT_API_KEY", slot: "agentApiKey" },
];

/**
 * The slot a key KIND belongs in — the prefix deciding, exactly as the
 * deployment does before it reads any table.
 *
 * One map rather than a per-`Credential` lookup keeps this the single place
 * the classification lives: a fourth key kind minted later adds one entry
 * here, and the filing below needs no edit.
 */
const PREFIX_SLOTS: Readonly<Record<string, KeySlot>> = {
  sgk_: "apiKey",
  sgu_: "userApiKey",
  sga_: "agentApiKey",
};

/**
 * Which slot a VALUE belongs in, said from its prefix — `undefined` when no
 * prefix names it, which is the filing's signal to leave the value where its
 * variable put it.
 *
 * `startsWith` over the same prefixes the deployment checks, in the same
 * spirit as the note on `requireCredentialledApiConfig`: this is not an
 * ENFORCEMENT of the prefix rule — the deployment stays the authority on
 * whether a token is acceptable — it is ROUTING, so a valid key works under
 * whichever variable its operator filed it in. The three prefixes are
 * deliberately the same length and mutually exclusive (see the note at the top
 * of this file), so the first match is the only match.
 */
function slotForValue(value: string): KeySlot | undefined {
  for (const [prefix, slot] of Object.entries(PREFIX_SLOTS)) {
    if (value.startsWith(prefix)) return slot;
  }
  return undefined;
}

/**
 * The three key slots, read from whichever variables their values were found
 * in — the classification the file header describes, in two passes.
 *
 * PASS ONE files every key that needs no discretion: a value whose prefix
 * names its own variable's slot, plus a value no prefix names (which stays in
 * the slot of the variable it was set in, per the header's rule). A key in its
 * own canonical variable always wins here, so an existing three-variable setup
 * — and every single-variable setup — files exactly as it did before this
 * classification existed, byte for byte.
 *
 * PASS TWO files only what pass one deferred: a key whose prefix names a
 * DIFFERENT slot fills that slot only when it is still empty after pass one.
 * This is a fill-empty-slot fallback, not a takeover — the misplaced key never
 * displaces a canonical one, which is why `{SPECGUARD_API_KEY: "sga_misplaced",
 * SPECGUARD_AGENT_API_KEY: "sga_own"}` yields `agentApiKey === "sga_own"` and
 * an empty repository slot. Two misplaced keys of the same kind break the tie
 * in canonical variable order (`SPECGUARD_API_KEY`, then the user variable,
 * then the agent variable), so the result is deterministic.
 */
function readKeySlots(env: NodeJS.ProcessEnv): {
  apiKey: string | undefined;
  userApiKey: string | undefined;
  agentApiKey: string | undefined;
} {
  const slots: Record<KeySlot, string | undefined> = {
    apiKey: undefined,
    userApiKey: undefined,
    agentApiKey: undefined,
  };

  for (const { variable, slot } of KEY_SLOTS) {
    const value = presence(env[variable]);
    if (value !== undefined && (slotForValue(value) ?? slot) === slot) {
      slots[slot] = value;
    }
  }

  for (const { variable, slot } of KEY_SLOTS) {
    const value = presence(env[variable]);
    const kind = value === undefined ? undefined : slotForValue(value);
    if (kind !== undefined && kind !== slot && slots[kind] === undefined) {
      slots[kind] = value;
    }
  }

  return { apiKey: slots.apiKey, userApiKey: slots.userApiKey, agentApiKey: slots.agentApiKey };
}

/**
 * What a tool that talks to the SpecGuard API needs, once both halves are known.
 *
 * `apiKey` and `credential` are OPTIONAL here, and that is the credential-free
 * ask speaking (`requireEndpointApiConfig` below): an unauthenticated endpoint
 * needs an endpoint and no key, so the type a transport function accepts cannot
 * demand a credential the request will never present. `undefined` is a
 * first-class value, never a gap — the transport reads it as "send no
 * `Authorization` header", and `describeFailure` reads it as "this ask cannot
 * have a key problem".
 *
 * Every credentialled `require*` helper returns the NARROWED shape,
 * `CredentialledApiConfig` — the same object with both halves bound, which is
 * what they have always built. Narrowing in the return type rather than keeping
 * `ApiConfig` strict is what lets the optional fields exist without loosening
 * the 18 existing tools: a caller holding a credentialled config still knows
 * `apiKey` is a `string` and `credential` is a `Credential`, and TypeScript
 * keeps enforcing that where it is true.
 */
export interface ApiConfig {
  readonly endpoint: string;
  /**
   * WHICH variable `endpoint` came from, carried one layer further out.
   *
   * `requireHttpUrl` already names the variable the operator set when it refuses
   * a malformed value, but the HTTP client one level down has its own diagnostics
   * — unreachable, a body that is not JSON, and any 404 whose body is not
   * SpecGuard's own not-found shape — and each of them tells the operator to go
   * and check the endpoint; a 404 carrying SpecGuard's `{error: "not_found"}`
   * body surfaces SpecGuard's own sentence verbatim instead (SPGD-1146), naming
   * the cause rather than the endpoint. Without the name here, all three said
   * `SPECGUARD_ENDPOINT` unconditionally, so someone who followed the brief and
   * set `SPECGUARD_URL` was sent to fix a variable they never set. Threading it
   * onto `ApiConfig` rather than re-deriving it means every HTTP-backed tool
   * added later inherits correct naming the same way it inherits the URL check.
   */
  readonly endpointVariable: EndpointVariable;
  /**
   * The key this request presents, when it presents one.
   *
   * `undefined` means the request presents NO `Authorization` header — never
   * "a key we forgot to fill in". Every credentialled helper binds a `string`
   * here (see `CredentialledApiConfig`), so for the 18 existing tools nothing
   * about the wire changes.
   */
  readonly apiKey: string | undefined;
  /**
   * WHICH credential `apiKey` is — the variable it was read from, the prefix
   * that variable is expected to hold, and how to say both in a sentence.
   *
   * Exactly the treatment `endpointVariable` above gets, applied to the other
   * half, and for the same reason. `describeFailure` in
   * `support/specguard-api.ts` used to hardcode "SPECGUARD_API_KEY must be an
   * sgk_… key … keys are per-repository" into every 401, so the first
   * user-scoped tool routed through `getJson` would have inherited three
   * sentences that are all false of it — naming a variable its operator may
   * never have set. Carrying the answer rather than re-deriving it per tool is
   * what makes the next credential-scoped tool inherit correct naming the same
   * way it inherits the URL check. Optional here for exactly that reason and
   * no other: a credential-free ask has no credential to describe, and
   * inventing one would invent a requirement the deployment does not have.
   */
  readonly credential: Credential | undefined;
  readonly requestTimeoutMs: number;
}

/**
 * `ApiConfig` with BOTH halves bound — the shape every credentialled `require*`
 * helper has always returned, now said in the type.
 *
 * A NARROWING, not a parallel type: `CredentialledApiConfig` extends
 * `ApiConfig`, so it flows into every transport function unchanged, while a
 * caller holding one still knows `apiKey` is a `string` and `credential` is a
 * `Credential` — the guarantee every credentialled call site and test relies
 * on. Only `requireEndpointApiConfig` returns the wider shape, and only the
 * transport reads the two optional fields there.
 */
export interface CredentialledApiConfig extends ApiConfig {
  readonly apiKey: string;
  readonly credential: Credential;
}

export type EndpointVariable = "SPECGUARD_ENDPOINT" | "SPECGUARD_URL";

export type ApiKeyVariable =
  | "SPECGUARD_API_KEY"
  | "SPECGUARD_USER_API_KEY"
  | "SPECGUARD_AGENT_API_KEY";

/**
 * One of SpecGuard's three credential kinds, described well enough that a message
 * about it can be written without knowing which one it is.
 *
 * The two prose fields are sentence FRAGMENTS rather than whole messages on
 * purpose: the surrounding wording — "is not set in the MCP server's
 * environment", and the prefix of this side's 401 FALLBACK sentence
 * ("SpecGuard rejected the API key (401)…") — is the same for every kind and
 * is written once, at the site that knows the situation. Only the parts that
 * genuinely differ between an `sgk_` key, an `sgu_` key and an `sga_` key live
 * here. The fallback is the only 401 sentence this file authors: since
 * SPGD-2154 a body that names its own cause — every routed refusal, revoked
 * keys included — is handed through verbatim by `describeFailure`, so these
 * fragments describe the sentence a deployment speaks only when its 401 names
 * no cause at all.
 */
export interface Credential {
  /** The environment variable this kind of key is read from. */
  readonly variable: ApiKeyVariable;
  /** The prefix SpecGuard requires of it, checked before any table is read. */
  readonly prefix: "sgk_" | "sgu_" | "sga_";
  /** Completes "… issued from ___" in a message about the variable being unset. */
  readonly issuedFrom: string;
  /** Completes "… issued by <deployment> ___" in a message about a 401. */
  readonly rejection: string;
}

/**
 * The `sgk_` key: one repository, and the same variable CI already sets.
 *
 * The 401 wording states what is true of this kind: keys are per-repository,
 * and a revoked key's 401 identifies the revocation rather than reading as a
 * wrong key. The other two credential kinds carry their own refusals.
 */
export const REPOSITORY_CREDENTIAL: Credential = {
  variable: "SPECGUARD_API_KEY",
  prefix: "sgk_",
  issuedFrom: "issued from its API keys page",
  rejection:
    "for the repository you are asking about — keys are per-repository, and a " +
    "revoked key's 401 names the revocation",
};

/**
 * The `sgu_` key: a person, and a variable nothing else in the toolchain reads.
 *
 * `specguard-ruby` ships runs with an `sgk_` key and has no notion of this one,
 * so an operator who already has CI reporting to SpecGuard does NOT already
 * have this variable — which is why the message says where to mint one rather
 * than assuming it is lying around.
 */
export const USER_CREDENTIAL: Credential = {
  variable: "SPECGUARD_USER_API_KEY",
  prefix: "sgu_",
  issuedFrom: "issued from your account page",
  rejection:
    "for your own SpecGuard account — a user key speaks for a person and lists what " +
    "that person may open, an sgk_… repository key is refused here without a lookup, " +
    "and a revoked key's 401 names the revocation",
};

/**
 * The `sga_` key: an AGENT, and a credential that speaks for nobody.
 *
 * Like the `sgu_` key it is minted from the account page, but the two are not
 * the same gesture and the message must not blur them: a person key speaks with
 * the person's whole grantable surface, while an agent key reaches exactly the
 * repository set and permission set granted onto it at mint time — which is the
 * whole reason an automated agent holds this one rather than a person's. The
 * `issuedFrom` fragment names the panel, because an operator sent to "the
 * account page" for an `sga_` key lands on the person-key panel one scroll
 * earlier and mints the wrong kind.
 *
 * The `rejection` fragment names the two refusals specific to this kind: the
 * mutual prefix refusal (both other key kinds are refused here without a
 * lookup), and the fact that a key whose grant was too narrow does NOT read as
 * a 401 — a repository outside the key's set answers 404, deliberately
 * indistinguishable from a nonexistent one, so a 401 here is about the KEY
 * itself (wrong kind, revoked, or the owner archived) and never about which
 * repositories it names.
 */
export const AGENT_CREDENTIAL: Credential = {
  variable: "SPECGUARD_AGENT_API_KEY",
  prefix: "sga_",
  issuedFrom: "issued from your account page's Agent keys panel",
  rejection:
    "for this agent — an agent key speaks for nobody and reaches only the repository set " +
    "granted onto it at mint time, an sgk_… repository key or an sgu_… user key is refused " +
    "here without a lookup, and a revoked key's 401 names the revocation",
};

/**
 * How to say a key KIND in a sentence, keyed by its prefix — the one place the
 * prefix-to-phrase mapping lives, so a message that names a held key reads the
 * same wherever it is authored. Like `PREFIX_SLOTS` this is DESCRIPTION, not
 * enforcement: it is read to say what an operator holds, never to decide
 * whether the deployment will accept it. A value no prefix names has no entry
 * and is described neutrally by the caller — calling it "an sgk_… key" because
 * it sat in the repository slot would be the wrong-cause naming this exists to
 * stop.
 */
const KEY_KIND_PHRASES: Readonly<Record<string, string>> = {
  sgk_: "an sgk_… repository key",
  sgu_: "an sgu_… user key",
  sga_: "an sga_… agent key",
};

/** The phrase for a held key, read from its PREFIX; `undefined` when no prefix names it. */
function keyKindPhrase(key: string): string | undefined {
  for (const [prefix, phrase] of Object.entries(KEY_KIND_PHRASES)) {
    if (key.startsWith(prefix)) return phrase;
  }
  return undefined;
}

/**
 * The name to speak when no variable was set at all — the message is telling
 * someone to set one, and this is the spelling the rest of the toolchain reads.
 *
 * Exported because the one message that names NO key variable (the
 * repository-less, member-key-only refusal in `support/specguard-api.ts`)
 * still needs this fallback when the endpoint is missing alongside: naming a
 * variable the operator must genuinely set there is the clause's whole job.
 */
export const DEFAULT_ENDPOINT_VARIABLE: EndpointVariable = "SPECGUARD_ENDPOINT";

/**
 * What a tool needing the `sgk_` REPOSITORY key requires — the endpoint and
 * `SPECGUARD_API_KEY`.
 *
 * Unchanged in name and in behaviour: every tool that reached the deployment
 * before this file grew a second credential calls exactly this, and gets exactly
 * what it got.
 */
export function requireApiConfig(config: Config): CredentialledApiConfig {
  return requireCredentialledApiConfig(config, config.apiKey, REPOSITORY_CREDENTIAL);
}

/**
 * What a tool needing the `sgu_` USER key requires — the endpoint and
 * `SPECGUARD_USER_API_KEY`.
 *
 * A sibling rather than a flag on `requireApiConfig`, which is the shape
 * `loadConfig`'s note at the top of this file already sanctioned: a tool asks
 * for what IT needs, so a tool needing neither key is unaffected and startup
 * still validates nothing. The two differ only in which value and which
 * `Credential` they pass to the one implementation below, so a fix to the
 * diagnostics reaches both and they cannot drift into describing the same
 * situation differently.
 */
export function requireUserApiConfig(config: Config): CredentialledApiConfig {
  return requireCredentialledApiConfig(config, config.userApiKey, USER_CREDENTIAL);
}

/**
 * What a tool needing the `sga_` AGENT key requires — the endpoint and
 * `SPECGUARD_AGENT_API_KEY`.
 *
 * The third sibling over the one shared body, for the reason the file's own
 * header anticipated: a tool asks for what IT needs, startup still validates
 * nothing, and a fix to the diagnostics reaches all three because they cannot
 * drift into describing the same situation differently. A repository-scoped
 * tool asked about a repository its `sgk_` slot does not name calls this, and
 * reads the plural endpoints the agent credential is served by.
 */
export function requireAgentApiConfig(config: Config): CredentialledApiConfig {
  return requireCredentialledApiConfig(config, config.agentApiKey, AGENT_CREDENTIAL);
}

/**
 * What a tool EITHER credential serves requires — the endpoint and at least one
 * of `SPECGUARD_AGENT_API_KEY` / `SPECGUARD_USER_API_KEY`.
 *
 * The plural endpoints accept both key kinds and bound the answer by whichever
 * was presented — the person's `accessible_by` set for an `sgu_` key, the key's
 * own granted set for an `sga_` one — so the tool's question ("which
 * repositories may I ask about") has a true answer under either credential, and
 * refusing until the operator picks one would be inventing a requirement the
 * deployment does not have.
 *
 * When BOTH are set, the agent key wins, and the reason is consistency of
 * scope rather than preference: every other agent-keyed tool answers inside the
 * key's granted set, so a listing served from the person's wider set would
 * advertise repositories the agent then cannot open — discovery promising more
 * than the tools that follow it can deliver. The agent set is a subset of its
 * owner's by mint-time validation, so this never widens what the answer names,
 * only keeps it to what the agent can actually act on. The variable is new, so
 * no existing operator's behavior changes: today nobody sets it, and setting it
 * is a deliberate act this precedence honours.
 *
 * When NEITHER is set, the one-message rule applies at double width: both
 * variables are named, because telling an operator who is expected to choose
 * between two spellings about only one of them would have them fix a variable,
 * re-call, and be told about the other — the round-trip waste the shared body's
 * note above exists to prevent. That sentence is NOT written here: the helper
 * falls through to the shared body with the credentials it should name, so the
 * wording is produced once, by the same code the other two entry points use,
 * and the one invariant this file asserts about its diagnostics — a fix reaches
 * every caller because no caller describes the situation itself — holds for
 * this helper too. The endpoint joins the same sentence when it is missing too.
 */
export function requireUserOrAgentApiConfig(config: Config): CredentialledApiConfig {
  if (config.agentApiKey !== undefined) {
    return requireCredentialledApiConfig(config, config.agentApiKey, AGENT_CREDENTIAL);
  }
  if (config.userApiKey !== undefined) {
    return requireCredentialledApiConfig(config, config.userApiKey, USER_CREDENTIAL);
  }

  // Neither admissible key is set, so the choice is the operator's — and the
  // message has to say so by naming BOTH spellings. That is what the fourth
  // argument is for: USER_CREDENTIAL leads (the variable an existing operator
  // is more likely to hold, and the one every other user-scoped tool reads)
  // and AGENT_CREDENTIAL rides as its alternative, so `${USER}.variable or
  // ${AGENT}.variable` is what the shared joiner produces rather than a string
  // this helper hand-assembled. Nothing here re-states the sentence, its
  // pluralisation or its tail — a fix to any of those lands here too, which is
  // the whole point of routing through the body this file documents twice.
  return requireCredentialledApiConfig(config, undefined, USER_CREDENTIAL, [AGENT_CREDENTIAL]);
}

/**
 * What a tool that needs NO credential requires — just the endpoint.
 *
 * The fourth sibling, and the first whose answer carries no key and no
 * `Credential`: the server's root-level `GET /version` (SPGD-1197, specguard
 * 08ab408) answers unauthenticated BY DESIGN — the platform's own doctrine
 * places it outside the credential seam, at the root where the no-account
 * reads (`/up`, the schema mirror) already live. SPGD-1331 made it serve a
 * second such ask: the schema mirror named there is now wrapped too
 * (`get_intent_schema`), through this same helper. Demanding a key here would
 * invent a requirement the deployment does not have, and the
 * credential-free config this returns is what keeps the transport from
 * sending an `Authorization` header at all.
 *
 * The endpoint is REQUIRED and PARSED through the shared `requireHttpUrl`,
 * exactly as the credentialled body does — a malformed value is the same
 * config typo with the same legible answer, and a helper that skipped the
 * parse would defer it to a bare `TypeError` at request time, read by the
 * server's error boundary as a defect in the bridge.
 *
 * The missing-endpoint message is its OWN sentence rather than the shared
 * body's, and that is deliberate: the shared body's sentence exists to name
 * the key variables an operator must choose between, and this ask has none —
 * folding it through would produce a message demanding a key nobody needs to
 * set. One sentence, naming only the endpoint variable the operator can fix.
 */
export function requireEndpointApiConfig(config: Config): ApiConfig {
  const endpointVariable = config.endpointVariable ?? DEFAULT_ENDPOINT_VARIABLE;

  if (config.endpoint === undefined) {
    throw new ConfigError(
      `This tool talks to a SpecGuard deployment, and ${endpointVariable} ` +
        "is not set in the MCP server's environment. Set it in your MCP client's server config " +
        `(${endpointVariable} is your deployment's root URL). This tool needs no API key — the ` +
        "endpoint it reads answers unauthenticated by design — so no key variable is required " +
        "here. Tools that do not reach the deployment are unaffected.",
    );
  }

  return {
    endpoint: requireHttpUrl(config.endpoint, endpointVariable),
    endpointVariable,
    apiKey: undefined,
    credential: undefined,
    requestTimeoutMs: config.requestTimeoutMs,
  };
}

/**
 * Both halves or a legible failure — never one half and a surprise later.
 * Reported together rather than one at a time: an operator who set neither
 * should learn that in one round trip instead of fixing a variable, re-calling,
 * and being told about the next one. That property is why the two `require*`
 * entry points share this body rather than each doing their own presence check:
 * "together" has to mean the endpoint AND whichever key the calling tool needs,
 * and a per-tool check would report them one at a time again.
 *
 * The endpoint is also PARSED here, not merely counted as present. It is spent
 * later inside `new URL(...)` in the HTTP client, where a malformed value throws
 * a bare `TypeError` — which is not a `SpecGuardMcpError`, so the server's error
 * boundary reads it as a defect and tells the agent "this is a bug in the
 * bridge, not in your project or configuration". For the commonest config typo
 * there is (omitting `https://`) that sentence is the exact opposite of the
 * truth, and it sends an agent looking in the one place the problem is not.
 * Validating here rather than at the call site is deliberate: every HTTP-backed
 * tool added later comes through this function and inherits the check.
 *
 * The KEY is deliberately NOT validated against `credential.prefix` here. The
 * deployment is the authority on whether a token is acceptable — it checks the
 * prefix, then the digest, then whether the key is revoked — and a second,
 * weaker copy of the first third of that rule on this side would refuse a token
 * SpecGuard would have accepted the moment the platform mints a third prefix.
 * The prefix is carried so a MESSAGE can name it, not so this file can enforce
 * it; the 401 branch of `describeFailure` is where a wrong-kind key is
 * diagnosed, with the deployment's own verdict in hand.
 *
 * `alternatives` names the OTHER credentials that would equally answer the
 * calling tool's question, for the missing-key message only: when the key IS
 * present the parameter is dead weight and is never consulted, because the
 * caller has already bound the value it found to the credential it came from.
 * When the key is missing, every admissible variable is named — one credential
 * in the common case, two for the one tool that serves either — so an operator
 * choosing between spellings learns the whole choice in one round trip, and the
 * sentence is written HERE, once, rather than re-authored per helper.
 */
function requireCredentialledApiConfig(
  config: Config,
  apiKey: string | undefined,
  credential: Credential,
  alternatives: readonly Credential[] = [],
): CredentialledApiConfig {
  const endpointVariable = config.endpointVariable ?? DEFAULT_ENDPOINT_VARIABLE;

  // Every credential that would answer the calling tool's question — the one
  // the caller binds its PRESENT key to first, then any alternates it also
  // accepts. The list does two jobs, and both only while the key is missing:
  // the missing-variable slot reads `${first.variable} or ${alt.variable}`, and
  // the "Set them in" parenthetical reads one prefix-and-minting clause per
  // entry, joined the same way. With no alternates — the common case, all three
  // single-credential helpers — both reductions collapse to exactly what they
  // were before this parameter existed, byte for byte. With two, the operator
  // expected to choose between spellings learns about all of them in one
  // round trip, which is the property the one-sentence rule exists to protect
  // — and it is the SHARED BODY that says it, so the sentence cannot fork into
  // per-helper dialects the way a hand-rolled copy did before this parameter
  // did.
  const admissible = [credential, ...alternatives];

  const missing: string[] = [];
  if (config.endpoint === undefined) missing.push(endpointVariable);
  if (apiKey === undefined) {
    missing.push(admissible.map((entry) => entry.variable).join(" or "));
  }

  if (missing.length > 0) {
    // When the needed slot is empty but the config holds a key of a kind this
    // tool does not admit, the real cause is the WRONG KIND, not a missing
    // variable — so say what is held, from its PREFIX (never from the slot it
    // sits in), before the shared "is not set" sentence. Only read when the key
    // is missing, and never changes which slot a helper reads: the bridge does
    // not lend a key of the wrong kind, it only names it.
    const heldClause = apiKey === undefined ? describeHeldWrongKinds(config, admissible) : undefined;

    throw new ConfigError(
      "This tool talks to a SpecGuard deployment, and " +
        (heldClause === undefined ? "" : `${heldClause.cause}. ${missing.join(" and ")} `) +
        (heldClause === undefined ? `${missing.join(" and ")} ` : "") +
        `${missing.length === 1 ? "is" : "are"} not set in the MCP server's environment. ` +
        "Set them in your MCP client's server config " +
        `(${endpointVariable} is your deployment's root URL, ` +
        admissible
          .map((entry) => `${entry.variable} an ${entry.prefix}… key ${entry.issuedFrom}`)
          .join(", or ") +
        "). " +
        (heldClause === undefined ? "" : `${heldClause.keep} `) +
        "Tools that do not reach the deployment are unaffected.",
    );
  }

  return {
    endpoint: requireHttpUrl(config.endpoint as string, endpointVariable),
    endpointVariable,
    apiKey: apiKey as string,
    credential,
    requestTimeoutMs: config.requestTimeoutMs,
  };
}

/**
 * The clause naming key(s) the config holds that this tool does not admit —
 * `undefined` when nothing of the wrong kind is held, which is the cue for the
 * caller to leave the nothing-held sentence byte-identical.
 *
 * "Held" is read from all three slots of the config and filtered by what the
 * tool admits: the helper's own key slot is `undefined` by the time this runs,
 * so the held kind cannot be read from it. A slot holding a value no prefix
 * names is described neutrally and never as an `sgk_` key.
 */
function describeHeldWrongKinds(
  config: Config,
  admissible: readonly Credential[],
): { readonly cause: string; readonly keep: string } | undefined {
  const admittedPrefixes = admissible.map((entry) => entry.prefix);
  const held = [config.apiKey, config.userApiKey, config.agentApiKey].filter(
    (key): key is string => key !== undefined && !admittedPrefixes.some((prefix) => key.startsWith(prefix)),
  );
  if (held.length === 0) return undefined;

  const phrases = held.map(keyKindPhrase);
  const needs = admissible.map((entry) => KEY_KIND_PHRASES[entry.prefix]).join(" or ");

  let cause: string;
  if (phrases.every((phrase) => phrase === undefined)) {
    cause =
      held.length === 1
        ? `the configured key is not a key kind this tool accepts — it needs ${needs}`
        : `the configured keys are not key kinds this tool accepts — it needs ${needs}`;
  } else {
    const named = phrases.map((phrase) => phrase ?? "a key no prefix names");
    cause =
      `the configured ${held.length === 1 ? "key is" : "keys are"} ${named.join(" and ")}, ` +
      `which this tool does not accept — it needs ${needs}`;
  }

  const keep =
    held.length === 1 && phrases[0] !== undefined
      ? `The kind is read from the prefix, so keep your ${phrases[0].replace(/^an? /, "")} where it is — ` +
        "it is not lent to this tool."
      : "The kind is read from the prefix, so leave the key you already have where it is — " +
        "it is not lent to this tool.";
  return { cause, keep };
}

/**
 * An absolute `http(s)` URL, or a `ConfigError` that names the variable and the
 * value it holds.
 *
 * Both failing shapes are worth naming because they fail in different places
 * without this. `sg.example.com` has no scheme and `new URL` rejects it
 * outright; `localhost:3000` is *accepted* by `new URL` — as protocol
 * `localhost:` with path `3000` — and instead dies much later as an unhelpful
 * transport error. An operator making either mistake made the same mistake, so
 * they get the same answer.
 */
function requireHttpUrl(endpoint: string, name: EndpointVariable): string {
  let parsed: URL | undefined;
  try {
    parsed = new URL(endpoint);
  } catch {
    parsed = undefined;
  }

  if (parsed === undefined || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    throw new ConfigError(
      `${name} is not a usable URL: ${JSON.stringify(endpoint)}. It must be your SpecGuard ` +
        "deployment's root URL including the scheme — for example " +
        "https://specguard.example.com, or http://localhost:3000 for a local deployment. " +
        `This is the MCP server's own environment: fix ${name} in your MCP client's server ` +
        "config. Nothing about your project or your arguments is wrong.",
    );
  }

  return endpoint;
}

/**
 * A trailing slash on the endpoint would produce `https://host//api/v1/…` once
 * joined. Harmless on most servers and confusing in every error message that
 * echoes the URL back, so it is stripped once here rather than defended against
 * at each call site.
 */
function normaliseEndpoint(raw: string | undefined): string | undefined {
  const value = presence(raw);
  return value === undefined ? undefined : value.replace(/\/+$/, "");
}

/**
 * Blank is unset.
 *
 * `SPECGUARD_API_KEY=` in a CI environment file is somebody turning the
 * integration off, and treating it as a present-but-empty key would send
 * `Authorization: Bearer ` and turn a configuration mistake into a 401 —
 * a failure that names the wrong cause. The gem's `ValidatorBackend` collapses
 * unset and blank for the same reason.
 */
function presence(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

function positiveInteger(raw: string | undefined): number | undefined {
  const value = Number(presence(raw));
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * Splits a configured command into argv WITHOUT a shell, honouring single and
 * double quotes so a path with a space survives.
 *
 * A shell is not used anywhere in this server, and this function is why it does
 * not need to be: `spawn` receives a program and a list, so no argument — least
 * of all a file path an agent passed to a tool — is ever parsed as syntax.
 */
export function tokenise(raw: string | undefined): string[] {
  const value = presence(raw);
  if (value === undefined) return [];

  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  let started = false;

  for (const char of value) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else current += char;
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }

    if (/\s/.test(char)) {
      if (started) tokens.push(current);
      current = "";
      started = false;
      continue;
    }

    current += char;
    started = true;
  }

  if (started) tokens.push(current);

  return tokens;
}
