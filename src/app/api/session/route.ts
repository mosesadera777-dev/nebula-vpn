import { getCurrentUser } from "@/lib/auth";
import { withDb } from "@/lib/db";
import { limits } from "@/lib/env";
import { handler, json } from "@/lib/http";
import { GB } from "@/lib/devices";

export const GET = handler(async () => {
  const user = await withDb((sql) => getCurrentUser(sql));
  return json({
    user,
    limits: { maxDevices: limits.maxDevicesPerUser(), deviceQuotaBytes: limits.deviceMonthlyQuotaGb() * GB },
  });
});
