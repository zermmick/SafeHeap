import { useEffect, useRef } from "react";

export type ConsoleTone = "info" | "good" | "watch" | "critical";

export interface ConsoleEvent {
  id: number;
  at: number;
  text: string;
  tone: ConsoleTone;
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

/**
 * Session log for the real workspace. It only lists actions that happened in
 * this browser session and state changes returned by the API.
 */
export default function FieldConsole({
  events,
  context,
}: {
  events: ConsoleEvent[];
  context?: string;
}) {
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = logRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [events.length]);

  return (
    <section className="field-console" aria-label="Field console">
      <header className="console-head">
        <span className="console-title"><i aria-hidden="true" />Field console</span>
        <span className="console-meta">
          {context ? `${context} · ` : ""}Session only · {events.length} {events.length === 1 ? "event" : "events"}
        </span>
      </header>
      <div className="console-log" ref={logRef} role="log" aria-live="polite" aria-relevant="additions">
        {events.length === 0 ? (
          <p className="console-empty">No session events yet. Actions in the yard are logged here.</p>
        ) : (
          events.map((event) => (
            <p key={event.id} className={`console-line ${event.tone}`}>
              <time>{clock(event.at)}</time>
              <span>{event.text}</span>
            </p>
          ))
        )}
      </div>
    </section>
  );
}
