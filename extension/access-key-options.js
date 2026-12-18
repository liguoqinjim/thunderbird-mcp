"use strict";

(() => {
  const byId = id => document.getElementById(id);
  const form = byId("createKey");
  const { label, addresses, expiry, restrictTo, expire } = form.elements;
  const account = byId("keyAccounts");
  const editor = byId("keyEditor");
  const submit = form.querySelector("[type=submit]");
  const mode = byId("keyMode");
  const add = byId("addKey");
  const status = byId("keyStatus");
  const error = byId("keyError");
  const field = byId("newKey").querySelector("input");
  let enabled = false;
  let busy = false;
  let keys = [];
  let editingKey;
  const toolBoxes = Array.from(byId("keyTools").querySelectorAll("input"));
  const toolLabels = { searchMessages: "搜索邮件", getMessage: "读取正文" };

  function render(accounts, tools) {
    document.body.classList.toggle("sharedMode", !enabled);
    byId("exitKeyMode").hidden = true;
    byId("keyActions").hidden = !editor.hidden;
    for (const box of toolBoxes) box.disabled = !tools.some(t => t.name === box.value && t.enabled);
    byId("keyLimits").hidden = accounts.every(a => a.allowed) && toolBoxes.every(box => !box.disabled);
    byId("keyState").textContent = enabled ? "分权已开启" : "分权未开启";
    byId("keyState").classList.toggle("active", enabled);
    status.textContent = enabled ? "点击「编辑权限」为每把密钥单独设置邮箱和功能。" : "正在使用共享 Token。开启分权后，旧 Token 将立即失效。";
    mode.textContent = enabled ? "关闭分权模式" : "开启分权模式";
    mode.classList.toggle("secondary", enabled);
    add.hidden = !enabled;
    byId("keyTable").hidden = !enabled || !keys.length;
    byId("noKeys").hidden = !enabled || keys.length > 0;
    const list = byId("clientKeys");
    list.replaceChildren();
    for (const key of keys) {
      const row = list.insertRow();
      row.insertCell().textContent = key.id;
      const cell = row.insertCell();
      cell.textContent = key.accountKeys.map(id => {
        const owner = accounts.find(a => a.id === id);
        return `${owner?.name || id}${owner?.allowed ? "" : "（不可用）"}`;
      }).join("、");
      const scope = document.createElement("div");
      scope.className = "mode-note";
      scope.textContent = key.toAllowlist ? `仅 To：${key.toAllowlist.join("、")}` : "所选邮箱内不限收件人";
      cell.append(scope);
      const permissions = row.insertCell();
      for (const name of key.tools) {
        const line = document.createElement("div");
        line.textContent = toolLabels[name] + (tools.some(t => t.name === name && t.enabled) ? "" : "（已禁用）");
        permissions.append(line);
      }
      row.insertCell().textContent = !key.expiresAt ? "永久" : Date.parse(key.expiresAt) <= Date.now() ? "已过期" : new Date(key.expiresAt).toLocaleString();
      const revoke = document.createElement("button");
      revoke.textContent = "撤销";
      revoke.onclick = () => {
        if (window.confirm(`撤销「${key.id}」？使用它的客户端将立即失去访问权限。`)) update("revoke", { tokenSha256: key.tokenSha256 });
      };
      const edit = document.createElement("button");
      edit.className = "editKey";
      edit.textContent = "编辑权限";
      edit.onclick = () => openEditor(key);
      row.insertCell().append(edit, revoke);
    }
    account.replaceChildren(account.querySelector("legend"));
    for (const a of accounts) {
      const item = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = a.id;
      box.disabled = !a.allowed;
      box.onchange = showScope;
      item.append(box, ` ${a.name} (${a.id})`);
      account.append(item);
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
    setBusy(true);
    if (action === "create") submit.textContent = "正在创建…";
    try {
      const { accounts } = await browser.mcpServer.getAccountAccessConfig();
      const { tools } = await browser.mcpServer.getToolAccessConfig();
      const result = await browser.mcpServer.manageAccessKeys(action, data);
      if (result.error) {
        if (!editor.hidden) error.textContent = "保存失败。请检查名称和收件地址；若权限已变更，请重新打开设置页。";
        else status.textContent = "无法更新密钥，请检查密钥配置。";
        return;
      }
      enabled = result.enabled;
      keys = result.keys;
      render(accounts, tools);
      if (action === "edit") {
        setEditing(false);
        status.textContent = `「${data.id}」权限已保存，原密钥继续有效。`;
      }
      if (result.token) {
        form.hidden = true;
        byId("newKey").hidden = false;
        byId("keyTitle").textContent = `已创建「${data.id}」`;
        field.value = result.token;
        byId("copyStatus").textContent = "正在复制…";
        field.focus({ preventScroll: true });
        editor.scrollIntoView({ block: "nearest" });
        await copy();
      }
    } catch {
      (editor.hidden ? status : error).textContent = "操作未完成，请重新打开设置页检查密钥列表。";
    } finally {
      setBusy(false);
      submit.textContent = editingKey ? "保存权限" : "创建并复制密钥";
    }
  }
  const clearShared = byId("clearSharedToken");
  function setBusy(value) {
    busy = mode.disabled = add.disabled = submit.disabled = value;
    clearShared.disabled = byId("confirmExit").disabled = byId("cancelExit").disabled = value;
  }
  clearShared.onclick = async () => {
    if (!enabled || busy || !window.confirm("确定清除旧固定 Token？MCP 服务会短暂重启，分权保持开启。")) return;
    const notice = byId("clearSharedStatus");
    setBusy(true);
    notice.textContent = "正在清除…";
    try {
      if (!await window.saveStableAuthTokenValue("")) throw new Error();
      notice.textContent = "已清除固定 Token，分权仍开启。";
    } catch {
      notice.textContent = "未确认清除成功，请保持分权开启并检查服务状态。";
    } finally {
      setBusy(false);
    }
  };
  mode.onclick = () => {
    if (!enabled) {
      if (window.confirm("共享 Token 将立即失效。创建并配置新密钥前，客户端将无法访问。确定开启？")) update("enable");
      return;
    }
    byId("clearSharedStatus").textContent = "";
    byId("keyActions").hidden = true;
    byId("exitKeyMode").hidden = false;
    byId("cancelExit").focus();
  };
  byId("confirmExit").onclick = () => update("disable");
  byId("cancelExit").onclick = () => {
    byId("exitKeyMode").hidden = true;
    byId("keyActions").hidden = false;
    mode.focus();
  };
  function showScope() {
    byId("toFields").hidden = addresses.disabled = !restrictTo.checked;
    byId("expiryFields").hidden = expiry.disabled = !expire.checked;
    byId("keyScope").textContent = `已选 ${account.querySelectorAll(":checked").length} 个邮箱 · 只读 · ${restrictTo.checked ? "所有所选邮箱均限制 To" : "全部邮件"} · ${expire.checked ? "到期自动失效" : "永久有效"}`;
  }
  restrictTo.onchange = expire.onchange = showScope;
  function setEditing(editing) {
    byId("keyActions").hidden = editing;
    byId("keyTable").inert = editing;
    editor.hidden = !editing;
    if (!editing) {
      field.value = "";
      add.focus();
    }
  }
  add.onclick = () => openEditor();
  function openEditor(key) {
    if (!enabled || busy || !byId("exitKeyMode").hidden) return;
    editingKey = key;
    form.reset();
    label.value = key?.id || "";
    label.readOnly = !!key;
    for (const box of account.querySelectorAll("input")) box.checked = !box.disabled && !!key?.accountKeys.includes(box.value);
    for (const box of toolBoxes) box.checked = !box.disabled && (!key || key.tools.includes(box.value));
    restrictTo.checked = !!key?.toAllowlist;
    addresses.value = key?.toAllowlist?.join(",") || "";
    expire.checked = !!key?.expiresAt;
    if (expire.checked) {
      const date = new Date(key.expiresAt);
      expiry.value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, -1);
    }
    submit.textContent = key ? "保存权限" : "创建并复制密钥";
    showScope();
    form.hidden = false;
    byId("newKey").hidden = true;
    byId("keyTitle").textContent = key ? `编辑「${key.id}」的权限` : "创建密钥";
    error.textContent = "";
    setEditing(true);
    label.focus({ preventScroll: true });
    editor.scrollIntoView({ block: "nearest" });
  }
  form.onsubmit = event => {
    event.preventDefault();
    const id = label.value.trim();
    if (!/^[\w.-]{1,64}$/.test(id)) { error.textContent = "名称只能使用英文字母、数字、点、下划线和短横线。"; return; }
    if (!editingKey && keys.some(k => k.id === id)) { error.textContent = "名称已使用，请换一个名称。"; return; }
    const accountKeys = Array.from(account.querySelectorAll(":checked"), box => box.value);
    if (!accountKeys.length) { error.textContent = "请至少勾选一个授权邮箱。"; return; }
    const tools = toolBoxes.filter(box => box.checked && !box.disabled).map(box => box.value);
    if (!tools.length) { error.textContent = "请至少勾选一个功能。"; return; }
    const data = { id, accountKeys, tools };
    if (restrictTo.checked) data.toAllowlist = addresses.value.split(",").map(a => a.trim());
    if (expire.checked) {
      if (!(Date.parse(expiry.value) > Date.now())) { error.textContent = "请选择未来的过期时间。"; return; }
      data.expiresAt = new Date(expiry.value).toISOString();
    }
    if (editingKey) data.previous = JSON.stringify(editingKey);
    update(editingKey ? "edit" : "create", data);
  };
  byId("copyKey").onclick = copy;
  byId("cancelKey").onclick = byId("doneKey").onclick = () => { if (!busy) setEditing(false); };
  form.onkeydown = event => {
    if (event.key === "Escape" && !busy) setEditing(false);
  };
  window.addEventListener("pagehide", () => { field.value = ""; });
  update("list");
})();
