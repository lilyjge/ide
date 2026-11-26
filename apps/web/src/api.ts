let token = "";
export function setToken(value: string) {
  token = value;
}
export async function api<T = unknown>(
  route: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
): Promise<T> {
  const response = await fetch("/api/" + route, {
    method,
    headers: { "Content-Type": "application/json", "x-arch-token": token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Request failed");
  return result;
}
