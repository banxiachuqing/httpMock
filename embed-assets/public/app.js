// Mock Tools — production UI
// Talks to /api/* and /events.

import {
  mountEditor,
  getValue,
  setValue,
  getEditorView,
  getActiveEditorView,
  setEditorTheme,
} from "./editor.js";
import { applyTheme, onThemeChange } from "./theme.js";
import { startRouter, navigate } from "./router.js";
import { renderPortCards, initNewPortDialog, initEditPortDialog } from "./views/port-cards.js";
import { renderPortHeader, initPortDetail } from "./views/port-detail.js";
import { initPortStartFailDialog } from "./views/port-start-fail.js";
import { initTlsSettings } from "./views/tls-settings.js";
import {
  renderServiceCards,
  initNewServiceDialog,
  serviceAddress,
} from "./views/ws-services.js";
import { initImportWsdlDialog } from "./views/ws-import.js";
import { initServiceDetail, renderServiceDetail } from "./views/ws-detail.js";
import { createSftpDetailView } from "./views/sftp-detail.js";
import { showToast } from "./toast.js";
import { confirmDialog } from "./confirm-dialog.js";
import { mergePortOrder } from "./port-order.js";
import { SYSLOG_SEVERITY_NAMES, SYSLOG_FACILITY_NAMES } from "./syslog-names.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

