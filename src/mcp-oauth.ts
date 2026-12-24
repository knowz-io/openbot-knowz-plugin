import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { InvalidClientError, InvalidGrantError, UnauthorizedClientError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationServerMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { freeName } from "./config.ts";
import { checkedApiUrl, profiles, readSecret, saveAccount, saveSecret } from "./credentials.ts";
import { MemoryError } from "./errors.ts";
import { ownAccountsDirectory } from "./files.ts";
import { DEFAULT_TIMEOUT_MS, MAX_RESPONSE_BYTES, pause } from "./knowz-api.ts";
import type { SignIn } from "./store.ts";

/** Knowz shows this name on its approval page. */
const CLIENT_NAME = "Knowz memory for OpenBot";
const MCP_URL = "https://mcp.knowz.io";
/** The first two are only for the email that the settings show. */
const SCOPE = "openid email mcp:read mcp:write";
const PATIENCE_MS = 10 * 60_000;
const REQUEST_MS = 15_000;
const DAY_MS = 24 * 60 * 60_000;
/** All requests of one renewal together must end before another process may take its lock. */
const RENEWAL_MS = 20_000;
const LOCK_MS = 60_000;
/** The time until the next attempt, when a renewal failed and the old token still works. */
const REST_MS = 5 * 60_000;
const UNCHANGED = "Nothing was changed.";
const ENDED = "Knowz did not accept the sign-in. It is expired or was revoked. To sign in again, run `knowz-openbot account renew` in a terminal.";

/** What the keychain has for an account of this route, as one JSON text. */
interface Tokens {
  /** The server that gave the tokens. The refresh token goes to no other one. */
  issuer: string;
  resource: string;
  client: string;
  access: string;
  refresh: string;
  /** The time in which the access token works, in milliseconds since 1970. */
  from: number;
  until: number;
}

/** Lets a person sign in to the MCP server of Knowz in the browser. The browser brings the answer to a port of this computer. */
export async function beginMcpSignIn(url = MCP_URL): Promise<SignIn> {
  const address = checkedApiUrl(url).replace(/\/mcp$/u, "");
  const request = within(AbortSignal.timeout(REQUEST_MS), address);
  const { issuer, metadata, resource } = await discover(address, request);
  const listener = createServer();
  await new Promise<void>((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  const redirectUri = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`;
  const state = randomBytes(24).toString("base64url");
  try {
    const clientInformation = await registerClient(issuer, {
      metadata,
      clientMetadata: {
        client_name: CLIENT_NAME,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      fetchFn: request,
    });
    const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, { metadata, clientInformation, redirectUrl: redirectUri, scope: SCOPE, state, resource: new URL(resource) });
    const stop = new AbortController();
    const finish = async (answer: URLSearchParams): Promise<string> => {
      const authorizationCode = codeOf(answer, metadata);
      const tokens = await exchangeAuthorization(issuer, {
        metadata,
        clientInformation,
        authorizationCode,
        codeVerifier,
        redirectUri,
        resource: new URL(resource),
        fetchFn: within(AbortSignal.timeout(REQUEST_MS), address),
      });
      if (stop.signal.aborted) throw stopped();
      const profile = freeName("openbot", profiles().map(({ name }) => name));
      const secret = tokensOf(tokens, { issuer, resource, client: clientInformation.client_id, refresh: "" });
      await saveAccount(profile, { route: "mcp", mcpUrl: address }, JSON.stringify(secret));
      return profile;
    };
    return { page: authorizationUrl.href, code: "", done: oneAnswer(listener, redirectUri, state, finish, stop.signal), cancel: () => stop.abort() };
  } catch (error) {
    listener.close();
    throw notSignedIn(error);
  }
}

/** Waits for the browser. Only the answer with the right state counts, and only the first one. */
function oneAnswer(listener: Server, redirectUri: string, state: string, finish: (answer: URLSearchParams) => Promise<string>, stop: AbortSignal): Promise<string> {
  const { host, pathname } = new URL(redirectUri);
  return new Promise<string>((resolve, reject) => {
    const close = () => {
      clearTimeout(timer);
      listener.close();
      listener.closeAllConnections();
    };
    const giveUp = (error: MemoryError) => {
      close();
      reject(error);
    };
    const timer = setTimeout(() => giveUp(new MemoryError("signin", "Nobody approved the sign-in in time. Nothing was changed. Start it again.")), PATIENCE_MS);
    stop.addEventListener("abort", () => giveUp(stopped()), { once: true });
    let answered = false;
    listener.on("request", (request, response) => {
      const url = new URL(request.url ?? "/", redirectUri);
      // Any page in the browser can send a request to this port, so a wrong one must not end the sign-in.
      const fits = request.method === "GET" && request.headers.host === host && url.pathname === pathname && url.searchParams.get("state") === state;
      if (!fits || answered) return show(response, 400, "This answer does not belong to a sign-in that is open now. Nothing was changed.");
      answered = true;
      finish(url.searchParams).then(
        (profile) => {
          response.on("close", close);
          show(response, 200, "OpenBot can use this Knowz account now. You can close this page.");
          resolve(profile);
        },
        (error: unknown) => {
          const failure = notSignedIn(error);
          response.on("close", close);
          show(response, 400, failure.message);
          reject(failure);
        },
      );
    });
  });
}

/** The code that the browser brought, if the answer is from the server that was asked. */
function codeOf(answer: URLSearchParams, metadata: AuthorizationServerMetadata): string {
  // A second server could send its own answer here, so the answer must name the right one.
  const issuer = answer.get("iss");
  const named = (metadata as Record<string, unknown>).authorization_response_iss_parameter_supported === true;
  if (issuer === null ? named : !sameUrl(issuer, metadata.issuer)) {
    throw new MemoryError("signin", "The answer in the browser came from another server than the one that was asked. Nothing was changed.");
  }
  const error = answer.get("error");
  if (error === "access_denied") throw new MemoryError("signin", "The sign-in was refused in the browser. Nothing was changed.");
  const code = answer.get("code");
  if (error || !code) throw new MemoryError("signin", "Knowz did not give a sign-in. Nothing was changed. Start it again.");
  return code;
}

function show(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    Connection: "close",
  });
  response.end(`<!doctype html><title>${CLIENT_NAME}</title><p>${text}</p>\n`);
}

/**
 * The tokens of one account. A renewal ends both old tokens at once, for every process of this computer. So one
 * process renews at a time, and the others take what it saved.
 */
export class McpTokens {
  readonly #profile: string;
  #tokens: Tokens | undefined;
  #renewing: Promise<string> | undefined;
  #restUntil = 0;

  constructor(profile: string) {
    this.#profile = profile;
  }

  /** The server of the sign-in, and the name that it gave to this program. Neither is a secret. */
  async origin(): Promise<Pick<Tokens, "issuer" | "client">> {
    const { issuer, client } = (this.#tokens ??= await savedTokens(this.#profile));
    return { issuer, client };
  }

  /** An access token, renewed some time before its end. */
  async current(): Promise<string> {
    const { access, from, until } = (this.#tokens ??= await savedTokens(this.#profile));
    const left = until - Date.now();
    if (left > Math.min(DAY_MS, (until - from) / 10) || (left > 0 && Date.now() < this.#restUntil)) return access;
    return this.renew(access).catch((error: unknown) => {
      if (left <= 0) throw error;
      this.#restUntil = Date.now() + REST_MS;
      return access;
    });
  }

  /** A token in place of `used`, which the server refused or which ends soon. Calls at the same moment share one renewal. */
  renew(used: string): Promise<string> {
    return (this.#renewing ??= this.#renew(used).finally(() => (this.#renewing = undefined)));
  }

  async #renew(used: string): Promise<string> {
    if (this.#tokens && this.#tokens.access !== used) return this.#tokens.access;
    return locked(this.#profile, async () => {
      const saved = await savedTokens(this.#profile);
      // Another process renewed it, or the person signed in again.
      this.#tokens = saved.access !== used && saved.until > Date.now() ? saved : await this.#refresh(saved);
      return this.#tokens.access;
    });
  }

  async #refresh(old: Tokens): Promise<Tokens> {
    try {
      const fetchFn = within(AbortSignal.timeout(RENEWAL_MS), old.issuer);
      const metadata = checkedMetadata(await discoverAuthorizationServerMetadata(old.issuer, { fetchFn }), old.issuer);
      const answer = await refreshAuthorization(old.issuer, {
        metadata,
        clientInformation: { client_id: old.client },
        refreshToken: old.refresh,
        resource: new URL(old.resource),
        fetchFn,
      });
      const renewed = tokensOf(answer, old);
      // Kept here first: the old tokens are gone now, also when the keychain does not take the new ones.
      this.#tokens = renewed;
      await saveSecret(this.#profile, JSON.stringify(renewed));
      return renewed;
    } catch (error) {
      const failure = notRenewed(error);
      if (failure.kind !== "signin") throw failure;
      const saved = await savedTokens(this.#profile);
      if (saved.refresh === old.refresh) throw failure;
      return saved;
    }
  }
}

function tokensOf(answer: OAuthTokens, { issuer, resource, client, refresh }: Pick<Tokens, "issuer" | "resource" | "client" | "refresh">): Tokens {
  const from = Date.now();
  return { issuer, resource, client, access: answer.access_token, refresh: answer.refresh_token ?? refresh, from, until: from + (answer.expires_in ?? 3_600) * 1_000 };
}

async function savedTokens(profile: string): Promise<Tokens> {
  const secret = await readSecret(profile);
  try {
    const tokens = JSON.parse(secret) as Tokens;
    if ([tokens.issuer, tokens.resource, tokens.client, tokens.access, tokens.refresh].every((value) => typeof value === "string") && tokens.until > 0) return tokens;
  } catch {
    // The error of the parser would show a part of the secret.
  }
  throw new MemoryError("signin", "The saved Knowz sign-in cannot be opened. To sign in again, run `knowz-openbot account renew` in a terminal.");
}

/** Runs one renewal at a time on this computer. A program that was stopped in the middle leaves a file that soon counts for nothing. */
async function locked<T>(profile: string, run: () => Promise<T>): Promise<T> {
  const directory = ownAccountsDirectory();
  const path = join(directory, `renew-${encodeURIComponent(profile)}.lock`);
  const mine = randomUUID();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  while (!take(path, mine)) await pause(100);
  try {
    return await run();
  } finally {
    if (contentOf(path) === mine) rmSync(path, { force: true });
  }
}

function take(path: string, mine: string): boolean {
  try {
    writeFileSync(path, mine, { mode: 0o600, flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const since = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
  if (since !== undefined && Math.abs(Date.now() - since) > LOCK_MS) rmSync(path, { force: true });
  return false;
}

function contentOf(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

async function discover(address: string, fetchFn: FetchLike): Promise<{ issuer: string; metadata: AuthorizationServerMetadata; resource: string }> {
  try {
    const { authorizationServerUrl: issuer, authorizationServerMetadata, resourceMetadata } = await discoverOAuthServerInfo(`${address}/mcp`, { fetchFn });
    checkedApiUrl(issuer);
    const resource = resourceMetadata?.resource ?? `${address}/mcp`;
    if (new URL(resource).origin !== new URL(address).origin) throw new MemoryError("signin", `${address} names another server as its own address.`);
    return { issuer, metadata: checkedMetadata(authorizationServerMetadata, issuer), resource };
  } catch (error) {
    throw notSignedIn(error);
  }
}

/** The addresses come from the server. The code and the tokens go to them, so plain http is for this computer only. */
function checkedMetadata(metadata: AuthorizationServerMetadata | undefined, issuer: string): AuthorizationServerMetadata {
  if (!metadata) throw new MemoryError("server", `${issuer} did not say how to sign in for MCP.`);
  if (!sameUrl(metadata.issuer, issuer)) throw new MemoryError("signin", `${issuer} names another server for the sign-in.`);
  for (const url of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint]) if (url) checkedApiUrl(url);
  return metadata;
}

const sameUrl = (left: string, right: string) => left.replace(/\/$/u, "") === right.replace(/\/$/u, "");

const stopped = () => new MemoryError("signin", "The sign-in was stopped. Nothing was changed.");

/** Requests that must all end by the same moment. */
const within =
  (signal: AbortSignal, address: string): FetchLike =>
  async (url, init) => {
    const response = await fetchWhole(url, { ...init, signal }).catch((error: unknown) => {
      if (error instanceof MemoryError && error.kind === "network") throw new MemoryError("network", `Knowz cannot be reached at ${address}.`, { cause: error.cause });
      throw error;
    });
    if (response.status === 429) throw new MemoryError("limit", "Knowz had too many requests from here. Try again in a few minutes.");
    return response;
  };

/** Reads the whole answer too. So a connection that ends in the middle of it is a failure here, and nobody waits for the rest. */
export async function fetchWhole(url: string | URL, init: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(url, { ...init, redirect: "manual", signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
    const raw = await response.text();
    if (raw.length > MAX_RESPONSE_BYTES) throw new MemoryError("server", "Knowz sent an answer that is too large.");
    return new Response(raw || null, { status: response.status, headers: response.headers });
  } catch (error) {
    if (error instanceof MemoryError) throw error;
    if (error instanceof Error && error.name === "TimeoutError") throw new MemoryError("timeout", "Knowz did not answer in time.", { cause: error });
    throw new MemoryError("network", "Knowz cannot be reached.", { cause: error });
  }
}

/** The errors of the sign-in have words of the server, which could name a token. So neither the words nor the error go on. */
function notSignedIn(error: unknown): MemoryError {
  const { kind, message } = error instanceof MemoryError ? error : new MemoryError("signin", "Knowz sent an answer to the sign-in that this version does not understand.");
  return new MemoryError(kind, message.includes(UNCHANGED) ? message : `${message} ${UNCHANGED}`);
}

/** The same for a renewal. Only a clear refusal means that the person must sign in again. */
function notRenewed(error: unknown): MemoryError {
  if (error instanceof MemoryError) return error;
  if (error instanceof InvalidGrantError || error instanceof InvalidClientError || error instanceof UnauthorizedClientError) return new MemoryError("signin", ENDED);
  return new MemoryError("server", "Knowz could not renew the sign-in now.");
}
