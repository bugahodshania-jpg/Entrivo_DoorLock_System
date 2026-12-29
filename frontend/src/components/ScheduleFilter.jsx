import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export default function ScheduleFilter({ id, label, options, value, counts, className = '', onSelect }) {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef(null);
  const active = options.find((option) => option.value === value) || options[0];

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }

    function handlePointerDown(event) {
      if (!menuRef.current?.contains(event.target)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    }

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div
      className={`schedules-table-tabs${className ? ` ${className}` : ''}`}
      ref={menuRef}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setIsOpen(false);
        }
      }}
    >
      <button
        type="button"
        className={`schedules-table-tab-trigger${isOpen ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={id}
        aria-label={`${label}: ${active.label}`}
        onClick={() => setIsOpen((open) => !open)}
      >
        <span className="schedules-table-tab-trigger-label">{active.label}</span>
        <span className="schedules-table-tab-count">{counts[active.value] ?? 0}</span>
        <ChevronDown className="schedules-table-tab-chevron" size={14} aria-hidden="true" />
      </button>

      {isOpen ? (
        <div id={id} className="schedules-table-tab-menu" role="listbox" aria-label={label}>
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              className={`schedules-table-tab-option${value === option.value ? ' is-active' : ''}`}
              aria-selected={value === option.value}
              onClick={() => {
                onSelect(option.value);
                setIsOpen(false);
              }}
            >
              <Check className="schedules-table-tab-check" size={15} aria-hidden="true" />
              <span className="schedules-table-tab-option-label">{option.label}</span>
              <span className="schedules-table-tab-count">{counts[option.value] ?? 0}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
