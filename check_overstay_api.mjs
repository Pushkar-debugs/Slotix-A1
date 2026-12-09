const BASE = "http://127.0.0.1:3000";

const login = await fetch(BASE + "/api/auth/local/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "hvjadhav19@gmail.com", password: "SlotixAdmin123!" }),
});
const l = await login.json();
const token = l?.token;
if (!token) {
  console.log("LOGIN FAILED:", JSON.stringify(l).slice(0, 200));
  process.exit(1);
}
console.log("Logged in. token prefix:", token.slice(0, 30) + "...");

const res = await fetch(BASE + "/api/manager/ops/overstay", {
  headers: { Authorization: "Bearer " + token },
});
const body = await res.json();
console.log("\nGET /api/manager/ops/overstay:", res.status);
console.log(JSON.stringify(body, null, 2));
