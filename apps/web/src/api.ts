import { decodeDiff } from "@arch/core";
let token = "";
export function setToken(value: string) {
  token = value;
}
export async function api<T = unknown>(
  route: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
): Promise<T> {
  // Vite can reload this module while React preserves the open review.
  if (!token && route !== "bootstrap")
    token = (await api<{ token: string }>("bootstrap")).token;
  const response = await fetch("/api/" + route, {
    method,
    headers: { "Content-Type": "application/json", "x-arch-token": token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Request failed");
  return (
    result?.format === "stratum.diff/1" ? decodeDiff(result) : result
  ) as T;
}
