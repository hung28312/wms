// WMS Supabase Auth 共用守門模組（auth-guard.js）
//
// 由 supabase-config.js 取得連線設定，建立單一 Supabase client。
// 所有資料讀寫一律走登入者的 session access token，不再使用 anon key
// 直接以 Authorization: Bearer 呼叫 PostgREST。
// 各頁以 ES module 方式 import 使用；同時掛到 window.WMSAuth，
// 供需要時取用。
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.56.0/+esm";

if (!window.WMS_CONFIG || !window.WMS_CONFIG.url || !window.WMS_CONFIG.anonKey) {
  console.error("[auth-guard] 缺少 window.WMS_CONFIG，請確認 supabase-config.js 已載入。");
}

export const supabase = createClient(window.WMS_CONFIG.url, window.WMS_CONFIG.anonKey);

// 取得目前登入 session；未登入回傳 null。
export async function getSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    console.error("[auth-guard] getSession 失敗：", error.message);
    return null;
  }
  return data.session || null;
}

// 取得目前登入者的 public.users profile。
// 只取 id / username / display_name / role / active 五個欄位，
// 以 auth_user_id = auth.uid() 對應（即 session.user.id），絕不取 password。
export async function getProfile() {
  const session = await getSession();
  if (!session) return null;
  const { data, error } = await supabase
    .from("users")
    .select("id,username,display_name,role,active")
    .eq("auth_user_id", session.user.id)
    .maybeSingle();
  if (error) {
    console.error("[auth-guard] getProfile 失敗：", error.message);
    return null;
  }
  return data || null;
}

// 要求已登入；無 session 時導回首頁（index.html）。
export async function requireAuth() {
  const session = await getSession();
  if (!session) {
    window.location.href = "index.html";
    return null;
  }
  return session;
}

// 要求角色在 roles 清單內（比對時忽略大小寫與前後空白）。
// 未登入或角色不符時導回首頁。
export async function requireRole(roles) {
  const session = await requireAuth();
  if (!session) return null;
  const profile = await getProfile();
  const role = profile ? String(profile.role || "").trim().toLowerCase() : "";
  const allowed = (Array.isArray(roles) ? roles : [roles]).map((r) =>
    String(r).trim().toLowerCase()
  );
  if (!profile || !allowed.includes(role)) {
    // 站內提示（2026-12-10）：訊息以 flash 留給登入頁顯示，再導回首頁。
    flashBanner("🚨 權限不足：您的角色無法存取此頁面！", "error");
    window.location.href = "index.html";
    return null;
  }
  return profile;
}

// 登出：呼叫 Supabase Auth 登出，並清除本機殘留的登入資料。
export async function signOut() {
  try {
    await supabase.auth.signOut();
  } catch (err) {
    console.error("[auth-guard] signOut 失敗：", err);
  }
  sessionStorage.removeItem("currentUser");
  sessionStorage.clear();
  localStorage.removeItem("currentUser");
}

