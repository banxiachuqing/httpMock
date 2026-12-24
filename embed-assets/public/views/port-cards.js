// 首页：端口卡片渲染 + 新建端口弹窗
import { navigate } from '../router.js';
import { showToast } from '../toast.js';
import { SYSLOG_SEVERITY_NAMES } from '../syslog-names.js';

function relativeTime(ts) {
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

function latestLogByPort(logs) {
  const latest = new Map();
  for (const entry of logs) {
    if (!entry.method && !entry.protocol) continue; // 过滤 resolver-warn 等无请求条目
    const prev = latest.get(entry.port);
    if (!prev || entry.timestamp > prev.timestamp) latest.set(entry.port, entry);
  }
  return latest;
}

function endpointLabel(entry, endpoints) {
  // SFTP 事件预览必须先于通用 protocol 分支：sftp 条目也带 event（auth/upload/...），
  // 否则会被下面的 connect/disconnect 分支提前命中
  if (entry.protocol === 'sftp') {
    const label = { auth: '认证', auth_failed: '认证失败', upload: '上传', download: '下载', mkdir: '建目录', rmdir: '删目录', remove: '删除', rename: '重命名' }[entry.event] || 'SFTP';
    // 告警条目没有路径，用正文兜底，避免出现悬空分隔符「登录 · 」
    const detail = entry.path || entry.message || '';
    return detail ? `${label} · ${detail}` : label;
  }
  if (entry.protocol) {
    if (entry.event) return entry.event === 'connect' ? '连接建立' : '连接断开';
    // Syslog 解析成功时显示 severity 名 · hostname；未解析（raw）走通用形式
    if (entry.syslog?.hostname) {
      const sev = SYSLOG_SEVERITY_NAMES[entry.syslog.severity] || 'unparsed';
      return `${sev} · ${entry.syslog.hostname}`;
    }
    return `${entry.protocol.toUpperCase()} · ${entry.bytes} B`;
  }
  if (entry.operationName) return entry.operationName === '?wsdl' ? '?wsdl' : entry.operationName;
  if (!entry.matched || !entry.endpointId) return `无路由 · ${entry.path}`;
  const ep = endpoints.find((e) => e.id === entry.endpointId);
  if (ep?.name) return ep.name;
  return ep ? `${ep.method} ${ep.path}` : entry.path;
}

function buildCard(p, state, lastEntry, api, { onEdit, onDelete } = {}) {
  const isWs = p.type === 'ws';
  const isSftp = p.type === 'sftp';
  const isCapture = p.type === 'tcp' || p.type === 'udp' || p.type === 'syslog';
  const type = p.type || 'http';
  const card = document.createElement('article');
  card.className = 'port-card';
  card.dataset.port = String(p.port);
  card.dataset.enabled = String(p.enabled !== false);
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `端口 ${p.port}${p.tls === true ? '（HTTPS）' : ''} 详情`);

  const portStatus = state.runtimeStatus[String(p.port)];
  const ledState = portStatus?.state === 'failed' ? 'failed'
    : portStatus?.state === 'running' ? 'running' : 'stopped';

  const head = document.createElement('header');
  head.className = 'port-card-head';

  const httpsHttp = type === 'http' && p.tls === true;
  const badge = document.createElement('span');
  badge.className = 'port-type-badge';
  if (httpsHttp) {
    // HTTP 与 HTTPS 互斥：启用 HTTPS 的 HTTP 接口端口只显示 HTTPS 徽标（不带 data-type，走 .port-tls-badge 的绿色）
    badge.classList.add('port-tls-badge');
    badge.textContent = 'HTTPS';
  } else {
    badge.dataset.type = type;
    badge.textContent = type.toUpperCase();
  }

  let tlsBadge = null;
  if (p.tls === true && !httpsHttp) {
    tlsBadge = document.createElement('span');
    tlsBadge.className = 'port-type-badge port-tls-badge';
    tlsBadge.textContent = 'HTTPS';
  }

  const num = document.createElement('span');
  num.className = 'port-card-number mono';
  num.textContent = `:${p.port}`;

  const led = document.createElement('span');
  led.className = 'led led-mini';
  led.dataset.state = ledState;

  // 编辑 / 删除：融合自端口详情页的操作入口；stopPropagation 防触发卡片跳转
  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'btn btn-icon port-card-edit';
  editBtn.title = '编辑端口';
  editBtn.setAttribute('aria-label', `编辑端口 ${p.port}`);
  editBtn.textContent = '✎';
  editBtn.addEventListener('click', (e) => { e.stopPropagation(); onEdit(p); });

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'btn btn-icon port-card-delete';
  deleteBtn.title = '删除端口';
  deleteBtn.setAttribute('aria-label', `删除端口 ${p.port}`);
  deleteBtn.textContent = '✕';
  deleteBtn.addEventListener('click', (e) => { e.stopPropagation(); onDelete(p); });

  const toggle = document.createElement('label');
  toggle.className = 'toggle port-card-toggle';
  toggle.addEventListener('click', (e) => e.stopPropagation());
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = p.enabled !== false;
  checkbox.setAttribute('aria-label', `启用端口 ${p.port}`);
  checkbox.addEventListener('change', async () => {
    checkbox.disabled = true;
    try {
      const updated = await api.updatePort(p.port, { enabled: checkbox.checked });
      Object.assign(p, updated);
      card.dataset.enabled = String(p.enabled !== false);
    } catch (e) {
      checkbox.checked = !checkbox.checked;
      showToast({ type: 'error', message: '切换失败：' + (e?.message || '未知错误') });
    } finally {
      checkbox.disabled = false;
    }
  });
  // 卡片空间紧凑：不渲染「启用」文字，悬浮提示走 title。
  // 勾选框由 .toggle-label::before 绘制（input 本身隐藏），label 元素不能省
  toggle.title = '启用';
  const toggleLabel = document.createElement('span');
  toggleLabel.className = 'toggle-label';
  toggle.append(checkbox, toggleLabel);

  // 开关放最左（端口号前），操作按钮靠右
  head.append(toggle, num, badge, ...(tlsBadge ? [tlsBadge] : []), led, editBtn, deleteBtn);

  const stats = document.createElement('dl');
  stats.className = 'port-card-stats';

  // 名称行：置于「接口/服务/类型」行之上；无名的旧端口（未清理的历史数据）不渲染此行
  let nameRow = null;
  if (p.name) {
    nameRow = document.createElement('div');
    const nameDt = document.createElement('dt');
    nameDt.textContent = '名称';
    const nameDd = document.createElement('dd');
    nameDd.className = 'port-card-name';
    nameDd.textContent = p.name;
    nameRow.append(nameDt, nameDd);
  }

  const epRow = document.createElement('div');
  const epDt = document.createElement('dt');
  const epDd = document.createElement('dd');
  if (isSftp) {
    epDt.textContent = '类型';
    epDd.textContent = 'SFTP 文件服务';
  } else if (isCapture) {
    epDt.textContent = '类型';
    epDd.textContent = type === 'syslog' ? 'Syslog 接收' : `${type.toUpperCase()} 抓包`;
  } else if (isWs) {
    const svcs = (state.services || []).filter((s) => s.port === p.port);
    const opsCount = svcs.reduce((n, s) => n + (s.operations?.length || 0), 0);
    epDt.textContent = '服务';
    epDd.textContent = `${svcs.length} 个 · ${opsCount} 操作`;
  } else {
    const eps = state.endpoints.filter((e) => e.port === p.port);
    const disabledCount = eps.filter((e) => e.enabled === false).length;
    epDt.textContent = '接口';
    epDd.textContent = disabledCount > 0
      ? `${eps.length} 个 · ${disabledCount} 个禁用`
      : `${eps.length} 个`;
  }
  epRow.append(epDt, epDd);

  const lastRow = document.createElement('div');
  const lastDt = document.createElement('dt');
  lastDt.textContent = '最近请求';
  const lastDd = document.createElement('dd');
  lastDd.className = 'port-card-last';
  if (lastEntry) {
    const nameSpan = document.createElement('span');
    nameSpan.textContent = endpointLabel(lastEntry, state.endpoints);
    const timeSpan = document.createElement('span');
    timeSpan.className = 'port-card-time';
    timeSpan.textContent = relativeTime(lastEntry.timestamp);
    lastDd.append(nameSpan, timeSpan);
  } else {
    lastDd.textContent = '—';
  }
  lastRow.append(lastDt, lastDd);

  stats.append(...(nameRow ? [nameRow] : []), epRow, lastRow);
  card.append(head, stats);

  const open = () => navigate(`#/port/${p.port}`);
  card.addEventListener('click', open);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
  });
  return card;
}

