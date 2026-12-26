import { execFile } from "node:child_process";
import { freeName } from "./config.ts";
import { checkedApiUrl, profiles, saveSignIn } from "./credentials.ts";
import { MemoryError } from "./errors.ts";
import type { SignIn } from "./store.ts";

/** Knowz shows this name on its approval page and in its list of keys, so a person knows which one to revoke. */
export const CLIENT_NAME = "Knowz memory for OpenBot";
/**
 * Gives a key of the person who approves, for the vaults that they choose. The page then names this program.
 * A Knowz server before 0.50.349 has only the sign-in of its command line, which gives the same kind of key.
 */
const SCOPE = "openbot";
const OLDER_SCOPE = "cli";
const API_URL = "https://api.knowz.io";
const REQUEST_MS = 15_000;

/** Asks Knowz for a sign-in, which a person approves in the browser. The key goes to the keychain, and nobody sees it. */
export async function beginSignIn(apiUrl = API_URL): Promise<SignIn> {
  const address = checkedApiUrl(apiUrl);
  let scope = SCOPE;
  const begin = () => ask(address, "code", { scope, installationName: CLIENT_NAME, edition: "community" });
  let issued = await begin();
  if (issued.status === 400 && (issued.body as { error?: unknown }).error === "invalid_request") {
    scope = OLDER_SCOPE;
    issued = await begin();
  }
  const { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval } = issued.body as Record<string, unknown>;
  if (!issued.ok || !device_code || !user_code || !verification_uri) {
    throw new MemoryError("signin", issued.status === 429 ? "Knowz had too many sign-ins from here. Try again in a few minutes." : `This Knowz server did not begin a sign-in (HTTP ${issued.status}).`);
  }
  const stop = new AbortController();
  const wait = async (): Promise<string> => {
    let seconds = Math.max(1, Number(interval) || 5);
    const end = Date.now() + (Number(expires_in) || 600) * 1_000;
    while (Date.now() < end) {
      await pause(seconds * 1_000, stop.signal);
      const { status, body } = await ask(address, "token", { device_code, scope });
      const { credential, error } = body as { credential?: unknown; error?: unknown };
      if (typeof credential === "string" && /^ukz_\w+$/u.test(credential)) {
        const profile = freeName("openbot", profiles().map(({ name }) => name));
        await saveSignIn(profile, { apiUrl: address, key: credential });
        return profile;
      }
      if (status === 429 || error === "slow_down") seconds += 5;
      else if (error === "access_denied" || error === "denied") throw new MemoryError("signin", "The sign-in was refused in the browser. Nothing was changed.");
      else if (error === "expired_token" || error === "expired") break;
      else if (error !== "authorization_pending" && error !== "pending" && status < 500) {
        throw new MemoryError("signin", "Knowz sent an answer to the sign-in that this version does not understand. Nothing was changed.");
      }
    }
    throw new MemoryError("signin", "Nobody approved the sign-in in time. Nothing was changed. Start it again.");
  };
  const page = checkedPage(String(verification_uri_complete ?? verification_uri));
  return { page, code: String(user_code), done: wait(), cancel: () => stop.abort() };
}

/** `BROWSER=none` is the usual way to say that a program may not open one. */
export function openInBrowser(page: string): boolean {
  if (process.platform !== "darwin" || process.env.BROWSER === "none") return false;
  execFile("open", [page], () => undefined);
  return true;
}

async function ask(address: string, step: "code" | "token", body: object): Promise<{ ok: boolean; status: number; body: object }> {
  try {
    const response = await fetch(`${address}/api/v1/auth/device/${step}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_MS),
    });
    return { ok: response.ok, status: response.status, body: ((await response.json().catch(() => null)) as object | null) ?? {} };
  } catch (error) {
    // A person can take minutes to approve, and one lost request in that time must not end it.
    if (step === "token") return { ok: false, status: 503, body: {} };
    throw new MemoryError("network", `Knowz cannot be reached at ${address}.`, { cause: error });
  }
}

/** The page comes from the server, and a browser also opens other things than web pages. */
function checkedPage(value: string): string {
  const url = new URL(value);
  if (url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) return url.href;
  throw new MemoryError("signin", "Knowz sent an address for the sign-in that is not a web page.");
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(new MemoryError("signin", "The sign-in was stopped. Nothing was changed."));
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}
