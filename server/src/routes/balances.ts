import { Router } from "express";
import { handle } from "../errors";
import type { AuthedRequest } from "../middleware/auth";
import { getBalances } from "../services/dataService";
import { institutionQuery } from "../validation";
import { dataContext } from "./context";

export const balancesRouter = Router();

// GET /balances?institution_id=chase
balancesRouter.get(
  "/",
  handle<AuthedRequest>(async (req, res) => {
    const { institution_id } = institutionQuery.parse(req.query);
    const balances = await getBalances(dataContext(req), institution_id);
    res.json({ balances, institution_id, count: balances.length });
  }),
);
