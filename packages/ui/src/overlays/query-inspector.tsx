import { AlertTriangle, Check, Code as CodeIcon, Copy, Database, MessageSquare, Table2 } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { format as formatSQL } from 'sql-formatter'

import { cn } from '../cn'
import { Sheet } from './sheet'
import { extractTables, tableCategoryStyles } from './sql-tables'
import { Tabs, type Tab } from '../controls/tabs'

/** Where a query ran, as the server reports it. */
export type WarehouseInfo = { type: string; database?: string; schema?: string }

/** One query as a block ran it. `@nexus/react` fills this in from `useQuery`. */
export type InspectedQuery = {
  /** Which of a block's queries this is ("Rows", "Row count"). */
  label?: string
  /** The statement as the page wrote it, slots and optional clauses included. */
  statement: string
  /** The slot values it ran with. */
  values: Record<string, unknown>
  /** The statement with the values written in: what the SQL tab shows and Copy copies. */
  runnable?: string
  /** What the server sent to the database (`@name` placeholders), when it said. */
  sql?: string
  warehouse?: WarehouseInfo
  error?: string | null
  /** Rows returned, once known. */
  rowCount?: number
}

export type QueryInspectorProps = {
  queries: ReadonlyArray<InspectedQuery>
  /** More tabs after SQL, such as comments. */
  tabs?: ReadonlyArray<Tab>
  /** Shows a speech-bubble button beside the code button that opens this tab. */
  commentsTab?: string
  title?: ReactNode
  /** The DOM id on the buttons, so a link's `#hash` scrolls the block into view. */
  anchorId?: string
  /** Open on this tab when first drawn (a link straight to a block's comments). */
  openTab?: string
}

/**
 * The code button on a block that runs queries, and the panel it opens:
 * where it ran, the tables it reads, the SQL formatted and highlighted with
 * a Copy button, the statement as the page wrote it with its values, the
 * error when there is one, and whatever tabs the app adds (comments).
 *
 * The highlighting is Prism's token classes colored by Tailwind classes on
 * the code block (`[&_.token.keyword]:…`), so a stylesheet can recolor it;
 * the defaults are the One Light palette.
 */
export function QueryInspector({ queries, tabs = [], commentsTab, title = 'Query Inspector', anchorId, openTab }: QueryInspectorProps) {
  const [open, setOpen] = useState(false)
  const [which, setWhich] = useState(0)
  const [tab, setTab] = useState('sql')
  // Asked to open (a link to this block's comments): once, when it is asked,
  // which may be after the first draw (the app learns who is signed in late).
  useEffect(() => {
    if (openTab === undefined) return
    setTab(openTab)
    setOpen(true)
  }, [openTab])
  const query = queries[Math.min(which, queries.length - 1)]
  const failed = queries.some((q) => q.error)

  if (!query) return null
  const allTabs: Array<Tab> = [
    { key: 'sql', label: 'SQL', content: <SqlTab query={query} /> },
    ...tabs,
    ...(query.error ? [{ key: 'error', label: 'Error', content: <ErrorTab error={query.error} /> }] : []),
  ]
  const openAt = (key: string) => {
    if (key === 'error') setWhich(Math.max(0, queries.findIndex((q) => q.error)))
    setTab(key)
    setOpen(true)
  }

  return (
    <>
      <span id={anchorId} data-block="query-inspector" className="inline-flex scroll-mt-24 items-center gap-1">
        <button
          type="button"
          onClick={() => openAt(failed ? 'error' : 'sql')}
          title="View SQL query"
          className="text-muted-foreground hover:bg-muted hover:text-foreground relative inline-flex items-center justify-center rounded-md p-1 transition-colors"
        >
          <CodeIcon className="size-3.5" />
          {failed && <span className="bg-destructive absolute -top-0.5 -right-0.5 size-2 rounded-full" />}
        </button>
        {commentsTab && (
          <button
            type="button"
            onClick={() => openAt(commentsTab)}
            title="View comments"
            className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex items-center justify-center rounded-md p-1 transition-colors"
          >
            <MessageSquare className="size-3.5" />
          </button>
        )}
      </span>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={title}
        className="sm:max-w-lg"
        headerClassName="border-b-0 p-4 pr-12"
        bodyClassName="overflow-auto px-4 pt-0 pb-4"
      >
        <Header query={query} />
        {queries.length > 1 && (
          <div className="mb-3 flex flex-wrap gap-1">
            {queries.map((q, i) => (
              <button
                key={i}
                type="button"
                onClick={() => setWhich(i)}
                className={cn(
                  'rounded-sm px-2 py-0.5 text-[11px]',
                  i === which ? 'bg-muted text-foreground font-medium' : 'text-muted-foreground hover:text-foreground',
                  q.error && 'text-destructive',
                )}
              >
                {q.label ?? `Query ${i + 1}`}
              </button>
            ))}
          </div>
        )}
        <Tabs tabs={allTabs} value={allTabs.some((t) => t.key === tab) ? tab : 'sql'} onValueChange={setTab} />
      </Sheet>
    </>
  )
}

