import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  ACCESSORIES, ACCESSORY_NAMES, BUILDS, BUILD_NAMES, HAIR_NAMES, HAIR_PALETTE, HAIR_STYLES, HEIGHTS, HEIGHT_NAMES, OUTFITS, OUTFIT_NAMES,
  OUTFIT_PALETTE, SKIN_PALETTE, appearanceSaved, defaultAppearance, describeLooks, noticedLooksLine, randomAppearance, type Appearance, type Swatch,
} from '../../../shared/appearance';
import { agentLabel, slotOf, type AgentConfig } from '../../../shared/config';
import { AgentPreview } from '../world/agentPreview';
import { useModalDialog } from './useModalDialog';

/** The look in words as a line on its own: "Medium height, short dark brown hair, red shirt and trousers". */
export const looksLine = (a: Appearance): string => { const s = describeLooks(a); return s.charAt(0).toUpperCase() + s.slice(1); };

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const css = (hex: number): string => `#${hex.toString(16).padStart(6, '0')}`;
/** WCAG relative luminance of an sRGB colour. */
const luminance = (hex: number): number => {
  const lin = (c: number): number => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin((hex >> 16) & 255) + 0.7152 * lin((hex >> 8) & 255) + 0.0722 * lin(hex & 255);
};
/** The chosen swatch's mark is ink (#0f2a33) or white, whichever stands out more on that colour, so it never relies on hue. */
const pale = (hex: number): boolean => {
  const l = luminance(hex), ink = luminance(0x0f2a33);
  return (l + 0.05) / (ink + 0.05) > 1.05 / (l + 0.05);
};

type Key = keyof Appearance;

/** The agent's look as the app can draw it: a field it can't (a hand-edited config) reads as the slot's default (I1). */
export const drawnLook = (agent: Pick<AgentConfig, 'id' | 'appearance'>): Appearance => appearanceSaved(agent.appearance, slotOf(agent.id));

/**
 * The Looks editor (spec §14.1, Task 8.0c, Ruling FA): one row per choice, each a radio group (one tab stop; the arrow keys
 * choose), with the live preview, Randomise and Reset. Done hands the new look up; Cancel and Escape change nothing.
 */
