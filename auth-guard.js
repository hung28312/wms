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
    alert("🚨 權限不足：您的角色無法存取此頁面！");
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
export function showBanner(message, kind = "error") {
  let bar = document.getElementById("wms-banner");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "wms-banner";
    bar.style.cssText = "position:sticky;top:0;z-index:60;display:flex;gap:8px;align-items:center;justify-content:space-between;padding:10px 14px;margin-bottom:12px;border-radius:12px;font-size:13px;font-weight:700;";
    const host = document.querySelector("body > div") || document.body;
    host.prepend(bar);
  }
  bar.style.background = kind === "success" ? "#065f46" : kind === "warn" ? "#92400e" : "#7f1d1d";
  bar.style.color = "#fff";
  bar.innerHTML = "";
  const span = document.createElement("span"); span.textContent = message; bar.appendChild(span);
  const btn = document.createElement("button"); btn.textContent = "✕ 關閉";
  btn.style.cssText = "background:transparent;border:1px solid #fff;color:#fff;border-radius:8px;padding:2px 8px;cursor:pointer;flex-shrink:0;";
  btn.onclick = () => bar.remove(); bar.appendChild(btn);
  bar.classList.remove("hidden");
  return bar;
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

// 供非 module 的舊式程式取用（各頁主要邏輯請優先用 import）。
window.WMSAuth = { supabase, getSession, getProfile, requireAuth, requireRole, signOut, wmsFetch, wmsApi, wmsApiJson, showBanner, plainErrorMessage, formatLocalDate, addDaysLocal, formatTaipeiDateTime, formatTaipeiTime, parseContentRange, TAIPEI_TZ };
