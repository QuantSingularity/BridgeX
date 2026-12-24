import fs from "fs";
import path from "path";
import { parse } from "yaml";
import { mounts } from "../src/routes";

const METHODS = ["get", "post", "put", "patch", "delete"];

function implemented(): string[] {
  return mounts.flatMap(([prefix, , router]) =>
    router.stack.flatMap((layer) => {
      const route = layer.route as
        { path: string; methods: Record<string, boolean> } | undefined;
      if (!route) return [];
      const full = `${prefix}${route.path === "/" ? "" : route.path}`.replace(
        /:(\w+)/g,
        "{$1}",
      );
      return Object.keys(route.methods).map(
        (method) => `${method.toUpperCase()} ${full}`,
      );
    }),
  );
}

function documented(): string[] {
  const file = path.join(__dirname, "../../docs/openapi.yaml");
  const spec = parse(fs.readFileSync(file, "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
  };
  return Object.entries(spec.paths).flatMap(([route, operations]) =>
    Object.keys(operations)
      .filter((method) => METHODS.includes(method))
      .map((method) => `${method.toUpperCase()} ${route}`),
  );
}

test("the OpenAPI spec lists exactly the routes the server has", () => {
  // /health is served outside /v1.
  const spec = documented().filter((entry) => entry !== "GET /health");
  expect(spec.sort()).toEqual(implemented().sort());
});
