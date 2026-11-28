// The reference app's landing page: talks only to its own origin. Sign-up and sign-in go to core-auth
// (/api/auth/*), which sets an HttpOnly session cookie; every later call sends that cookie (same origin) and
// core-auth's guard reads it. core-auth also returns the session token in the JSON body (for bearer clients): this
// page drops it as soon as the answer is parsed and never keeps or stores it; the cookie is all it relies on.
const $ = (id) => document.getElementById(id);
const status = (text) => {
  $("status").textContent = text;
};

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  // Never keep the bearer token core-auth puts in the body: the HttpOnly cookie carries the session.
  if (data && typeof data === "object") delete data.token;
  return { ok: res.ok, status: res.status, data };
}

const fields = (form) => Object.fromEntries(new FormData(form).entries());
const reason = (res) => (res.data && (res.data.message || (res.data.error && (res.data.error.message || res.data.error)))) || `HTTP ${res.status}`;

async function showWorkspaces() {
  const res = await api("GET", "/api/workspaces");
  const list = $("workspaces");
  list.replaceChildren();
  for (const ws of (res.ok && res.data && res.data.workspaces) || []) {
    const item = document.createElement("li");
    item.textContent = `${ws.name} (${ws.role})`;
    list.append(item);
  }
}

async function refresh() {
  const me = await api("GET", "/api/auth/me");
  const signedIn = me.ok && me.data && me.data.user;
  $("signed-out").hidden = Boolean(signedIn);
  $("signed-in").hidden = !signedIn;
  if (signedIn) {
    $("who").textContent = me.data.user.email || me.data.user.displayName || me.data.user.id;
    await showWorkspaces();
  }
}

$("sign-up").addEventListener("submit", async (event) => {
  event.preventDefault();
  const res = await api("POST", "/api/auth/sign-up/email", fields(event.target));
  status(res.ok ? "Account created." : `Sign-up failed: ${reason(res)}`);
  if (res.ok) await refresh();
});

$("sign-in").addEventListener("submit", async (event) => {
  event.preventDefault();
  const res = await api("POST", "/api/auth/sign-in/email", fields(event.target));
  status(res.ok ? "Signed in." : `Sign-in failed: ${reason(res)}`);
  if (res.ok) await refresh();
});

$("create-workspace").addEventListener("submit", async (event) => {
  event.preventDefault();
  const res = await api("POST", "/api/workspaces", fields(event.target));
  status(res.ok ? `Workspace "${res.data.workspace.name}" created.` : `Could not create the workspace: ${reason(res)}`);
  if (res.ok) {
    event.target.reset();
    await showWorkspaces();
  }
});

$("sign-out").addEventListener("click", async () => {
  await api("POST", "/api/auth/sign-out", {});
  status("Signed out.");
  await refresh();
});

refresh().catch(() => status("Could not reach the API."));
