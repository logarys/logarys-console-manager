import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_ROUTE } from "./auth.decorator.js";
import { JwtService, JwtUserPayload } from "./jwt.service.js";
import { UsersService } from "../users/users.service.js";

interface AuthenticatedHttpRequest {
  headers: {
    authorization?: string;
    cookie?: string;
    "x-logarys-ui"?: string;
  };
  user?: JwtUserPayload;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly usersService: UsersService,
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

    // A cookie is accepted only from UI requests requiring a CORS preflight.
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7)
      : request.headers["x-logarys-ui"] === "1"
        ? request.headers.cookie?.match(/(?:^|;\s*)logarys_session=([^;]+)/)?.[1]
        : undefined;
    if (!token) throw new UnauthorizedException("Missing session");

    try {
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
      if (error instanceof UnauthorizedException) {
        throw error;
      }

      throw new UnauthorizedException("Invalid bearer token");
    }
  }
}
