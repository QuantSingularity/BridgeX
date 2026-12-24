import { Router } from "express";
import { handle, HttpError } from "../errors";
import type { AuthedRequest } from "../middleware/auth";
import { getAccounts } from "../services/dataService";
import { institutionQuery } from "../validation";
import { dataContext } from "./context";

export const accountsRouter = Router();

// GET /accounts?institution_id=chase
accountsRouter.get(
  "/",
  handle<AuthedRequest>(async (req, res) => {
    const { institution_id } = institutionQuery.parse(req.query);
    const accounts = await getAccounts(dataContext(req), institution_id);
    res.json({ accounts, institution_id, count: accounts.length });
  }),
);

// GET /accounts/:accountId
accountsRouter.get(
  "/:accountId",
  handle<AuthedRequest>(async (req, res) => {
    const { institution_id } = institutionQuery.parse(req.query);
    const accounts = await getAccounts(dataContext(req), institution_id);
    const account = accounts.find((item) => item.id === req.params.accountId);
    if (!account) throw new HttpError(404, "Account not found");
    res.json(account);
  }),
);
