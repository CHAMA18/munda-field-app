import type { AnswerValue, Field } from '../types'
import { pictogramFor } from '../lib/pictograms'
import { ToggleRow } from './bits'
import { Icon } from './Icon'

const DANGER_TOGGLES = new Set(['fastBreathing', 'convulsion', 'bloodInStool'])

export function FieldInput({
  field,
  value,
  onChange,
}: {
  field: Field
  value: AnswerValue | undefined
  onChange: (next: AnswerValue) => void
}) {
  if (field.type === 'number') {
    return (
      <div className="field">
        <label className="field-label" htmlFor={field.id}>
          {field.label}
        </label>
        {field.help && <span className="field-help">{field.help}</span>}
        <div className="number-wrap">
          <input
            id={field.id}
            className="number-input"
            type="number"
            inputMode="decimal"
            min={field.min}
            max={field.max}
            step={field.step ?? 1}
            value={typeof value === 'number' ? value : ''}
            placeholder="—"
            onChange={(event) => {
              const raw = event.target.value
              onChange(raw === '' ? '' : Number(raw))
            }}
          />
          {field.unit && <span className="unit">{field.unit}</span>}
        </div>
      </div>
    )
  }

  if (field.type === 'choice') {
    return (
      <div className="field">
        <span className="field-label">{field.label}</span>
        {field.help && <span className="field-help">{field.help}</span>}
        <div className="choices">
          {(field.options ?? []).map((option) => {
            const selected = value === option.value
            const pic = option.tone === 'danger' ? pictogramFor(option.value) : undefined
            return (
              <button
                type="button"
                key={option.value}
                className={`choice${selected ? ' choice--on' : ''}${
                  option.tone ? ` choice--${option.tone}` : ''
                }`}
                aria-pressed={selected}
                onClick={() => onChange(option.value)}
              >
                <span className="choice-dot" />
                {pic && <Icon name={pic} size={17} className="choice-pic" />}
                <span>
                  {option.label}
                  {option.help && <em>{option.help}</em>}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  if (field.type === 'flags') {
    const selected = Array.isArray(value) ? value : []
    return (
      <div className="field">
        <span className="field-label">{field.label}</span>
        {field.help && <span className="field-help">{field.help}</span>}
        <div className="flags">
          {(field.options ?? []).map((option) => {
            const on = selected.includes(option.value)
            const pic = option.tone === 'danger' ? pictogramFor(option.value) : undefined
            return (
              <button
                type="button"
                key={option.value}
                className={`flag${on ? ' flag--on' : ''}${option.tone ? ` flag--${option.tone}` : ''}`}
                aria-pressed={on}
                onClick={() =>
                  onChange(
                    on ? selected.filter((item) => item !== option.value) : [...selected, option.value],
                  )
                }
              >
                <span className="flag-box">{on && <span className="flag-tick" />}</span>
                {pic && <Icon name={pic} size={17} className="flag-pic" />}
                <span className="flag-text">
                  {option.label}
                  {option.help && <em>{option.help}</em>}
                </span>
              </button>
            )
          })}
          <button
            type="button"
            className={`flag flag--clear${selected.length === 0 ? ' flag--clear-on' : ''}`}
            onClick={() => onChange([])}
            aria-pressed={selected.length === 0}
          >
            <span className="flag-box">{selected.length === 0 && <span className="flag-tick" />}</span>
            <span className="flag-text">None of these</span>
          </button>
        </div>
      </div>
    )
  }

  if (field.type === 'toggle') {
    return (
      <ToggleRow
        label={field.label}
        hint={field.help}
        value={typeof value === 'boolean' ? value : undefined}
        onChange={onChange}
        danger={DANGER_TOGGLES.has(field.id)}
        icon={pictogramFor(field.id)}
      />
    )
  }

  return (
    <div className="field">
      <label className="field-label" htmlFor={field.id}>
        {field.label}
      </label>
      <textarea
        id={field.id}
        className="text-input"
        rows={2}
        placeholder={field.placeholder}
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}
