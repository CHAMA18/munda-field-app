import { useMemo, useRef, useState } from 'react'
import { downloadText } from '../lib/download'
import { diffRound, type RoundShape } from '../lib/roundDiff'
import {
  importRoundFile,
  issuesToCsv,
  roundToCsv,
  ROUND_CSV_COLUMNS,
  type ImportMode,
  type RoundImportResult,
} from '../lib/roundImport'
import { REASON_LABEL } from '../data/labels'
import './RoundImportPanel.css'

/**
 * The round file panel, shared by the clinic desk and the district desk.
 *
 * It validates a CSV or JSON file row by row, shows what the round would look
 * like afterwards — including what it would delete — and hands the result to
 * the editor. It never writes anything itself: the desk still has to save.
 */

const TABLE_ROWS = 50

export function RoundImportPanel({ current, onApply, disabled = false, fileStem = 'round' }: {
  current: RoundShape
  onApply: (next: RoundShape) => void
  disabled?: boolean
  /** Used for the two downloadable files. */
  fileStem?: string
}) {
  const [mode, setMode] = useState<ImportMode>('replace')
  const [result, setResult] = useState<RoundImportResult | null>(null)
  const [reading, setReading] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const preview = result?.ok ? result.preview : null
  const diff = useMemo(() => (preview ? diffRound(current, preview) : null), [current, preview])
  const guarded = Boolean(diff && diff.removals > 0)

  const read = async (file: File) => {
    setReading(true)
    setConfirmed(false)
    try {
      setResult(importRoundFile(file.name, await file.text(), { mode, current }))
    } catch {
      setResult({
        ok: false,
        format: 'csv',
        errors: [{ row: 0, kind: 'file', message: 'That file could not be read.' }],
      })
    } finally {
      setReading(false)
      if (input.current) input.current.value = ''
    }
  }

  return (
    <details className="round-import">
      <summary>Import a round file (CSV or JSON)</summary>
      <p className="round-hint">A file is checked row by row with the same rules as this editor. Nothing is written until the whole file is clean and you save.</p>

      <fieldset className="round-import-mode" aria-label="Import mode">
        {(['replace', 'append'] as const).map((option) => (
          <label key={option} className="round-import-option">
            <input
              type="radio"
              name={`import-mode-${fileStem}`}
              value={option}
              checked={mode === option}
              disabled={disabled || reading}
              onChange={() => { setMode(option); setResult(null); setConfirmed(false) }}
            />
            <span>
             {option === 'replace' ? 'Replace the round' : 'Add to the round'}
            </span>
          </label>
        ))}
      </fieldset>
      <p className="round-hint">
        {mode === 'replace'
          ? 'The file becomes the whole round. Rows missing from it are removed from the device.'
          : 'The file is added to the round stored now. Rows that already match are left alone, and a reused id with different details is refused.'}
      </p>

      <label className="round-import-field">
        <span>Round file</span>
        <input
          ref={input}
          type="file"
          accept=".csv,.json,text/csv,application/json"
          disabled={disabled || reading}
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) void read(file)
          }}
        />
      </label>

      <p className="round-hint">
        CSV: one header row with a <code>type</code> column. Household rows use{' '}
        {ROUND_CSV_COLUMNS.household.join(', ')}. Visit rows use{' '}
        {ROUND_CSV_COLUMNS.visit.join(', ')}. A visit may name a household by its id or its
        label, and a missing household id is generated from the label and village. Reasons are
        anc, newborn, growth or illness (the desk's labels are accepted too); priorities are
        routine, follow-up or newborn. JSON: the same <code>households</code> and{' '}
        <code>schedule</code> arrays this desk saves.
      </p>

      <div className="round-import-tools">
        <button
          type="button"
          className="round-button"
          onClick={() => downloadText(`${fileStem}.csv`, roundToCsv(current))}
        >
          Download this round (CSV)
        </button>
      </div>

      {reading && <p role="status">Reading the file…</p>}

      {result && !result.ok && (
        <div className="round-import-result round-import-result--bad">
          <p className="round-error" role="alert">
            {result.errors.length} problem{result.errors.length === 1 ? '' : 's'} in this file.
            Nothing was imported.
          </p>
          <ul className="round-import-errors">
            {result.errors.map((issue, index) => (
              <li key={`${issue.row}-${index}`}>
                <strong>
                  {issue.row === 0
                    ? 'File'
                    : `${result.format === 'json' ? 'Item' : 'Row'} ${issue.row}`}
                  {issue.kind !== 'file' ? ` · ${issue.kind}` : ''}
                </strong>
                <span>{issue.message}</span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="round-button"
            onClick={() => downloadText(`${fileStem}-problems.csv`, issuesToCsv(result.errors))}
          >
            Download these problems (CSV)
          </button>
        </div>
      )}

      {result?.ok && preview && diff && (
        <div className="round-import-result">
          <p className="round-ok" role="status">
            {result.format === 'json' ? 'JSON' : 'CSV'} file reads clean:{' '}
            {preview.households.length} household{preview.households.length === 1 ? '' : 's'} and{' '}
            {preview.schedule.length} visit{preview.schedule.length === 1 ? '' : 's'} after this
            import. Nothing is saved until the round is saved.
          </p>

          <ul className="round-import-diff" aria-label="What this import changes">
            <li className="round-import-add">+{diff.households.added.length} households</li>
            <li className="round-import-remove">−{diff.households.removed.length} households</li>
            <li>{diff.households.changed.length} households edited</li>
            <li className="round-import-add">+{diff.visits.added.length} visits</li>
            <li className="round-import-remove">−{diff.visits.removed.length} visits</li>
            <li>{diff.visits.changed.length} visits edited</li>
            {preview.skipped > 0 && <li>{preview.skipped} rows already matched</li>}
          </ul>

          {diff.removals > 0 && (
            <div className="round-import-removals">
              <h4>This import removes</h4>
              <ul>
                {diff.households.removed.map((home) => (
                  <li key={home.id}>
                    <strong>{home.label}</strong> · {home.village}
                  </li>
                ))}
                {diff.visits.removed.map((visit) => (
                  <li key={visit.id}>
                    <strong>{visit.time}</strong> · {REASON_LABEL[visit.reason] ?? visit.reason} ·{' '}
                    {preview.households.find((home) => home.id === visit.householdId)?.label ??
                      current.households.find((home) => home.id === visit.householdId)?.label ??
                      visit.householdId}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {preview.warnings.map((warning) => (
            <p className="round-hint" key={warning}>{warning}</p>
          ))}

          <h4>What this round contains</h4>
          <div className="round-import-table-wrap">
            <table className="round-import-table">
              <thead>
                <tr><th>Household</th><th>Village</th><th>Visits</th></tr>
              </thead>
              <tbody>
                {preview.households.slice(0, TABLE_ROWS).map((home) => (
                  <tr key={home.id}>
                    <td>{home.label}</td>
                    <td>{home.village}</td>
                    <td>{preview.schedule.filter((visit) => visit.householdId === home.id).length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.households.length > TABLE_ROWS && (
            <p className="round-hint">and {preview.households.length - TABLE_ROWS} more households.</p>
          )}

          <div className="round-import-table-wrap">
            <table className="round-import-table">
              <thead>
                <tr><th>Time</th><th>Household</th><th>Reason</th><th>Priority</th></tr>
              </thead>
              <tbody>
                {preview.schedule.slice(0, TABLE_ROWS).map((visit) => (
                  <tr key={visit.id}>
                    <td>{visit.time}</td>
                    <td>
                      {preview.households.find((home) => home.id === visit.householdId)?.label ??
                        visit.householdId}
                    </td>
                    <td>{REASON_LABEL[visit.reason] ?? visit.reason}</td>
                    <td>{visit.priority}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.schedule.length > TABLE_ROWS && (
            <p className="round-hint">and {preview.schedule.length - TABLE_ROWS} more visits.</p>
          )}

          {guarded && (
            <label className="round-import-confirm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              <span>I have checked what this removes</span>
            </label>
          )}

          <button
            type="button"
            className="round-button"
            disabled={disabled || (guarded && !confirmed)}
            onClick={() => {
              onApply({ households: preview.households, schedule: preview.schedule })
              setResult(null)
              setConfirmed(false)
            }}
          >
            Use this round
          </button>
        </div>
      )}
    </details>
  )
}
