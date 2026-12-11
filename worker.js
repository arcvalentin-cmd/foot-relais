const ORIGIN = "https://arcvalentin-cmd.github.io";

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": ORIGIN,
      "Access-Control-Allow-Headers": "X-Auth-Token",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Vary": "Origin"
    };
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors });
    }
    if (request.method !== "GET" || request.headers.get("Origin") !== ORIGIN) {
      return new Response("Interdit", { status: 403, headers: cors });
    }
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/v4/")) {
      return new Response("Chemin non autorisé", { status: 400, headers: cors });
    }
    const key = env.FD_KEY || request.headers.get("X-Auth-Token") || "";
    const r = await fetch("https://api.football-data.org" + url.pathname + url.search, {
      headers: { "X-Auth-Token": key }
    });
    const h = new Headers(cors);
    h.set("Content-Type", r.headers.get("Content-Type") || "application/json");
    return new Response(r.body, { status: r.status, headers: h });
  }
};
