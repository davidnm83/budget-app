// Web (and the app installed from Chrome): a real date input, so tapping it opens the
// phone's calendar picker. The value stays YYYY-MM-DD like everywhere else in the app.
import { createElement } from 'react';
import { useTheme } from '@/lib/theme';

function inputStyle(t: ReturnType<typeof useTheme>) {
  const dark = t.bg.toLowerCase() < '#888888';
  return {
    boxSizing: 'border-box', width: '100%', minHeight: 40, border: `1px solid ${t.line}`, borderRadius: 8,
    padding: '8px 10px', fontSize: 15, color: t.text, background: t.card, fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    colorScheme: dark ? 'dark' : 'light', outline: 'none',
  };
}

/** YYYY-MM-DD as MM/DD/YYYY. */
const shown = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v.slice(5, 7)}/${v.slice(8, 10)}/${v.slice(0, 4)}` : '');

/**
 * Always shown as MM/DD/YYYY, whatever the device's language (Chrome's own date box follows it: DD/MM/YYYY in some
 * English settings). The real date input has its text hidden, with the date written over it (taps pass through), so a tap or click still opens the calendar.
 */
export function DateField({ value, onChange, min, max }: {
  value: string; onChange: (v: string) => void; placeholder?: string; min?: string; max?: string;
}) {
  const t = useTheme();
  const text = shown(value ?? '');
  return createElement('div', { style: { position: 'relative', width: '100%' } },
    createElement('input', {
      type: 'date', className: 'mdy-date', value: value ?? '', min, max, 'aria-label': text || 'Date',
      onChange: (e: any) => onChange(e.target.value),
      // A click on the text (not just the calendar icon) opens the calendar on a computer too.
      onClick: (e: any) => { try { e.currentTarget.showPicker?.(); } catch { /* not allowed here: typing still works */ } },
      style: { ...inputStyle(t), color: 'transparent', caretColor: 'transparent' },
    }),
    createElement('div', { 'aria-hidden': true, style: { ...inputStyle(t), position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', pointerEvents: 'none', color: text ? t.text : t.muted, background: 'transparent', border: '1px solid transparent' } }, text || 'mm/dd/yyyy'));
}

/** A time of day ("HH:MM"); opens the phone's time picker. */
export function TimeField({ value, onChange }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const t = useTheme();
  return createElement('input', { type: 'time', value: value ?? '', onChange: (e: any) => onChange(e.target.value), style: inputStyle(t) });
}
