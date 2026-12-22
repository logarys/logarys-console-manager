import { Injectable, ServiceUnavailableException } from "@nestjs/common";

@Injectable()
export class MaintenanceService {
  async run(operation: "reload" | "reindex") {
    const reload = operation === "reload";
    const service = reload ? "INGESTOR" : "STORAGE_MANAGER";
    const url = process.env[service + "_URL"];
    const token = process.env[service + "_API_TOKEN"];
    if (!url || !token) throw new ServiceUnavailableException("Maintenance service not configured");
    const path = reload ? "/pipelines/reload" : "/storage/maintenance/reindex";
    try {
      const response = await fetch(new URL(path, url), {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: "{}",
        redirect: "error",
        signal: AbortSignal.timeout(reload ? 15000 : 120000),
      });
      if (!response.ok) throw new Error("Unconfirmed maintenance operation");
      const result = await response.json();
      return { operation, scope: reload ? "one-replica" : "storage", result };
    } catch {
      throw new ServiceUnavailableException("No confirmation from " + service);
    }
  }
}
