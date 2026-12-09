const BASE = "http://127.0.0.1:3000";

async function json(res) {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { _raw: text.slice(0, 300) }; }
}

async function main() {
  // 1. Login with the restored admin account.
  const login = await fetch(BASE + "/api/auth/local/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "hvjadhav19@gmail.com", password: "Jadhav" }),
  });
  const l = await json(login);
  console.log("LOGIN:", login.status, JSON.stringify(l).slice(0, 240));
  const token =
    l?.token ||
    l?.accessToken ||
    l?.session?.token ||
    l?.access_token ||
    null;
  const headers = token ? { Authorization: "Bearer " + token } : {};

  const endpoints = [
    ["GET /api/me", "GET", "/api/me"],
    ["GET /api/vehicles", "GET", "/api/vehicles"],
    ["GET /api/bookings", "GET", "/api/bookings"],
    ["GET /api/payments", "GET", "/api/payments"],
    ["GET /api/support-reports", "GET", "/api/support-reports"],
    ["GET /api/notifications", "GET", "/api/notifications"],
    ["GET /api/cameras", "GET", "/api/cameras"],
    ["GET /api/cctv-events", "GET", "/api/cctv-events"],
    ["GET /api/admin/dashboard", "GET", "/api/admin/dashboard"],
    ["GET /api/me/emergency-contact", "GET", "/api/me/emergency-contact"],
    ["GET /api/admin/locations", "GET", "/api/admin/locations"],
    ["GET /api/admin/finance", "GET", "/api/admin/finance"],
    ["GET /api/admin/support-reports", "GET", "/api/admin/support-reports"],
    ["GET /api/admin/security", "GET", "/api/admin/security"],
    ["GET /api/admin/managers", "GET", "/api/admin/managers"],
    ["GET /api/admin/cctv-events", "GET", "/api/admin/cctv-events"],
  ];

  console.log("\n=== FEATURE ENDPOINTS (after schema fix) ===");
  for (const [label, method, path] of endpoints) {
    const res = await fetch(BASE + path, { method, headers });
    const body = await json(res);
    const s = JSON.stringify(body).slice(0, 220);
    const ok = res.ok ? "OK " : "ERR";
    console.log(`${ok} ${label}: ${res.status}  ${s}`);
  }
}

main().catch((e) => console.error("TEST FATAL:", e.message));
