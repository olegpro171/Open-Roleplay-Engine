import { useState, type ReactNode } from 'react';

export function ChatMessage({ role, speaker, children, dropFiles }: {
  role: 'user' | 'assistant';
  speaker: string | null;
  children: ReactNode;
  dropFiles?: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);
  return <div className={`part ${role}`} data-drop-target={over && dropFiles ? true : undefined}
    onDragOver={event => {
      if (!dropFiles || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setOver(true);
    }}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false);
    }}
    onDrop={event => {
      setOver(false);
      if (!dropFiles || !event.dataTransfer.files.length) return;
      event.preventDefault();
      dropFiles(Array.from(event.dataTransfer.files));
    }}>
    {speaker !== null && <div className="part-heading"><strong>{speaker}</strong></div>}
    {children}
  </div>;
}
