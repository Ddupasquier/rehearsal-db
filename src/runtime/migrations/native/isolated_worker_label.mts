/**
 * The isolated worker's messages name the tool whose migrations it runs. Knex and
 * TypeORM share the worker, its container labels, roles and receipts; only the
 * wording differs. Work outside a TypeORM operation keeps Knex's exact text.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export type IsolatedWorkerLabel = "Knex" | "TypeORM";
const current = new AsyncLocalStorage<IsolatedWorkerLabel>();

export const withIsolatedWorkerLabel = <T,>(
  label: IsolatedWorkerLabel,
  work: () => T,
): T => current.run(label, work);

export const isolatedWorkerLabel = (): IsolatedWorkerLabel =>
  current.getStore() ?? "Knex";

/** The label for a configured migration tool: TypeORM's, otherwise Knex's. */
export const isolatedToolLabel = (
  tool: { readonly kind: string } | undefined,
): IsolatedWorkerLabel => (tool?.kind === "typeorm" ? "TypeORM" : "Knex");

export const withIsolatedToolLabel = <T,>(
  tool: { readonly kind: string } | undefined,
  work: () => T,
): T => current.run(isolatedToolLabel(tool), work);
