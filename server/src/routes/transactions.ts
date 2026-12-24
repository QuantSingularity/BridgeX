import { Router } from "express";
import { handle } from "../errors";
import type { AuthedRequest } from "../middleware/auth";
import { getTransactions } from "../services/dataService";
import { transactionsQuery } from "../validation";
import { dataContext } from "./context";

export const transactionsRouter = Router();

// GET /transactions?institution_id=chase&start_date=2024-01-01&count=50&offset=0
transactionsRouter.get(
  "/",
  handle<AuthedRequest>(async (req, res) => {
    const query = transactionsQuery.parse(req.query);
    const { transactions, total } = await getTransactions(
      dataContext(req),
      query.institution_id,
      {
        accountId: query.account_id,
        startDate: query.start_date,
        endDate: query.end_date,
        count: query.count,
        offset: query.offset,
      },
    );
    res.json({
      transactions,
      total,
      count: transactions.length,
      institution_id: query.institution_id,
    });
  }),
);
