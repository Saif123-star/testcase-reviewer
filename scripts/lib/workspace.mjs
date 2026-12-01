import path from "node:path";
import { fileURLToPath } from "node:url";

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
export const workflowRoot = path.resolve(moduleDirectory, "../..");
const defaultSpecRoot = path.join(workflowRoot, "specs");

export const specRoot = path.resolve(
  process.env.TOP_SPEC_ROOT ?? process.env.TOP_UI_SPEC_ROOT ?? defaultSpecRoot,
);

export function specPath(...parts) {
  return path.join(specRoot, ...parts);
}
