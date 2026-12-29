import { deleteJson, requireUserOrAgentApiConfig } from "../support/specguard-api.js";
import { requireString } from "./args.js";
import type { ToolDefinition, ToolResult } from "./types.js";

/**
 * `DELETE /api/v1/repositories/:repository_id/api_keys/:id` as a tool —
 * shipped in the platform (`specguard/config/routes.rb`,
 * `user_repository_api_keys_controller#destroy`, SPGD-754).
 *
 * == Replacement-mint-then-revoke is the rotation model
 *
 * The platform ships no `#regenerate`. Rotating a compromised key is therefore
 * two calls with tools this slice lands together: mint a replacement
 * (`create_repository_api_key`), deploy it, then revoke the old one here. That
 * ordering is stated in the description because it is the one thing an agent
 * must know before it revokes — revoke-first locks the repository's CI out
 * until a human intervenes.
 *
 * == The id is scoped to the repository
 *
 * `repository.api_keys.find_by(id: params[:id])` + an explicit raise — a key
 * id belonging to a DIFFERENT repository is a 404, not a cross-repository
 * delete. The bridge relies on that scoping entirely and adds no client-side
 * check of its own, for the reason every tool here states: the server is the
 * gate.
 *
 * == 204 with no body
 *
 * The same empty-body success `remove_repository` serves; the same reason
 * `deleteJson` exists rather than routing a 204 through `requestJson`.
 */
const revokeRepositoryApiKey: ToolDefinition = {
  name: "revoke_repository_api_key",
  title: "Revoke repository API key",
  description:
    "Revokes one CI API key on a SpecGuard repository. The key stops authenticating " +
    "immediately; every OTHER key on the repository keeps working, so CI keeps " +
    "ingesting if it holds a surviving key. " +
    "The `key_id` is scoped to `repository_id`: a key id belonging to a different " +
    "repository is refused 404, never a cross-repository delete. " +
    "Key rotation is mint-then-revoke, in that order: the platform has no regenerate, " +
    "so mint a replacement with `create_repository_api_key` and deploy it BEFORE " +
    "revoking the old one — revoke first and the repository's CI is locked out until " +
    "a human mints a new key in a browser. " +
    "Authorization is the `keys_manage` capability — a member without it is refused " +
    "403 in SpecGuard's own words. A 204 means the key is revoked. " +
    "Takes `repository_id` (the numeric id `list_repositories` reports, or its `owner/name`, case-insensitive; the bridge sends it URL-encoded) and `key_id` — the mint " +
    "response carries the id of the key IT minted in its `api_key` block " +
    "(`create_repository_api_key`, or `add_repository` for the registration key), and every OTHER " +
    "key's id comes from `list_repository_api_keys`. " +
    "It authenticates with EITHER of this server's two key-administration credentials, whichever " +
    "is set: SPECGUARD_AGENT_API_KEY (an sga_… key — the call then reaches only the repositories " +
    "granted onto that key at mint time, and only where the grant carries `keys.manage`; a " +
    "repository outside that set answers 404 in SpecGuard's own words, never a probe here) and, " +
    "when that is not set, SPECGUARD_USER_API_KEY (an sgu_… key, the same credential " +
    "`add_repository` writes with). With both set the agent key wins, so the revoke answers inside " +
    "the same set `list_repositories` reports. " +
    "Either way it is a DIFFERENT credential from the sgk_… repository key " +
    "`get_repository_overview` uses; SpecGuard refuses each in the other's place.",
  inputSchema: {
    type: "object",
    properties: {
      repository_id: {
        type: "string",
        description:
          "The repository the key belongs to — its numeric id (as `add_repository` " +
          "returns and `list_repositories` reports) or its `owner/name` (case-insensitive, as " +
          "`list_repositories` reports `full_name`); the bridge sends it URL-encoded.",
      },
      key_id: {
        type: "string",
        description:
          "The id of the key to revoke. The mint response carries the id of the key IT minted " +
          "in its `api_key` block (`create_repository_api_key`, or `add_repository` for the " +
          "registration key); every OTHER key's id comes from `list_repository_api_keys` — keys " +
          "minted in the web panel or in an earlier session have no other bridge-learnable id. " +
          "Scoped to `repository_id`: a foreign key id is refused 404.",
      },
    },
    required: ["repository_id", "key_id"],
    // Closed for the reason every tool here states — and on a DESTRUCTIVE path,
    // a silently dropped misspelled argument must not be able to leave the
    // agent believing it revoked a key the call never named.
    additionalProperties: false,
  },

  async run(args, context): Promise<ToolResult> {
    const repositoryId = requireString(args["repository_id"], "repository_id");
    const keyId = requireString(args["key_id"], "key_id");

    const api = requireUserOrAgentApiConfig(context.config);

    const body = await deleteJson(
      api,
      `/api/v1/repositories/${encodeURIComponent(repositoryId)}/api_keys/${encodeURIComponent(keyId)}`,
      context.fetch,
    );

    // 204 with no body — the tool's own words, because the deployment's whole
    // answer was "no content".
    return {
      text:
        body === ""
          ? `Key ${keyId} revoked (204). Other keys on the repository keep authenticating.`
          : body,
      structured: { repository_id: repositoryId, key_id: keyId, revoked: true },
    };
  },
};

export default revokeRepositoryApiKey;
