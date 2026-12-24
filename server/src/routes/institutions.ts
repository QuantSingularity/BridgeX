import { Router } from "express";
import { getInstitution, listInstitutions } from "../adapters/institutions";
import { institutionId } from "../validation";

export const institutionsRouter = Router();

institutionsRouter.get("/", (_req, res) => {
  res.json({ institutions: listInstitutions() });
});

institutionsRouter.get("/:id", (req, res) => {
  const id = institutionId.safeParse(req.params.id);
  const institution = id.success ? getInstitution(id.data) : null;
  if (!institution) {
    res.status(404).json({ error: "Institution not found" });
    return;
  }
  res.json(institution);
});