// ============================================================
// API client
// ============================================================
// /api/tls 共用请求：非 2xx 时抛出带服务端 code 的 Error，供界面区分失败原因
async function tlsRequest(path, options) {
  const r = await fetch(path, options);
  const json = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw Object.assign(new Error(json.error || "证书操作失败"), { code: json.code });
  }
  return json;
}
const api = {
  async getConfig() {
    return (await fetch("/api/config")).json();
  },
  async patchConfig(settings) {
    return (
      await fetch("/api/config", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ settings }),
      })
    ).json();
  },
  async getLanAddresses() {
    return (await fetch("/api/lan-addresses")).json();
  },
  // HTTPS 证书（/api/tls）
  async getTls() {
    return tlsRequest("/api/tls");
  },
  async replaceTlsCert({ cert, key }) {
    return tlsRequest("/api/tls/cert", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cert, key }),
    });
  },
  async clearTlsCert() {
    return tlsRequest("/api/tls/cert", { method: "DELETE" });
  },
  async regenerateTls() {
    return tlsRequest("/api/tls/regenerate", { method: "POST" });
  },
  async listEndpoints() {
    return (await fetch("/api/endpoints")).json();
  },
  async createEndpoint(body) {
    const r = await fetch("/api/endpoints", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "创建接口失败");
    return json;
  },
  async updateEndpoint(id, body) {
    const r = await fetch(`/api/endpoints/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "更新接口失败");
    return json;
  },
  async deleteEndpoint(id) {
    return await fetch(`/api/endpoints/${id}`, { method: "DELETE" });
  },
  async reorderEndpoints(ids) {
    const r = await fetch("/api/endpoints/order", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    if (!r.ok) {
      const json = await r.json().catch(() => ({}));
      throw new Error(json.error || "排序失败");
    }
    return r.json();
  },
  async listPorts() {
    return (await fetch("/api/ports")).json();
  },
  async createPort(port, type = "http", name = "", sftp, tls = false) {
    const body = { port, type, name };
    if (sftp) body.sftp = sftp;
    if (tls) body.tls = true;
    const r = await fetch("/api/ports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "创建端口失败");
    return json;
  },
  async updatePort(port, body) {
    const r = await fetch(`/api/ports/${port}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "更新端口失败");
    return json;
  },
  async deletePort(port) {
    const r = await fetch(`/api/ports/${port}`, { method: "DELETE" });
    if (!r.ok && r.status !== 204) throw new Error("删除端口失败");
  },
  // 查监听某端口的进程（占用排查）
  async getOccupier(port) {
    return (await fetch(`/api/ports/${port}/occupier`)).json();
  },
  // 强制启动：kill 占用进程后重绑引擎
  async forceStartPort(port) {
    const r = await fetch(`/api/ports/${port}/force-start`, { method: "POST" });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "强制启动失败");
    return json;
  },
  // SFTP 虚拟目录文件 API
  async listSftpFiles(port, path = "/") {
    const r = await fetch(`/api/sftp/${port}/files?path=${encodeURIComponent(path)}`);
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "加载文件列表失败");
    return json;
  },
  async getSftpFile(port, path, encoding = "utf8") {
    const r = await fetch(`/api/sftp/${port}/file?path=${encodeURIComponent(path)}&encoding=${encoding}`);
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "读取文件失败");
    return json;
  },
  async putSftpFile(port, path, content, encoding = "utf8") {
    const r = await fetch(`/api/sftp/${port}/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path, content, encoding }),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "写入文件失败");
    return json;
  },
  async deleteSftpFile(port, path, recursive = false) {
    const r = await fetch(`/api/sftp/${port}/file?path=${encodeURIComponent(path)}&recursive=${recursive}`, {
      method: "DELETE",
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "删除失败");
    return json;
  },
  async mkdirSftp(port, path) {
    const r = await fetch(`/api/sftp/${port}/mkdir`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path }),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "创建目录失败");
    return json;
  },
  async renameSftp(port, from, to) {
    const r = await fetch(`/api/sftp/${port}/rename`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from, to }),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "重命名失败");
    return json;
  },
  async getSftpMeta(port) {
    const r = await fetch(`/api/sftp/${port}/meta`);
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "加载端口信息失败");
    return json;
  },
  async runtimeStart() {
    return (await fetch("/api/runtime/start", { method: "POST" })).json();
  },
  async runtimeStop() {
    return (await fetch("/api/runtime/stop", { method: "POST" })).json();
  },
  async runtimeStatus() {
    return (await fetch("/api/runtime/status")).json();
  },
  async recentLogs(limit = 500) {
    return (await fetch(`/api/logs?limit=${limit}`)).json();
  },
  async clearLogs() {
    await fetch("/api/logs", { method: "DELETE" });
  },
  async getGenerators() {
    return (await fetch("/api/generators")).json();
  },
  async getGeneratorSample(id, args) {
    return (
      await fetch("/api/generators/sample", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, args }),
      })
    ).json();
  },
  async preview(text, format) {
    return (
      await fetch("/api/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(format ? { text, format } : { text }),
      })
    ).json();
  },
  async createService(body) {
    const r = await fetch("/api/services", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "创建服务失败");
    return json;
  },
  async updateService(id, body) {
    const r = await fetch(`/api/services/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "更新服务失败");
    return json;
  },
  async deleteService(id) {
    const r = await fetch(`/api/services/${id}`, { method: "DELETE" });
    if (!r.ok && r.status !== 204) throw new Error("删除服务失败");
  },
  async importServiceWsdl(id, wsdl) {
    const r = await fetch(`/api/services/${id}/wsdl`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wsdl }),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "导入 WSDL 失败");
    return json;
  },
  async parseWsdl(wsdl) {
    const r = await fetch("/api/wsdl/parse", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wsdl }),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "WSDL 解析失败");
    return json;
  },
  async createOperation(serviceId, body) {
    const r = await fetch(`/api/services/${serviceId}/operations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "新建操作失败");
    return json;
  },
  async updateOperation(serviceId, opId, body) {
    const r = await fetch(`/api/services/${serviceId}/operations/${opId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "保存操作失败");
    return json;
  },
  async deleteOperation(serviceId, opId) {
    const r = await fetch(`/api/services/${serviceId}/operations/${opId}`, {
      method: "DELETE",
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "删除操作失败");
    return json;
  },
};

// ============================================================
// State
// ============================================================
const state = {
  config: null,
  ports: [],
  endpoints: [],
  services: [],
  selectedId: null,
  selectedOperationId: null,
  draggingId: null,
  dirty: false,
  runtime: "stopped",
  runtimeStatus: {}, // port -> { state, reason? }
  logs: [],
  logProtocolFilter: "all",
  autoScroll: true,
  route: { view: "home" },
};

// ============================================================
// DOM refs
// ============================================================
const els = {
  startStopBtn: $("#startStopBtn"),
  globalStatus: $("#globalStatus"),
  statusDetail: $("#statusDetail"),
  newEndpointBtn: $("#newEndpointBtn"),
  emptyNewBtn: $("#emptyNewBtn"),
  endpointList: $("#endpointList"),
  endpointCount: $("#endpointCount"),
  editor: $("#editor"),
  editorEmpty: $("#editorEmpty"),
  editorForm: $("#editorForm"),
  endpointId: $("#endpointId"),
  lastSaved: $("#lastSaved"),
  method: $("#method"),
  port: $("#port"),
  path: $("#path"),
  status: $("#status"),
  responseEditor: { value: "" }, // legacy ref; replaced by CodeMirror getters
  validationStatus: $("#validationStatus"),
  formatBtn: $("#formatBtn"),
  validateBtn: $("#validateBtn"),
  saveBtn: $("#saveBtn"),
  deleteBtn: $("#deleteBtn"),
  lineCount: $("#lineCount"),
  charCount: $("#charCount"),
  logsBody: $("#logsBody"),
  logsCount: $("#logsCount"),
  logProtocolFilter: $("#logProtocolFilter"),
  logsStatus: $("#logsStatus"),
  autoScrollToggle: $("#autoScrollToggle"),
  clearLogsBtn: $("#clearLogsBtn"),
  settingsBtn: $("#settingsBtn"),
  settingsModal: $("#settingsModal"),
  settingsBackdrop: $("#settingsBackdrop"),
  settingsClose: $("#settingsClose"),
  settingsCancel: $("#settingsCancel"),
  settingsSave: $("#settingsSave"),
  storagePath: $("#storagePath"),
  uiPort: $("#uiPort"),
  maxBody: $("#settingsMaxBody"),
  lanToggle: $("#settingsLan"),
  lanExample: $("#settingsLanExample"),
  lanAddrs: $("#settingsLanAddrs"),
  mcpToggle: $("#settingsMcp"),
  mcpExample: $("#settingsMcpExample"),
  mcpUrl: $("#settingsMcpUrl"),
  mcpSnippet: $("#settingsMcpSnippet"),
  mcpCopy: $("#settingsMcpCopy"),
  maxBodyHint: $("#settingsMaxBodyHint"),
  theme: $("#settingsTheme"),
  // 设置面板「HTTPS 证书」区块
  settingsTls: $("#settingsTls"),
  settingsTlsStatus: $("#settingsTlsStatus"),
  settingsTlsSubject: $("#settingsTlsSubject"),
  settingsTlsSan: $("#settingsTlsSan"),
  settingsTlsFingerprint: $("#settingsTlsFingerprint"),
  settingsTlsActions: $("#settingsTlsActions"),
  settingsTlsDownload: $("#settingsTlsDownload"),
  settingsTlsReplace: $("#settingsTlsReplace"),
  settingsTlsReset: $("#settingsTlsReset"),
  // 替换 HTTPS 证书对话框
  tlsReplaceModal: $("#tlsReplaceModal"),
  tlsReplaceBackdrop: $("#tlsReplaceBackdrop"),
  tlsReplaceTitle: $("#tlsReplaceTitle"),
  tlsReplaceClose: $("#tlsReplaceClose"),
  tlsReplaceCert: $("#tlsReplaceCert"),
  tlsReplaceCertFile: $("#tlsReplaceCertFile"),
  tlsReplaceCertPick: $("#tlsReplaceCertPick"),
  tlsReplaceCertClear: $("#tlsReplaceCertClear"),
  tlsReplaceKey: $("#tlsReplaceKey"),
  tlsReplaceKeyFile: $("#tlsReplaceKeyFile"),
  tlsReplaceKeyPick: $("#tlsReplaceKeyPick"),
  tlsReplaceKeyClear: $("#tlsReplaceKeyClear"),
  tlsReplaceError: $("#tlsReplaceError"),
  tlsReplaceCancel: $("#tlsReplaceCancel"),
  tlsReplaceSave: $("#tlsReplaceSave"),

  // Log detail dialog
  logDetail: $("#log-detail"),
  logDetailMethod: $("#logDetailMethod"),
  logDetailPath: $("#logDetailPath"),
  logDetailStatus: $("#logDetailStatus"),
  logDetailClose: $("#logDetailClose"),
  logDetailMeta: $("#logDetailMeta"),
  logDetailQueryCount: $("#logDetailQueryCount"),
  logDetailQueryTable: $("#logDetailQueryTable"),
  logDetailQueryEmpty: $("#logDetailQueryEmpty"),
  logDetailHeadersCount: $("#logDetailHeadersCount"),
  logDetailHeadersTable: $("#logDetailHeadersTable"),
  logDetailHeadersEmpty: $("#logDetailHeadersEmpty"),
  logDetailBodyWarning: $("#logDetailBodyWarning"),
  logDetailBody: $("#logDetailBody"),
  logDetailBodyPlain: $("#logDetailBodyPlain"),
  logDetailEmpty: $("#logDetailEmpty"),
  logDetailQuerySection: $("#logDetailQuerySection"),
  logDetailHeadersSection: $("#logDetailHeadersSection"),
  logDetailBodySection: $("#logDetailBodySection"),
  logDetailCaptureSection: $("#logDetailCaptureSection"),
  logDetailBytes: $("#logDetailBytes"),
  logDetailHexBtn: $("#logDetailHexBtn"),
  logDetailTextBtn: $("#logDetailTextBtn"),
  logDetailCaptureWarning: $("#logDetailCaptureWarning"),
  logDetailPayload: $("#logDetailPayload"),

  // 视图与路由
  viewHome: $("#viewHome"),
  portCardGrid: $("#portCardGrid"),
  portCardCount: $("#portCardCount"),
  portHeader: $("#portHeader"),
  backToHomeBtn: $("#backToHomeBtn"),
  portHeaderNumber: $("#portHeaderNumber"),
  portHeaderName: $("#portHeaderName"),
  portHeaderTls: $("#portHeaderTls"),
  portStatusLed: $("#portStatusLed"),
  portNotFound: $("#portNotFound"),
  portNotFoundBack: $("#portNotFoundBack"),
  sidebarPanel: $("#sidebarPanel"),
  logsPanel: $("#logsPanel"),

  // 新建端口弹窗
  newPortModal: $("#newPortModal"),
  newPortBackdrop: $("#newPortBackdrop"),
  newPortClose: $("#newPortClose"),
  newPortCancel: $("#newPortCancel"),
  newPortCreate: $("#newPortCreate"),
  newPortNumber: $("#newPortNumber"),
  newPortName: $("#newPortName"),
  newPortError: $("#newPortError"),
  newPortTlsField: $("#newPortTlsField"),
  newPortTls: $("#newPortTls"),
  // SFTP 端口：新建弹窗凭据字段 + 详情页骨架 / 弹窗
  viewSftpPort: $("#viewSftpPort"),
  newPortSftpFields: $("#newPortSftpFields"),
  newPortSftpUser: $("#newPortSftpUser"),
  newPortSftpPass: $("#newPortSftpPass"),
  sftpBreadcrumb: $("#sftpBreadcrumb"),
  sftpRootPath: $("#sftpRootPath"),
  sftpAuthWarning: $("#sftpAuthWarning"),
  sftpList: $("#sftpList"),
  sftpNewFile: $("#sftpNewFile"),
  sftpNewDir: $("#sftpNewDir"),
  sftpUploadInput: $("#sftpUploadInput"),
  sftpRefresh: $("#sftpRefresh"),
  sftpAuthOpen: $("#sftpAuthOpen"),
  sftpDeletePort: $("#sftpDeletePort"),
  sftpAuthUser: $("#sftpAuthUser"),
  sftpAuthPass: $("#sftpAuthPass"),
  sftpAuthShow: $("#sftpAuthShow"),
  sftpAuthError: $("#sftpAuthError"),
  sftpAuthSave: $("#sftpAuthSave"),
  sftpAuthCancel: $("#sftpAuthCancel"),
  sftpAuthModal: $("#sftpAuthModal"),
  sftpFileModal: $("#sftpFileModal"),
  sftpFileTitle: $("#sftpFileTitle"),
  sftpFileText: $("#sftpFileText"),
  sftpFileBinaryHint: $("#sftpFileBinaryHint"),
  sftpFileError: $("#sftpFileError"),
  sftpFileSave: $("#sftpFileSave"),
  sftpFileCancel: $("#sftpFileCancel"),
  sftpPromptModal: $("#sftpPromptModal"),
  sftpPromptTitle: $("#sftpPromptTitle"),
  sftpPromptLabel: $("#sftpPromptLabel"),
  sftpPromptInput: $("#sftpPromptInput"),
  sftpPromptError: $("#sftpPromptError"),
  sftpPromptConfirm: $("#sftpPromptConfirm"),
  sftpPromptCancel: $("#sftpPromptCancel"),
  editPortModal: $("#editPortModal"),
  editPortBackdrop: $("#editPortBackdrop"),
  editPortClose: $("#editPortClose"),
  editPortCancel: $("#editPortCancel"),
  editPortSave: $("#editPortSave"),
  editPortName: $("#editPortName"),
  editPortNumber: $("#editPortNumber"),
  editPortError: $("#editPortError"),
  editPortTls: $("#editPortTls"),
  editPortTlsField: $("#editPortTlsField"),
  portStartFailModal: $("#portStartFailModal"),
  portStartFailBackdrop: $("#portStartFailBackdrop"),
  portStartFailClose: $("#portStartFailClose"),
  portStartFailOk: $("#portStartFailOk"),
  portStartFailList: $("#portStartFailList"),

  // 详情页端口操作（改号/改名/删除已移至首页卡片）
  portEnabledToggle: $("#portEnabledToggle"),
  endpointName: $("#endpointName"),

  // WS 视图
  viewWsPort: $("#viewWsPort"),
  serviceCardGrid: $("#serviceCardGrid"),
  serviceCardCount: $("#serviceCardCount"),
  serviceHeader: $("#serviceHeader"),
  backToPortBtn: $("#backToPortBtn"),
  serviceHeaderName: $("#serviceHeaderName"),
  serviceHeaderPath: $("#serviceHeaderPath"),
  serviceEnabledToggle: $("#serviceEnabledToggle"),
  importWsdlBtn: $("#importWsdlBtn"),
  copyServiceAddrBtn: $("#copyServiceAddrBtn"),
  deleteServiceBtn: $("#deleteServiceBtn"),
  wsSidebarPanel: $("#wsSidebarPanel"),
  operationCount: $("#operationCount"),
  operationList: $("#operationList"),
  newOperationBtn: $("#newOperationBtn"),
  wsEditor: $("#wsEditor"),
  wsEditorEmpty: $("#wsEditorEmpty"),
  wsEditorForm: $("#wsEditorForm"),
  wsEmptyNewBtn: $("#wsEmptyNewBtn"),

  // WS 服务详情编辑区
  xmlEditorHost: $("#xmlEditorHost"),
  wsOperationId: $("#wsOperationId"),
  wsOpName: $("#wsOpName"),
  wsOpSoapAction: $("#wsOpSoapAction"),
  wsOpStatus: $("#wsOpStatus"),
  wsResponseType: $("#wsResponseType"),
  wsValidationStatus: $("#wsValidationStatus"),
  wsFormatBtn: $("#wsFormatBtn"),
  wsValidateBtn: $("#wsValidateBtn"),
  wsDynamicBtn: $("#wsDynamicBtn"),
  wsLineCount: $("#wsLineCount"),
  wsCharCount: $("#wsCharCount"),
  wsPreviewMeta: $("#wsPreviewMeta"),
  wsPreviewMetaLabel: $("#wsPreviewMetaLabel"),
  wsPreviewExprStat: $("#wsPreviewExprStat"),
  wsPreviewErrStat: $("#wsPreviewErrStat"),
  wsPreviewRefreshBtn: $("#wsPreviewRefreshBtn"),
  wsPreviewBanner: $("#wsPreviewBanner"),
  wsPreviewPane: $("#wsPreviewPane"),
  wsLastSaved: $("#wsLastSaved"),
  wsDeleteOpBtn: $("#wsDeleteOpBtn"),
  wsRevertBtn: $("#wsRevertBtn"),
  wsSaveOpBtn: $("#wsSaveOpBtn"),

  // 新建服务弹窗
  newServiceModal: $("#newServiceModal"),
  newServiceBackdrop: $("#newServiceBackdrop"),
  newServiceClose: $("#newServiceClose"),
  newServiceCancel: $("#newServiceCancel"),
  newServiceCreate: $("#newServiceCreate"),
  newServiceName: $("#newServiceName"),
  newServicePath: $("#newServicePath"),
  newServiceError: $("#newServiceError"),

  // 导入 WSDL 弹窗
  importWsdlModal: $("#importWsdlModal"),
  importWsdlBackdrop: $("#importWsdlBackdrop"),
  importWsdlClose: $("#importWsdlClose"),
  importWsdlCancel: $("#importWsdlCancel"),
  importWsdlParseBtn: $("#importWsdlParseBtn"),
  importWsdlConfirm: $("#importWsdlConfirm"),
  importWsdlText: $("#importWsdlText"),
  importWsdlFile: $("#importWsdlFile"),
  importWsdlError: $("#importWsdlError"),
  importWsdlSummary: $("#importWsdlSummary"),
  importWsdlPreview: $("#importWsdlPreview"),
};

let logDetailCM = null;

// ============================================================
// Render
// ============================================================
// 当前端口的接口子集：state.endpoints 是跨端口全量（API 语义），详情页侧栏/计数/
// 自动选中都必须只看当前端口（与 visibleLogs、首页卡片统计同口径）。
// 首页 home 视图 route.port 为 undefined，过滤结果为空（侧栏本就隐藏，无影响）。
function currentPortEndpoints() {
  return state.endpoints.filter((e) => e.port === state.route.port);
}

function render() {
  renderEndpointList();
  renderEditor();
  renderStatus();
}

function renderEndpointList() {
  // 拖拽期间不重建列表：5s 轮询会整体重渲染 DOM，抽走拖动中的元素（spec 2026-08-17 §4.3）
  if (state.draggingId) return;
  const portEndpoints = currentPortEndpoints();
  els.endpointCount.textContent = portEndpoints.length;
  els.endpointList.innerHTML = "";
  for (const ep of portEndpoints) {
    const li = document.createElement("li");
    li.className =
      "endpoint-item" + (ep.id === state.selectedId ? " selected" : "");
    li.dataset.id = ep.id;
    li.setAttribute("role", "option");
    li.setAttribute(
      "aria-selected",
      ep.id === state.selectedId ? "true" : "false",
    );

    // Per-port status indicator: failed > running > stopped
    const portStatus = state.runtimeStatus[String(ep.port)];
    let ledState = "stopped";
    let ledTitle = "";
    if (portStatus?.state === "failed") {
      ledState = "failed";
      ledTitle = `端口 ${ep.port} 启动失败：${portStatus.reason || "未知原因"}`;
    } else if (portStatus?.state === "running") {
      ledState = "running";
      ledTitle = `端口 ${ep.port} 运行中`;
    } else {
      ledTitle = `端口 ${ep.port} 未启动`;
    }

    li.innerHTML = `
      <div class="endpoint-name-row">
        <span class="endpoint-name"></span>
        <span class="endpoint-status">
          <span class="led led-mini" data-state="${ledState}" title="${ledTitle}"></span>
        </span>
        <button class="endpoint-copy" type="button" aria-label="复制接口" title="复制接口">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <rect x="9" y="9" width="11" height="11" rx="2"></rect>
            <path d="M5 15V5a2 2 0 0 1 2-2h10"></path>
          </svg>
        </button>
        <button class="endpoint-delete" type="button" aria-label="删除" title="删除">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div class="endpoint-meta">
        <span class="endpoint-method" data-method="${ep.method}">${ep.method}</span>
        <span class="endpoint-port">${ep.port}</span>
        <span class="endpoint-path"></span>
        ${ep.path.includes("*") ? '<span class="wildcard-badge" title="通配符路径：* 匹配单段，** 跨段">通配</span>' : ""}
        <span class="endpoint-status-code">${ep.statusCode || 200}</span>
      </div>
    `;
    li.querySelector(".endpoint-name").textContent =
      ep.name || `${ep.method} ${ep.path}`;
    li.querySelector(".endpoint-path").textContent = ep.path;
    li.addEventListener("click", async (e) => {
      // Ignore clicks on the action buttons (delete / copy)
      if (e.target.closest(".endpoint-delete, .endpoint-copy")) return;
      await selectEndpoint(ep.id);
    });
    li.querySelector(".endpoint-delete").addEventListener("click", (e) => {
      e.stopPropagation();
      deleteEndpointById(ep.id);
    });
    li.querySelector(".endpoint-copy").addEventListener("click", (e) => {
      e.stopPropagation();
      copyEndpointById(ep.id);
    });

    // ---- 拖拽排序（原生 HTML5 DnD，spec 2026-08-17 §4.2） ----
    li.draggable = true;
    li.addEventListener("dragstart", (e) => {
      state.draggingId = ep.id;
      e.dataTransfer.setData("text/plain", ep.id);
      e.dataTransfer.effectAllowed = "move";
      requestAnimationFrame(() => li.classList.add("dragging"));
    });
    li.addEventListener("dragover", (e) => {
      if (!state.draggingId) return;
      // 被拖项自身也必须 preventDefault：预览换位后鼠标常落在它上面，
      // 否则浏览器取消 drop，松手回弹（spec 2026-08-17 §4.2）
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (state.draggingId === ep.id) return;
      const dragged = els.endpointList.querySelector(
        `.endpoint-item[data-id="${state.draggingId}"]`,
      );
      if (!dragged || dragged === li) return;
      const rect = li.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      // 已相邻且方位正确 → 不动（防抖）
      if (before && dragged.nextElementSibling === li) return;
      if (!before && dragged.previousElementSibling === li) return;
      // 实时预览换位：其他项 FLIP 动画挤开，被拖项占位即「预留空间」
      flipListMove(els.endpointList, dragged, li, before);
    });
    li.addEventListener("dragend", () => {
      li.classList.remove("dragging");
      if (state.draggingId) {
        state.draggingId = null;
        renderEndpointList();
      }
    });
    els.endpointList.appendChild(li);
  }
}

async function deleteEndpointById(id) {
  const ep = state.endpoints.find((e) => e.id === id);
  if (!ep) return;
  if (
    !(await confirmDialog({
      title: "删除接口",
      message: `确认删除 ${ep.method} ${ep.path}？`,
      danger: true,
      confirmText: "删除",
    }))
  )
    return;
  try {
    await api.deleteEndpoint(id);
  } catch (e) {
    showToast({ type: "error", message: "删除失败：" + (e?.message || "未知错误") });
    return;
  }
  const wasSelected = state.selectedId === id;
  state.endpoints = state.endpoints.filter((e) => e.id !== id);
  if (wasSelected) {
    state.selectedId = currentPortEndpoints()[0]?.id || null;
    state.dirty = false;
  }
  renderEndpointList();
  renderEditor();
  renderStatus();
  showToast({ type: "success", message: `已删除 ${ep.method} ${ep.path}` });
}

// FLIP 动画换位：记录原位 → DOM 换位 → transform 反向补偿再播放，
// 让拖拽预览时其他项呈现「被挤走」的动画（spec 2026-08-17 §4.2）
function flipListMove(container, draggedEl, targetEl, before) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    container.insertBefore(draggedEl, before ? targetEl : targetEl.nextSibling);
    return;
  }
  const items = [...container.querySelectorAll(".endpoint-item")];
  const firstTop = new Map(items.map((el) => [el, el.getBoundingClientRect().top]));
  container.insertBefore(draggedEl, before ? targetEl : targetEl.nextSibling);
  for (const el of items) {
    const delta = firstTop.get(el) - el.getBoundingClientRect().top;
    if (!delta) continue;
    el.style.transition = "none";
    el.style.transform = `translateY(${delta}px)`;
    el.getBoundingClientRect(); // 强制回流锁定起始位
    el.style.transition = "transform var(--d-norm) var(--ease)";
    el.style.transform = "";
    el.addEventListener(
      "transitionend",
      () => {
        el.style.transition = "";
      },
      { once: true },
    );
  }
}

