// Talks to the local Aether engine. The token is pasted once and kept in chrome.storage.local.
const DEFAULT_PORT = 47821;

export async function getConfig() {
  const { token = "", port = DEFAULT_PORT } = await chrome.storage.local.get(["token", "port"]);
  return { token: token.trim(), port: Number(port) || DEFAULT_PORT, base: `http://127.0.0.1:${Number(port) || DEFAULT_PORT}` };
}

export async function setConfig({ token, port }) {
  await chrome.storage.local.set({ token: (token || "").trim(), port: Number(port) || DEFAULT_PORT });
}

export async function health() {
  const { base } = await getConfig();
  const r = await fetch(`${base}/api/health`, { cache: "no-store" });
  return r.ok;
}

/** [major, minor] of the running app, or null while it is off (saves are queued then). */
export async function version() {
  try { return (await (await fetch(`${(await getConfig()).base}/api/health`, { cache: "no-store" })).json()).version.split(".").map(Number); } catch { return null; }
}

export async function fetchTags() {
  const { base, token } = await getConfig();
  const r = await fetch(`${base}/api/tags`, { headers: { "X-Aether-Token": token } });
  if (!r.ok) throw new Error(`tags ${r.status}`);
  return r.json();
}

// files: [{blob, name}]; meta.asset_kinds / asset_srcs are parallel to files.
// meta.target "case" sends it to the Case Board inbox instead (a separate, write-only drop box:
// it works while the board is locked and answers nothing about what is already there).
export async function postCapture(meta, files) {
  const { base, token } = await getConfig();
  const fd = new FormData();
  fd.append("meta", JSON.stringify(meta));
  for (const f of files) fd.append("files", f.blob, f.name);
  return fetch(`${base}${meta.target === "case" ? "/api/case/inbox" : "/api/capture"}`, { method: "POST", headers: { "X-Aether-Token": token }, body: fd });
}
