import type { ClientRequest } from "node:http";

export function setRequestTimeout(
  request: Pick<ClientRequest, "setTimeout" | "destroy">,
  label: string,
  timeoutMs: number
): void {
  request.setTimeout(timeoutMs, () => {
    request.destroy(new Error(`${label} timed out after ${timeoutMs}ms`));
  });
}
