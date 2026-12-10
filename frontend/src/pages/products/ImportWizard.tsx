// Excel import: download template -> choose file + mode -> dry run (validate) -> confirm.
// The API validates and writes the whole file in one transaction, so a confirmed import either
// fully succeeds or saves nothing.
import { CheckCircle2, FileSpreadsheet, Download } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { downloadFile, useImportProducts } from '@/api/catalog';
import { isApiError, type Schemas } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import { fileNameFrom, saveBlob } from '@/lib/download';
import { toastError } from '@/lib/errors';

type Mode = 'create' | 'upsert';
type Result = Schemas['ImportResultDto'];

export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
const ERRORS_SHOWN = 200;

export function ImportWizard({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n();
  const importer = useImportProducts();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<Mode>('create');
  const [result, setResult] = useState<Result | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const resetAll = () => {
    setFile(null);
    setResult(null);
    setFileError(null);
    if (inputRef.current) inputRef.current.value = '';
  };

  const close = (next: boolean) => {
    if (!next && importer.isPending) return;
    if (!next) resetAll();
    onOpenChange(next);
  };

  const template = async () => {
    try {
      const { blob, response } = await downloadFile('/api/v1/products/import/template');
      saveBlob(blob, fileNameFrom(response.headers.get('Content-Disposition'), 'product-import-template.xlsx'));
    } catch (err) {
      toastError(err, (id) => t('common.requestId', { id }));
    }
  };

  const run = async (dryRun: boolean) => {
    if (!file) return;
    try {
      const r = await importer.mutateAsync({ file, dryRun, mode });
      setResult(r);
      if (r.committed) {
        toast.success(t('import.done', { create: r.toCreate, update: r.toUpdate }));
        close(false);
      }
    } catch (err) {
      // A confirm that hits new problems (someone changed data since the dry run) answers 422
      // IMPORT_INVALID with the row errors in details: show them like a dry run.
      if (isApiError(err, 'IMPORT_INVALID') && err.details && typeof err.details === 'object' && 'errors' in err.details) {
        const details = err.details as Pick<Result, 'totalRows' | 'errorCount' | 'errors'>;
        setResult({ dryRun: false, mode, valid: false, committed: false, toCreate: 0, toUpdate: 0, unchanged: 0, ...details });
      } else if (isApiError(err, 'INVALID_FILE')) {
        setFileError(err.message);
      } else {
        toastError(err, (id) => t('common.requestId', { id }));
      }
    }
  };

  const chooseFile = (f: File | null) => {
    setResult(null);
    setFileError(null);
    if (f && f.size > IMPORT_MAX_BYTES) {
      setFileError(t('product.imageTooLarge'));
      setFile(null);
      return;
    }
    if (f && !/\.xlsx$/i.test(f.name)) {
      setFileError(t('import.file'));
      setFile(null);
      return;
    }
    setFile(f);
  };

  const ready = result && result.valid && result.dryRun;
  const nothingToDo = ready && result.toCreate + result.toUpdate === 0;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent title={t('import.title')} description={t('import.allOrNothing')} closeLabel={t('common.close')} className="max-w-3xl">
        <div className="space-y-5">
          <ol className="space-y-4">
            <li className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-sm">1. {t('import.template')}</span>
              <Button variant="outline" size="sm" onClick={template}>
                <Download />
                {t('import.template')}
              </Button>
            </li>
            <li className="space-y-2">
              <label htmlFor="import-file" className="text-sm">
                2. {t('import.file')}
              </label>
              <input
                ref={inputRef}
                id="import-file"
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-card file:px-3 file:py-1.5 file:text-sm hover:file:bg-muted"
                onChange={(e) => chooseFile(e.target.files?.[0] ?? null)}
                aria-invalid={!!fileError}
                aria-describedby={fileError ? 'import-file-error' : undefined}
              />
              {fileError && (
                <p id="import-file-error" role="alert" className="text-xs text-destructive">
                  {fileError}
                </p>
              )}
            </li>
            <li>
              <fieldset className="space-y-2">
                <legend className="text-sm">3. {t('import.mode')}</legend>
                {(['create', 'upsert'] as const).map((m) => (
                  <label key={m} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="import-mode"
                      value={m}
                      checked={mode === m}
                      onChange={() => {
                        setMode(m);
                        setResult(null);
                      }}
                      className="accent-navy-700"
                    />
                    {t(`import.mode.${m}`)}
                  </label>
                ))}
              </fieldset>
            </li>
          </ol>

          {result && <ImportResultView result={result} />}

          <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
            <Button variant="outline" onClick={() => close(false)} disabled={importer.isPending}>
              {t('common.cancel')}
            </Button>
            {ready && !nothingToDo ? (
              <Button onClick={() => run(false)} disabled={importer.isPending}>
                <CheckCircle2 />
                {importer.isPending ? t('import.importing') : t('import.confirm')}
              </Button>
            ) : (
              <Button onClick={() => run(true)} disabled={!file || importer.isPending}>
                <FileSpreadsheet />
                {importer.isPending ? t('import.validating') : t('import.validate')}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ImportResultView({ result }: { result: Result }) {
  const { t } = useI18n();
  const summary = t('import.summary', { total: result.totalRows, create: result.toCreate, update: result.toUpdate, unchanged: result.unchanged });
  if (result.valid) {
    const nothing = result.toCreate + result.toUpdate === 0;
    return (
      <Alert variant="info" title={nothing ? t('import.noChanges') : t('import.valid')}>
        {summary}
      </Alert>
    );
  }
  const shown = result.errors.slice(0, ERRORS_SHOWN);
  return (
    <div className="space-y-2">
      <Alert variant="error" title={t('import.hasErrors', { count: result.errorCount })} />
      <div className="max-h-72 overflow-auto rounded-md border">
        <Table aria-label={t('import.problem')}>
          <TableHeader>
            <TableRow>
              <TableHead className="w-16">{t('import.row')}</TableHead>
              <TableHead className="w-40">{t('import.column')}</TableHead>
              <TableHead>{t('import.problem')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((e, i) => (
              <TableRow key={`${e.row}-${e.column}-${i}`}>
                <TableCell className="tabular-nums">{e.row}</TableCell>
                <TableCell className="font-mono text-xs">{e.column ?? '—'}</TableCell>
                <TableCell className="text-sm">{e.message}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {result.errorCount > shown.length && <p className="text-xs text-muted-foreground">{t('import.errorsShown', { shown: shown.length, count: result.errorCount })}</p>}
    </div>
  );
}
