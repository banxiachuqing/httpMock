// SFTP 端口详情页：文件浏览器（列表/面包屑/新建/上传/下载/编辑/重命名/删除）。
import { showToast } from '../toast.js';
import { confirmDialog } from '../confirm-dialog.js';
import { navigate } from '../router.js';

const MAX_UI_UPLOAD_BYTES = 8 * 1024 * 1024;

function joinPath(dir, name) {
  return dir === '/' ? `/${name}` : `${dir}/${name}`;
}

function parentPath(p) {
  if (p === '/') return '/';
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

function toBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function createSftpDetailView({ els, state, api, refreshAll }) {
  let currentPath = '/';
  let entries = [];
  let currentFile = null;
  let promptAction = null;
  let lastPort = null;

  const port = () => state.route.port;
  const fail = (message) => showToast({ type: 'error', message });

  function renderBreadcrumb() {
    els.sftpBreadcrumb.innerHTML = '';
    const root = document.createElement('button');
    root.type = 'button';
    root.className = 'sftp-crumb';
    root.textContent = '/';
    root.addEventListener('click', () => load('/'));
    els.sftpBreadcrumb.appendChild(root);
    const parts = currentPath.split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc += `/${part}`;
      const sep = document.createElement('span');
      sep.className = 'sftp-crumb-sep';
      sep.textContent = '/';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sftp-crumb';
      btn.textContent = part;
      const target = acc;
      btn.addEventListener('click', () => load(target));
      els.sftpBreadcrumb.append(sep, btn);
    }
  }

  function renderList() {
    els.sftpList.innerHTML = '';
    if (currentPath !== '/') {
      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'sftp-row sftp-row-up';
      up.textContent = '.. 上级目录';
      up.addEventListener('click', () => load(parentPath(currentPath)));
      els.sftpList.appendChild(up);
    }
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sftp-empty';
      empty.textContent = '目录为空';
      els.sftpList.appendChild(empty);
      return;
    }
    for (const e of entries) {
      const row = document.createElement('div');
      row.className = 'sftp-row';
      row.dataset.type = e.type;
      const name = document.createElement('button');
      name.type = 'button';
      name.className = 'sftp-name';
      name.textContent = e.type === 'dir' ? `📁 ${e.name}` : `📄 ${e.name}`;
      name.addEventListener('click', () => {
        if (e.type === 'dir') load(joinPath(currentPath, e.name));
        else openFile(joinPath(currentPath, e.name));
      });
      const size = document.createElement('span');
      size.className = 'sftp-size mono';
      size.textContent = e.type === 'dir' ? '—' : formatBytes(e.size);
      const mtime = document.createElement('span');
      mtime.className = 'sftp-mtime mono';
      mtime.textContent = new Date(e.mtimeMs).toLocaleString('zh-CN', { hour12: false });
      const actions = document.createElement('span');
      actions.className = 'sftp-row-actions';
      const rename = document.createElement('button');
      rename.type = 'button';
      rename.className = 'btn btn-ghost btn-sm';
      rename.textContent = '重命名';
      rename.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openPrompt({
          title: '重命名', label: '新名称', value: e.name,
          onConfirm: async (value) => {
            await api.renameSftp(port(), joinPath(currentPath, e.name), joinPath(currentPath, value));
            await load(currentPath);
            showToast({ type: 'success', message: '已重命名' });
          },
        });
      });
      const download = document.createElement('button');
      download.type = 'button';
      download.className = 'btn btn-ghost btn-sm';
      download.textContent = '下载';
      download.addEventListener('click', (ev) => {
        ev.stopPropagation();
        downloadFile(joinPath(currentPath, e.name), e.name);
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn-danger btn-sm';
      del.textContent = '删除';
      del.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const ok = await confirmDialog({
          title: '删除确认',
          message: `确认删除 ${e.type === 'dir' ? '目录' : '文件'}「${e.name}」？${e.type === 'dir' ? '目录内全部内容将一并删除。' : ''}`,
          danger: true,
          confirmText: '删除',
        });
        if (!ok) return;
        try {
          await api.deleteSftpFile(port(), joinPath(currentPath, e.name), e.type === 'dir');
          await load(currentPath);
          showToast({ type: 'success', message: '已删除' });
        } catch (err) { fail('删除失败：' + (err?.message || '未知错误')); }
      });
      actions.append(rename);
      // 目录不能下载（服务端读目录内容会 400 TYPE_MISMATCH），只给文件渲染下载按钮
      if (e.type === 'file') actions.append(download);
      actions.append(del);
      row.append(name, size, mtime, actions);
      els.sftpList.appendChild(row);
    }
  }

  async function load(path = currentPath) {
    try {
      const meta = await api.getSftpMeta(port());
      els.sftpRootPath.textContent = `虚拟目录：${meta.rootPath}`;
      // 回环列表与 src/mock-engine.js 的 LOOPBACK_HOSTS 口径一致：非回环绑定（含 0.0.0.0）即显示局域网可见提示
      els.sftpAuthWarning.hidden = ['127.0.0.1', 'localhost', '::1'].includes(meta.host);
      const data = await api.listSftpFiles(port(), path);
      currentPath = data.path;
      entries = data.entries;
      renderBreadcrumb();
      renderList();
    } catch (e) {
      fail('加载文件列表失败：' + (e?.message || '未知错误'));
    }
  }

  function openPrompt({ title, label, value = '', onConfirm }) {
    els.sftpPromptTitle.textContent = title;
    els.sftpPromptLabel.textContent = label;
    els.sftpPromptInput.value = value;
    els.sftpPromptError.hidden = true;
    promptAction = onConfirm;
    els.sftpPromptModal.hidden = false;
    els.sftpPromptInput.focus();
    els.sftpPromptInput.select();
  }

  async function submitPrompt() {
    const value = els.sftpPromptInput.value.trim();
    if (!value) {
      els.sftpPromptError.textContent = '名称不能为空';
      els.sftpPromptError.hidden = false;
      return;
    }
    if (value.includes('/') || value.includes('\\')) {
      els.sftpPromptError.textContent = '名称不能包含路径分隔符';
      els.sftpPromptError.hidden = false;
      return;
    }
    try {
      await promptAction(value);
      els.sftpPromptModal.hidden = true;
      promptAction = null;
    } catch (e) {
      els.sftpPromptError.textContent = e?.message || '操作失败';
      els.sftpPromptError.hidden = false;
    }
  }

  async function openFile(path) {
    try {
      const data = await api.getSftpFile(port(), path, 'utf8');
      currentFile = data;
      els.sftpFileTitle.textContent = path;
      els.sftpFileError.hidden = true;
      if (data.binary) {
        els.sftpFileText.hidden = true;
        els.sftpFileBinaryHint.hidden = false;
        els.sftpFileBinaryHint.textContent = `二进制文件（${formatBytes(data.size)}），请使用下载。`;
        els.sftpFileSave.disabled = true;
      } else {
        els.sftpFileText.hidden = false;
        els.sftpFileBinaryHint.hidden = true;
        els.sftpFileText.value = data.content ?? '';
        els.sftpFileSave.disabled = false;
      }
      els.sftpFileModal.hidden = false;
    } catch (e) { fail('打开文件失败：' + (e?.message || '未知错误')); }
  }

  async function saveFile() {
    if (!currentFile || currentFile.binary) return;
    try {
      await api.putSftpFile(port(), currentFile.path, els.sftpFileText.value, 'utf8');
      els.sftpFileModal.hidden = true;
      await load(currentPath);
      showToast({ type: 'success', message: '已保存' });
    } catch (e) {
      els.sftpFileError.textContent = e?.message || '保存失败';
      els.sftpFileError.hidden = false;
    }
  }

  async function downloadFile(path, name) {
    try {
      const data = await api.getSftpFile(port(), path, 'base64');
      const bytes = Uint8Array.from(atob(data.content || ''), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes]));
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) { fail('下载失败：' + (e?.message || '未知错误')); }
  }

  async function upload(file) {
    if (!file) return;
    if (file.size > MAX_UI_UPLOAD_BYTES) {
      fail(`浏览器上传单次上限 ${formatBytes(MAX_UI_UPLOAD_BYTES)}`);
      return;
    }
    // 同名目标会静默覆盖既有文件（PUT 覆盖），先判重
    if (entries.some((e) => e.name === file.name)) {
      fail('已存在同名文件或目录');
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await api.putSftpFile(port(), joinPath(currentPath, file.name), toBase64(bytes), 'base64');
      await load(currentPath);
      showToast({ type: 'success', message: `已上传 ${file.name}` });
    } catch (e) { fail('上传失败：' + (e?.message || '未知错误')); }
  }

  els.sftpNewFile.addEventListener('click', () => openPrompt({
    title: '新建文件', label: '文件名',
    onConfirm: async (value) => {
      // 同名目标会静默清空既有文件（PUT 覆盖），先判重
      if (entries.some((e) => e.name === value)) throw new Error('已存在同名文件或目录');
      await api.putSftpFile(port(), joinPath(currentPath, value), '', 'utf8');
      await load(currentPath);
      showToast({ type: 'success', message: '已创建文件' });
    },
  }));
  els.sftpNewDir.addEventListener('click', () => openPrompt({
    title: '新建文件夹', label: '文件夹名',
    onConfirm: async (value) => {
      await api.mkdirSftp(port(), joinPath(currentPath, value));
      await load(currentPath);
      showToast({ type: 'success', message: '已创建文件夹' });
    },
  }));
  els.sftpUploadInput.addEventListener('change', async () => {
    const file = els.sftpUploadInput.files?.[0];
    els.sftpUploadInput.value = '';
    await upload(file);
  });
  els.sftpRefresh.addEventListener('click', () => load(currentPath));
  els.sftpDeletePort.addEventListener('click', async () => {
    const targetPort = port();
    const ok = await confirmDialog({
      title: '删除端口',
      message: `确认删除 SFTP 端口 ${targetPort}？虚拟目录内全部文件将一并删除。`,
      danger: true,
      confirmText: '删除端口',
    });
    if (!ok) return;
    try {
      await api.deletePort(targetPort);
      navigate('#/');
      await refreshAll();
      showToast({ type: 'success', message: `已删除端口 ${targetPort}` });
    } catch (e) {
      fail('删除失败：' + (e?.message || '未知错误'));
    }
  });
  els.sftpPromptCancel.addEventListener('click', () => {
    els.sftpPromptModal.hidden = true;
    promptAction = null;
  });
  els.sftpPromptConfirm.addEventListener('click', submitPrompt);
  els.sftpPromptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitPrompt();
  });
  els.sftpFileCancel.addEventListener('click', () => { els.sftpFileModal.hidden = true; });
  els.sftpFileSave.addEventListener('click', saveFile);
  els.sftpAuthOpen.addEventListener('click', () => {
    const p = state.ports.find((x) => x.port === port());
    els.sftpAuthUser.value = p?.sftp?.username || '';
    els.sftpAuthPass.value = p?.sftp?.password || '';
    els.sftpAuthError.hidden = true;
    els.sftpAuthModal.hidden = false;
  });
  els.sftpAuthCancel.addEventListener('click', () => { els.sftpAuthModal.hidden = true; });
  els.sftpAuthShow.addEventListener('change', () => {
    els.sftpAuthPass.type = els.sftpAuthShow.checked ? 'text' : 'password';
  });
  els.sftpAuthSave.addEventListener('click', async () => {
    const username = els.sftpAuthUser.value.trim();
    const password = els.sftpAuthPass.value;
    if (!username) {
      els.sftpAuthError.textContent = '用户名不能为空';
      els.sftpAuthError.hidden = false;
      return;
    }
    if (!password) {
      els.sftpAuthError.textContent = '密码不能为空';
      els.sftpAuthError.hidden = false;
      return;
    }
    try {
      await api.updatePort(port(), { sftp: { username, password } });
      els.sftpAuthModal.hidden = true;
      await refreshAll();
      showToast({ type: 'success', message: '已更新凭据（引擎重建后生效）' });
    } catch (e) {
      els.sftpAuthError.textContent = e?.message || '保存失败';
      els.sftpAuthError.hidden = false;
    }
  });

  return {
    render() {
      if (lastPort !== port()) {
        lastPort = port();
        currentPath = '/';
      }
      load(currentPath);
    },
  };
}
