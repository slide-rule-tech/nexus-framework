import { AlertTriangle, Check, Code as CodeIcon, Copy, MessageSquare } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

import { cn } from './cn'
import { Sheet } from './sheet'
import { Tabs, type Tab } from './tabs'

/** One query as a block ran it. `@nexus/react` fills this in from `useQuery`. */
export type InspectedQuery = {
  /** Which of a block's queries this is ("Rows", "Row count"). */
  label?: string
  /** The statement as the page wrote it, slots and optional clauses included. */
  statement: string
  /** The slot values it ran with. */
  values: Record<string, unknown>
  /** The statement with the values written in: for reading and pasting into a SQL console. */
  runnable?: string
  /** What the server sent to the database (`@name` placeholders), when it said. */
  sql?: string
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
}

/**
 * The code button on a block that runs queries, and the panel it opens: the
 * SQL as written, the values, and what ran; the error when there is one;
 * and whatever tabs the app adds (comments).
 */
export function QueryInspector({ queries, tabs = [], commentsTab, title = 'Query inspector' }: QueryInspectorProps) {
  const [open, setOpen] = useState(false)
  const [which, setWhich] = useState(0)
  const query = queries[Math.min(which, queries.length - 1)]
  const failed = queries.some((q) => q.error)
  const [tab, setTab] = useState('sql')

  if (!query) return null
  const allTabs: Array<Tab> = [
    { key: 'sql', label: 'SQL', content: <SqlTab query={query} /> },
    ...tabs,
    ...(query.error ? [{ key: 'error', label: 'Error', content: <ErrorTab error={query.error} /> }] : []),
  ]
  const openAt = (key: string) => {
    setTab(key)
    setOpen(true)
  }

  return (
    <>
      <span data-block="query-inspector" className="inline-flex items-center gap-0.5">
        <button
          type="button"
          onClick={() => openAt(failed ? 'error' : 'sql')}
          title="See the query"
          className="text-muted-foreground hover:bg-muted hover:text-foreground relative inline-flex items-center justify-center rounded-md p-1"
        >
          <CodeIcon className="size-3.5" />
          {failed && <span className="bg-destructive absolute -top-0.5 -right-0.5 size-2 rounded-full" />}
        </button>
        {commentsTab && (
          <button
            type="button"
            onClick={() => openAt(commentsTab)}
            title="Comments"
            className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex items-center justify-center rounded-md p-1"
          >
            <MessageSquare className="size-3.5" />
          </button>
        )}
      </span>
      <Sheet open={open} onOpenChange={setOpen} title={title} className="sm:max-w-2xl">
        {queries.length > 1 && (
          <div className="mb-4 flex flex-wrap gap-1">
            {queries.map((q, i) => (
              <button
                key={i}
                type="button"
                onClick={() => setWhich(i)}
                className={cn(
                  'rounded-md border px-2 py-0.5 text-xs',
                  i === which ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground',
                  q.error && 'border-destructive',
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

function SqlTab({ query }: { query: InspectedQuery }) {
  const values = Object.entries(query.values)
  return (
    <div className="space-y-5">
      {query.runnable != null && (
        <Section
          title="As run"
          note="Values written in for reading; the server binds them as parameters."
          copy={query.runnable}
        >
          <Code>{query.runnable}</Code>
        </Section>
      )}
      <Section title="As written" copy={dedent(query.statement)}>
        <Code>{dedent(query.statement)}</Code>
      </Section>
      {values.length > 0 && (
        <Section title="Values">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-xs">
            {values.map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-muted-foreground">:{name}</dt>
                <dd className="break-all">{JSON.stringify(value)}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
      {query.sql != null && (
        <details className="group">
          <summary className="text-muted-foreground cursor-pointer text-xs font-semibold tracking-wide uppercase">
            Sent to the database
          </summary>
          <div className="mt-2">
            <Code>{query.sql}</Code>
          </div>
        </details>
      )}
      {query.rowCount != null && (
        <p className="text-muted-foreground text-xs">
          {query.rowCount.toLocaleString()} {query.rowCount === 1 ? 'row' : 'rows'} returned.
        </p>
      )}
    </div>
  )
}

function ErrorTab({ error }: { error: string }) {
  return (
    <div className="border-destructive/20 bg-destructive/5 rounded-lg border p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="text-destructive flex items-center gap-2 text-sm font-medium">
          <AlertTriangle className="size-4 shrink-0" />
          Query error
        </div>
        <CopyButton text={error} />
      </div>
      <pre className="text-destructive font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">{error}</pre>
    </div>
  )
}

function Section({ title, note, copy, children }: { title: string; note?: string; copy?: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">{title}</h3>
        {copy != null && <CopyButton text={copy} />}
      </div>
      {note && <p className="text-muted-foreground text-xs">{note}</p>}
      {children}
    </section>
  )
}

function Code({ children }: { children: string }) {
  return (
    <pre className="bg-muted/60 overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed whitespace-pre">
      {children}
    </pre>
  )
}

function CopyButton({ text }: { text: string }) {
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
      className="bg-background text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs"
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

/** Strip the indentation every line shares, and blank edge lines. */
export function dedent(text: string): string {
  const lines = text.replace(/^\s*\n/, '').replace(/\s+$/, '').split('\n')
  const indents = lines.filter((l) => l.trim()).map((l) => l.match(/^[ \t]*/)![0].length)
  const cut = indents.length > 0 ? Math.min(...indents) : 0
  return lines.map((l) => l.slice(cut)).join('\n')
}
