import { scrypt as scryptCallback, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { Client } from "pg";

const scrypt = promisify(scryptCallback);

const DATABASE_URL =
  "postgresql://postgres.sixbakjydvxqiawgqiem:s%2CJrXQ336B)h2q*@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres";
const BASE = "http://127.0.0.1:3000";

const NEW_PASSWORD = "SlotixAdmin123!";
const ADMIN_EMAIL = "hvjadhav19@gmail.com";

async function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, 64);
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

async function jsonOrText(res) {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { _raw: text.slice(0, 300) }; }
}

async function main() {
  console.log("Hashing new admin password:", NEW_PASSWORD);
  const newHash = await hashPassword(NEW_PASSWORD);
  console.log("New hash:", newHash.slice(0, 60) + "...");

  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();

  const prof = await db.query(
    "SELECT id, email, role FROM public.profiles WHERE email = $1",
    [ADMIN_EMAIL]
  );
  if (prof.rowCount === 0) throw new Error("Admin profile not found: " + ADMIN_EMAIL);
  const profileId = prof.rows[0].id;
  console.log("Admin profile id:", profileId, "role:", prof.rows[0].role);

  await db.query(
    `UPDATE public.local_credentials
     SET password_hash = $1, username = $2, updated_at = NOW()
     WHERE email = $3`,
    [newHash, "Jadhav", ADMIN_EMAIL]
  );

  const updated = await db.query(
    "SELECT id, email, username, profile_id FROM public.local_credentials WHERE email = $1",
    [ADMIN_EMAIL]
  );
  console.log("Updated credential:", JSON.stringify(updated.rows[0]));
  await db.end();

  console.log("\nLogging in with new password...");
  const login = await fetch(BASE + "/api/auth/local/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: NEW_PASSWORD }),
  });
  const l = await jsonOrText(login);
  console.log("LOGIN:", login.status, JSON.stringify(l).slice(0, 260));
  const token =
    l?.token ||
    l?.accessToken ||
    l?.session?.token ||
    l?.access_token ||
    null;
  if (!token) throw new Error("No token in login response");
  const headers = { Authorization: "Bearer " + token };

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
    ["GET /api/admin/violations", "GET", "/api/admin/violations"],
    ["GET /api/sessions/active", "GET", "/api/sessions/active"],
  ];

  console.log("\n=== FEATURE ENDPOINTS (admin, new password) ===");
  let okCount = 0;
  let errCount = 0;
  for (const [label, method, path] of endpoints) {
    let res;
    try {
      res = await fetch(BASE + path, { method, headers });
    } catch (e) {
      console.log(`ERR ${label}: FETCH FAILED (${e.message})`);
      errCount++;
      continue;
    }
    const body = await jsonOrText(res);
    const s = JSON.stringify(body).slice(0, 260);
    if (res.ok) {
      console.log(`OK  ${label}: ${res.status}  ${s}`);
      okCount++;
    } else {
      console.log(`ERR ${label}: ${res.status}  ${s}`);
      errCount++;
    }
  }
  console.log(`\nSummary: ${okCount} OK, ${errCount} ERR (out of ${endpoints.length} endpoints)`);
}

main().catch((e) => console.error("TEST FATAL:", e.message));
