import type { AuthedRequest } from "../middleware/auth";
import type { DataContext } from "../services/dataService";

/** Only valid behind the authenticate middleware. */
export function dataContext(req: AuthedRequest): DataContext {
  return { appId: req.app_id!, sandbox: req.sandbox! };
}
