import { readFileSync } from "node:fs";
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";

async function bootstrap(): Promise<void> {
  const cert = process.env.LOGARYS_TLS_CERT_FILE;
  const key = process.env.LOGARYS_TLS_KEY_FILE;
  if (Boolean(cert) !== Boolean(key)) throw new Error("Missing HTTPS key or certificate");
  const httpsOptions = cert && key ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined;
  const app = await NestFactory.create(AppModule, { httpsOptions });
  const origins = (process.env.CONSOLE_UI_ORIGINS ?? "").split(",").map(o => o.trim()).filter(Boolean);
  if (origins.some(o => new URL(o).origin !== o || !/^https?:/.test(o))) throw new Error("Invalid CONSOLE_UI_ORIGINS");
  if (origins.length) app.enableCors({ origin: origins, credentials: true });
  app.enableShutdownHooks();

  const host = process.env.APP_HOST ?? "0.0.0.0";
  const port = Number(process.env.APP_PORT ?? 3000);

  await app.listen(port, host);
}

bootstrap().catch((error) => {
  console.error(error);
  process.exit(1);
});