// 拖拽落点提交：预览已把 DOM 排成目标顺序，读取后持久化。
// 挂在列表容器上（li 的 drop 会冒泡到这里），项间 2px 缝隙与列表空白区也可落点。
// DOM 只有当前端口子集，必须合并回全量数组再提交（服务端校验全量排列）。
function commitDragOrder() {
  const fromId = state.draggingId;
  state.draggingId = null;
  if (!fromId) {
    renderEndpointList();
    return;
  }
  const portIds = [...els.endpointList.querySelectorAll(".endpoint-item")].map(
    (el) => el.dataset.id,
  );
  const current = currentPortEndpoints();
  const unchanged = portIds.every((x, i) => x === current[i]?.id);
  if (unchanged) {
    renderEndpointList();
    return;
  }
  state.endpoints = mergePortOrder(state.endpoints, state.route.port, portIds);
  const allIds = state.endpoints.map((e) => e.id);
  renderEndpointList();
  api.reorderEndpoints(allIds).catch(async (err) => {
    showToast({ type: "error", message: "排序失败：" + (err?.message || "未知错误") });
    state.endpoints = await api.listEndpoints();
    renderEndpointList();
  });
}

// 复制避撞：与 checkUniqueness 同谓词——只看 enabled !== false 的端点
function nextCopyPath(source) {
  const taken = (candidate) =>
    state.endpoints.some(
      (e) =>
        e.enabled !== false &&
        e.port === source.port &&
        e.method === source.method &&
        e.path === candidate,
    );
  let candidate = `${source.path}-copy`;
  let n = 2;
  while (taken(candidate)) candidate = `${source.path}-copy-${n++}`;
  return candidate;
}

async function copyEndpointById(id) {
  const source = state.endpoints.find((e) => e.id === id);
  if (!source) return;
  try {
    const ep = await api.createEndpoint({
      method: source.method,
      port: source.port,
      path: nextCopyPath(source),
      statusCode: source.statusCode,
      response: structuredClone(source.response ?? null),
      name: source.name ? `${source.name} (副本)` : "",
      enabled: true,
    });
    // api.createEndpoint 不对非 2xx 抛错，这里自行校验（服务端 400 DUPLICATE_ENDPOINT 等）
    if (!ep?.id) throw new Error(ep?.error || "未知错误");
    const idx = state.endpoints.findIndex((e) => e.id === id);
    state.endpoints.splice(idx + 1, 0, ep);
    state.selectedId = ep.id;
    renderEndpointList();
    renderEditorForCreate(ep);
    showToast({ type: "success", message: `已复制 ${source.method} ${ep.path}` });
  } catch (e) {
    showToast({ type: "error", message: "复制失败：" + (e?.message || "未知错误") });
  }
}

function renderEditor() {
  const ep = state.endpoints.find((e) => e.id === state.selectedId);
  if (!ep) {
    els.editorEmpty.hidden = false;
    els.editorForm.hidden = true;
    return;
  }
  els.editorEmpty.hidden = true;
  els.editorForm.hidden = false;
  els.endpointId.textContent = `id: ${ep.id.slice(0, 8)}…`;
  if (!state.dirty) {
    els.method.value = ep.method;
    els.endpointName.value = ep.name || "";
    els.port.value = ep.port;
    els.path.value = ep.path;
    els.status.value = ep.statusCode || 200;
    els.responseEditor.value = formatJSON(ep.response);
    if (window.__editorMounted) setValue(formatJSON(ep.response));
    els.lastSaved.textContent = "已保存";
    els.lastSaved.style.color = "";
  }
  updateEditorMeta();
  validateJSON();
}

function renderStatus() {
  const btn = els.startStopBtn;
  const pill = els.globalStatus;
  pill.dataset.state = state.runtime;
  btn.dataset.state = state.runtime;
  pill.querySelector(".led").dataset.state = state.runtime;
  const map = {
    stopped: { text: "已停止", label: "启动", detail: "所有端口空闲" },
    starting: { text: "启动中", label: "启动中…", detail: "正在绑定端口" },
    running: {
      text: "运行中",
      label: "停止",
      // 按真实运行状态计数（与 deriveGlobalRuntime/卡片 LED 同源）：
      // 禁用端口不在 runtimeStatus 中，bind 失败记 failed，均已启用的空端口计入
      detail: `${Object.values(state.runtimeStatus).filter((s) => s.state === "running").length} 个端口已上线`,
    },
    failed: { text: "启动失败", label: "重试", detail: "见接口列表" },
  };
  const m = map[state.runtime];
  pill.querySelector(".status-text").textContent = m.text;
  btn.querySelector(".btn-label").textContent = m.label;
  els.statusDetail.textContent = m.detail;
}

// ============================================================
// 路由与视图切换
// ============================================================
let suppressHash = false;
let newPortDialog = null;
let editPortDialog = null;
let startFailDialog = null;
let newServiceDialog = null;
let importWsdlDialog = null;
let tlsSettings = null;

function renderHome() {
  renderPortCards(state, {
    grid: els.portCardGrid,
    countEl: els.portCardCount,
    api,
    onNewPort: () => newPortDialog.open(),
    onEditPort: (p) => editPortDialog?.open(p),
    onDeletePort: deletePortFromCard,
  });
}

// 卡片 ✕ 删除端口：确认弹窗按端口类型提示级联内容（http→接口、ws→服务），确认后连带删除
async function deletePortFromCard(p) {
  const eps = state.endpoints.filter((e) => e.port === p.port).length;
  const svcs = (state.services || []).filter((s) => s.port === p.port).length;
  let extra = '';
  if (eps > 0) extra = `将连同 ${eps} 个接口一起删除。`;
  else if (svcs > 0) extra = `将连同 ${svcs} 个服务一起删除。`;
  if (
    !(await confirmDialog({
      title: "删除端口",
      message: `确认删除端口 ${p.port}？${extra}`.trim(),
      danger: true,
      confirmText: "删除端口",
    }))
  )
    return;
  try {
    await api.deletePort(p.port);
    await refreshAll();
    showToast({ type: "success", message: `已删除端口 ${p.port}` });
  } catch (e) {
    showToast({ type: "error", message: "删除失败：" + (e?.message || "未知错误") });
  }
}

function currentPortEntity(route) {
  return state.ports.find((p) => p.port === route.port) || null;
}

function effectiveView(route) {
  if (route.view === "home") return "home";
  const portEntity = currentPortEntity(route);
  if (!portEntity) return "not-found";
  if (route.view === "service") {
    const svc = (state.services || []).find(
      (s) => s.id === route.serviceId && s.port === route.port,
    );
    return svc ? "service" : "not-found";
  }
  if (portEntity.type === "ws") return "ws-port";
  if (portEntity.type === "sftp") return "sftp-port";
  if (portEntity.type === "tcp" || portEntity.type === "udp" || portEntity.type === "syslog") return "capture-port";
  return "port";
}

async function applyRoute(route) {
  if (
    state.dirty &&
    (state.route.view === "port" || state.route.view === "service") &&
    !(await confirmDialog({
      title: "放弃未保存的修改？",
      message: "有未保存的修改，是否放弃？",
      confirmText: "放弃修改",
    }))
  ) {
    suppressHash = true;
    location.hash =
      state.route.view === "service"
        ? `#/port/${state.route.port}/svc/${state.route.serviceId}`
        : `#/port/${state.route.port}`;
    return;
  }
  state.route = route;
  state.dirty = false;

  if (route.view !== "home" && !currentPortEntity(route)) {
    // 端口可能刚被创建（API 直接建 / 另一标签页），拉一次最新数据再判断
    try {
      state.ports = await api.listPorts();
      state.endpoints = await api.listEndpoints();
      state.config = await api.getConfig();
      state.services = state.config.services || [];
    } catch {}
  }

  const ev = effectiveView(route);
  // route.view 是解析层视图（port），分流后回写有效视图（port/ws-port/service/not-found），
  // refreshAll / boot 等处的 "ws-port" 分流判断依赖它
  state.route = { ...route, view: ev };
  document.body.dataset.view = ev === "not-found" ? "port" : ev;
  els.viewHome.hidden = ev !== "home";
  els.viewWsPort.hidden = ev !== "ws-port";
  els.viewSftpPort.hidden = ev !== "sftp-port";
  els.portHeader.hidden = !(ev === "port" || ev === "ws-port" || ev === "capture-port" || ev === "sftp-port");
  els.serviceHeader.hidden = ev !== "service";
  els.portNotFound.hidden = ev !== "not-found";
  els.sidebarPanel.hidden = ev !== "port";
  els.wsSidebarPanel.hidden = ev !== "service";
  els.editor.hidden = ev !== "port";
  els.wsEditor.hidden = ev !== "service";
  els.logsPanel.hidden = ev === "home";

  if (ev === "home") renderHome();
  if (ev === "port" || ev === "ws-port" || ev === "capture-port" || ev === "sftp-port") renderPortHeader(state, els);
  if (ev === "port") {
    // CodeMirror 在 hidden 容器里挂载过，显示后需要重新测量
    getEditorView()?.requestMeasure();
    // 进入 / 切换端口时，若当前选中不属于本端口（含直接进入时 loadAll 未选中），
    // 自动选中当前端口第一个接口——不得残留其他端口的接口在编辑器里
    const portEndpoints = currentPortEndpoints();
    if (!portEndpoints.some((e) => e.id === state.selectedId)) {
      state.selectedId = portEndpoints[0]?.id || null;
      state.dirty = false;
    }
    renderEndpointList();
    renderEditor();
    renderLogsInitial();
    // 程序化 setValue 不触发 onChange，进入端口页后需主动刷新一次预览
    // （原由 boot 里基于全局选中的 setTimeout 承担，loadAll 改按端口选中后移交到这里）
    schedulePreviewRefresh();
  }
  if (ev === "ws-port") {
    renderWsPortPage();
    renderLogsInitial();
  }
  if (ev === "capture-port") {
    renderLogsInitial();
  }
  if (ev === "sftp-port") {
    sftpDetail.render();
    renderLogsInitial();
  }
  if (ev === "service") {
    renderServicePage();
    renderLogsInitial();
  }
}

