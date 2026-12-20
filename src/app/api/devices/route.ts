import { requireUser } from "@/lib/auth";
import { withDb } from "@/lib/db";
import { createDevice, GB, listDevices } from "@/lib/devices";
import { limits } from "@/lib/env";
import { HttpError, assertSameOrigin, enforce, handler, json, readJson } from "@/lib/http";
import { RULES, rateLimit } from "@/lib/rate-limit";
import { isNodeId, isWireGuardKey, parseDeviceName, parseProtocol } from "@/lib/validation";

export const GET = handler(async () =>
  withDb(async (sql) => {
    const user = await requireUser(sql);
    return json({ devices: await listDevices(sql, user.userId) });
  }),
);

export const POST = handler(async (req: Request) => {
  assertSameOrigin(req);
  const { data } = await readJson<Record<string, unknown>>(req);
  const name = parseDeviceName(data.name);
  if (!name.ok) throw new HttpError(400, name.error);
  const protocol = parseProtocol(data.protocol);
  if (!protocol.ok) throw new HttpError(400, protocol.error);
  if (!isNodeId(data.nodeId)) throw new HttpError(400, "Pick a server.");
  if (protocol.value === "wireguard" && !isWireGuardKey(data.publicKey)) {
    throw new HttpError(400, "Invalid WireGuard public key.");
  }

  return withDb(async (sql) => {
    const user = await requireUser(sql);
    enforce(await rateLimit(sql, RULES.deviceWrite, user.userId));
    const device = await createDevice(sql, {
      userId: user.userId,
      nodeId: data.nodeId as string,
      name: name.value,
      protocol: protocol.value,
      wgPublicKey: protocol.value === "wireguard" ? (data.publicKey as string) : undefined,
      maxDevices: limits.maxDevicesPerUser(),
      quotaBytes: limits.deviceMonthlyQuotaGb() * GB,
    });
    return json({ device }, 201);
  });
});
