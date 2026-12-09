const BASE = "http://127.0.0.1:3000";

async function json(res) {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { _raw: text.slice(0, 300) }; }
}

async function main() {
  // Register a fresh admin account with a known password.
  const reg = await fetch(BASE + "/api/auth/local/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "verify.test.slotix@example.com",
      password: "Verify1234!",
      fullName: "Verify Test",
      phone: "",
      username: "verifytest",
      accountType: "admin",
    }),
  });
  const r = await json(reg);
  console.log("REGISTER:", reg.status, JSON.stringify(r).slice(0, 260));
  const token =
    r?.token ||
    r?.accessToken ||
    r?.session?.token ||
    r?.access_token ||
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
    ["GET /api/feedback/eligible", "GET", "/api/feedback/eligible"],
    ["GET /api/admin/audit-logs", "GET", "/api/admin/audit-logs"],
  ];

  console.log("\n=== FEATURE ENDPOINTS (fresh admin token) ===");
  for (const [label, method, path] of endpoints) {
    const res = await fetch(BASE + path, { method, headers });
    const body = await json(res);
    const s = JSON.stringify(body).slice(0, 240);
    const ok = res.ok ? "OK " : "ERR";
    console.log(`${ok} ${label}: ${res.status}  ${s}`);
  }
}

main().catch((e) => console.error("TEST FATAL:", e.message));
