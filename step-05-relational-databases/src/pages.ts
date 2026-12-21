import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth-config.js";

// The pages a person sees while connecting this server from Claude or ChatGPT:
//   /sign-in, /sign-up      who are you? (email and password)
//   /select-company         which company should this connection use? (only if you have several)
//   /consent                do you allow this app to use the server as you, for that company?
// Better Auth redirects the browser between them with a signed copy of the OAuth request in
// the query string. The pages send that query back as `oauth_query`, so nobody can change
// the request (for example its redirect_uri) along the way.
//
// Plain HTML with one small same-origin script (/auth-pages.js); widgets with React come in
// step 9. Everything shown that the *client* supplied (its name, links) is escaped and
// labelled as the client's own claim, because anyone can publish a CIMD document or register
// a client with any name.

const SECURITY_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  // Scripts only from this origin, no framing (prevents clickjacking the Allow button),
  // forms may post only here.
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

export async function handlePage(request: Request, auth: Auth): Promise<Response | null> {
  const url = new URL(request.url);
  switch (url.pathname) {
    case "/auth-pages.js":
      return new Response(PAGE_SCRIPT, {
        headers: { "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache" },
      });
    case "/sign-in":
      return page("Sign in", signInForm(url.search));
    case "/sign-up":
      return page("Create your account", signUpForm(url.search));
    case "/select-company":
      return selectCompanyPage(request, auth);
    case "/consent":
      return consentPage(request, auth);
    default:
      return null;
  }
}

function signInForm(search: string): string {
  return `
  <p class="lead">Sign in to Stockroom notes to connect it to your AI app.</p>
  <form data-action="sign-in">
    <label>Email <input name="email" type="email" autocomplete="username" required></label>
    <label>Password <input name="password" type="password" autocomplete="current-password" required minlength="10"></label>
    <button type="submit">Sign in</button>
  </form>
  <p>New here? <a href="/sign-up${esc(search)}">Create an account</a></p>`;
}

function signUpForm(search: string): string {
  return `
  <p class="lead">Create an account. A personal company is created for you, with you as its admin.</p>
  <form data-action="sign-up">
    <label>Name <input name="name" autocomplete="name" required maxlength="100"></label>
    <label>Email <input name="email" type="email" autocomplete="username" required></label>
    <label>Password (at least 10 characters) <input name="password" type="password" autocomplete="new-password" required minlength="10"></label>
    <button type="submit">Create account</button>
  </form>
  <p>Already have an account? <a href="/sign-in${esc(search)}">Sign in</a></p>`;
}

async function selectCompanyPage(request: Request, auth: Auth): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return redirectToSignIn(request);
  const companies = await auth.api.listOrganizations({ headers: request.headers });
  const buttons = companies
    .map((c) => `<button type="button" data-action="select-company" data-org="${esc(c.id)}">${esc(c.name)}</button>`)
    .join("\n");
  return page(
    "Choose a company",
    `<p class="lead">You belong to more than one company. Which one should this connection use?
     Your AI app will only see that company's data.</p>${buttons || "<p>You don't belong to any company yet.</p>"}`,
  );
}

