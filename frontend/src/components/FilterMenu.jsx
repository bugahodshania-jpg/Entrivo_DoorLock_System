import { Check, ChevronDown } from 'lucide-react';

export default function FilterMenu({ id, label, value, options, isOpen, onToggle, onSelect, menuClassName = '', placeholder }) {
  const active = options.find((option) => option.value === value) || (placeholder ? { label: placeholder } : options[0]);

  return (
    <div className="manage-users-role-tabs manage-users-status-filter">
      <button
        type="button"
        className={`manage-users-role-tab-trigger${isOpen ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={id}
        aria-label={label}
        onClick={onToggle}
      >
        <span className="manage-users-role-tab-trigger-label">{active?.label}</span>
        {active?.count != null ? (
          <span className="manage-users-role-tab-count">{active.count}</span>
        ) : null}
        <ChevronDown className="manage-users-role-tab-chevron" size={14} aria-hidden="true" />
      </button>
      {isOpen ? (
        <div id={id} className={`manage-users-role-tab-menu ${menuClassName}`.trim()} role="listbox" aria-label={label}>
          {options.map((option) => (
            <button
              key={option.value || 'all'}
              type="button"
              role="option"
              className={`manage-users-role-tab-option${option.value === value ? ' is-active' : ''}`}
              aria-selected={option.value === value}
              onClick={() => onSelect(option.value)}
            >
              <Check className="manage-users-role-tab-check" size={15} aria-hidden="true" />
              <span className="manage-users-role-tab-option-label">{option.label}</span>
              {option.count != null ? <span className="manage-users-role-tab-count">{option.count}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
