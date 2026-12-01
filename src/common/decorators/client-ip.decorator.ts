import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";

// The caller's IP address as Express sees it (behind Hostinger's proxy, TRUST_PROXY makes this the real client
// address from X-Forwarded-For, not the proxy's). IPv4 addresses arriving as IPv6-mapped ("::ffff:1.2.3.4") are
// given in their usual form. null when there is none or it isn't an IP address.
export const clientIp = (request: Pick<Request, "ip">): string | null => {
  const ip = (request.ip || "").trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
  return ip && ip.length <= 45 && /^[\da-f:.]+$/i.test(ip) ? ip : null;
};

export const ClientIp = createParamDecorator((_data: unknown, context: ExecutionContext): string | null =>
  clientIp(context.switchToHttp().getRequest<Request>()),
);
