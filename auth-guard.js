// WMS Supabase Auth 共用守門模組（auth-guard.js）
//
// 由 supabase-config.js 取得連線設定，建立單一 Supabase client。
// 所有資料讀寫一律走登入者的 session access token，不再使用 anon key
// 直接以 Authorization: Bearer 呼叫 PostgREST。
// 各頁以 ES module 方式 import 使用；同時掛到 window.WMSAuth，
// 供需要時取用。
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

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

// 供非 module 的舊式程式取用（各頁主要邏輯請優先用 import）。
window.WMSAuth = { supabase, getSession, getProfile, requireAuth, requireRole, signOut, wmsFetch };