function renderWsPortPage() {
  renderServiceCards(state, {
    grid: els.serviceCardGrid,
    countEl: els.serviceCardCount,
    api,
    onNewService: () => newServiceDialog.open(),
    onImport: (svc) => importWsdlDialog.open(svc),
    onChanged: refreshAll,
  });
}

// SFTP 文件浏览器（列表/面包屑/新建/上传/下载/编辑/重命名/删除）
const sftpDetail = createSftpDetailView({ els, state, api, refreshAll });

// service 视图的渲染由 ws-detail.js 提供
function renderServicePage() {
  renderServiceDetail();
}

function renderLogEntry(entry) {
  if (
    entry.protocol === "tcp" ||
    entry.protocol === "udp" ||
    entry.protocol === "syslog" ||
    entry.protocol === "sftp"
  ) {
    return renderCaptureLogEntry(entry);
  }
  // 引擎/解析器告警等无请求条目（无 method/protocol，如 bind 失败、表达式解析失败）：
  // 安全分流——否则会落到下面对 entry.method.toLowerCase() 求值而抛错，拖垮整个 loadAll
  if (!entry.method) {
    return renderSystemLogEntry(entry);
  }
  const row = document.createElement("div");
  row.className = `log-entry ${entry.matched ? "matched" : "missed"}`;
  const range = `${Math.floor(entry.status / 100)}xx`;
  const time = new Date(entry.timestamp).toLocaleTimeString("zh-CN", {
    hour12: false,
  });
  const ip = (entry.ip || "").replace(/^::ffff:/, ""); // strip IPv6-mapped prefix
  row.innerHTML = `
    <span class="log-time">${time}</span>
    <span class="log-method" style="color: var(--method-${entry.method.toLowerCase()})">${entry.method}</span>
    <span class="log-path"></span>
    <span class="log-port">${entry.port}</span>
    <span class="log-status" data-range="${range}">${entry.status}</span>
    <span class="log-duration">${entry.durationMs}</span>
    <span class="log-ip mono">${ip || "—"}</span>
    <span class="log-result"></span>
  `;
  row.querySelector(".log-path").textContent = entry.path;
  // operationName 来自请求数据，只能 textContent 赋值（不进 innerHTML）
  row.querySelector(".log-result").textContent = entry.matched
    ? entry.operationName
      ? `✓ ${entry.operationName}`
      : "匹配"
    : entry.serviceId
      ? `✗ Fault${entry.operationName ? ` · ${entry.operationName}` : ""}`
      : "无路由";
  // 只有 HTTP 请求条目可点（过滤 resolver-warn）
  if (entry.method) {
    row.addEventListener("click", () => openLogDetail(entry.id));
  }
  return row;
}

// 引擎/解析器等无请求告警条目（无 method/protocol/port，如 bind 失败、表达式解析失败）。
// 不假定请求字段存在；无可展开的请求详情，故不挂点击（openLogDetail 对无 method/protocol 本就直接 return）。
function renderSystemLogEntry(entry) {
  const row = document.createElement("div");
  row.className = "log-entry system";
  const time = new Date(entry.timestamp).toLocaleTimeString("zh-CN", {
    hour12: false,
  });
  const level = (entry.level || "info").toUpperCase();
  row.innerHTML = `
    <span class="log-time">${time}</span>
    <span class="log-method log-level" data-level="${entry.level || "info"}">${level}</span>
    <span class="log-path"></span>
    <span class="log-port">—</span>
    <span class="log-status" data-range="">—</span>
    <span class="log-duration">—</span>
    <span class="log-ip mono"></span>
    <span class="log-result"></span>
  `;
  row.querySelector(".log-path").textContent = entry.message || "—";
  row.querySelector(".log-ip").textContent = entry.source || "—";
  // 结果列按日志级别显示，不再把 info 级系统日志一律标成「告警」
  const levelLabel = { info: "信息", warn: "告警", error: "错误" };
  row.querySelector(".log-result").textContent = levelLabel[entry.level || "info"] || "信息";
  return row;
}

// 抓包条目行：时间 / 协议 / 远端 / 端口 / 字节数 / — / 来源 IP / 事件或「接收」（spec 2026-08-22 §5/§7）
// Syslog 条目（spec 2026-08-22 §8）：路径列 `${hostname} · ${message摘要}`，状态列 severity 着色徽标
function syslogSeverityLevel(severity) {
  if (typeof severity !== "number") return "debug";
  if (severity <= 3) return "error";
  if (severity === 4) return "warning";
  if (severity <= 6) return "notice";
  return "debug";
}

// 日志正文摘要（过长截断）
function messagePreview(message, max = 80) {
  if (!message) return "";
  return message.length > max ? message.slice(0, max) + "…" : message;
}

function syslogMessagePreview(message) {
  return messagePreview(message);
}

function renderCaptureLogEntry(entry) {
  const row = document.createElement("div");
  row.className = "log-entry capture";
  const time = new Date(entry.timestamp).toLocaleTimeString("zh-CN", {
    hour12: false,
  });
  const remoteIp = (entry.remote || "").replace(/:\d+$/, "");
  const isSyslog = entry.protocol === "syslog";
  const isSftp = entry.protocol === "sftp";
  const sys = isSyslog ? entry.syslog : null;
  // 状态列：sftp → 失败(错误码) 或字节数；syslog 解析成功 → severity 徽标；syslog 解析失败 → 灰色 "unparsed" 徽标（spec §8）；
  // 其他抓包协议 → formatBytes；连接事件 → —
  const statusHtml = isSftp
    ? entry.status === "error"
      ? `失败${entry.code ? ` (${entry.code})` : ""}`
      : formatBytes(entry.bytes) || "—"
    : sys
    ? `<span class="severity-badge" data-level="${syslogSeverityLevel(sys.severity)}">${SYSLOG_SEVERITY_NAMES[sys.severity] || "unparsed"}</span>`
    : isSyslog
    ? `<span class="severity-badge" data-level="debug">unparsed</span>`
    : entry.event ? "—" : formatBytes(entry.bytes);
  row.innerHTML = `
    <span class="log-time">${time}</span>
    <span class="log-method log-proto" data-protocol="${entry.protocol}">${entry.protocol.toUpperCase()}</span>
    <span class="log-path"></span>
    <span class="log-port">${entry.port}</span>
    <span class="log-status" data-range="">${statusHtml}</span>
    <span class="log-duration">—</span>
    <span class="log-ip mono"></span>
    <span class="log-result"></span>
  `;
  // Sftp：路径列显示虚拟路径，重命名显示 old → new；无路径但有正文（告警）时显示正文；
  // Syslog 结构化：hostname · message 摘要；fallback 同其他抓包 → remote
  const pathEl = row.querySelector(".log-path");
  if (isSftp) {
    pathEl.textContent = entry.event === "rename"
      ? `${entry.path || ""} → ${entry.toPath || ""}`
      : entry.path
        ? entry.path
        : messagePreview(entry.message) || "—";
  } else if (sys?.hostname) {
    pathEl.textContent = `${sys.hostname} · ${syslogMessagePreview(sys.message)}`;
  } else {
    pathEl.textContent = entry.remote || "—";
  }
  row.querySelector(".log-ip").textContent = isSftp ? entry.remote || "—" : remoteIp || "—";
  row.querySelector(".log-result").textContent = isSftp
    ? ({ auth: "登录", auth_failed: "登录失败", upload: "上传", download: "下载", mkdir: "建目录", rmdir: "删目录", remove: "删除", rename: "重命名" }[entry.event]
        || (entry.message ? "告警" : "SFTP"))
    : entry.event
    ? entry.event === "connect"
      ? "连接建立"
      : "连接断开"
    : "接收";
  row.addEventListener("click", () => openLogDetail(entry.id));
  return row;
}

function openLogDetail(id) {
  const entry = state.logs.find((e) => e.id === id);
  if (!entry || (!entry.method && !entry.protocol)) return;
  renderLogDetail(entry);
  els.logDetail.showModal();
}

function closeLogDetail() {
  if (els.logDetail.open) els.logDetail.close();
}

// SFTP 条目详情：协议固定显示 SFTP；meta 展示用户/事件/虚拟路径/字节数/耗时/错误码，
// 并隐藏 HTTP 专用区块（复用同一个详情弹窗）
function renderSftpLogDetail(entry) {
  els.logDetailMethod.textContent = "SFTP";
  els.logDetailMethod.dataset.method = "";
  els.logDetailPath.textContent = entry.event === "rename"
    ? `${entry.path || ""} → ${entry.toPath || ""}`
    : entry.path || "—";
  els.logDetailStatus.dataset.range = "";
  els.logDetailStatus.textContent = entry.status === "error"
    ? `失败${entry.code ? ` (${entry.code})` : ""}`
    : formatBytes(entry.bytes) || "—";
  const rows = [
    ["时间", new Date(entry.timestamp).toLocaleString("zh-CN", { hour12: false })],
    ["端口", String(entry.port)],
    ["远端", entry.remote || "—"],
    ["用户", entry.username || "—"],
    ["事件", ({ auth: "登录", auth_failed: "登录失败", upload: "上传", download: "下载", mkdir: "建目录", rmdir: "删目录", remove: "删除", rename: "重命名" }[entry.event] || entry.event || "—")],
    ["路径", entry.path || "—"],
  ];
  if (entry.toPath) rows.push(["目标路径", entry.toPath]);
  if (entry.message) rows.push(["消息", entry.message]);
  if (entry.bytes !== undefined) rows.push(["字节数", `${entry.bytes} B`]);
  if (entry.durationMs !== undefined) rows.push(["耗时", `${entry.durationMs} ms`]);
  if (entry.code) rows.push(["错误码", entry.code]);
  els.logDetailMeta.innerHTML = "";
  for (const [k, v] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    els.logDetailMeta.append(dt, dd);
  }
  els.logDetailQuerySection.hidden = true;
  els.logDetailHeadersSection.hidden = true;
  els.logDetailBodySection.hidden = true;
  els.logDetailCaptureSection.hidden = true;
}

