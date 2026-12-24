import { Injectable, UnauthorizedException } from "@nestjs/common";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import type { LogReader } from "../logs/log-query.js";

const endpoint = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash &&
    url.href === value && !value.endsWith("/");
});
const settings = z.strictObject({
  issuer: endpoint,
  resource: endpoint,
  clientId: z.string().min(1),
  scope: z.string().regex(/^[A-Za-z0-9._:-]+$/),
  users: z.record(z.string().min(1), z.array(z.string().trim().min(1).max(128)).min(1).max(256)),
});

@Injectable()
export class McpOidcService {
  private readonly config?: z.infer<typeof settings>;
  private readonly keys?: ReturnType<typeof createRemoteJWKSet>;

  constructor() {
    const raw = process.env.LOGARYS_MCP_OIDC;
    if (raw === undefined) return;
    try {
      this.config = settings.parse(JSON.parse(raw));
    } catch {
      throw new Error("Invalid LOGARYS_MCP_OIDC configuration");
    }
    // Never use an issuer, discovery document or key URL supplied by the token.
    this.keys = createRemoteJWKSet(new URL(this.config.issuer + "/protocol/openid-connect/certs"), {
      timeoutDuration: 4000, cooldownDuration: 30_000, cacheMaxAge: 300_000,
    });
  }

  get enabled(): boolean {
    return !!this.config;
  }

  get challenge(): string {
    if (!this.config) return "Bearer";
    return `Bearer resource_metadata="${this.config.resource}?resource_metadata=1", scope="${this.config.scope}"`;
  }

  metadata(): Record<string, unknown> {
    if (!this.config) throw new UnauthorizedException();
    return {
      resource: this.config.resource,
      authorization_servers: [this.config.issuer],
      scopes_supported: [this.config.scope],
      bearer_methods_supported: ["header"],
    };
  }

  async verify(token: string): Promise<LogReader> {
    if (!this.config || !this.keys) throw new UnauthorizedException();
    const { issuer, resource, clientId, scope, users } = this.config;
    const { payload } = await jwtVerify(token, this.keys, {
      issuer, audience: resource, algorithms: ["RS256"],
      requiredClaims: ["sub", "iat", "exp", "azp", "typ", "scope"],
    });
    if (payload.typ !== "Bearer" || payload.azp !== clientId ||
        typeof payload.iat !== "number" || payload.iat > Math.floor(Date.now() / 1000) + 30 ||
        typeof payload.scope !== "string" || !payload.scope.split(" ").includes(scope) ||
        typeof payload.sub !== "string" || !Object.hasOwn(users, payload.sub)) {
      throw new UnauthorizedException();
    }
    return { isAdmin: false, pipelineIds: users[payload.sub] };
  }
}
