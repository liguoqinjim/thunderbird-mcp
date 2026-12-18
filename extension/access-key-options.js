"use strict";

(async () => {
  const form = document.getElementById("createKey");
  const mode = document.getElementById("keyMode");
  const status = document.getElementById("keyStatus");
  const list = document.getElementById("clientKeys");
  const secret = document.getElementById("newKey");
  const field = secret.querySelector("input");
  function dismiss() {
    field.value = "";
    secret.hidden = true;
  }
  secret.querySelector("button").onclick = dismiss;
  window.addEventListener("pagehide", dismiss);
  async function update(action, data = {}) {
    dismiss();
    status.textContent = "";
    try {
      const result = await browser.mcpServer.manageAccessKeys(action, data);
      if (result.error) { status.textContent = result.error; return; }
      mode.disabled = false;
      const enabled = result.enabled;
      form.hidden = !enabled;
      status.textContent = enabled ? "Key mode active. Shared token blocked." : "Key mode off. Shared token active.";
      mode.textContent = enabled ? "Disable key mode (restore shared token)" : "Enable key mode";
      mode.onclick = () => {
        if (enabled && !window.confirm("Restore shared-token access to all globally enabled tools and accounts?")) return;
        update(enabled ? "disable" : "enable");
      };
      list.replaceChildren();
      for (const key of result.keys) {
        const row = document.createElement("li");
        row.textContent = `${key.id} — ${key.accountKey} — ${key.toAllowlist?.join(", ") || "any To"} — ${key.expiresAt || "no expiry"} `;
        const revoke = document.createElement("button");
        revoke.textContent = "Revoke";
        revoke.onclick = () => update("revoke", { tokenSha256: key.tokenSha256 });
        row.append(revoke);
        list.append(row);
      }
      if (result.token) {
        form.reset();
        secret.hidden = false;
        field.value = result.token;
        field.select();
      }
    } catch { status.textContent = "Cannot load access keys."; }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const { label, account, addresses, expiry } = form.elements;
    const data = { id: label.value, accountKey: account.value };
    if (addresses.value.trim()) data.toAllowlist = addresses.value.split(",").map(a => a.trim());
    if (expiry.value) data.expiresAt = new Date(expiry.value).toISOString();
    update("create", data);
  };
  await update("list");
  const { accounts } = await browser.mcpServer.getAccountAccessConfig();
  for (const account of accounts) {
    if (account.allowed) form.elements.account.add(new Option(`${account.name} (${account.id})`, account.id));
  }
})();
