import type { IncomingMessage, ServerResponse } from "node:http";
import { All, Body, Controller, ForbiddenException, Req, Res, UnauthorizedException } from "@nestjs/common";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { LogReader } from "../logs/log-query.js";
import { McpService } from "./mcp.service.js";

@Controller(["mcp", "api/mcp"])
export class McpController {
  private readonly origins = new Set((process.env.CONSOLE_UI_ORIGINS ?? "").split(",").map(o => o.trim()).filter(Boolean));

  constructor(private readonly service: McpService) {}

  @All()
  async handle(
    @Req() request: IncomingMessage & { user: LogReader },
    @Res() response: ServerResponse,
    @Body() body: unknown,
  ): Promise<void> {
    // JwtAuthGuard has already checked the live session. Never accept its browser cookie fallback here.
    if (!request.headers.authorization?.startsWith("Bearer ")) throw new UnauthorizedException();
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
