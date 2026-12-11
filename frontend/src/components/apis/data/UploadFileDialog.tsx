import { AlertTriangle, CheckCircle2, FileSpreadsheet, Info, Loader2, RefreshCw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { SearchSelect } from '@/components/SearchSelect'
import { FileDropZone } from '@/components/apis/wizard/FileDropZone'
import { IdColumnPicker } from '@/components/apis/wizard/IdColumnPicker'
import { SourcePreviewTable } from '@/components/apis/wizard/SourcePreviewTable'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { ApiError, dataSourcesApi } from '@/lib/api'
import type { DataSource, SourcePreview } from '@/lib/api-types'
import { formatBytes, formatRows } from '@/lib/format'
import { defaultName, KINDS, productSample, sampleChecks, suggestPersonColumn, suggestProductColumn, type FileKind } from '@/lib/member-files'
import { UPLOAD_MAX_MB, useFilePreview } from '@/lib/use-file-preview'
import { cn } from '@/lib/utils'

// Phase 9 (task 9.4c): "Upload file" on the brand page's Data section (D9-13): products, a member profile or member
// offers. Which column means what is chosen here, from the file's own header, with suggestions:
//   products → the id column (as in the Create API wizard) · member files → the person column (emails) ·
//   offers → also the product column, checked against the brand's product files' real ids.
// The import runs in the background afterwards; the Data list follows it.
export function UploadFileDialog({
  open,
  onOpenChange,
  brandSlug,
  dataSources,
  onCreated,
  initialKind,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  brandSlug: string
  dataSources: DataSource[]
  onCreated: () => Promise<void> | void
  initialKind?: FileKind // the kind picked when it opens (a link like ?upload=member_profile)
}) {
  const [uploading, setUploading] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(next) => !uploading && onOpenChange(next)}>
      <DialogContent
        className="max-h-[92svh] overflow-y-auto sm:max-w-2xl"
        showCloseButton={!uploading}
        onInteractOutside={(event) => uploading && event.preventDefault()}
      >
        {open && (
          <UploadForm brandSlug={brandSlug} dataSources={dataSources} initialKind={initialKind} onUploadingChange={setUploading} onClose={() => onOpenChange(false)} onCreated={onCreated} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function UploadForm({
  brandSlug,
  dataSources,
  initialKind,
  onUploadingChange,
  onClose,
  onCreated,
}: {
  brandSlug: string
  dataSources: DataSource[]
  initialKind?: FileKind
  onUploadingChange: (uploading: boolean) => void
  onClose: () => void
  onCreated: () => Promise<void> | void
}) {
  const [kind, setKind] = useState<FileKind>(initialKind ?? 'member_offers')
  const [idColumn, setIdColumn] = useState<string | null>(null) // products: id · member files: the person
  const [productColumn, setProductColumn] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), []) // closing the dialog cancels the upload

  const productFiles = dataSources.filter((d) => !d.role && d.hasData)
  const suggest = (preview: SourcePreview, k: FileKind) => {
    const person = k === 'public' ? preview.suggestedIdColumn : suggestPersonColumn(preview)
    setIdColumn(person)
    setProductColumn(k === 'member_offers' ? suggestProductColumn(preview, person, productFiles.map((d) => d.idColumn)) : null)
  }
  const { upload, pick, clear, retry, reject } = useFilePreview(brandSlug, (preview, file) => {
    suggest(preview, kind)
    setName((n) => n || defaultName(file.name))
  })
  const ready = upload.status === 'ready' ? upload : null
  const chooseKind = (k: FileKind) => {
    setKind(k)
    if (ready) suggest(ready.preview, k)
  }

  // Offers: do a few of its product values exist in the brand's product files? (catches SKU-1001 vs sku-1001)
  const [productMatch, setProductMatch] = useState<{ found: number; asked: number; file: string } | null>(null)
  useEffect(() => {
    setProductMatch(null)
    if (!ready || kind !== 'member_offers' || !productColumn || productFiles.length === 0) return
    const values = productSample(ready.preview, productColumn)
    if (!values.length) return
    let stop = false
    void (async () => {
      let best = { found: -1, asked: values.length, file: '' }
      for (const ds of productFiles.slice(0, 5)) {
        const hits = await Promise.all(values.map((v) =>
          dataSourcesApi.records(brandSlug, ds.id, { limit: 1, search: v }).then((p) => p.records[0]?.id === v, () => false)))
        const found = hits.filter(Boolean).length
        if (found > best.found) best = { found, asked: values.length, file: ds.name }
      }
      if (!stop) setProductMatch(best)
    })()
    return () => { stop = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, kind, productColumn, brandSlug])

  const checks = ready ? sampleChecks(ready.preview, kind, idColumn, productColumn) : []
  const missing =
    !ready ? 'Choose a file' :
    ready.preview.problems.length ? 'Fix the file first' :
    !name.trim() ? 'Give it a name' :
    !idColumn ? (kind === 'public' ? 'Choose the id column' : 'Choose the person column') :
    kind === 'member_offers' && !productColumn ? 'Choose the product column' :
    kind === 'member_offers' && productColumn === idColumn ? 'The person and the product must be two different columns' :
    checks.some((c) => c.blocks) ? 'The import would refuse this file (see the checks)' :
    null

  async function start() {
    if (!ready || missing || progress) return
    setError(null)
    const controller = new AbortController()
    abortRef.current = controller
    setProgress({ loaded: 0, total: ready.file.size })
    onUploadingChange(true)
    try {
      await dataSourcesApi.create(
        brandSlug,
        { file: ready.file, idColumn: idColumn!, name: name.trim(), role: kind, ...(kind === 'member_offers' && { productColumn: productColumn! }) },
        { signal: controller.signal, onProgress: setProgress },
      )
      toast.success(`Uploaded. Importing ${ready.file.name}…`)
      onUploadingChange(false)
      onClose()
      await onCreated()
    } catch (err) {
      onUploadingChange(false)
      setProgress(null)
      if (!(err instanceof ApiError)) throw err
      if (err.code === 'ABORTED') return
      if (err.code === 'DATA_SOURCE_NAME_TAKEN') setError('Another file already has this name. Choose another name.')
      else if (err.isNetworkError) setError(err.message)
      else if (err.code === 'VALIDATION_ERROR' || err.code === 'ID_COLUMN_NOT_FOUND') setError(err.details[0]?.message ? `${err.message}: ${err.details[0].message}` : err.message)
      else reject(ready.file, err)
    }
  }

  const uploading = progress !== null
  const percent = progress && progress.total > 0 ? Math.round((progress.loaded / progress.total) * 100) : 0
  const columnOptions = (exclude: string | null) => (ready?.preview.columns ?? []).filter((c) => c !== exclude).map((value) => ({ value }))

  return (
    <div className="grid grid-cols-1 gap-5">
      <DialogHeader>
        <DialogTitle>Upload a file</DialogTitle>
        <DialogDescription>Products for everyone, or member data that personalizes answers for signed-in users.</DialogDescription>
      </DialogHeader>

      <fieldset className="min-w-0">
        <legend className="text-sm font-medium">What's in this file?</legend>
        <div role="radiogroup" aria-label="What's in this file" className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              role="radio"
              aria-checked={kind === k.kind}
              disabled={uploading}
              onClick={() => chooseKind(k.kind)}
              className={cn(
                'rounded-xl border p-3 text-left text-sm transition-colors outline-none focus-visible:ring-4 focus-visible:ring-ring/20',
                kind === k.kind ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:border-primary/40 hover:bg-muted',
              )}
            >
              <span className="flex items-center justify-between gap-2 font-medium">
                {k.title}
                {kind === k.kind && <CheckCircle2 className="size-4 text-primary" aria-hidden="true" />}
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{k.text}</span>
              <span className="mt-1.5 block font-mono text-[11px] text-muted-foreground">{k.key}</span>
            </button>
          ))}
        </div>
        {kind !== 'public' && productFiles.length === 0 && (
          <p className="mt-2 text-xs text-muted-foreground">Tip: member values personalize an API's answers; upload its product file first (Create API).</p>
        )}
      </fieldset>

      {upload.status === 'empty' || (upload.status === 'invalid' && upload.file === null) ? (
        <FileDropZone onFile={(file) => void pick(file)} maxMb={UPLOAD_MAX_MB} error={upload.status === 'invalid' ? upload.message : undefined} />
      ) : (
        <div className="flex items-center gap-3 rounded-xl border p-3">
          <div className={cn('flex size-10 shrink-0 items-center justify-center rounded-lg', upload.status === 'invalid' ? 'bg-destructive/10 text-destructive' : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400')}>
            <FileSpreadsheet className="size-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium" title={upload.file!.name}>{upload.file!.name}</p>
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {formatBytes(upload.file!.size)}
              {upload.status === 'reading' && ' · Reading the file…'}
              {ready && ` · ${ready.preview.columns.length} columns · ${ready.rows === null ? 'rows unknown' : formatRows(ready.rows, !ready.exactRows)}`}
            </p>
          </div>
          {upload.status === 'reading' ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Reading the file" />
          ) : (
            !uploading && (
              <Button type="button" variant="ghost" size="sm" onClick={() => { clear(); setIdColumn(null); setProductColumn(null) }}>
                <X />
                Change
              </Button>
            )
          )}
        </div>
      )}

      {upload.status === 'invalid' && upload.file !== null && (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <p className="flex items-center gap-2 font-medium text-destructive"><AlertTriangle className="size-4 shrink-0" aria-hidden="true" />{upload.message}</p>
          {upload.canRetry && (
            <Button type="button" variant="outline" size="sm" className="mt-3" onClick={retry}><RefreshCw />Try again</Button>
          )}
        </div>
      )}

      {ready && (
        <>
          {ready.preview.problems.length > 0 && (
            <ul role="alert" className="space-y-1 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {ready.preview.problems.map((p, i) => <li key={i}>{p.message}</li>)}
            </ul>
          )}
          <SourcePreviewTable preview={ready.preview} idColumn={idColumn} />

          {kind === 'public' ? (
            <IdColumnPicker columns={ready.preview.columns} candidates={ready.preview.idCandidates} rowsScanned={ready.preview.rowsScanned} value={idColumn} onChange={setIdColumn} />
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <label className="text-sm font-medium" htmlFor="person-column">Which column identifies the person?</label>
                <p className="mt-0.5 text-xs text-muted-foreground">Their login email (what the token says).</p>
                <div className="mt-2">
                  <SearchSelect id="person-column" label="Person column" options={columnOptions(null)} value={idColumn ?? ''} onChange={setIdColumn} placeholder="Choose a column" className="font-mono text-xs" />
                </div>
                {idColumn && idColumn === suggestPersonColumn(ready.preview) && (
                  <p className="mt-1.5 text-xs text-emerald-700 dark:text-emerald-400">Suggested: its values look like emails</p>
                )}
              </div>
              {kind === 'member_offers' && (
                <div className="min-w-0">
                  <label className="text-sm font-medium" htmlFor="product-column">Which column identifies the product?</label>
                  <p className="mt-0.5 text-xs text-muted-foreground">The same values as your product file's id (e.g. SKU-1001).</p>
                  <div className="mt-2">
                    <SearchSelect id="product-column" label="Product column" options={columnOptions(idColumn)} value={productColumn ?? ''} onChange={setProductColumn} placeholder="Choose a column" className="font-mono text-xs" />
                  </div>
                  {productMatch && (
                    <p className={cn('mt-1.5 text-xs', productMatch.found === productMatch.asked ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400')}>
                      {productMatch.found === productMatch.asked
                        ? `All ${productMatch.asked} sampled products exist in "${productMatch.file}"`
                        : `${productMatch.found} of ${productMatch.asked} sampled products found in "${productMatch.file}": check the spelling (SKU-1001 ≠ sku-1001)`}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {checks.length > 0 && (
            <ul className="space-y-1.5 rounded-xl border bg-muted/30 p-3 text-xs" aria-label="Checks on the first rows">
              {checks.map((c, i) => (
                <li key={i} className={cn('flex items-start gap-2', c.tone === 'warn' ? 'text-amber-800 dark:text-amber-300' : 'text-muted-foreground')}>
                  {c.tone === 'warn' ? <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden="true" /> : <Info className="mt-px size-3.5 shrink-0" aria-hidden="true" />}
                  <span>{c.text}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="min-w-0">
            <label className="text-sm font-medium" htmlFor="file-name">Name</label>
            <Input id="file-name" className="mt-2" value={name} maxLength={100} disabled={uploading} onChange={(e) => setName(e.target.value)} />
          </div>
        </>
      )}

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {uploading && (
        <div>
          <p className="text-xs text-muted-foreground" aria-live="polite">{formatBytes(progress!.loaded)} / {formatBytes(progress!.total)} · {percent}%</p>
          <Progress value={percent} className="mt-2 h-2" aria-label="Upload progress" />
        </div>
      )}

      <DialogFooter className="items-center">
        {missing && ready && <span className="mr-auto text-xs text-muted-foreground">{missing}</span>}
        <Button type="button" variant="outline" onClick={() => (uploading ? abortRef.current?.abort() : onClose())}>{uploading ? 'Cancel upload' : 'Cancel'}</Button>
        <Button type="button" onClick={() => void start()} disabled={!!missing || uploading}>
          {uploading ? <Loader2 className="animate-spin" /> : null}
          Upload
        </Button>
      </DialogFooter>
    </div>
  )
}