function buildNewCard() {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'port-card port-card-new';
  card.id = 'newPortCard';
  card.innerHTML = '<span class="plus">+</span><span>新建端口</span>';
  return card;
}

export function renderPortCards(state, { grid, countEl, api, onNewPort, onEditPort, onDeletePort }) {
  grid.innerHTML = '';
  countEl.textContent = String(state.ports.length);
  if (state.ports.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'port-empty-hint';
    hint.textContent = '还没有端口。点击"+ 新建端口"创建第一个 mock 端口。';
    grid.appendChild(hint);
  }
  const latest = latestLogByPort(state.logs);
  for (const p of state.ports) {
    grid.appendChild(buildCard(p, state, latest.get(p.port), api, {
      onEdit: onEditPort || (() => {}),
      onDelete: onDeletePort || (() => {}),
    }));
  }
  const newCard = buildNewCard();
  newCard.addEventListener('click', onNewPort);
  grid.appendChild(newCard);
}

export function nextFreePort(ports, start = 8080) {
  const used = new Set(ports.map((p) => p.port));
  let port = start;
  while (used.has(port)) port++;
  return port;
}

export function initNewPortDialog({ els, state, api }) {
  // Syslog 端口默认预填 514、SFTP 预填 2222；HTTPS 预填 8443；其他类型按 nextFreePort 从 8080 起（spec 2026-08-22 §8）
  const suggestedPort = (type, tls) =>
    String(nextFreePort(state.ports, type === 'syslog' ? 514 : type === 'sftp' ? 2222 : tls ? 8443 : 8080));

  const open = () => {
    els.newPortModal.querySelector('#newPortType').value = 'http';
    els.newPortName.value = '';
    els.newPortNumber.value = String(nextFreePort(state.ports));
    els.newPortSftpUser.value = 'mock';
    els.newPortSftpPass.value = 'mock';
    els.newPortSftpFields.hidden = true;
    els.newPortTls.checked = false;
    els.newPortTlsField.hidden = false;
    els.newPortError.hidden = true;
    els.newPortModal.hidden = false;
    els.newPortNumber.focus();
    els.newPortNumber.select();
    // L7：跟踪用户是否手改过端口号——type 切换只在未手改时覆写
    els.newPortNumber.dataset.userEdited = '0';
  };
  const close = () => { els.newPortModal.hidden = true; };
  const fail = (msg) => {
    els.newPortError.textContent = msg;
    els.newPortError.hidden = false;
  };
  const submit = async () => {
    const port = Number(els.newPortNumber.value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return fail('端口号必须是 1–65535 的整数');
    }
    if (state.ports.some((p) => p.port === port)) {
      return fail(`端口 ${port} 已存在`);
    }
    const type = els.newPortModal.querySelector('#newPortType').value || 'http';
    let sftp;
    if (type === 'sftp') {
      const username = els.newPortSftpUser.value.trim();
      const password = els.newPortSftpPass.value;
      if (!username) return fail('SFTP 用户名不能为空');
      if (username.length > 64) return fail('SFTP 用户名最多 64 字符');
      if (!password) return fail('SFTP 密码不能为空');
      if (password.length > 128) return fail('SFTP 密码最多 128 字符');
      sftp = { username, password };
    }
    const tls = (type === 'http' || type === 'ws') && els.newPortTls.checked;
    try {
      // 名称选填：传去除空白后的值，空串由服务端按类型生成默认名
      await api.createPort(port, type, els.newPortName.value.trim(), sftp, tls);
      state.ports = await api.listPorts();
      close();
      navigate(`#/port/${port}`);
    } catch (e) {
      fail(e?.message || '创建失败');
    }
  };

  els.newPortClose.addEventListener('click', close);
  els.newPortBackdrop.addEventListener('click', close);
  els.newPortCancel.addEventListener('click', close);
  els.newPortCreate.addEventListener('click', submit);
  els.newPortNumber.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });
  els.newPortName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });
  // L7：手改端口号时打标，避免后续 type 切换覆盖
  els.newPortNumber.addEventListener('input', () => {
    els.newPortNumber.dataset.userEdited = '1';
  });
  // 类型切换：仅当用户未手改过端口号才覆写；HTTPS 开关仅 http/ws 可用，切换类型时复位
  els.newPortModal.querySelector('#newPortType').addEventListener('change', (e) => {
    els.newPortTls.checked = false;
    els.newPortTlsField.hidden = !(e.target.value === 'http' || e.target.value === 'ws');
    if (els.newPortNumber.dataset.userEdited !== '1') {
      els.newPortNumber.value = suggestedPort(e.target.value, false);
    }
    els.newPortSftpFields.hidden = e.target.value !== 'sftp';
    els.newPortError.hidden = true;
  });
  // HTTPS 开关切换：未手改过端口号时按 8443/8080 预填
  els.newPortTls.addEventListener('change', () => {
    els.newPortError.hidden = true;
    if (els.newPortNumber.dataset.userEdited !== '1') {
      const type = els.newPortModal.querySelector('#newPortType').value || 'http';
      els.newPortNumber.value = suggestedPort(type, els.newPortTls.checked);
    }
  });

  return { open, close };
}

