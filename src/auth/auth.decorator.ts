import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_ROUTE = "isPublicRoute";

export const Public = () => SetMetadata(IS_PUBLIC_ROUTE, true);

export const MCP_ENDPOINT = Symbol("mcpEndpoint");
export const McpEndpoint = () => SetMetadata(MCP_ENDPOINT, true);
