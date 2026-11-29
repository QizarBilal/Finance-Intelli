import { Router, type IRouter } from "express";
import { mongoHealthcheck } from "@workspace/db";
import { HealthCheckResponse } from "@workspace/api-zod";
import { logger } from "../lib/logger";

const router: IRouter = Router();

router.get("/healthz", async (_req, res) => {
  try {
    await mongoHealthcheck();
    res.json(HealthCheckResponse.parse({ status: "ok" }));
  } catch (error) {
    logger.error({ err: error }, "MongoDB health check failed");
    res.status(503).json({ status: "unavailable", error: "Database unavailable" });
  }
});

export default router;