export function LooksEditor({ agent, noticeLooks = false, onDone, onCancel }: {
  agent: AgentConfig;
  /** The run's "Agents notice looks" (Task 8.0d, Ruling JY): on, the help says every agent is told how this one looks. */
  noticeLooks?: boolean;
  onDone(a: Appearance): void; onCancel(): void;
}) {
  const titleId = useId();
  const firstRef = useRef<HTMLInputElement>(null);
  const ref = useModalDialog(firstRef);
  const stageRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<AgentPreview | null>(null);
  const [look, setLook] = useState<Appearance>(() => drawnLook(agent));
  /** The swatch under the pointer, named beside its row's label until the pointer leaves (review minor 4). */
  const [peek, setPeek] = useState<{ key: Key; name: string } | null>(null);
  const name = agentLabel(agent);
  /** The agent's name mid-sentence: "the red agent" while its name box is empty (review minor 5). */
  const named = agent.name.trim() || `the ${agent.color} agent`;
  const set = <K extends Key>(k: K, v: Appearance[K]): void => setLook((l) => ({ ...l, [k]: v }));

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    try {
      previewRef.current = new AgentPreview(stageRef.current!, reduced);
    } catch {
      previewRef.current = null;                    // no WebGL: the words under the preview still say how it looks
    }
    return () => { previewRef.current?.dispose(); previewRef.current = null; };
  }, []);
  useEffect(() => { previewRef.current?.show(agent.id, agent.color, look); }, [agent.id, agent.color, look]);

  /** A new random look, never the one shown now. */
  const randomise = (): void => {
    const rng = { next: Math.random };
    setLook((l) => {
      let next = randomAppearance(rng);
      while (describeLooks(next) === describeLooks(l)) next = randomAppearance(rng);   // a change the words show too
      return next;
    });
  };

  const swatches = (key: 'skin' | 'hairColour' | 'outfitColour', label: string, palette: readonly Swatch[], first = false) => (
    <Row label={label} value={capital(peek?.key === key ? peek.name : (palette[look[key]]?.name ?? ''))}>
      {palette.map((s, i) => (
        <label key={s.name} className="swatch" onPointerEnter={() => setPeek({ key, name: s.name })} onPointerLeave={() => setPeek(null)}>
          <input
            ref={first && i === look[key] ? firstRef : undefined}
            type="radio" className="swatch__input" name={`${agent.id}-${key}`} aria-label={capital(s.name)}
            checked={look[key] === i} onChange={() => set(key, i)}
          />
          <span className={`swatch__chip${pale(s.hex) ? ' swatch__chip--pale' : ''}`} style={{ background: css(s.hex) }} aria-hidden="true" />
        </label>
      ))}
    </Row>
  );
  const chips = <K extends 'hair' | 'outfit' | 'accessory' | 'height' | 'build'>(key: K, label: string, list: readonly Appearance[K][], names: Record<Appearance[K], string>) => (
    <Row label={label}>
      {list.map((v) => (
        <label key={v} className="looks-option">
          <input type="radio" className="filter-chip__input" name={`${agent.id}-${key}`} checked={look[key] === v} onChange={() => set(key, v)} />
          <span className="filter-chip__body">{names[v]}</span>
        </label>
      ))}
    </Row>
  );

  return (
    <dialog ref={ref} className="dialog dialog--looks" aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); onCancel(); }}>
      <h2 id={titleId} className="dialog__title">{`${name}'s looks`}</h2>
      <p className="dialog__body" data-testid="looks-editor-help">
        {noticeLooks
          ? <>How {named} is drawn on the island. Agents notice looks is on. {noticedLooksLine(named)} It doesn&apos;t change anything they can do.</>
          : <>Only how {named} is drawn on the island. The agents aren&apos;t told, and it doesn&apos;t change anything they can do.</>}
      </p>
      <div className="looks">
        <div className="looks__stage">
          <div ref={stageRef} className="looks__preview" aria-hidden="true" />
          <p className="looks__said" data-testid="looks-description" aria-live="polite">{looksLine(look)}</p>
          <button type="button" className="btn btn--small looks__turn" onClick={() => previewRef.current?.turnAround()}>Turn around</button>
        </div>
        <div className="looks__rows">
          {swatches('skin', 'Skin', SKIN_PALETTE, true)}
          {chips('hair', 'Hair', HAIR_STYLES, HAIR_NAMES)}
          {swatches('hairColour', 'Hair colour', HAIR_PALETTE)}
          {chips('outfit', 'Outfit', OUTFITS, OUTFIT_NAMES)}
          {swatches('outfitColour', 'Outfit colour', OUTFIT_PALETTE)}
          {chips('accessory', 'Accessory', ACCESSORIES, ACCESSORY_NAMES)}
          {chips('height', 'Height', HEIGHTS, HEIGHT_NAMES)}
          {chips('build', 'Build', BUILDS, BUILD_NAMES)}
        </div>
      </div>
      <div className="dialog__actions looks__actions">
        <button type="button" className="btn" onClick={randomise}>Randomise</button>
        <button type="button" className="btn" onClick={() => setLook(defaultAppearance(slotOf(agent.id)))}>Reset</button>
        <span className="looks__spacer" />
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn--primary" onClick={() => onDone(look)}>Done</button>
      </div>
    </dialog>
  );
}

/** One row of choices: a radio group named by its label, with the chosen colour's name beside it where colour is all it shows. */
function Row({ label, value, children }: { label: string; value?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="looks-row" role="radiogroup" aria-labelledby={id}>
      <div className="looks-row__head">
        <span className="looks-row__label" id={id}>{label}</span>
        {value !== undefined && <span className="looks-row__value" aria-hidden="true">{value}</span>}
      </div>
      <div className="looks-row__options">{children}</div>
    </div>
  );
}
