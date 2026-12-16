"use strict";

const API_ORIGIN = "https://api.github.com";
const USER = "Stef302";
const REPO_ENDPOINT = new RegExp("^/repos/" + USER + "/[A-Za-z0-9._-]+/(commits|releases|tags|languages|branches)$");

function json(res, status, body) {
  res.status(status);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function hasExactParams(params, expected) {
  const keys = [...params.keys()];
  if (keys.length !== Object.keys(expected).length) return false;
  return Object.entries(expected).every(([key, value]) =>
    params.getAll(key).length === 1 && params.get(key) === value
  );
}

function isAllowedTarget(target) {
  if (target.origin !== API_ORIGIN) return false;

  if (target.pathname === "/users/" + USER) {
    return target.search === "";
  }
  if (target.pathname === "/users/" + USER + "/repos") {
    return hasExactParams(target.searchParams, {
      sort: "pushed",
      direction: "desc",
      per_page: "30",
      type: "owner"
    });
  }

  const match = target.pathname.match(REPO_ENDPOINT);
  if (!match) return false;

  const endpoint = match[1];
  if (endpoint === "languages") return target.search === "";
  if (endpoint === "commits") {
    const params = target.searchParams;
    const keys = [...params.keys()];
    const page = Number(params.get("page"));
    return keys.length === 3 &&
      hasExactParams(params, {
        sha: params.get("sha"),
        per_page: params.get("per_page"),
        page: params.get("page")
      }) &&
      typeof params.get("sha") === "string" &&
      params.get("sha").length > 0 &&
      params.get("sha").length <= 200 &&
      ["25", "100"].includes(params.get("per_page")) &&
      Number.isInteger(page) && page >= 1 && page <= 100;
  }
  if (endpoint === "releases" || endpoint === "tags") {
    return hasExactParams(target.searchParams, { per_page: "30" });
  }
  if (endpoint === "branches") {
    return hasExactParams(target.searchParams, { per_page: "100" });
  }
  return false;
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return json(res, 405, { error: "Méthode non autorisée." });
  }

  const origin = req.headers.origin;
  const host = (req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  if (origin) {
    try {
      if (new URL(origin).host !== host) {
        return json(res, 403, { error: "Origine non autorisée." });
      }
    } catch {
      return json(res, 403, { error: "Origine non autorisée." });
    }
  }

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    return json(res, 503, { error: "Ajoute GITHUB_TOKEN dans les variables d’environnement Vercel puis redéploie." });
  }

  let target;
  try {
    const requestUrl = new URL(req.url, "https://" + host);
    const path = requestUrl.searchParams.get("path");
    if (!path || !path.startsWith("/") || path.startsWith("//")) {
      return json(res, 400, { error: "Chemin GitHub invalide." });
    }
    target = new URL(path, API_ORIGIN);
  } catch {
    return json(res, 400, { error: "Chemin GitHub invalide." });
  }
  if (!isAllowedTarget(target)) {
    return json(res, 400, { error: "Requête GitHub non autorisée." });
  }

  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    Authorization: "Bearer " + token,
    "User-Agent": "SF-PULSE"
  };
  const etag = req.headers["if-none-match"];
  if (etag) headers["If-None-Match"] = etag;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const upstream = await fetch(target, { headers, signal: controller.signal });
    for (const name of ["content-type", "etag", "link", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset", "retry-after"]) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.setHeader("Cache-Control", upstream.ok
      ? "public, s-maxage=60, stale-while-revalidate=300"
      : "no-store");
    res.status(upstream.status);
    if (upstream.status === 304) return res.end();
    return res.send(await upstream.text());
  } catch (error) {
    console.error("GitHub API proxy failed:", error);
    return json(res, 502, { error: "La requête vers GitHub a échoué." });
  } finally {
    clearTimeout(timeout);
  }
};