// 以登入者 session access token 呼叫 PostgREST。
// path 為 "/rest/v1" 之後的路徑，例如 "/orders?select=*&order=id.asc"；
// 也可以傳完整 URL（會自動沿用）。未登入或 token 逾期（401）時
// 導回首頁並拋出錯誤，避免頁面拿著失效身分繼續操作。
export async function wmsFetch(path, options = {}) {
  const session = await getSession();
  if (!session) {
    window.location.href = "index.html";
    throw new Error("未登入，請先登入");
  }
  const url = String(path).startsWith("http")
    ? String(path)
    : `${window.WMS_CONFIG.url}/rest/v1${String(path).startsWith("/") ? path : "/" + path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      apikey: window.WMS_CONFIG.anonKey,
      Authorization: `Bearer ${session.access_token}`,
      ...(options.headers || {}),
    },
  });
  if (res.status === 401) {
    await signOut();
    window.location.href = "index.html";
    throw new Error("登入已逾期，請重新登入");
  }
  return res;
}

// ---------- P1 共用 helper（日期 / 錯誤提示 / 帶檢查的請求） ----------
// 全部日期一律以 Asia/Taipei 為準。注意：new Date().toISOString() 是 UTC，
// 在早上 8 點前會差一天，絕對不要用它來組 YYYY-MM-DD。
export const TAIPEI_TZ = "Asia/Taipei";
export function formatLocalDate(d) {
  const dt = d instanceof Date ? d : new Date(d);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const day = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
// 顯示層日期一律 yyyy/mm/dd（例如 2026/12/10）。
// 注意：這只用於顯示給使用者看；傳給資料庫 / API 查詢用的日期仍用
// formatLocalDate 的 YYYY-MM-DD，不要混用。
export function formatDisplayDate(v) {
  if (!v) return "-";
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10).replaceAll("-", "/");
  try {
    const dt = new Date(v);
    if (isNaN(dt)) return "-";
    return formatLocalDate(dt).replaceAll("-", "/");
  }
  catch { return "-"; }
}
export function addDaysLocal(d, n) {
  const dt = new Date(d); dt.setDate(dt.getDate() + n); return dt;
}
export function formatTaipeiDateTime(iso) {
  if (!iso) return "-";
  try {
    return new Intl.DateTimeFormat("zh-TW", {
      timeZone: TAIPEI_TZ, hour12: false, year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).format(new Date(iso));
  } catch { return "-"; }
}
export function formatTaipeiTime(iso) {
  if (!iso) return "00:00:00";
  try {
    return new Intl.DateTimeFormat("zh-TW", {
      timeZone: TAIPEI_TZ, hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).format(new Date(iso));
  } catch { return "00:00:00"; }
}
// 把 HTTP 狀態翻成白話，不把原始 JSON 貼給使用者。
export function plainErrorMessage(status) {
  const map = {
    400: "資料格式有問題，請檢查輸入後重試",
    401: "登入已逾期，請重新登入",
    403: "權限不足，請聯絡管理員",
    404: "找不到這筆資料，可能已被刪除",
    409: "資料衝突，可能是別人剛改過，請重新整理再試",
    422: "資料不符合規定，請檢查後重試",
    429: "請求太頻繁，請稍後再試",
    500: "伺服器發生錯誤，請稍後再試",
    502: "伺服器暫時無法連線，請稍後再試",
    503: "系統暫時無法使用，請稍後再試",
  };
  return map[status] || `連線失敗（HTTP ${status}），請稍後再試`;
}
// 非阻斷橫幅：錯誤提示留到被關閉為止，不用 alert 凍結相機/畫面。
// 站內提示（2026-12-10）：成功綠色 4 秒後自動消失；錯誤紅色、警告琥珀色
// 留到手動關閉。訊息中的換行以 pre-line 呈現。
// sticky=true 時即使是成功訊息也不自動消失，留到手動關閉（用於帶有後續
// 操作指示的重要成功訊息，例如帳號抹除、重設密碼、新增帳號）。
export function showBanner(message, kind = "error", sticky = false) {
  let bar = document.getElementById("wms-banner");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "wms-banner";
    bar.style.cssText = "position:sticky;top:0;z-index:60;display:flex;gap:8px;align-items:center;justify-content:space-between;padding:10px 14px;margin-bottom:12px;border-radius:12px;font-size:13px;font-weight:700;";
    const host = document.querySelector("body > div") || document.body;
    host.prepend(bar);
  }
  if (bar._hideTimer) { clearTimeout(bar._hideTimer); bar._hideTimer = null; }
  bar.style.background = kind === "success" ? "#065f46" : kind === "warn" ? "#92400e" : "#7f1d1d";
  bar.style.color = "#fff";
  bar.innerHTML = "";
  const span = document.createElement("span"); span.textContent = message; span.style.whiteSpace = "pre-line"; bar.appendChild(span);
  const btn = document.createElement("button"); btn.textContent = "✕ 關閉";
  btn.style.cssText = "background:transparent;border:1px solid #fff;color:#fff;border-radius:8px;padding:2px 8px;cursor:pointer;flex-shrink:0;";
  btn.onclick = () => bar.remove(); bar.appendChild(btn);
  bar.classList.remove("hidden");
  if (kind === "success" && !sticky) bar._hideTimer = setTimeout(() => bar.remove(), 4000);
  return bar;
}
// 跨頁訊息（flash）：提示後立刻導頁時，橫幅來不及被看見，
// 先把訊息存進 sessionStorage，導到 index.html 後由 showFlashBanner() 顯示。
// 早期 classic script（body 頂端的安全檢查區塊，auth-guard.js 模組尚未執行）
// 直接用同一把 key "wms_flash" 寫入 sessionStorage，格式與 flashBanner 相同。
export const FLASH_KEY = "wms_flash";
export function flashBanner(message, kind = "error") {
  try { sessionStorage.setItem(FLASH_KEY, JSON.stringify({ message, kind })); } catch {}
}
export function showFlashBanner() {
  let raw = null;
  try { raw = sessionStorage.getItem(FLASH_KEY); sessionStorage.removeItem(FLASH_KEY); } catch {}
  if (!raw) return false;
  try {
    const o = JSON.parse(raw);
    if (o && o.message) { showBanner(o.message, o.kind || "error"); return true; }
  } catch {}
  return false;
}
// 站內確認彈窗：取代原生 confirm()（會被瀏覽器攔截、無反應）。
// 回傳 Promise<boolean>：只有明確按「確認」才回傳 true；取消、點遮罩、按 Esc 都回傳 false。
// 預設焦點在「取消」按鈕，避免誤按 Enter 就執行破壞性操作。
export function showConfirm({ title = "請確認", message = "", confirmText = "確認", cancelText = "取消", danger = true } = {}) {
  return new Promise((resolve) => {
    let overlay = document.getElementById("wms-confirm-overlay");
    if (overlay) overlay.remove();
    overlay = document.createElement("div");
    overlay.id = "wms-confirm-overlay";
    overlay.style.cssText = "position:fixed;inset:0;z-index:100;display:flex;align-items:center;justify-content:center;background:rgba(2,6,23,0.7);padding:16px;";
    const box = document.createElement("div");
    box.style.cssText = "background:#1e293b;color:#f1f5f9;border:1px solid #475569;border-radius:16px;max-width:480px;width:100%;padding:20px;box-shadow:0 20px 60px rgba(0,0,0,0.5);font-family:'Noto Sans TC',ui-sans-serif,system-ui,sans-serif;";
    const t = document.createElement("div");
    t.style.cssText = "font-size:16px;font-weight:900;margin-bottom:8px;white-space:pre-line;";
    t.textContent = title;
    const m = document.createElement("div");
    m.style.cssText = "font-size:13px;line-height:1.7;color:#cbd5e1;white-space:pre-line;margin-bottom:16px;";
    m.textContent = message;
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
    const cancelBtn = document.createElement("button");
    cancelBtn.textContent = cancelText;
    cancelBtn.style.cssText = "padding:10px 18px;border-radius:10px;border:1px solid #475569;background:#334155;color:#f1f5f9;font-weight:700;font-size:14px;cursor:pointer;";
    const okBtn = document.createElement("button");
    okBtn.textContent = confirmText;
    okBtn.style.cssText = "padding:10px 18px;border-radius:10px;border:none;background:" + (danger ? "#dc2626" : "#4f46e5") + ";color:#fff;font-weight:700;font-size:14px;cursor:pointer;";
    row.appendChild(cancelBtn); row.appendChild(okBtn);
    box.appendChild(t); box.appendChild(m); box.appendChild(row);
    overlay.appendChild(box);
    const done = (v) => { overlay.remove(); document.removeEventListener("keydown", onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); done(false); } };
    cancelBtn.onclick = () => done(false);
    okBtn.onclick = () => done(true);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) done(false); });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    cancelBtn.focus();
  });
}
// 帶 .ok 檢查的請求：失敗時拋出帶狀態碼的錯誤並顯示白話橫幅。
// opts.silent=true 時不顯示橫幅（由呼叫端自行處理訊息）。
export async function wmsApi(path, options = {}) {
  const { silent, ...fetchOpts } = options;
  let res;
  try {
    res = await wmsFetch(path, fetchOpts);
  } catch (e) {
    if (!silent) showBanner(`無法連線到伺服器，請檢查網路後重試（${e.message}）`);
    throw new Error(`無法連線到伺服器，請檢查網路後重試（${e.message}）`);
  }
  if (!res.ok) {
    const msg = plainErrorMessage(res.status);
    if (!silent) showBanner(`${msg}，請重試或聯絡管理員`);
    throw new Error(`${msg}（HTTP ${res.status}）`);
  }
  return res;
}
// 回傳 { data, total }；total 來自 PostgREST Content-Range（需 Prefer: count=exact）。
export async function wmsApiJson(path, options = {}) {
  const res = await wmsApi(path, options);
  const data = await res.json();
  const range = res.headers.get("content-range") || "";
  const m = range.match(/\/(\d+)$/);
  return { data, total: m ? parseInt(m[1], 10) : data.length, res };
}
export function parseContentRange(res) {
  const range = res.headers.get("content-range") || "";
  const m = range.match(/^(\d+)-(\d+)\/(\d+)$/);
  return m ? { start: +m[1], end: +m[2], total: +m[3] } : null;
}

// ---------- P2 原子 RPC ----------
// 呼叫伺服器端原子 RPC（delete_order / complete_pallet / rollback_pallet）。
// RPC 在資料庫交易內執行，失敗會整筆回滾，不留半完成狀態。
// 成功回傳 data；失敗拋出白話錯誤（不貼原始英文錯誤給使用者）。
export async function callRpc(fnName, args = {}) {
  const { data, error } = await supabase.rpc(fnName, args);
  if (error) {
    const raw = String(error.message || "");
    let msg = raw;
    if (/forbidden/i.test(raw)) msg = "權限不足：您的角色無法執行這個操作";
    else if (/not authenticated/i.test(raw)) msg = "登入已逾期，請重新登入";
    else if (/not found/i.test(raw)) msg = "找不到這筆資料，可能已被刪除";
    else if (/not in picking state/i.test(raw)) msg = "棧板目前不是撿貨中，無法結案";
    else if (/not yours/i.test(raw)) msg = "這不是您負責的棧板";
    else if (/unfinished items/i.test(raw)) msg = "還有品項沒撿完，無法結案";
    else if (/cannot be rolled back/i.test(raw)) msg = "這個棧板目前無法退回";
    else msg = `操作失敗：${raw}`;
    throw new Error(msg);
  }
  return data;
}

// ---------- P2 離線佇列（P0-10） ----------
// PDA 撿貨寫入因斷網 / 5xx 失敗時，把操作排進 localStorage 佇列，
// 等網路恢復再依序補送。佇列只存「要送什麼」，不存密碼或 token。
// 冪等設計：
//  - pick 用絕對值（newQty / status）重送，重送同一筆結果相同，不會多 +1。
//  - complete 用 RPC；若前一次其實已成功、只是回應遺失，重送會因
//    棧板已是「已完成」而報錯，補送時會先查棧板狀態，確認已完成就視為已送。
export const OFFLINE_QUEUE_KEY = "wms_offline_queue_v1";
export function offlineQueueLoad() {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}
export function offlineQueueSave(list) {
  try { localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(list)); } catch {}
}
export function offlineQueueCount() { return offlineQueueLoad().length; }
export function offlineQueueEnqueue(op) {
  const list = offlineQueueLoad();
  const entry = {
    key: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
    tries: 0,
    ...op,
  };
  list.push(entry);
  offlineQueueSave(list);
  return entry;
}
export function offlineQueueRemove(key) {
  offlineQueueSave(offlineQueueLoad().filter((o) => o.key !== key));
}
// 判斷錯誤是否為網路問題（斷網 / 伺服器連不上 / 5xx），不是權限或資料錯誤。
// 5xx 也排隊：伺服器端可能沒收到、或收到但回應遺失，補送時靠絕對值冪等重送。
export function isOfflineError(err) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const m = String((err && err.message) || err || "");
  return /無法連線|Failed to fetch|NetworkError|Load failed|Network request failed|timeout|timed out|HTTP 5\d\d/i.test(m);
}
// 依序補送佇列。sendOne(op) 由呼叫端提供，成功不拋錯、失敗拋錯。
// 遇到第一筆失敗就停手（保留順序），回傳 { flushed, remaining, error }。
export async function flushOfflineQueue(sendOne, onProgress) {
  const list = offlineQueueLoad();
  let flushed = 0;
  let dropped = 0;
  for (const op of list) {
    try {
      await sendOne(op);
    } catch (err) {
      // 永久失效的操作（例如棧板已被別人結案）直接移除並繼續，不卡住整條佇列。
      if (err && err.dropOp) {
        offlineQueueRemove(op.key);
        dropped++;
        if (onProgress) onProgress(flushed, list.length);
        continue;
      }
      op.tries = (op.tries || 0) + 1;
      offlineQueueSave(list);
      return { flushed, dropped, remaining: offlineQueueLoad().length, error: err };
    }
    offlineQueueRemove(op.key);
    flushed++;
    if (onProgress) onProgress(flushed, list.length);
  }
  return { flushed, dropped, remaining: 0, error: null };
}

// 供非 module 的舊式程式取用（各頁主要邏輯請優先用 import）。
window.WMSAuth = { supabase, getSession, getProfile, requireAuth, requireRole, signOut, wmsFetch, wmsApi, wmsApiJson, showBanner, showConfirm, flashBanner, showFlashBanner, FLASH_KEY, plainErrorMessage, formatLocalDate, addDaysLocal, formatDisplayDate, formatTaipeiDateTime, formatTaipeiTime, parseContentRange, TAIPEI_TZ, callRpc, offlineQueueLoad, offlineQueueSave, offlineQueueCount, offlineQueueEnqueue, offlineQueueRemove, isOfflineError, flushOfflineQueue, OFFLINE_QUEUE_KEY };
