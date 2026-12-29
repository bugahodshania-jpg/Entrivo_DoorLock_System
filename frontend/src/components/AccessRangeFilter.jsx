import { useEffect, useRef, useState } from 'react';
import { accessRanges } from '../utils/accessTrend';
import FilterMenu from './FilterMenu';

/** The green All Time / Today / This Week / This Month / This Year button.
    A value of 'custom' means other dates are in use, so no option is ticked. */
export default function AccessRangeFilter({ value, onSelect }) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handlePointerDown = (event) => {
      if (!containerRef.current?.contains(event.target)) setIsOpen(false);
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div className="reports-range" ref={containerRef}>
      <FilterMenu
        id="access-range-filter"
        label="Show records from"
        value={value}
        options={accessRanges}
        placeholder="Custom"
        isOpen={isOpen}
        onToggle={() => setIsOpen((current) => !current)}
        onSelect={(range) => {
          onSelect(range);
          setIsOpen(false);
        }}
      />
    </div>
  );
}
