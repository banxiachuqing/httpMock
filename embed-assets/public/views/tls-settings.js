// 设置面板「HTTPS 证书」区块与替换对话框
// 区块内四个动作（下载 / 替换 / 恢复自动生成 / 重新生成）立即生效，不走设置面板底部的「保存」。
import { confirmDialog } from '../confirm-dialog.js';
import { showToast } from '../toast.js';

const CERT_DOWNLOAD_NAME = 'mock-tools-cert.pem';
const CERT_BLOB_TYPE = 'application/x-pem-file';
const CONFIRM_REGENERATE = {
  title: '重新生成证书',
  message: '将签发一张新的自签证书，已导入旧证书的调用方需要重新导入。确认继续？',
  confirmText: '重新生成',
};
const CONFIRM_CLEAR = {
  title: '恢复自动生成',
  message: '将删除自定义证书，回到自动生成的证书。确认继续？',
  danger: true,
  confirmText: '恢复自动生成',
};

function formatTime(ms) {
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

export function initTlsSettings({ els, api, onApplied }) {
  let info = null; // 最近一次 GET /api/tls 返回的证书信息；失败态为 null
  let resetMode = 'regenerate'; // 'regenerate' | 'clear'，决定底部按钮「重新生成 / 恢复自动生成」的行为
  let busy = false; // 动作进行中，禁止重复提交

  function setBusy(on) {
    busy = on;
    els.settingsTlsDownload.disabled = on;
    els.settingsTlsReplace.disabled = on;
    els.settingsTlsReset.disabled = on;
    els.tlsReplaceSave.disabled = on;
  }

  function renderInfo(data) {
    info = data;
    const expired = data.expired === true ? '（已过期）' : '';
    const sourceLabel = data.source === 'custom' ? '自定义' : '自动生成';
    els.settingsTlsStatus.textContent = `来源：${sourceLabel} · 有效期至：${formatTime(data.validTo)}${expired}`;
    els.settingsTlsSubject.textContent = `使用者：${String(data.subject ?? '').replace(/\r?\n/g, ', ')}`;
    els.settingsTlsSubject.hidden = false;
    els.settingsTlsSan.textContent = `覆盖地址：${data.san ?? '无'}`;
    els.settingsTlsSan.hidden = false;
    els.settingsTlsFingerprint.textContent = `指纹：${data.fingerprint256}`;
    els.settingsTlsFingerprint.hidden = false;
    els.settingsTlsActions.hidden = false;
    els.settingsTlsDownload.hidden = false;
    els.settingsTlsReplace.hidden = false;
    els.settingsTlsReset.hidden = false;
    els.settingsTlsReset.textContent = data.source === 'custom' ? '恢复自动生成' : '重新生成';
    resetMode = data.source === 'custom' ? 'clear' : 'regenerate';
  }

  function renderError(message) {
    info = null;
    els.settingsTlsStatus.textContent = `证书不可用：${message}`;
    els.settingsTlsSubject.hidden = true;
    els.settingsTlsSan.hidden = true;
    els.settingsTlsFingerprint.hidden = true;
    // 证书不可用时下载与替换均无意义，只保留「恢复自动生成」出口
    els.settingsTlsActions.hidden = false;
    els.settingsTlsDownload.hidden = true;
    els.settingsTlsReplace.hidden = true;
    els.settingsTlsReset.hidden = false;
    els.settingsTlsReset.textContent = '恢复自动生成';
    resetMode = 'clear';
  }

  async function load() {
    els.settingsTlsStatus.textContent = '正在读取…';
    els.settingsTlsSubject.hidden = true;
    els.settingsTlsSan.hidden = true;
    els.settingsTlsFingerprint.hidden = true;
    els.settingsTlsActions.hidden = true;
    try {
      renderInfo(await api.getTls());
    } catch (e) {
      renderError(e?.message || '未知错误');
    }
  }

  function downloadCert() {
    if (!info?.cert) return;
    const blob = new Blob([info.cert], { type: CERT_BLOB_TYPE });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = CERT_DOWNLOAD_NAME;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast({ type: 'success', message: '证书已下载' });
  }

  // ---------- 替换证书对话框 ----------
  function showReplaceError(message) {
    els.tlsReplaceError.textContent = message;
    els.tlsReplaceError.hidden = false;
  }

  function clearReplaceFields() {
    els.tlsReplaceCert.value = '';
    els.tlsReplaceKey.value = '';
    els.tlsReplaceCertFile.value = '';
    els.tlsReplaceKeyFile.value = '';
  }

  function openReplace() {
    clearReplaceFields();
    els.tlsReplaceError.textContent = '';
    els.tlsReplaceError.hidden = true;
    els.tlsReplaceModal.hidden = false;
    els.tlsReplaceCert.focus();
  }

  function closeReplace() {
    els.tlsReplaceModal.hidden = true;
    els.tlsReplaceError.textContent = '';
    els.tlsReplaceError.hidden = true;
    clearReplaceFields();
  }

  async function submitReplace() {
    if (busy) return;
    const cert = els.tlsReplaceCert.value.trim();
    const key = els.tlsReplaceKey.value.trim();
    if (!cert || !key) return showReplaceError('证书和私钥都必须填写');
    els.tlsReplaceError.hidden = true;
    setBusy(true);
    try {
      try {
        await api.replaceTlsCert({ cert, key });
      } catch (e) {
        showReplaceError(e?.message || '替换失败');
        return;
      }
      closeReplace();
      showToast({ type: 'success', message: '已替换 HTTPS 证书' });
      await load();
      await onApplied?.();
    } finally {
      setBusy(false);
    }
  }

  async function regenerate() {
    if (busy) return;
    if (!(await confirmDialog(CONFIRM_REGENERATE))) return;
    setBusy(true);
    try {
      await api.regenerateTls();
      showToast({ type: 'success', message: '已重新生成自签证书' });
      await load();
      await onApplied?.();
    } catch (e) {
      showToast({ type: 'error', message: '重新生成失败：' + (e?.message || '未知错误') });
    } finally {
      setBusy(false);
    }
  }

  async function clearCustom() {
    if (busy) return;
    if (!(await confirmDialog(CONFIRM_CLEAR))) return;
    setBusy(true);
    try {
      await api.clearTlsCert();
      showToast({ type: 'success', message: '已恢复为自动生成的证书' });
      await load();
      await onApplied?.();
    } catch (e) {
      showToast({ type: 'error', message: '恢复自动生成失败：' + (e?.message || '未知错误') });
    } finally {
      setBusy(false);
    }
  }

  // ---------- 事件接线 ----------
  els.settingsTlsDownload.addEventListener('click', downloadCert);
  els.settingsTlsReplace.addEventListener('click', openReplace);
  els.settingsTlsReset.addEventListener('click', () => {
    if (resetMode === 'clear') clearCustom();
    else regenerate();
  });

  els.tlsReplaceClose.addEventListener('click', closeReplace);
  els.tlsReplaceBackdrop.addEventListener('click', closeReplace);
  els.tlsReplaceCancel.addEventListener('click', closeReplace);
  els.tlsReplaceSave.addEventListener('click', submitReplace);

  els.tlsReplaceCertPick.addEventListener('click', () => els.tlsReplaceCertFile.click());
  els.tlsReplaceKeyPick.addEventListener('click', () => els.tlsReplaceKeyFile.click());
  els.tlsReplaceCertClear.addEventListener('click', () => {
    els.tlsReplaceCert.value = '';
    els.tlsReplaceCertFile.value = '';
  });
  els.tlsReplaceKeyClear.addEventListener('click', () => {
    els.tlsReplaceKey.value = '';
    els.tlsReplaceKeyFile.value = '';
  });
  els.tlsReplaceCertFile.addEventListener('change', async () => {
    const f = els.tlsReplaceCertFile.files?.[0];
    if (!f) return;
    els.tlsReplaceCert.value = await f.text();
    els.tlsReplaceCertFile.value = ''; // 允许再次选择同一文件
  });
  els.tlsReplaceKeyFile.addEventListener('change', async () => {
    const f = els.tlsReplaceKeyFile.files?.[0];
    if (!f) return;
    els.tlsReplaceKey.value = await f.text();
    els.tlsReplaceKeyFile.value = '';
  });

  // 捕获阶段处理 Esc：替换对话框打开时只关它，不连带关掉底下的设置弹窗
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && !els.tlsReplaceModal.hidden) {
        e.stopPropagation();
        closeReplace();
      }
    },
    true,
  );

  return { load };
}
