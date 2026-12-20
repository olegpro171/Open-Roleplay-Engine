import type { ReactNode } from 'react';

export function ChatMessage({ role, speaker, children }: {
  role: 'user' | 'assistant';
  speaker: string | null;
  children: ReactNode;
}) {
  return <div className={`part ${role}`}>
    {speaker !== null && <div className="part-heading"><strong>{speaker}</strong></div>}
    {children}
  </div>;
}