function renderLogDetail(entry) {
  if (entry.protocol === "sftp") {
    renderSftpLogDetail(entry);
    return;
  }
  if (entry.protocol === "tcp" || entry.protocol === "udp" || entry.protocol === "syslog") {
    renderCaptureLogDetail(entry);
    return;
  }
  // HTTP 条目：复位捕获区隐藏 + 三个既有 section 显示（弹窗是复用的）
  els.logDetailCaptureSection.hidden = true;
  els.logDetailQuerySection.hidden = false;
  els.logDetailHeadersSection.hidden = false;
  els.logDetailBodySection.hidden = false;
  // 1. Header
  els.logDetailMethod.textContent = entry.method;
  els.logDetailMethod.dataset.method = entry.method;
  els.logDetailPath.textContent = entry.path;
  els.logDetailStatus.textContent = entry.status;
  els.logDetailStatus.dataset.range = `${Math.floor(entry.status / 100)}xx`;

  // 2. Meta
  const time = new Date(entry.timestamp).toLocaleString("zh-CN", {
    hour12: false,
  });
  els.logDetailMeta.innerHTML = "";
  const rows = [
    ["时间", time],
    ["端口", String(entry.port)],
    ["耗时", `${entry.durationMs} ms`],
    ["IP", entry.ip ? entry.ip.replace(/^::ffff:/, "") : "—"],
    ["路由", entry.matched ? "匹配" : "无路由"],
  ];
  for (const [k, v] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    els.logDetailMeta.append(dt, dd);
  }

  // 3. Query
  const queryTbody = els.logDetailQueryTable.querySelector("tbody");
  queryTbody.innerHTML = "";
  const params = new URLSearchParams(entry.query || "");
  const paramKeys = [...params.keys()];
  if (paramKeys.length === 0) {
    els.logDetailQueryTable.hidden = true;
    els.logDetailQueryEmpty.hidden = false;
    els.logDetailQueryCount.textContent = "0";
  } else {
    els.logDetailQueryTable.hidden = false;
    els.logDetailQueryEmpty.hidden = true;
    els.logDetailQueryCount.textContent = String(paramKeys.length);
    for (const [k, v] of params) {
      const tr = document.createElement("tr");
      const td1 = document.createElement("td");
      td1.textContent = k;
      const td2 = document.createElement("td");
      td2.textContent = v;
      tr.append(td1, td2);
      queryTbody.append(tr);
    }
  }

  // 4. Headers
  const headerTbody = els.logDetailHeadersTable.querySelector("tbody");
  headerTbody.innerHTML = "";
  const headerEntries = Object.entries(entry.requestHeaders || {});
  if (headerEntries.length === 0) {
    els.logDetailHeadersTable.hidden = true;
    els.logDetailHeadersEmpty.hidden = false;
    els.logDetailHeadersCount.textContent = "0";
  } else {
    els.logDetailHeadersTable.hidden = false;
    els.logDetailHeadersEmpty.hidden = true;
    els.logDetailHeadersCount.textContent = String(headerEntries.length);
    for (const [k, v] of headerEntries) {
      const tr = document.createElement("tr");
      const td1 = document.createElement("td");
      td1.textContent = k;
      const td2 = document.createElement("td");
      td2.textContent = Array.isArray(v) ? v.join(", ") : String(v);
      tr.append(td1, td2);
      headerTbody.append(tr);
    }
  }

  // 5. Body
  if (logDetailCM) {
    logDetailCM.destroy();
    logDetailCM = null;
  }
  els.logDetailBody.innerHTML = "";

  const body = entry.requestBodyPreview || "";
  if (!body) {
    els.logDetailEmpty.hidden = false;
    els.logDetailBodyWarning.hidden = true;
    els.logDetailBody.hidden = true;
    els.logDetailBodyPlain.hidden = true;
  } else {
    els.logDetailEmpty.hidden = true;
    els.logDetailBodyWarning.hidden = !entry.requestBodyTruncated;
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {}
    if (parsed !== undefined) {
      const formatted = JSON.stringify(parsed, null, 2);
      els.logDetailBody.hidden = false;
      els.logDetailBodyPlain.hidden = true;
      logDetailCM = window.mountReadonlyEditor(els.logDetailBody, formatted);
    } else {
      els.logDetailBody.hidden = true;
      els.logDetailBodyPlain.hidden = false;
      els.logDetailBodyPlain.textContent = body;
    }
  }
}

// 抓包条目详情：header 显示协议/远端/字节数或事件；数据区 hex/文本双视图切换（spec 2026-08-22 §7）
function renderCaptureLogDetail(entry) {
  const isSyslog = entry.protocol === "syslog";
  const sys = isSyslog ? entry.syslog : null;
  els.logDetailMethod.textContent = entry.protocol.toUpperCase();
  els.logDetailMethod.dataset.method = "";
  // Syslog 解析成功时详情页 path 改为 hostname · message；fallback 同抓包 → remote
  if (sys?.hostname) {
    els.logDetailPath.textContent = `${sys.hostname} · ${syslogMessagePreview(sys.message)}`;
  } else {
    els.logDetailPath.textContent = entry.remote || "—";
  }
  els.logDetailStatus.dataset.range = "";
  // 详情状态列：syslog 解析成功 → severity 徽标 + bytes；syslog 解析失败 → 灰色 unparsed + bytes
  if (sys) {
    els.logDetailStatus.innerHTML = `<span class="severity-badge" data-level="${syslogSeverityLevel(sys.severity)}">${SYSLOG_SEVERITY_NAMES[sys.severity] || "unparsed"}</span> <span class="mono">${formatBytes(entry.bytes) || entry.bytes + " B"}</span>`;
  } else if (entry.protocol === "syslog") {
    els.logDetailStatus.innerHTML = `<span class="severity-badge" data-level="debug">unparsed</span> <span class="mono">${formatBytes(entry.bytes) || entry.bytes + " B"}</span>`;
  } else {
    els.logDetailStatus.textContent = entry.event
      ? entry.event === "connect"
        ? "连接"
        : "断开"
      : formatBytes(entry.bytes) || `${entry.bytes} B`;
  }

  const time = new Date(entry.timestamp).toLocaleString("zh-CN", {
    hour12: false,
  });
  els.logDetailMeta.innerHTML = "";
  const rows = [
    ["时间", time],
    ["端口", String(entry.port)],
    ["远端", entry.remote || "—"],
  ];
  if (entry.event) {
    rows.push(["事件", entry.event === "connect" ? "连接建立" : "连接断开"]);
  } else {
    rows.push(["字节数", `${entry.bytes} B`]);
  }
  if (entry.connectionId) rows.push(["连接", `${entry.connectionId.slice(0, 8)}…`]);
  // Syslog 结构化字段表追加（spec 2026-08-22 §8）：facility/severity/hostname/应用/进程 ID/消息 ID/对端时间戳/消息
  if (sys) {
    const sevName = SYSLOG_SEVERITY_NAMES[sys.severity] || "unparsed";
    const facName = SYSLOG_FACILITY_NAMES[sys.facility] || "unparsed";
    rows.push(["格式", sys.format || "—"]);
    rows.push(["Facility", `${sys.facility ?? "?"} (${facName})`]);
    rows.push(["Severity", `${sys.severity ?? "?"} (${sevName})`]);
    rows.push(["Hostname", sys.hostname || "—"]);
    if (sys.appName) rows.push(["应用", sys.appName]);
    if (sys.procId) rows.push(["进程 ID", sys.procId]);
    if (sys.msgId) rows.push(["消息 ID", sys.msgId]);
    if (sys.timestamp) rows.push(["对端时间戳", sys.timestamp]);
    if (sys.message) rows.push(["消息", sys.message]);
  }
  for (const [k, v] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    els.logDetailMeta.append(dt, dd);
  }

  els.logDetailQuerySection.hidden = true;
  els.logDetailHeadersSection.hidden = true;
  els.logDetailBodySection.hidden = true;
  els.logDetailCaptureSection.hidden = !!entry.event;
  if (!entry.event) {
    els.logDetailBytes.textContent = formatBytes(entry.bytes) || `${entry.bytes} B`;
    els.logDetailCaptureWarning.hidden = !entry.payloadTruncated;
    let mode = "hex";
    const apply = () => {
      els.logDetailPayload.textContent = mode === "hex" ? entry.payloadHex : entry.payloadText;
      els.logDetailHexBtn.classList.toggle("is-active", mode === "hex");
      els.logDetailTextBtn.classList.toggle("is-active", mode === "text");
    };
    els.logDetailHexBtn.onclick = () => { mode = "hex"; apply(); };
    els.logDetailTextBtn.onclick = () => { mode = "text"; apply(); };
    apply();
  }
}

function visibleLogs() {
  let list = state.logs;
  if (state.route.view !== "home") list = list.filter((e) => e.port === state.route.port);
  if (state.logProtocolFilter !== "all") {
    list = list.filter((e) => (e.protocol || "http") === state.logProtocolFilter);
  }
  return list;
}

function updateLogsCount() {
  const vis = visibleLogs();
  els.logsCount.textContent =
    state.route.view !== "home"
      ? `${vis.length} 条 / 共 ${state.logs.length} 条`
      : `${state.logs.length} 条 · 最多 500`;
}

function renderLogsInitial() {
  els.logsBody.innerHTML = "";
  const vis = visibleLogs();
  if (vis.length === 0) {
    const empty = document.createElement("div");
    empty.className = "logs-empty";
    empty.innerHTML = `<span class="logs-empty-mark">//</span><span>暂无请求。</span>`;
    els.logsBody.appendChild(empty);
  } else {
    // 倒序渲染：最新请求显示在列表顶部
    for (let i = vis.length - 1; i >= 0; i--)
      els.logsBody.appendChild(renderLogEntry(vis[i]));
  }
  updateLogsCount();
  if (state.autoScroll) els.logsBody.scrollTop = 0;
}

function appendLog(entry) {
  state.logs.push(entry);
  if (state.logs.length > 500) state.logs.splice(0, state.logs.length - 500);
  const isPortView = state.route.view !== "home";
  const matchesProtocol = state.logProtocolFilter === "all"
    || (entry.protocol || "http") === state.logProtocolFilter;
  const matches = (!isPortView || entry.port === state.route.port) && matchesProtocol;
  if (matches) {
    // Remove the empty-state placeholder if it's still there so the new entry
    // appears at the top of the log list rather than below a 200px-tall gap.
    const empty = els.logsBody.querySelector(".logs-empty");
    if (empty) empty.remove();
    els.logsBody.prepend(renderLogEntry(entry));
    if (state.autoScroll) els.logsBody.scrollTop = 0;
  }
  updateLogsCount();
  if (state.route.view === "home") renderHome();
}

// ============================================================
// Actions
// ============================================================
async function refreshAll() {
  state.ports = await api.listPorts();
  state.endpoints = await api.listEndpoints();
  state.config = await api.getConfig();
  state.services = state.config.services || [];
  if (!currentPortEndpoints().some((e) => e.id === state.selectedId)) {
    state.selectedId = currentPortEndpoints()[0]?.id || null;
    state.dirty = false;
  }
  render();
  if (state.route.view === "home") renderHome();
  if (state.route.view === "port" || state.route.view === "ws-port" || state.route.view === "capture-port" || state.route.view === "sftp-port") {
    renderPortHeader(state, els);
  }
  if (state.route.view === "ws-port") renderWsPortPage();
  if (state.route.view === "service") renderServicePage();
  if (state.route.view === "sftp-port") sftpDetail.render();
}

async function loadAll() {
  state.config = await api.getConfig();
  onThemeChange((resolved) => setEditorTheme(resolved));
  applyTheme(state.config.settings.theme ?? "system");
  state.ports = await api.listPorts();
  state.endpoints = await api.listEndpoints();
  state.services = state.config.services || [];
  state.selectedId = currentPortEndpoints()[0]?.id || null;
  state.logs = await api.recentLogs(500);
  // Also fetch runtime status so the global toggle reflects the real state
  // after a page refresh (the mock servers may still be bound to their ports).
  try {
    state.runtimeStatus = await api.runtimeStatus();
    deriveGlobalRuntime();
  } catch {}
  renderLogsInitial();
  render();
}

// Derive the global state.runtime (button label) from per-port statuses.
// Priority: any failed → "failed"; any running → "running"; else → "stopped".
function deriveGlobalRuntime() {
  const ports = Object.values(state.runtimeStatus);
  if (ports.some((p) => p.state === "failed")) state.runtime = "failed";
  else if (ports.some((p) => p.state === "running")) state.runtime = "running";
  else state.runtime = "stopped";
}

async function selectEndpoint(id) {
  if (
    state.dirty &&
    !(await confirmDialog({
      title: "放弃未保存的修改？",
      message: "有未保存的修改，是否放弃？",
      confirmText: "放弃修改",
    }))
  )
    return;
  state.selectedId = id;
  state.dirty = false;
  renderEndpointList();
  renderEditor();
}

function markDirty() {
  if (state.dirty) return;
  state.dirty = true;
  els.lastSaved.textContent = "未保存";
  els.lastSaved.style.color = "var(--amber)";
}

async function createEndpoint() {
  if (state.route.view !== "port") return;
  try {
    const ep = await api.createEndpoint({
      method: "GET",
      port: state.route.port,
      path: "/api/new",
      statusCode: 200,
      response: { code: 200, msg: "操作成功", data: null, success: true },
      enabled: true,
    });
    // api.createEndpoint 不对非 2xx 抛错，这里自行校验（服务端 400 DUPLICATE_ENDPOINT 等）
    if (!ep?.id) throw new Error(ep?.error || "未知错误");
    state.endpoints.push(ep);
    state.selectedId = ep.id;
    // Force the form to fully reset, ignoring the !state.dirty guard.
    renderEndpointList();
    renderEditorForCreate(ep);
    showToast({ type: "success", message: `已创建 ${ep.method} ${ep.path}` });
  } catch (e) {
    showToast({ type: "error", message: "创建失败：" + (e?.message || "未知错误") });
  }
}

