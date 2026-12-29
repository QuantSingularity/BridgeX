import { NextFunction, Request, RequestHandler, Response } from "express";
import { ZodError } from "zod";
import { logger } from "./utils/logger";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** Forwards rejected promises to the error handler (Express 4 does not). */
export function handle<R extends Request = Request>(
  fn: (req: R, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    fn(req as R, res, next).catch(next);
  };
}

export function errorHandler(
  error: Error & { status?: number },
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({
      error: "Invalid request",
      details: error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    });
    return;
  }
  // HttpError and body-parser errors carry a client-safe 4xx or 5xx status.
  if (error instanceof HttpError || (error.status && error.status < 500)) {
    res.status(error.status as number).json({ error: error.message });
    return;
  }
  // PostgreSQL cannot store a null character in text or JSON.
  const { code } = error as { code?: string };
  if (code === "22021" || code === "22P05") {
    res.status(400).json({ error: "Invalid characters in request" });
    return;
  }
  logger.error("Unhandled error", {
    error: error.message,
    stack: error.stack,
  });
  res.status(500).json({ error: "Internal server error" });
}
