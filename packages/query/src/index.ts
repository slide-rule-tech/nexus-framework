/**
 * @nexus/query — the query engine: turns a page's statement and values into
 * the statement the warehouse runs. Pure TypeScript: no Convex, no database
 * driver, no Node APIs, so a server function, a test or a browser can import
 * it. The app runs the result through its own warehouse function.
 *
 * - `prepare` resolves slots and optional clauses into bound parameters.
 * - `tableStatements` wraps a statement for one view of a table: search,
 *   filters, sort, page, count and export.
 * - `inlineValues` writes values into a statement for reading only.
 */
export {
  inlineValues,
  isEmptyValue,
  parseStatement,
  prepare,
  slotsOf,
  StatementError,
  type PreparedStatement,
  type SlotValue,
  type SlotValues,
} from './statement'
export {
  RESERVED_SLOT_PREFIX,
  tableStatements,
  distinctStatement,
  type Filter,
  type FilterOp,
  type Sort,
  type SortDirection,
  type TableRequest,
  type TableStatements,
} from './table'
export {
  bucketStart,
  periodSpine,
  PIVOT_AGGREGATIONS,
  pivotStatement,
  readPivotCells,
  type PivotAggregation,
  type PivotAxis,
  type PivotCells,
  type PivotDates,
  type PivotGrain,
  type PivotMeasure,
  type PivotOrder,
  type PivotPeriod,
  type PivotSpec,
  type PivotStatement,
} from './pivot'