function renderEditorForCreate(ep) {
  els.editorEmpty.hidden = true;
  els.editorForm.hidden = false;
  els.endpointId.textContent = `id: ${ep.id.slice(0, 8)}…`;
  // Always write new values, regardless of dirty state
  els.method.value = ep.method;
  els.endpointName.value = ep.name || "";
  els.port.value = ep.port;
  els.path.value = ep.path;
  els.status.value = ep.statusCode || 200;
  els.responseEditor.value = formatJSON(ep.response);
  if (window.__editorMounted) setValue(formatJSON(ep.response));
  els.lastSaved.textContent = "已保存";
  els.lastSaved.style.color = "";
  state.dirty = false;
  updateEditorMeta();
  validateJSON();
  // Focus the path field so the user can immediately type a new path
  els.path.focus();
  els.path.select();
}

async function saveEndpoint() {
  const ep = state.endpoints.find((e) => e.id === state.selectedId);
  if (!ep) return;
  const body = {
    method: els.method.value,
    port: Number(els.port.value),
    path: els.path.value.trim(),
    statusCode: Number(els.status.value) || 200,
    name: els.endpointName.value.trim(),
    response: (() => {
      const v = getValue();
      return v ? JSON.parse(v) : null;
    })(),
    enabled: ep.enabled !== false,
  };
  try {
    const updated = await api.updateEndpoint(ep.id, body);
    // 用服务端响应整体替换（服务端可能删除字段，如清空 name，Object.assign 不会删键）
    const idx = state.endpoints.findIndex((e) => e.id === updated.id);
    if (idx >= 0) state.endpoints[idx] = updated;
    state.dirty = false;
    renderEndpointList();
    flash("已保存", "green");
    showToast({ type: "success", message: "已保存" });
  } catch (e) {
    flash("✗ 保存失败", "red");
    showToast({ type: "error", message: "保存失败：" + (e?.message || "未知错误") });
  }
}

async function deleteEndpoint() {
  const ep = state.endpoints.find((e) => e.id === state.selectedId);
  if (!ep) return;
  if (
    !(await confirmDialog({
      title: "删除接口",
      message: `确认删除 ${ep.method} ${ep.path}？`,
      danger: true,
      confirmText: "删除",
    }))
  )
    return;
  try {
    await api.deleteEndpoint(ep.id);
    state.endpoints = state.endpoints.filter((e) => e.id !== ep.id);
    state.selectedId = currentPortEndpoints()[0]?.id || null;
    state.dirty = false;
    renderEndpointList();
    renderEditor();
    renderStatus();
    showToast({ type: "success", message: `已删除 ${ep.method} ${ep.path}` });
  } catch (e) {
    showToast({ type: "error", message: "删除失败：" + (e?.message || "未知错误") });
  }
}

async function toggleRuntime() {
  if (state.runtime === "running") {
    state.runtime = "stopped";
    renderStatus();
    await api.runtimeStop();
  } else {
    state.runtime = "starting";
    renderStatus();
    const result = await api.runtimeStart();
    state.runtime =
      result.failed && result.failed.length > 0 ? "failed" : "running";
    render();
    // 有端口启动失败（被占用/特权端口）→ 弹窗提供 改号 / 强制启动
    if (result.failed && result.failed.length > 0) startFailDialog?.open(result.failed);
  }
  await refreshRuntimeStatus();
  renderEndpointList();
}

async function refreshRuntimeStatus() {
  try {
    state.runtimeStatus = await api.runtimeStatus();
  } catch {}
  // 全局 pill/按钮跟随服务端真实状态：外部来源（MCP runtime_start、另一标签页）
  // 改变引擎后不再停留在旧文案（此前仅 loadAll/toggleRuntime 会重算 state.runtime）
  deriveGlobalRuntime();
  renderStatus();
  renderEndpointList();
  if (state.route.view === "home") renderHome();
}

// ============================================================
// JSON helpers
// ============================================================
function formatJSON(value) {
  if (value === null || value === undefined) return "";
  return JSON.stringify(value, null, 2);
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n < 1) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function tryFormat() {
  const text = getValue();
  if (!text.trim()) return;
  try {
    setValue(JSON.stringify(JSON.parse(text), null, 2));
    setValidation("valid", "已格式化");
    markDirty();
  } catch (e) {
    setValidation("invalid", e.message);
  }
}

function validateJSON() {
  const text = getValue().trim();
  if (!text) return setValidation("empty", "空");
  try {
    JSON.parse(text);
    setValidation("valid", "合法");
  } catch {
    setValidation("invalid", "JSON 不合法");
  }
}

function setValidation(state_, text) {
  els.validationStatus.dataset.state = state_;
  els.validationStatus.querySelector(".val-text").textContent = text;
  els.validationStatus.querySelector(".val-mark").textContent =
    state_ === "valid" ? "✓" : state_ === "invalid" ? "✗" : "·";
}

function updateEditorMeta() {
  const text = getValue();
  const lines = text === "" ? 0 : text.split("\n").length;
  els.lineCount.textContent = `${lines} 行`;
  els.charCount.textContent = `${text.length} 字符`;
}

function flash(text, color) {
  els.lastSaved.textContent = text;
  els.lastSaved.style.color = `var(--${color})`;
  setTimeout(() => {
    els.lastSaved.style.color = state.dirty ? "var(--amber)" : "";
    els.lastSaved.textContent = state.dirty ? "未保存" : "已保存";
  }, 1600);
}

// ============================================================
// SSE
// ============================================================
function connectSSE() {
  const es = new EventSource("/events");
  es.addEventListener("log", (e) => {
    const entry = JSON.parse(e.data);
    appendLog(entry);
  });
  // 配置变更（端口/端点/WS 服务/设置/运行时，可来自 MCP、curl、另一标签页）→
  // 防抖合并后全量刷新。refreshAll/renderEditor 自带 dirty 与选中保护，不打断未保存的编辑。
  let configTimer = null;
  es.addEventListener("config", () => {
    if (state.draggingId) return; // 拖拽中不重渲染（spec 2026-08-17 §4.3）
    clearTimeout(configTimer);
    configTimer = setTimeout(() => {
      refreshAll();
      refreshRuntimeStatus();
    }, 250);
  });
  return es;
}

// ============================================================
// Settings
// ============================================================
function openSettings() {
  if (!state.config) return; // 初始配置尚未加载完成时忽略点击，避免读取 settings 抛错
  els.storagePath.value = state.config.settings.storagePath;
  els.uiPort.value = state.config.settings.uiPort;
  els.theme.value = state.config.settings.theme ?? "system";
  els.maxBody.value = state.config.settings.maxBodyBytes ?? 4194304;
  els.maxBodyHint.textContent = formatBytes(Number(els.maxBody.value));
  els.lanToggle.checked = state.config.settings.allowLan === true;
  els.mcpToggle.checked = state.config.settings.mcpEnabled === true;
  syncMcpExample();
  syncLanExample();
  tlsSettings?.load(); // 不 await：证书信息异步拉取并自行渲染
  els.settingsModal.hidden = false;
}
function closeSettings() {
  els.settingsModal.hidden = true;
}
// 勾选启用后在开关下方展示具体接入参数：地址取当前浏览器访问的 host:port（与 /mcp
// 端点自 fetch 的 Host 语义一致，从局域网 IP 访问即显示 http://10.x.x.x:5050/mcp）
function syncMcpExample() {
  const on = els.mcpToggle.checked;
  els.mcpExample.hidden = !on;
  if (!on) return;
  const url = `http://${window.location.host}/mcp`;
  els.mcpUrl.textContent = url;
  els.mcpSnippet.textContent = JSON.stringify(
    { mcpServers: { "mock-tools": { url } } },
    null,
    2,
  );
}
// 开关开启后在下方列出本机局域网地址，给用户填到其他设备的调用地址里（做法参照 syncMcpExample）
async function syncLanExample() {
  const on = els.lanToggle.checked;
  els.lanExample.hidden = !on;
  if (!on) return;
  els.lanAddrs.textContent = "正在获取…";
  let addresses;
  try {
    ({ addresses } = await api.getLanAddresses());
  } catch {
    addresses = null;
  }
  if (!els.lanToggle.checked) return; // 等待期间用户已把开关关掉，不覆盖界面
  els.lanAddrs.textContent = !addresses
    ? "局域网地址获取失败，请刷新页面重试"
    : addresses.length
      ? addresses.map((a) => `${a.address}（${a.name}）`).join("、")
      : "未检测到局域网地址（本机可能未接入网络）";
}
async function saveSettings() {
  const newMax = Number(els.maxBody.value);
  if (!Number.isInteger(newMax) || newMax < 1) {
    flash("请求体大小上限必须是正整数", "red");
    return;
  }
  const newStoragePath = els.storagePath.value.trim();
  const newUiPort = Number(els.uiPort.value);
  const needsRestart =
    newStoragePath !== state.config.settings.storagePath ||
    newUiPort !== state.config.settings.uiPort;
  await api.patchConfig({
    storagePath: newStoragePath,
    uiPort: newUiPort,
    maxBodyBytes: newMax,
    theme: els.theme.value,
    mcpEnabled: els.mcpToggle.checked,
    allowLan: els.lanToggle.checked,
  });
  state.config = await api.getConfig();
  applyTheme(state.config.settings.theme ?? "system");
  closeSettings();
  await refreshRuntimeStatus(); // 开关变化会触发 mock 端口重监听，立即刷新状态不等 5 秒轮询
  flash(needsRestart ? "已保存 · 重启后生效" : "已保存 · 立即生效", "green");
}

// ============================================================
// Wire events
// ============================================================
els.startStopBtn.addEventListener("click", toggleRuntime);
els.backToHomeBtn.addEventListener("click", () => navigate("#/"));
els.portNotFoundBack.addEventListener("click", () => navigate("#/"));
// 拖拽排序：容器接受落点（li 的 drop 冒泡至此；项间缝隙与列表空白区同样可落）
els.endpointList.addEventListener("dragover", (e) => {
  if (state.draggingId) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }
});
els.endpointList.addEventListener("drop", (e) => {
  e.preventDefault();
  commitDragOrder();
});
els.newEndpointBtn.addEventListener("click", createEndpoint);
els.emptyNewBtn.addEventListener("click", createEndpoint);
els.saveBtn.addEventListener("click", saveEndpoint);
els.deleteBtn.addEventListener("click", deleteEndpoint);
els.formatBtn.addEventListener("click", tryFormat);
els.validateBtn.addEventListener("click", validateJSON);
els.clearLogsBtn.addEventListener("click", async () => {
  state.logs = [];
  renderLogsInitial();
  // Persist the clear to the server so it survives a page refresh
  try {
    await api.clearLogs();
  } catch {}
});
els.autoScrollToggle.addEventListener("change", (e) => {
  state.autoScroll = e.target.checked;
});
els.logProtocolFilter.addEventListener("change", () => {
  state.logProtocolFilter = els.logProtocolFilter.value;
  renderLogsInitial();
});
els.settingsBtn.addEventListener("click", openSettings);
els.settingsBackdrop.addEventListener("click", closeSettings);
els.settingsClose.addEventListener("click", closeSettings);
els.settingsCancel.addEventListener("click", closeSettings);
els.settingsSave.addEventListener("click", saveSettings);
els.mcpToggle.addEventListener("change", syncMcpExample);
els.lanToggle.addEventListener("change", syncLanExample);
els.mcpCopy.addEventListener("click", () => {
  navigator.clipboard
    .writeText(els.mcpSnippet.textContent)
    .then(() => flash("MCP 配置已复制", "green"))
    .catch(() => flash("复制失败，请手动选中复制", "red"));
});
els.maxBody.addEventListener("input", () => {
  els.maxBodyHint.textContent = formatBytes(Number(els.maxBody.value)) || "—";
});
els.logDetailClose.addEventListener("click", closeLogDetail);
els.logDetail.addEventListener("click", (e) => {
  // 点 backdrop（dialog 自身）关闭；点内部内容不关
  if (e.target === els.logDetail) closeLogDetail();
});
els.logDetail.addEventListener("close", () => {
  if (logDetailCM) {
    logDetailCM.destroy();
    logDetailCM = null;
  }
});

for (const f of [els.method, els.endpointName, els.path, els.status]) {
  f.addEventListener("input", markDirty);
}
// CodeMirror handles its own input; onChange is wired in boot.

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "s") {
    e.preventDefault();
    if (!els.editorForm.hidden) saveEndpoint();
    else if (!els.wsEditorForm.hidden) els.wsSaveOpBtn.click();
  }
  if (e.key === "Escape" && !els.settingsModal.hidden) closeSettings();
});

