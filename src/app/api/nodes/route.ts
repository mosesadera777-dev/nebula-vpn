import { withDb } from "@/lib/db";
import { clientIp, enforce, handler, json } from "@/lib/http";
import { listActiveNodes, refreshStaleHealth, toPublicNode } from "@/lib/nodes";
import { RULES, rateLimit } from "@/lib/rate-limit";

/** Public list of servers with cached health (refreshed at most once a minute per node). */
export const GET = handler(async (req: Request) =>
  withDb(async (sql) => {
    enforce(await rateLimit(sql, RULES.nodesRead, clientIp(req)));
    const nodes = await refreshStaleHealth(sql, await listActiveNodes(sql));
    return json({ nodes: nodes.map(toPublicNode) });
  }),
);