async function consentPage(request: Request, auth: Auth): Promise<Response> {
  // Trust only the signed part of the query: check its signature before showing anything.
  const params = new URL(request.url).searchParams;
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const signedQuery = new URLSearchParams([...params].filter(([key]) => signed.has(key)));
  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(signedQuery.toString(), secret))) {
    return page("Link expired", "<p>This sign-in link was changed or has expired. Go back to your AI app and connect again.</p>", 400);
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return redirectToSignIn(request);

  const clientId = signedQuery.get("client_id") ?? "";
  const client = await auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers: request.headers });
  const redirectUri = signedQuery.get("redirect_uri") ?? "";
  const scopes = (signedQuery.get("scope") ?? "").split(" ").filter(Boolean);
  const companyId = session.session.activeOrganizationId as string | undefined;
  const companies = await auth.api.listOrganizations({ headers: request.headers });
  const company = companies.find((c) => c.id === companyId);

  return page(
    "Allow access?",
    `<p class="lead">An app wants to use Stockroom notes as <strong>${esc(session.user.email)}</strong>
     for the company <strong>${esc(company?.name ?? "(none)")}</strong>.</p>
     <dl>
       <dt>The app calls itself</dt><dd>${esc(client.client_name ?? "(no name given)")} <span class="note">(the app's own claim)</span></dd>
       ${clientId.startsWith("https://") ? `<dt>Its identity document is hosted at</dt><dd><strong>${esc(hostOf(clientId))}</strong></dd>` : ""}
       <dt>After you answer, you go back to</dt><dd><strong>${esc(hostOf(redirectUri) || redirectUri)}</strong></dd>
       <dt>It asks for</dt><dd>${scopes.map((s) => `<code>${esc(s)}</code>`).join(" ") || "(nothing extra)"}</dd>
     </dl>
     <p class="note">Only allow this if you just started connecting from an app you trust.</p>
     <button type="button" data-action="consent" data-accept="true">Allow</button>
     <button type="button" data-action="consent" data-accept="false" class="secondary">Deny</button>`,
  );
}

function redirectToSignIn(request: Request): Response {
  return new Response(null, { status: 302, headers: { Location: `/sign-in${new URL(request.url).search}` } });
}

function hostOf(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return "";
  }
}

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Stockroom notes</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 30rem; margin: 3rem auto; padding: 0 1rem; color: #1f2328; }
  h1 { font-size: 1.4rem; } .lead { color: #444; } .note { color: #666; font-size: .9rem; }
  label { display: block; margin: .8rem 0; } input { display: block; width: 100%; padding: .5rem; margin-top: .25rem; box-sizing: border-box; }
  button { padding: .55rem 1.1rem; margin: .4rem .4rem .4rem 0; border: 0; border-radius: 6px; background: #1f6feb; color: #fff; font-size: 1rem; cursor: pointer; }
  button.secondary { background: #6e7781; } dt { font-weight: 600; margin-top: .6rem; } dd { margin: 0; }
  #status { margin-top: 1rem; color: #b42318; }
</style>
<script src="/auth-pages.js" defer></script></head>
<body><h1>${esc(title)}</h1>${body}<p id="status" role="status"></p></body></html>`;
  return new Response(html, { status, headers: SECURITY_HEADERS });
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

// The one script the pages load. It posts to Better Auth's endpoints with the page's signed
// query as oauth_query, then follows the URL Better Auth answers with (the next page, or
// back to the AI app with an authorization code).
const PAGE_SCRIPT = `"use strict";
const oauthQuery = location.search.slice(1);
const status = (text) => { document.getElementById("status").textContent = text; };

async function post(path, body, withQuery = true) {
  const payload = withQuery && oauthQuery ? { ...body, oauth_query: oauthQuery } : body;
  const res = await fetch("/api/auth" + path, {
    method: "POST", credentials: "same-origin",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error_description || data.error || "Request failed (" + res.status + ")");
  return data;
}
function follow(data, doneText) {
  if (data && data.url) location.href = data.url; else status(doneText);
}

document.addEventListener("submit", async (event) => {
  const form = event.target.closest("form[data-action]");
  if (!form) return;
  event.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  try {
    status("Working…");
    if (form.dataset.action === "sign-in") {
      follow(await post("/sign-in/email", { email: f.email, password: f.password }), "Signed in. You can close this page.");
    } else {
      const data = await post("/sign-up/email", { name: f.name, email: f.email, password: f.password });
      if (data && data.url) return follow(data);
      if (oauthQuery) return follow(await post("/oauth2/continue", { created: true }), "Account created.");
      status("Account created. You can close this page.");
    }
  } catch (err) { status(err.message); }
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  try {
    status("Working…");
    if (button.dataset.action === "select-company") {
      await post("/organization/set-active", { organizationId: button.dataset.org }, false);
      follow(await post("/oauth2/continue", { postLogin: true }), "Company selected.");
    } else if (button.dataset.action === "consent") {
      follow(await post("/oauth2/consent", { accept: button.dataset.accept === "true" }), "Done. You can close this page.");
    }
  } catch (err) { status(err.message); }
});
`;
