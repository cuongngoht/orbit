// Builds the Nest application around a module tree: the guards first (before any route or file), then the JSON
// body parser with its size limit, the API under /api, the built web app at /, and graceful shutdown.
import "reflect-metadata";
import { type INestApplication, Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Request } from "express";
import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join, relative } from "node:path";
import { AppModule } from "./app.module.js";
import { ApiExceptionFilter } from "./common/errors.js";
import type { AppConfig } from "./config/config.js";
import { requestScope } from "./common/request-scope.js";
import { accessGate, hookConnections, hostGuard, isHookPath, mutationGuard, noStore, securityHeaders } from "./infra/security/guards.js";

export const BODY_LIMIT = "256kb";

// How long a browser may keep a file of the built web app, by where it sits in it: a built asset (its name carries its
// digest) for a year; a page of a mailbox's sign-in (under /oauth/, as EMAIL_CALLBACK_PATH is: the address it is opened
// at carries the provider's code) never; anything else until it changes.
export function staticCacheControl(root: string, file: string): string {
  const first = relative(root, file).split(/[\\/]/)[0];
  if (first === "oauth") return "no-store";
  return first === "assets" ? "public, max-age=31536000, immutable" : "no-cache";
}

// What the JSON parser reads: a body whose type is JSON (as the parser itself would judge it) -- but an event source's
// webhook's (0.8.2), whose route reads its bytes as they were sent, through their signature, and bounds them itself.
export const parsedAsJson = (req: IncomingMessage): boolean =>
  !isHookPath(req as Request) && String(req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";

// How the Nest application is made, in production and in the tests alike. `forceCloseConnections`: a stop ends the
// connections still open -- the streams a page holds (it reconnects to the next start from the last event it saw).
// Without it the HTTP server waits for them for ever, so the shutdown hooks after it never run (the databases are
// never closed) and the container is killed when its grace period runs out. The runs are stopped before that, by
// their own `beforeApplicationShutdown`.
export const NEST_OPTIONS = { bodyParser: false, forceCloseConnections: true } as const;

export function configureApp(app: NestExpressApplication, config: AppConfig): NestExpressApplication {
  app.disable("x-powered-by");
  app.set("etag", false);
  // Routes match as written: `/API/sessions` is no route at all (the guards decide on the routed path as well).
  app.set("case sensitive routing", true);
  app.set("strict routing", true);
  app.use(requestScope());
  app.use(hookConnections());
  app.use(hostGuard(config));
  app.use(securityHeaders());
  app.use(noStore());
  app.use(accessGate(config));
  app.use(mutationGuard());
  app.useBodyParser("json", { limit: BODY_LIMIT, type: parsedAsJson });
  app.setGlobalPrefix("api");
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableShutdownHooks();
  const webDist = config.webDist;
  if (webDist !== null && existsSync(join(webDist, "index.html"))) {
    app.useStaticAssets(webDist, { index: "index.html", setHeaders: (res, path) => res.setHeader("Cache-Control", staticCacheControl(webDist, path)) });
  }
  return app;
}

export async function createApp(config: AppConfig): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), { ...NEST_OPTIONS, logger: new Logger() });
  return configureApp(app, config);
}
