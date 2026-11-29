import { useEffect } from 'react';
import { HOWTO, toolHowto } from '../lib/howto.js';

/* “How to use”: the steps for a page, a view or a tool (lib/howto.js), in a small dialog. */
export function HowToDialog({ topic, tool, onClose }) {
  const page = topic ? HOWTO[topic] : null;
  const steps = tool ? toolHowto(tool) : page?.steps;
  useEffect(() => { const k = e => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  if (!steps) return null;
  return (
    <div className="modal" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mbox howto" role="dialog" aria-modal="true" aria-label={`How to use ${tool || page.title}`}>
        <header><span className="howto-badge" aria-hidden="true">?</span><h3>How to use {tool || page.title}</h3><button className="rs-ib" aria-label="Close" onClick={onClose}>×</button></header>
        <ol>{steps.map((s, i) => <li key={i}><i aria-hidden="true">{i + 1}</i><span>{s}</span></li>)}</ol>
        {page?.tips?.length > 0 && <div className="howto-tips"><b>Tips</b><ul>{page.tips.map((t, i) => <li key={i}>{t}</li>)}</ul></div>}
        <footer><button className="btn primary" onClick={onClose}>Got it</button></footer>
      </div>
    </div>
  );
}
export const HowToButton = ({ onClick, label = 'How to use' }) => (
  <button className="pg-btn howto-btn" onClick={onClick} aria-label={label} title={label}><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M9.5 9.3a2.6 2.6 0 1 1 3.6 2.4c-.8.4-1.1.9-1.1 1.7M12 17h.01" /></svg></button>
);