// 端口卡片 ✎ 的编辑弹窗：一次提交改号 + 改名（后端 PUT 同时支持，改号级联接口/服务）
export function initEditPortDialog({ els, state, api, refreshAll }) {
  let editing = null; // 当前编辑的端口实体（旧值）

  const open = (p) => {
    editing = p;
    els.editPortName.value = p.name || '';
    els.editPortNumber.value = String(p.port);
    els.editPortTls.checked = p.tls === true;
    const type = p.type || 'http';
    els.editPortTlsField.hidden = !(type === 'http' || type === 'ws');
    els.editPortError.hidden = true;
    els.editPortModal.hidden = false;
    els.editPortName.focus();
    els.editPortName.select();
  };
  const close = () => { els.editPortModal.hidden = true; editing = null; };
  const fail = (msg) => {
    els.editPortError.textContent = msg;
    els.editPortError.hidden = false;
  };
  const submit = async () => {
    if (!editing) return;
    const port = Number(els.editPortNumber.value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return fail('端口号必须是 1–65535 的整数');
    }
    if (port !== editing.port && state.ports.some((p) => p.port === port)) {
      return fail(`端口 ${port} 已存在`);
    }
    try {
      // 一次 PUT 同时改号改名；名称留空（空白）由服务端按类型重新生成默认名。
      // 仅 http / ws 端口附带 tls（布尔，开启/关闭都发）；其他类型不带该键
      const body = { port, name: els.editPortName.value.trim() };
      const type = editing.type || 'http';
      if (type === 'http' || type === 'ws') body.tls = els.editPortTls.checked;
      await api.updatePort(editing.port, body);
      const renamed = port !== editing.port;
      close();
      await refreshAll(); // 改号级联 endpoints/services，全量重拉
      showToast({ type: 'success', message: renamed ? `端口已改为 ${port}` : '已保存' });
    } catch (e) {
      fail(e?.message || '保存失败');
    }
  };

  els.editPortClose.addEventListener('click', close);
  els.editPortBackdrop.addEventListener('click', close);
  els.editPortCancel.addEventListener('click', close);
  els.editPortSave.addEventListener('click', submit);
  els.editPortName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });
  els.editPortNumber.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });

  return { open, close };
}