// ============================================================
// 可拖拽分隔条：侧栏宽度 / 日志高度（localStorage 持久化）
// ============================================================
const SIDEBAR_W_MIN = 220;
const SIDEBAR_W_MAX = 480;
const LOGS_H_MIN = 120;
const LOGS_H_MAX = () => Math.round(window.innerHeight * 0.7);

function clampLayout(v, min, max) {
  return Math.min(Math.max(v, min), max);
}

function initLayoutResizers() {
  // 恢复上次的布局偏好
  const sw = localStorage.getItem("ui.sidebarW");
  const lh = localStorage.getItem("ui.logsH");
  if (sw) document.body.style.setProperty("--sidebar-w", sw + "px");
  if (lh) document.body.style.setProperty("--logs-h", lh + "px");

  const attach = (el, cfg) => {
    let start = 0;
    let base = 0;
    let lastV = 0;
    let dragging = false;
    el.addEventListener("pointerdown", (e) => {
      dragging = true;
      start = cfg.vert ? e.clientY : e.clientX;
      base = cfg.getValue();
      lastV = base;
      el.classList.add("dragging");
      document.body.classList.add("resizing");
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    el.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const delta = cfg.vert ? start - e.clientY : e.clientX - start;
      lastV = clampLayout(base + delta, cfg.min, cfg.max());
      cfg.setValue(lastV);
    });
    const done = (e) => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove("dragging");
      document.body.classList.remove("resizing");
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      cfg.onSave?.(lastV);
    };
    el.addEventListener("pointerup", done);
    el.addEventListener("pointercancel", done);
  };

  // 侧栏宽度（仅端口详情视图有侧栏；hidden 时条随之不可见，无副作用）
  const rv = document.createElement("div");
  rv.className = "resizer-v";
  rv.setAttribute("aria-hidden", "true");
  attach(rv, {
    vert: false,
    getValue: () => els.sidebarPanel.getBoundingClientRect().width,
    setValue: (w) => document.body.style.setProperty("--sidebar-w", w + "px"),
    onSave: (w) => localStorage.setItem("ui.sidebarW", String(w)),
    min: SIDEBAR_W_MIN,
    max: () => SIDEBAR_W_MAX,
  });
  els.sidebarPanel.appendChild(rv);

  // 日志高度（端口 / WS 端口视图共用）
  const rh = document.createElement("div");
  rh.className = "resizer-h";
  rh.setAttribute("aria-hidden", "true");
  attach(rh, {
    vert: true,
    getValue: () => els.logsPanel.getBoundingClientRect().height,
    setValue: (h) => document.body.style.setProperty("--logs-h", h + "px"),
    onSave: (h) => localStorage.setItem("ui.logsH", String(h)),
    min: LOGS_H_MIN,
    max: LOGS_H_MAX,
  });
  els.logsPanel.appendChild(rh);
}

// ============================================================
// Boot
// ============================================================
loadAll().then(() => {
  // Mount CodeMirror after the editor form is rendered.
  const ep = state.endpoints.find((e) => e.id === state.selectedId);
  mountEditor({
    initialValue: ep ? formatJSON(ep.response) : "",
    onChange: () => {
      markDirty();
      validateJSON();
      updateEditorMeta();
      schedulePreviewRefresh();
    },
    onSelectionChange: (state) => updateDynamicValueBtnState(state),
  });
  // onChange 在 initial mount 时不触发；预览刷新由 applyRoute 进入端口页时统一调度
  window.__editorMounted = true;
  connectSSE();
  // Fetch initial runtime status so list LEDs reflect failed/running per port
  refreshRuntimeStatus();
  // Poll every 5s to catch external changes (e.g. someone else binds the port)
  setInterval(refreshRuntimeStatus, 5000);
  newPortDialog = initNewPortDialog({ els, state, api });
  editPortDialog = initEditPortDialog({ els, state, api, refreshAll });
  initLayoutResizers();
  initPortDetail({ els, state, api });
  startFailDialog = initPortStartFailDialog({ els, state, api, onResolved: refreshRuntimeStatus });
  tlsSettings = initTlsSettings({ els, api, onApplied: refreshRuntimeStatus });
  newServiceDialog = initNewServiceDialog({
    els,
    state,
    api,
    onCreated: async () => {
      state.config = await api.getConfig();
      state.services = state.config.services || [];
    },
  });
  importWsdlDialog = initImportWsdlDialog({
    els,
    api,
    onImported: async () => {
      state.config = await api.getConfig();
      state.services = state.config.services || [];
      if (state.route.view === "ws-port") renderWsPortPage();
      if (state.route.view === "service") renderServicePage();
    },
  });
  initServiceDetail({
    els,
    state,
    api,
    refreshAll,
    importDialog: () => importWsdlDialog,
  });
  startRouter((route) => {
    if (suppressHash) {
      suppressHash = false;
      return;
    }
    applyRoute(route);
  });
});

// ============================================================
// Preview pane (right) + Dynamic-value toolbar button
// ============================================================
const previewPane = $("#previewPane");
const previewBanner = $("#previewBanner");
const previewMeta = $("#previewMeta");
const previewMetaLabel = $("#previewMetaLabel");
const previewExprStat = $("#previewExprStat");
const previewErrStat = $("#previewErrStat");
const previewRefreshBtn = $("#previewRefreshBtn");
const dynamicValueToolbarBtn = $("#dynamicValueToolbarBtn");
const editorWrap = $("#editorWrap");

let previewDebounceTimer = null;
let lastGoodPreview = null;

function schedulePreviewRefresh() {
  if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
  previewDebounceTimer = setTimeout(refreshPreview, 300);
}

function setPreviewMeta(state, label, exprCount, errCount) {
  previewMeta.className = "meta " + state;
  previewMetaLabel.textContent = label;
  previewExprStat.innerHTML = `表达式 <strong>${exprCount}</strong>`;
  previewErrStat.innerHTML = `错误 <strong>${errCount}</strong>`;
  previewErrStat.style.display = errCount > 0 ? "" : "none";
}

async function refreshPreview() {
  const text = getValue();
  if (!text.trim()) {
    previewPane.textContent = "// 在左侧编辑响应体，此处显示解析结果";
    setPreviewMeta("", "就绪", 0, 0);
    previewBanner.hidden = true;
    return;
  }
  let res;
  try {
    res = await api.preview(text);
  } catch (e) {
    previewBanner.textContent = "预览暂不可用";
    previewBanner.className = "preview-banner";
    previewBanner.hidden = false;
    setPreviewMeta("has-errors", "离线", 0, 1);
    return;
  }
  if (!res.ok) {
    previewBanner.textContent = res.error || "JSON 解析失败";
    previewBanner.className = "preview-banner";
    previewBanner.hidden = false;
    if (lastGoodPreview !== null) renderPreview(lastGoodPreview, []);
    setPreviewMeta("has-errors", "JSON 语法错", 0, 1);
    return;
  }
  previewBanner.hidden = true;
  renderPreview(res.resolved, res.errors);
  lastGoodPreview = res.resolved;
  const state = res.errors.length > 0 ? "has-errors" : "is-resolved";
  const label = res.errors.length > 0 ? "部分解析" : "已解析";
  setPreviewMeta(state, label, res.exprCount, res.errors.length);
}

/**
 * 用 DOM 节点重建 JSON 输出 —— 实现类型语义着色：
 * - 数值 / boolean / null 用 v-num / v-bool / v-null span（signal-amber / red-dim）
 * - 字符串用 v-str
 * - 键名用 v-key（pencil 灰）
 * - 标点 { } [ ] , : 用 v-punct（faint 极淡）
 * - mixed-fail 的 {{...}} 残留用 expr-error span（红虚线）
 */
function renderPreview(value, errors) {
  previewPane.textContent = "";
  const errorPositions = new Set();
  for (const e of errors) {
    if (typeof e.from === "number" && typeof e.to === "number") {
      for (let i = e.from; i < e.to; i++) errorPositions.add(i);
    }
  }
  const json = JSON.stringify(value, null, 2);
  // mixed-fail 残留的 {{...}} 高亮（在字符串内部）
  const re = /\{\{[^}]*\}\}/g;
  let last = 0;
  let m;
  while ((m = re.exec(json)) !== null) {
    if (m.index > last) appendJsonColored(json.slice(last, m.index));
    const span = document.createElement("span");
    span.className = "expr-error";
    span.textContent = m[0];
    previewPane.appendChild(span);
    last = m.index + m[0].length;
  }
  if (last < json.length) appendJsonColored(json.slice(last));

  if (errors.length > 0) {
    const errList = document.createElement("div");
    errList.className = "err-list";
    for (const e of errors) {
      const line = document.createElement("div");
      line.textContent = `⚠ ${e.message}${e.from !== undefined ? `  (col ${e.from}–${e.to})` : ""}`;
      errList.appendChild(line);
    }
    previewPane.appendChild(errList);
  }
  void errorPositions; // 保留供后续按位置染色用
}

/**
 * 把 JSON 文本片段按字符类型染色后插入 previewPane
 * - "  → 切字符串
 * - 数字 → v-num
 * - true/false/null → v-bool / v-null
 * - 字母（键名）→ v-key（连续字母段）
 * - 其余标点 → v-punct
 */
function appendJsonColored(text) {
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      // 找下一个未转义的 "
      let j = i + 1;
      while (j < n) {
        if (text[j] === '"' && text[j - 1] !== "\\") break;
        j++;
      }
      const lit = document.createElement("span");
      // 判断是 key 还是 str：往前看，跳过空白，看前一个非空字符
      let k = i - 1;
      while (k >= 0 && /\s/.test(text[k])) k--;
      const isKey = k >= 0 && text[k] === ":";
      lit.className = isKey ? "v-key" : "v-str";
      lit.textContent = text.slice(i, j + 1);
      previewPane.appendChild(lit);
      i = j + 1;
    } else if (/[0-9-]/.test(c) && (i === 0 || /[\s,:\[]/.test(text[i - 1]))) {
      // 数字
      let j = i;
      while (j < n && /[0-9.eE+\-]/.test(text[j])) j++;
      const span = document.createElement("span");
      span.className = "v-num";
      span.textContent = text.slice(i, j);
      previewPane.appendChild(span);
      i = j;
    } else if (text.startsWith("true", i) || text.startsWith("false", i)) {
      const span = document.createElement("span");
      span.className = "v-bool";
      span.textContent = text.slice(
        i,
        i + (text.startsWith("true", i) ? 4 : 5),
      );
      previewPane.appendChild(span);
      i += text.startsWith("true", i) ? 4 : 5;
    } else if (text.startsWith("null", i)) {
      const span = document.createElement("span");
      span.className = "v-null";
      span.textContent = "null";
      previewPane.appendChild(span);
      i += 4;
    } else if (/[{}\[\],:]/.test(c)) {
      const span = document.createElement("span");
      span.className = "v-punct";
      span.textContent = c;
      previewPane.appendChild(span);
      i++;
    } else {
      previewPane.appendChild(document.createTextNode(c));
      i++;
    }
  }
}

previewRefreshBtn.addEventListener("click", refreshPreview);

