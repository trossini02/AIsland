import type { RunMeta } from '../../../shared/events';

/** One small square per agent, in its colour (the same squares float over the island). */
export function AgentDots({ agents }: { agents: RunMeta['agents'] }) {
  return (
    <span className="agent-dots">
      {agents.map((a) => (
        <span key={a.id} role="img" aria-label={a.name} title={`${a.name}: ${a.model}`} className={`agent-dot agent-dot--${a.color}`} />
      ))}
    </span>
  );
}
