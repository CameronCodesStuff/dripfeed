// Thin wrapper around Composio's REST API (no Node SDK needed, so this runs
// fine on Workers). Needs the COMPOSIO_API_KEY and COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID
// Worker secrets. See README "Composio setup" for how to get both.
//
// IMPORTANT: the two tool slugs below (INSTAGRAM_CREATE_MEDIA_CONTAINER /
// INSTAGRAM_PUBLISH_MEDIA) mirror Meta's own two-step Graph API publishing
// flow (create a media container from a video URL, poll until it's ready,
// then publish it). Composio's exact slugs can change - before going live,
// list Instagram's tools with:
//   curl "https://backend.composio.dev/api/v3.1/tools?toolkit_slug=instagram" \
//     -H "x-api-key: $COMPOSIO_API_KEY"
// and update TOOL_SLUGS below if the names differ.

const BASE = "https://backend.composio.dev/api/v3.1";

const TOOL_SLUGS = {
  createContainer: "INSTAGRAM_CREATE_MEDIA_CONTAINER",
  publish: "INSTAGRAM_PUBLISH_MEDIA",
};

async function composioFetch(env, path, init = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "x-api-key": env.COMPOSIO_API_KEY,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Composio ${init.method || "GET"} ${path} failed: ${res.status} ${JSON.stringify(body)}`);
  }
  return body;
}

// Starts a hosted OAuth connection for a given app user. Returns a redirect
// URL the frontend should send the user to; Composio redirects back to
// `callbackUrl` when done.
async function createConnectLink(env, { userId, callbackUrl }) {
  const body = await composioFetch(env, "/connected_accounts/link", {
    method: "POST",
    body: JSON.stringify({
      user_id: userId,
      auth_config_id: env.COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID,
      callback_url: callbackUrl,
    }),
  });
  return { redirectUrl: body.redirect_url || body.redirectUrl, connectionId: body.id };
}

async function getConnectedAccount(env, connectionId) {
  return composioFetch(env, `/connected_accounts/${connectionId}`);
}

async function executeTool(env, slug, { connectedAccountId, arguments: args }) {
  return composioFetch(env, `/tools/execute/${slug}`, {
    method: "POST",
    body: JSON.stringify({ connected_account_id: connectedAccountId, arguments: args }),
  });
}

// Posts a video as an Instagram Reel. `videoUrl` must be a publicly
// reachable HTTPS URL (Meta's servers fetch it server-side) - a Firebase
// Storage download URL works.
async function postReel(env, { connectedAccountId, videoUrl, caption }) {
  const container = await executeTool(env, TOOL_SLUGS.createContainer, {
    connectedAccountId,
    arguments: { video_url: videoUrl, caption, media_type: "REELS" },
  });

  const containerId =
    container?.data?.id || container?.data?.container_id || container?.data?.creation_id;
  if (!containerId) {
    throw new Error(`Composio did not return a container id: ${JSON.stringify(container)}`);
  }

  // Video containers take a few seconds to process; poll before publishing.
  await waitForContainerReady(env, connectedAccountId, containerId);

  const published = await executeTool(env, TOOL_SLUGS.publish, {
    connectedAccountId,
    arguments: { creation_id: containerId },
  });

  const mediaId = published?.data?.id || published?.data?.media_id;
  if (!mediaId) {
    throw new Error(`Composio did not return a published media id: ${JSON.stringify(published)}`);
  }
  return { mediaId };
}

async function waitForContainerReady(env, connectedAccountId, containerId, attempts = 10) {
  for (let i = 0; i < attempts; i++) {
    const status = await executeTool(env, TOOL_SLUGS.createContainer.replace("CREATE", "GET_STATUS"), {
      connectedAccountId,
      arguments: { container_id: containerId },
    }).catch(() => null);

    const state = status?.data?.status_code || status?.data?.status;
    if (!status || state === "FINISHED") return;
    if (state === "ERROR" || state === "EXPIRED") {
      throw new Error(`Instagram media container failed: ${JSON.stringify(status)}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

module.exports = { createConnectLink, getConnectedAccount, executeTool, postReel };
