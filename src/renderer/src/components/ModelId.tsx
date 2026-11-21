/**
 * A model's id as a specimen label (Task 8.5): set in the system monospace, as the app sets code, so the model under test
 * reads as the thing being compared wherever an agent is named with it. Code, so a page translator leaves it alone; its
 * whole id is its title, for where a long real id is cut short. On Live the note's Follow cover lies over it, so the cover
 * carries "Model: <id>" as its own title (AgentCard).
 */
export function ModelId({ id }: { id: string }) {
  return <span className="model-id" translate="no" title={id}>{id}</span>;
}

/**
 * A report tab's words (Task 8.5, bug check item 2): the agent's name, then its model and reset rule ("fake-society · keeps
 * notebook") on a second line, so the tabs wrap their words (or, with more than five agents, move to another row) instead
 * of cutting them off. The " · " between the two lines is hidden from sight only, so the tab is still named "Red · fake-society · keeps notebook".
 */
export function TabLabel({ name, label }: { name: string; label: string }) {
  const [model, ...rest] = label.split(' · ');
  return (
    <span className="tab__label">
      <span className="tab__name">{name}</span>
      <span className="tab__sep"> · </span>
      <span className="tab__meta"><ModelId id={model} />{rest.length > 0 && ` · ${rest.join(' · ')}`}</span>
    </span>
  );
}
