/**
 * @nexus/query — the query engine: turns a page's statement and values into
 * the statement the warehouse runs. Pure TypeScript: no Convex, no database
 * driver, no Node APIs, so a server function, a test or a browser can import
 * it. The app runs the result through its own warehouse function.
 */
export {
  isEmptyValue,
  parseStatement,
  prepare,
  slotsOf,
  StatementError,
  type PreparedStatement,
  type SlotValue,
  type SlotValues,
} from './statement'