function Header({ query }: { query: InspectedQuery }) {
  const tables = useMemo(() => extractTables(query.runnable ?? query.statement), [query.runnable, query.statement])
  const { warehouse } = query
  return (
    <>
      {warehouse?.database && (
        <div className="text-muted-foreground mb-3 flex items-center gap-2 text-xs">
          <Database className="size-3.5 shrink-0" />
          <span className="font-mono">
            {warehouse.database.toUpperCase()}
            {warehouse.schema && `.${warehouse.schema.toUpperCase()}`}
          </span>
          <span className="bg-muted rounded-sm px-1.5 py-0.5 text-[10px]">{warehouse.type}</span>
        </div>
      )}
      {tables.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Table2 className="text-muted-foreground size-3.5 shrink-0" />
          {tables.map((t) => (
            <span key={t.name} className={cn('rounded-sm px-2 py-0.5 font-mono text-[11px]', tableCategoryStyles[t.category])}>
              {t.name}
            </span>
          ))}
        </div>
      )}
    </>
  )
}

function SqlTab({ query }: { query: InspectedQuery }) {
  const shown = useMemo(() => tidy(query.runnable ?? query.statement), [query.runnable, query.statement])
  const written = useMemo(() => tidy(query.statement, true), [query.statement])
  const values = Object.entries(query.values)
  return (
    <div className="space-y-4">
      <div className="relative">
        <CopyButton text={shown} className="absolute top-2 right-2 z-10" />
        <Highlighted sql={shown} />
      </div>
      {query.rowCount != null && (
        <p className="text-muted-foreground text-xs">
          {query.rowCount.toLocaleString()} {query.rowCount === 1 ? 'row' : 'rows'}. Values are shown written in; the
          server binds them as parameters.
        </p>
      )}
      <details className="group">
        <summary className="text-muted-foreground hover:text-foreground cursor-pointer text-xs font-medium">
          As the page wrote it{values.length > 0 ? `, with ${values.length} ${values.length === 1 ? 'value' : 'values'}` : ''}
        </summary>
        <div className="mt-2 space-y-3">
          <div className="relative">
            <CopyButton text={written} className="absolute top-2 right-2 z-10" />
            <Highlighted sql={written} />
          </div>
          {values.length > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-xs">
              {values.map(([name, value]) => (
                <div key={name} className="contents">
                  <dt className="text-muted-foreground">:{name}</dt>
                  <dd className="break-all">{JSON.stringify(value)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </details>
    </div>
  )
}

/** One Light, as Tailwind classes on Prism's token spans. */
const TOKEN_COLORS = [
  'text-[#383a42] dark:text-[#abb2bf]',
  '[&_.token.keyword]:text-[#a626a4] dark:[&_.token.keyword]:text-[#c678dd]',
  '[&_.token.string]:text-[#50a14f] dark:[&_.token.string]:text-[#98c379]',
  '[&_.token.function]:text-[#4078f2] dark:[&_.token.function]:text-[#61afef]',
  '[&_.token.operator]:text-[#4078f2] dark:[&_.token.operator]:text-[#56b6c2]',
  '[&_.token.number]:text-[#b76b01] [&_.token.boolean]:text-[#b76b01] dark:[&_.token.number]:text-[#d19a66] dark:[&_.token.boolean]:text-[#d19a66]',
  '[&_.token.comment]:text-[#a0a1a7] [&_.token.comment]:italic',
  '[&_.token.variable]:text-[#e45649] dark:[&_.token.variable]:text-[#e06c75]',
  '[&_.token.punctuation]:text-[#383a42] dark:[&_.token.punctuation]:text-[#abb2bf]',
].join(' ')

function Highlighted({ sql }: { sql: string }) {
  return (
    <SyntaxHighlighter
      language="sql"
      useInlineStyles={false}
      wrapLongLines
      // Without this the default theme's inline style lands on <code>
      // (white-space: pre, black text, a white text shadow), even with
      // inline styles off.
      codeTagProps={{ className: 'language-sql' }}
      PreTag="pre"
      className={cn(
        'bg-muted/40 dark:bg-muted/30 m-0 overflow-x-auto rounded-md p-4 pr-20 font-mono text-[13px] leading-[1.6] whitespace-pre-wrap [&_code]:break-words [&_code]:whitespace-pre-wrap',
        TOKEN_COLORS,
      )}
    >
      {sql}
    </SyntaxHighlighter>
  )
}

function ErrorTab({ error }: { error: string }) {
  return (
    <div className="border-destructive/20 bg-destructive/5 rounded-lg border p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <AlertTriangle className="text-destructive size-4 shrink-0" />
          <h3 className="text-destructive text-sm font-medium">Query Error</h3>
        </div>
        <CopyButton text={error} />
      </div>
      <pre className="text-destructive font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">{error}</pre>
    </div>
  )
}

function CopyButton({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <button
      type="button"
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
      className={cn(
        'bg-background text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors',
        className,
      )}
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

/**
 * Formatted for reading. A statement with slots or optional clauses may not
 * parse as plain SQL; then it is shown as written, dedented.
 */
function tidy(sql: string, withSlots = false): string {
  try {
    return formatSQL(sql.trim(), { language: 'postgresql', ...(withSlots ? { paramTypes: { named: [':'] } } : {}) })
  } catch {
    return dedent(sql)
  }
}

/** Strip the indentation every line shares, and blank edge lines. */
export function dedent(text: string): string {
  const lines = text.replace(/^\s*\n/, '').replace(/\s+$/, '').split('\n')
  const indents = lines.filter((l) => l.trim()).map((l) => l.match(/^[ \t]*/)![0].length)
  const cut = indents.length > 0 ? Math.min(...indents) : 0
  return lines.map((l) => l.slice(cut)).join('\n')
}
