import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { decodeProtectedHeader } from "jose";
import type { ServerResponse } from "node:http";
import type { LogReader } from "../logs/log-query.js";
import { McpOidcService } from "./mcp-oidc.service.js";
import { IS_PUBLIC_ROUTE, MCP_ENDPOINT } from "./auth.decorator.js";
import { JwtService, JwtUserPayload } from "./jwt.service.js";
import { UsersService } from "../users/users.service.js";

interface AuthenticatedHttpRequest {
  headers: {
    authorization?: string;
    cookie?: string;
    "x-logarys-mcp-oidc-only"?: string;
    "x-logarys-ui"?: string;
  };
  user?: JwtUserPayload | LogReader;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly usersService: UsersService,
    private readonly oidc: McpOidcService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedHttpRequest>();
    const authorization = request.headers.authorization;

    const mcp = this.reflector.get<boolean>(MCP_ENDPOINT, context.getHandler());
    const challenge = () => {
      if (mcp) context.switchToHttp().getResponse<ServerResponse>().setHeader("WWW-Authenticate", this.oidc.challenge);
    };
    if (mcp && !authorization?.startsWith("Bearer ")) {
      challenge();
      throw new UnauthorizedException("Missing bearer token");
    }

    // A cookie is accepted only from UI requests requiring a CORS preflight.
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7)
      : request.headers["x-logarys-ui"] === "1"
        ? request.headers.cookie?.match(/(?:^|;\s*)logarys_session=([^;]+)/)?.[1]
        : undefined;
    if (!token) {
      challenge();
      throw new UnauthorizedException("Missing session");
    }

    try {
      // Dispatch only. Each verifier enforces its own algorithm and trust root.
      if (mcp && (request.headers["x-logarys-mcp-oidc-only"] === "1" ||
          (this.oidc.enabled && decodeProtectedHeader(token).alg === "RS256"))) {
        request.user = await this.oidc.verify(token);
        return true;
      }
      const payload = this.jwtService.verify(token);
      const user = await this.usersService.findById(payload.sub);

      if (!user.isEnabled || !user.sessionIds?.includes(payload.sid)) {
        throw new UnauthorizedException("Session revoked");
      }

      request.user = {
        sub: user.id,
        sid: payload.sid,
        pipelineIds: user.pipelineIds ?? [],
        email: user.email,
        isAdmin: user.isAdmin,
      };

      return true;
    } catch (error) {
      challenge();
      if (mcp) throw new UnauthorizedException("Invalid bearer token");
      if (error instanceof UnauthorizedException) {
        throw error;
      }

      throw new UnauthorizedException("Invalid bearer token");
    }
  }
}