function updateDynamicValueBtnState(state) {
  const text = state.doc.toString();
  const sel = state.selection.main;
  const anchor = findStringAnchorAt(text, sel.from, sel.to);
  if (!anchor) {
    dynamicValueToolbarBtn.disabled = true;
    dynamicValueToolbarBtn.title =
      "把光标放进字段值里，或先选中字段值（双击字符串即可）";
  } else {
    dynamicValueToolbarBtn.disabled = false;
    const inner = text.slice(anchor.from, anchor.to);
    const hasExpr = /\{\{\$[a-zA-Z_]/.test(inner);
    let mode;
    if (sel.from !== sel.to) mode = "选中的";
    else if (anchor.hasQuotes) mode = "光标所在的";
    else mode = "即将填入的";
    dynamicValueToolbarBtn.title = hasExpr
      ? `编辑${mode}字段值的动态表达式`
      : `把${mode}字段值替换为动态表达式`;
    dynamicValueToolbarBtn.textContent = hasExpr ? "编辑表达式" : "动态值";
  }
}

/**
 * 找选区或光标所在的 string literal 锚点
 * 三种情况（按优先级）：
 *   A) 选区 (from !== to)：
 *      - 选区两端被引号包围 → from/to 在引号之间，hasQuotes=true
 *      - 选区本身是完整字符串字面量 → from+1 / to-1，hasQuotes=true
 *      - 其他情况 → null
 *   B) 光标 (from === to) 在某个 string token 内（开闭引号之间）→ hasQuotes=true
 *   C) 光标在 `:` 之后只有空白的位置（如刚打了 `"key": `）→ hasQuotes=false（插入时自动包引号）
 *   否则 → null
 */
function findStringAnchorAt(text, from, to) {
  if (from !== to) {
    const selected = text.slice(from, to);
    const left = from > 0 ? text[from - 1] : "";
    const right = to < text.length ? text[to] : "";
    if (left === '"' && right === '"') {
      return { from, to, hasQuotes: true };
    }
    if (
      selected.length >= 2 &&
      selected.startsWith('"') &&
      selected.endsWith('"')
    ) {
      return { from: from + 1, to: to - 1, hasQuotes: true };
    }
    return null;
  }
  return findStringAtCursor(text, from) || findEmptyValueAtCursor(text, from);
}

/** 光标是否在 string token 内（开闭引号之间） */
function findStringAtCursor(text, pos) {
  let left = -1;
  for (let i = pos - 1; i >= 0; i--) {
    if (text[i] === '"') {
      let bs = 0;
      for (let j = i - 1; j >= 0 && text[j] === "\\"; j--) bs++;
      if (bs % 2 === 0) {
        left = i;
        break;
      }
    }
  }
  if (left < 0) return null;
  let right = -1;
  for (let i = left + 1; i < text.length; i++) {
    if (text[i] === '"' && text[i - 1] !== "\\") {
      right = i;
      break;
    }
  }
  if (right < 0) return null;
  if (pos < left || pos > right) return null;
  return { from: left + 1, to: right, hasQuotes: true };
}

/**
 * 光标是否在「`: ` 之后只有空白」的位置 —— 即刚打完 key + colon + space 还没填 value 的状态。
 * 返回 hasQuotes=false 的空范围，插入时由模态框自动包引号。
 */
function findEmptyValueAtCursor(text, pos) {
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  const lineEndRaw = text.indexOf("\n", pos);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  const line = text.slice(lineStart, lineEnd);
  const col = pos - lineStart;
  // 找当前行最近的一个 `:`（光标之前）
  let colonCol = -1;
  for (let i = col - 1; i >= 0; i--) {
    const ch = line[i];
    if (ch === ":") {
      colonCol = i;
      break;
    }
    if (ch === "," || ch === "{" || ch === "[" || ch === "}") break;
  }
  if (colonCol < 0) return null;
  // `:` 之后到光标必须只允许空白
  for (let i = colonCol + 1; i < col; i++) {
    if (!/\s/.test(line[i])) return null;
  }
  // 光标之后不是 `"` 开头（否则属于 string 内的情况，让 findStringAtCursor 处理）
  const after = line.slice(col);
  if (after.startsWith('"')) return null;
  // 光标之后也不能紧接 , } ]（否则这是上一个值的尾部，不算 value 起点）
  if (/^[,}\]]/.test(after)) return null;
  return { from: pos, to: pos, hasQuotes: false };
}

dynamicValueToolbarBtn.addEventListener("click", () => {
  const view = getEditorView();
  if (!view) return;
  const state = view.state;
  const sel = state.selection.main;
  const text = state.doc.toString();
  const anchor = findStringAnchorAt(text, sel.from, sel.to);
  if (!anchor) {
    flashToolbarHint(dynamicValueToolbarBtn, "先放进字段值");
    return;
  }
  const inner = text.slice(anchor.from, anchor.to);
  const hasExpr = /\{\{\$[a-zA-Z_]/.test(inner);
  window.__openGeneratorModal?.({
    from: anchor.from,
    to: anchor.to,
    currentValue: inner,
    initialExpr: hasExpr ? extractFirstExpr(inner) : null,
    hasQuotes: anchor.hasQuotes,
  });
});

function extractFirstExpr(s) {
  const m = /\{\{\$[a-zA-Z_][a-zA-Z0-9_.]*(?::[^}]*)?\}\}/.exec(s);
  return m ? m[0] : null;
}

/** 工具栏按钮短暂高亮提示（用于「先选中字段值」之类的反馈） */
function flashToolbarHint(btn, hint) {
  const original = btn.textContent;
  btn.textContent = hint;
  btn.classList.add("is-hint");
  setTimeout(() => {
    btn.textContent = original;
    btn.classList.remove("is-hint");
  }, 1400);
}

// ============================================================
// Generator modal behavior
// ============================================================
const generatorModal = $("#generatorModal");
const generatorBackdrop = $("#generatorBackdrop");
const generatorCloseBtn = $("#generatorClose");
const generatorBackBtn = $("#generatorBack");
const generatorLocaleSelect = $("#generatorLocale");
const generatorSearchInput = $("#generatorSearch");
const generatorCategoriesEl = $("#generatorCategories");
const generatorExprText = $("#generatorExprText");
const generatorSampleText = $("#generatorSampleText");
const generatorInsertBtn = $("#generatorInsertBtn");

let generatorCatalog = null;
const generatorState = {
  selectedId: null,
  args: {},
  pendingRange: null,
  filterText: "",
};

async function openGeneratorModal({
  from,
  to,
  currentValue,
  initialExpr,
  hasQuotes,
}) {
  generatorState.pendingRange = { from, to, hasQuotes: hasQuotes !== false };
  if (!generatorCatalog) {
    generatorCatalog = await api.getGenerators();
  }
  if (initialExpr) {
    const parsed = parseInlineExpression(initialExpr);
    if (parsed) {
      generatorState.selectedId = parsed.id;
      const def = findGeneratorDef(parsed.id);
      generatorState.args = {};
      if (def)
        for (const a of def.args)
          generatorState.args[a.name] =
            parsed.args[Object.keys(parsed.args)[def.args.indexOf(a)]] ??
            a.default;
    }
  } else {
    generatorState.selectedId = null;
    generatorState.args = {};
  }
  generatorSearchInput.value = "";
  generatorState.filterText = "";
  renderGeneratorCategories();
  updateGeneratorExprAndSample();
  generatorModal.hidden = false;
}

function parseInlineExpression(s) {
  const m = /^\{\{\$([a-zA-Z_][a-zA-Z0-9_.]*)(?::([^}]*))?\}\}$/.exec(s.trim());
  if (!m) return null;
  const args = {};
  if (m[2])
    m[2].split(":").forEach((p, i) => {
      args[i] = p;
    });
  return { id: m[1], args };
}

function findGeneratorDef(id) {
  if (!generatorCatalog) return null;
  for (const cat of generatorCatalog.categories) {
    const g = cat.generators.find((x) => x.id === id);
    if (g) return g;
  }
  return null;
}

function renderGeneratorCategories() {
  if (!generatorCatalog) return;
  generatorCategoriesEl.innerHTML = "";
  const filter = generatorState.filterText.toLowerCase();
  for (const cat of generatorCatalog.categories) {
    const filtered = cat.generators.filter((g) => {
      if (!filter) return true;
      return (
        g.label.toLowerCase().includes(filter) ||
        g.id.toLowerCase().includes(filter)
      );
    });
    if (filtered.length === 0) continue;
    const catEl = document.createElement("div");
    catEl.className = "gen-cat";
    const header = document.createElement("div");
    header.className = "gen-cat-header";
    header.innerHTML = `<span>› ${cat.label}</span>`;
    catEl.appendChild(header);
    const list = document.createElement("div");
    list.className = "gen-cat-list";
    for (const g of filtered) {
      const item = document.createElement("div");
      item.className =
        "gen-item" + (g.id === generatorState.selectedId ? " is-selected" : "");
      item.innerHTML = `<span class="gen-item-label">${g.label}</span><span class="gen-item-type">$${g.id}</span>`;
      item.addEventListener("click", () => {
        generatorState.selectedId = g.id;
        const def = findGeneratorDef(g.id);
        generatorState.args = {};
        if (def)
          for (const a of def.args) generatorState.args[a.name] = a.default;
        renderGeneratorCategories();
        updateGeneratorExprAndSample();
      });
      list.appendChild(item);
      if (g.id === generatorState.selectedId) {
        const def = findGeneratorDef(g.id);
        if (def && def.args.length > 0) {
          const argsEl = document.createElement("div");
          argsEl.className = "gen-args";
          for (const a of def.args) {
            const label = document.createElement("label");
            const nameSpan = document.createElement("span");
            nameSpan.textContent = a.name;
            label.appendChild(nameSpan);
            let input;
            if (a.type === "locale") {
              input = document.createElement("select");
              for (const loc of ["zh_CN", "en"]) {
                const opt = document.createElement("option");
                opt.value = loc;
                opt.textContent = loc;
                if (loc === (generatorState.args[a.name] || a.default))
                  opt.selected = true;
                input.appendChild(opt);
              }
              input.addEventListener("change", () => {
                generatorState.args[a.name] = input.value;
                updateGeneratorExprAndSample();
              });
            } else {
              input = document.createElement("input");
              input.type =
                a.type === "int" || a.type === "float" ? "number" : "text";
              const cur = generatorState.args[a.name] ?? a.default;
              input.value = cur === undefined || cur === null ? "" : cur;
              input.addEventListener("input", () => {
                generatorState.args[a.name] = input.value;
                updateGeneratorExprAndSample();
              });
            }
            label.appendChild(input);
            argsEl.appendChild(label);
          }
          list.appendChild(argsEl);
        }
      }
    }
    catEl.appendChild(list);
    generatorCategoriesEl.appendChild(catEl);
  }
}

function buildExprText(id, args) {
  const def = findGeneratorDef(id);
  if (!def) return "";
  const argVals = def.args.map((a) => args[a.name] ?? a.default);
  const allFilled = argVals.every((v) => v !== undefined && v !== "");
  if (!allFilled) return `{{$${id}}}`;
  return `{{$${id}:${argVals.join(":")}}}`;
}

let sampleTimer = null;
function updateGeneratorExprAndSample() {
  const id = generatorState.selectedId;
  if (!id) {
    generatorExprText.textContent = "—";
    generatorSampleText.textContent = "—";
    generatorInsertBtn.disabled = true;
    return;
  }
  generatorInsertBtn.disabled = false;
  const expr = buildExprText(id, generatorState.args);
  generatorExprText.textContent = expr;
  // path 生成器依赖真实请求上下文，无 sample 可取（spec 2026-08-27 §5）
  if (id === "path") {
    if (sampleTimer) clearTimeout(sampleTimer);
    generatorSampleText.textContent = "请求时确定";
    return;
  }
  if (sampleTimer) clearTimeout(sampleTimer);
  sampleTimer = setTimeout(async () => {
    const res = await api.getGeneratorSample(
      id,
      normalizeArgs(id, generatorState.args),
    );
    generatorSampleText.textContent = res.ok
      ? String(res.sample)
      : res.error || "生成失败";
  }, 200);
}

function normalizeArgs(id, args) {
  const def = findGeneratorDef(id);
  if (!def) return {};
  const out = {};
  for (const a of def.args) {
    const v = args[a.name];
    if (v === undefined || v === "") continue;
    if (a.type === "int") {
      const n = parseInt(v, 10);
      if (!Number.isNaN(n)) out[a.name] = n;
    } else if (a.type === "float") {
      const n = parseFloat(v);
      if (!Number.isNaN(n)) out[a.name] = n;
    } else {
      out[a.name] = String(v);
    }
  }
  return out;
}

function closeGeneratorModal() {
  generatorModal.hidden = true;
}

generatorCloseBtn.addEventListener("click", closeGeneratorModal);
generatorBackdrop.addEventListener("click", closeGeneratorModal);
generatorBackBtn.addEventListener("click", closeGeneratorModal);
generatorSearchInput.addEventListener("input", () => {
  generatorState.filterText = generatorSearchInput.value;
  renderGeneratorCategories();
});
generatorLocaleSelect.addEventListener("change", () => {
  // v1: locale 切换仅影响 person/location 类生成器显示的 label 提示
});

generatorInsertBtn.addEventListener("click", () => {
  const id = generatorState.selectedId;
  if (!id || !generatorState.pendingRange) return;
  const expr = buildExprText(id, generatorState.args);
  // 插入目标 = 最近聚焦的编辑器（WS XML 编辑器聚焦时插到 XML 里）
  const view = getActiveEditorView();
  const { from, to, hasQuotes } = generatorState.pendingRange;
  const replacement = hasQuotes ? expr : `"${expr}"`;
  const newCursor = from + (hasQuotes ? 0 : 1);
  view.dispatch({
    changes: { from, to, insert: replacement },
    selection: { anchor: newCursor, head: newCursor + expr.length },
  });
  closeGeneratorModal();
});

window.__openGeneratorModal = openGeneratorModal;
