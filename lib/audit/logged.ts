import { after } from "next/server";
import { recordActivity, type ActivityEntry } from "@/lib/audit/activity";
import { describeRequest } from "@/lib/audit/describe";
import { getCurrentUser } from "@/lib/auth/currentUser";
import { clientAddress } from "@/lib/auth/loginThrottle";

function outcomeOf(status: number): ActivityEntry["outcome"] {
  if (status < 400) return "ok";
  return status === 401 || status === 403 || status === 429 ? "denied" : "failed";
}

/**
 * Wraps a route handler so what it did goes in the activity log, with how it turned out:
 *
 *   export const DELETE = logged(async (request: Request, context: Ctx) => { … });
 *
 * Every handler that changes something, prints or opens personal data needs it (see describe.ts for the
 * wording). Requests refused for the account's role never get this far: the middleware logs those.
 */
export function logged<Rest extends unknown[]>(
  handler: (request: Request, ...rest: Rest) => Promise<Response>
): (request: Request, ...rest: Rest) => Promise<Response> {
  return async (request, ...rest) => {
    /* Before the handler runs: it may end this session or change this account. */
    const user = await getCurrentUser().catch(() => null);
    const finish = (status: number) => {
      if (!user) return;
      const outcome = outcomeOf(status);
      const path = new URL(request.url).pathname;
      const action = describeRequest(request.method, path, user.id, outcome);
      if (!action) return;
      /* Written once the response is on its way, so the log never slows anyone down. */
      after(() =>
        recordActivity({
          orgId: user.orgId,
          userId: user.id,
          who: user.name,
          action,
          method: request.method.toUpperCase(),
          path,
          address: clientAddress(request),
          outcome
        })
      );
    };
    try {
      const response = await handler(request, ...rest);
      finish(response.status);
      return response;
    } catch (error) {
      finish(500);
      throw error;
    }
  };
}
