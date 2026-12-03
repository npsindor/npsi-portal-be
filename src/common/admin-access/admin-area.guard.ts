import { type CanActivate, createParamDecorator, type ExecutionContext, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { PrismaService } from "../../database/prisma.service.js";
import { ApiError } from "../filters/api-error.js";
import type { AuthenticatedRequest } from "../guards/auth.guards.js";
import { ADMIN_REQUIRED, SessionService } from "../session/session.service.js";
import { type AdminArea, type AdminScope, adminScopeOf } from "./admin-scope.js";

export const ADMIN_AREA_KEY = "adminArea";
// The admin area a route belongs to: super admins always pass; staff need that area.
export const AdminAreaRoute = (area: AdminArea) => SetMetadata(ADMIN_AREA_KEY, area);

export type ScopedRequest = AuthenticatedRequest & { adminScope?: AdminScope };

@Injectable()
export class AdminAreaGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    private readonly db: PrismaService,
    private readonly reflector: Reflector,
  ) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ScopedRequest>();
    const user = await this.sessions.requireUser(request);
    request.user = user;
    const area = this.reflector.get<AdminArea | undefined>(ADMIN_AREA_KEY, context.getHandler());
    const scope = await adminScopeOf(this.db, user);
    if (!scope || (!scope.superAdmin && (!area || !scope.areas.includes(area)))) throw new ApiError(403, ADMIN_REQUIRED);
    request.adminScope = scope;
    return true;
  }
}

// Public routes whose managers see more (drafts, hidden items): the visitor's session if any, and their admin scope.
@Injectable()
export class OptionalAdminScopeGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    private readonly db: PrismaService,
  ) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ScopedRequest>();
    request.user = (await this.sessions.getBearerUser(request)) ?? undefined;
    request.adminScope = (await adminScopeOf(this.db, request.user ?? null)) ?? undefined;
    return true;
  }
}

// true when the visitor may manage the given area (the super admin, or a member given that area), on a route with
// OptionalAdminScopeGuard or AdminAreaGuard.
export const ManagesArea = createParamDecorator((area: AdminArea, context: ExecutionContext): boolean => {
  const scope = context.switchToHttp().getRequest<ScopedRequest>().adminScope;
  return Boolean(scope && (scope.superAdmin || scope.areas.includes(area)));
});

// The scope AdminAreaGuard attached.
export const CurrentAdminScope = createParamDecorator((_data: unknown, context: ExecutionContext): AdminScope => {
  const scope = context.switchToHttp().getRequest<ScopedRequest>().adminScope;
  if (!scope) throw new Error("CurrentAdminScope used on a route without AdminAreaGuard");
  return scope;
});
