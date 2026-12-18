"use strict";

(() => {
  const byId = id => document.getElementById(id);
  const form = byId("createKey");
  const { label, account, addresses, expiry, restrictTo, expire } = form.elements;
  const dialog = byId("keyDialog");
  const mode = byId("keyMode");
  const add = byId("addKey");
  const status = byId("keyStatus");
  const error = byId("keyError");
  const field = byId("newKey").querySelector("input");
  let enabled = false;
  let busy = false;
  let keys = [];

  function render(accounts) {
    byId("keyState").textContent = enabled ? "分权已开启" : "分权未开启";
    byId("keyState").classList.toggle("active", enabled);
    status.textContent = enabled ? "共享 Token 已停用。每个客户端只能搜索和读取授权邮箱。" : "正在使用共享 Token。开启分权后，旧 Token 将立即失效。";
    mode.textContent = enabled ? "关闭分权模式" : "开启分权模式";
    mode.classList.toggle("secondary", enabled);
    add.hidden = !enabled;
    byId("keyTable").hidden = !keys.length;
    byId("noKeys").hidden = !enabled || keys.length > 0;
    const list = byId("clientKeys");
    list.replaceChildren();
    for (const key of keys) {
      const row = list.insertRow();
      row.insertCell().textContent = key.id;
      const owner = accounts.find(a => a.id === key.accountKey);
      const cell = row.insertCell();
      cell.textContent = owner?.name || key.accountKey;
      const scope = document.createElement("div");
      scope.className = "mode-note";
      scope.textContent = !owner?.allowed ? "账号不可用" : key.toAllowlist ? `仅 To：${key.toAllowlist.join("、")}` : "全部邮件";
      cell.append(scope);
      row.insertCell().textContent = !key.expiresAt ? "永久" : Date.parse(key.expiresAt) <= Date.now() ? "已过期" : new Date(key.expiresAt).toLocaleString();
      const revoke = document.createElement("button");
      revoke.textContent = "撤销";
      revoke.onclick = () => {
        if (window.confirm(`撤销「${key.id}」？使用它的客户端将立即失去访问权限。`)) update("revoke", { tokenSha256: key.tokenSha256 });
      };
      row.insertCell().append(revoke);
    }
    account.options.length = 1;
    for (const a of accounts) {
      if (a.allowed) account.add(new Option(`${a.name} (${a.id})`, a.id));
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(field.value);
      byId("copyStatus").textContent = "已复制。请粘贴到对应客户端的密钥设置中。";
    } catch {
      field.select();
      byId("copyStatus").textContent = "自动复制失败。密钥已选中，请按 ⌘C 或 Ctrl+C 手动复制。";
    }
  }

  async function update(action, data = {}) {
    if (busy) return;
    busy = true;
    mode.disabled = add.disabled = form.querySelector("[type=submit]").disabled = true;
    try {
      const { accounts } = await browser.mcpServer.getAccountAccessConfig();
      const result = await browser.mcpServer.manageAccessKeys(action, data);
      if (result.error) {
        if (dialog.open) error.textContent = "创建失败，请检查名称是否重复、收件地址是否正确，以及邮箱是否仍获授权。";
        else status.textContent = "无法更新密钥，请检查密钥配置。";
        return;
      }
      enabled = result.enabled;
      keys = result.keys;
      render(accounts);
      if (result.token) {
        form.hidden = true;
        byId("newKey").hidden = false;
        byId("keyTitle").textContent = `已创建「${data.id}」`;
        field.value = result.token;
        field.focus();
        await copy();
      }
    } catch {
      (dialog.open ? error : status).textContent = "操作未完成，请重新打开设置页检查密钥列表。";
    } finally {
      busy = false;
      mode.disabled = add.disabled = form.querySelector("[type=submit]").disabled = false;
    }
  }
  mode.onclick = () => {
    const warning = enabled ? "关闭分权将恢复共享 Token 及全部全局权限。确定关闭？" : "共享 Token 将立即失效。创建并配置新密钥前，客户端将无法访问。确定开启？";
    if (window.confirm(warning)) update(enabled ? "disable" : "enable");
  };
  function showScope() {
    byId("toFields").hidden = addresses.disabled = !restrictTo.checked;
    byId("expiryFields").hidden = expiry.disabled = !expire.checked;
    byId("keyScope").textContent = `只读 · ${restrictTo.checked ? "仅匹配 To 的邮件" : "所选邮箱的全部邮件"} · ${expire.checked ? "到期自动失效" : "永久有效"}`;
  }
  restrictTo.onchange = expire.onchange = showScope;
  add.onclick = async () => {
    await update("list");
    if (!enabled || busy) return;
    if (account.options.length < 2) { status.textContent = "请先在下方 Account Access 选择邮箱并保存。"; return; }
    form.reset();
    showScope();
    form.hidden = false;
    byId("newKey").hidden = true;
    byId("keyTitle").textContent = "创建密钥";
    error.textContent = "";
    dialog.showModal();
  };
  form.onsubmit = event => {
    event.preventDefault();
    const id = label.value.trim();
    if (!/^[\w.-]{1,64}$/.test(id)) { error.textContent = "名称只能使用英文字母、数字、点、下划线和短横线。"; return; }
    if (keys.some(k => k.id === id)) { error.textContent = "名称已使用，请换一个名称。"; return; }
    const data = { id, accountKey: account.value };
    if (restrictTo.checked) data.toAllowlist = addresses.value.split(",").map(a => a.trim());
    if (expire.checked) {
      if (!(Date.parse(expiry.value) > Date.now())) { error.textContent = "请选择未来的过期时间。"; return; }
      data.expiresAt = new Date(expiry.value).toISOString();
    }
    update("create", data);
  };
  byId("copyKey").onclick = copy;
  byId("cancelKey").onclick = byId("doneKey").onclick = () => { if (!busy) dialog.close(); };
  dialog.oncancel = event => { if (busy || field.value) event.preventDefault(); };
  dialog.onclose = () => { field.value = ""; };
  window.addEventListener("pagehide", () => { field.value = ""; });
  update("list");
})();
