const { verifyFirebaseIdToken } = require("./verify-firebase-token");
const { getDoc, setDoc, runQuery } = require("./firestore");
const { createConnectLink, getConnectedAccount, postReel } = require("./composio");
const { generateCaption } = require("./openai");
const { computeNextPostAt } = require("./schedule-utils");

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.APP_URL,
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}

function json(env, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(env) },
  });
}

async function requireUser(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  const idToken = authHeader.replace(/^Bearer\s+/i, "");
  if (!idToken) throw new Error("Missing Authorization header");
  return verifyFirebaseIdToken(idToken, env.GCP_PROJECT_ID);
}

async function handleConnectInstagram(request, env) {
  const { uid } = await requireUser(request, env);
  const { redirectUrl, connectionId } = await createConnectLink(env, {
    userId: uid,
    callbackUrl: `${env.WORKER_URL}/api/instagram-callback?uid=${uid}`,
  });
  await setDoc(env, `users/${uid}`, { composioConnectionId: connectionId, igConnected: false });
  return json(env, { redirectUrl });
}

async function handleInstagramCallback(request, env) {
  const url = new URL(request.url);
  const uid = url.searchParams.get("uid");
  const fail = (msg) => Response.redirect(`${env.APP_URL}/?instagram=error&reason=${encodeURIComponent(msg)}`, 302);

  if (!uid) return fail("missing_uid");

  const user = await getDoc(env, `users/${uid}`);
  if (!user || !user.data.composioConnectionId) return fail("no_pending_connection");

  const connection = await getConnectedAccount(env, user.data.composioConnectionId);
  const status = connection?.status || connection?.data?.status;
  if (status !== "ACTIVE" && status !== "ACTIVE_UNVERIFIED") {
    return fail(`connection_status_${status}`);
  }

  const igUsername =
    connection?.data?.metadata?.username || connection?.data?.metadata?.name || null;

  const patch = {
    igConnected: true,
    composioConnectedAccountId: user.data.composioConnectionId,
    igUsername,
  };
  if (!user.data.nextPostAt && user.data.dailyPostTime && user.data.timezone) {
    patch.nextPostAt = computeNextPostAt(user.data.dailyPostTime, user.data.timezone);
  }
  await setDoc(env, `users/${uid}`, patch);

  return Response.redirect(`${env.APP_URL}/?instagram=connected`, 302);
}

async function handleDisconnectInstagram(request, env) {
  const { uid } = await requireUser(request, env);
  await setDoc(env, `users/${uid}`, {
    igConnected: false,
    composioConnectedAccountId: null,
    igUsername: null,
  });
  return json(env, { ok: true });
}

async function handleFetch(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders(env) });
  }

  const url = new URL(request.url);
  try {
    if (url.pathname === "/api/connect-instagram" && request.method === "POST") {
      return await handleConnectInstagram(request, env);
    }
    if (url.pathname === "/api/instagram-callback" && request.method === "GET") {
      return await handleInstagramCallback(request, env);
    }
    if (url.pathname === "/api/disconnect-instagram" && request.method === "POST") {
      return await handleDisconnectInstagram(request, env);
    }
    return json(env, { error: "Not found" }, 404);
  } catch (err) {
    return json(env, { error: err.message }, 400);
  }
}

// ---- Cron: post the next queued video for every user whose time has come --

async function postForUser(env, user) {
  const queue = await runQuery(env, {
    parent: `users/${user.id}`,
    from: "queue",
    where: [["status", "==", "queued"]],
    orderBy: { field: "uploadedAt", dir: "ASCENDING" },
    limit: 1,
  });

  if (queue.length === 0) {
    await setDoc(env, `users/${user.id}`, {
      nextPostAt: computeNextPostAt(user.data.dailyPostTime, user.data.timezone),
      lastSkipReason: "queue_empty",
    });
    return;
  }

  const video = queue[0];
  try {
    const { caption, hashtags } = await generateCaption(env, {
      niche: user.data.niche,
      note: video.data.note,
      fileName: video.data.fileName,
    });
    const fullCaption = hashtags.length ? `${caption}\n\n${hashtags.map((h) => `#${h}`).join(" ")}` : caption;

    const { mediaId } = await postReel(env, {
      connectedAccountId: user.data.composioConnectedAccountId,
      videoUrl: video.data.downloadUrl,
      caption: fullCaption,
    });

    await setDoc(env, video.path, {
      status: "posted",
      postedAt: new Date(),
      caption,
      hashtags,
      igMediaId: mediaId,
    });
  } catch (err) {
    await setDoc(env, video.path, {
      status: "failed",
      failedAt: new Date(),
      errorMessage: String(err.message || err),
    });
  }

  await setDoc(env, `users/${user.id}`, {
    nextPostAt: computeNextPostAt(user.data.dailyPostTime, user.data.timezone),
    lastSkipReason: null,
  });
}

async function handleScheduled(env) {
  const now = new Date();
  const dueUsers = await runQuery(env, {
    from: "users",
    where: [
      ["igConnected", "==", true],
      ["nextPostAt", "<=", now],
    ],
    limit: 25,
  });

  for (const user of dueUsers) {
    try {
      await postForUser(env, user);
    } catch (err) {
      // Don't let one user's failure block the rest of the batch.
      console.error(`Failed to process user ${user.id}:`, err.message);
    }
  }
}

module.exports = {
  async fetch(request, env) {
    return handleFetch(request, env);
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(handleScheduled(env));
  },
};
