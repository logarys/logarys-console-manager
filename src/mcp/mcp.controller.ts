import type { IncomingMessage, ServerResponse } from "node:http";
import { All, Body, Controller, ForbiddenException, Get, Query, Req, Res } from "@nestjs/common";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { McpEndpoint, Public } from "../auth/auth.decorator.js";
import { McpOidcService } from "../auth/mcp-oidc.service.js";
import type { LogReader } from "../logs/log-query.js";
import { McpService } from "./mcp.service.js";

@Controller(["mcp", "api/mcp"])
export class McpController {
  private readonly origins = new Set((process.env.CONSOLE_UI_ORIGINS ?? "").split(",").map(o => o.trim()).filter(Boolean));

  constructor(private readonly service: McpService, private readonly oidc: McpOidcService) {}

  // The challenge links to this document on the same path as the protected resource.
  @Public()
  @Get()
  discovery(@Query("resource_metadata") metadata: string | undefined, @Res() response: ServerResponse): void {
    if (!this.oidc.enabled || metadata !== "1") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(this.oidc.metadata()));
  }

  @McpEndpoint()
  @All()
  async handle(
    @Req() request: IncomingMessage & { user: LogReader },
    @Res() response: ServerResponse,
    @Body() body: unknown,
  ): Promise<void> {
    const origin = request.headers.origin;
    if (origin !== undefined && !this.origins.has(origin)) throw new ForbiddenException();
    response.setHeader("Cache-Control", "no-store");
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }

    // Bind tools to this request only. No session affinity or shared mutable reader between replicas.
    const handler = createMcpHandler(() => this.service.createServer(request.user), {
      responseMode: "json",
      maxSubscriptions: 0,
    });
    try {
      await toNodeHandler(handler)(request, response, body);
    } finally {
      await handler.close();
    }
  }
}
