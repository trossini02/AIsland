import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StopDialog } from './StopDialog';

type Props = Parameters<typeof StopDialog>[0];
const dialog = (p: Partial<Props>): string => renderToStaticMarkup(createElement(StopDialog, {
  runId: 'run-1', status: 'running', interviewing: false, interviewAtEnd: true, stopping: false, busy: false,
  onConfirm: () => {}, onCancel: () => {}, ...p,
}));
const title = (html: string) => /<h2 id="dialog-title" class="dialog__title">(.*?)<\/h2>/.exec(html)?.[1];

describe('the Stop dialog (Bug check 2026-11-14 F3)', () => {
  it('asks while the run is going, with Keep running and Stop run', () => {
    const html = dialog({});
    expect(title(html)).toBe('Stop this run?');
    expect(html).toContain('Keep running');
    expect(html).not.toContain('disabled');
    expect(html).not.toContain('Skip the questions');
  });

  it('turns busy when the run finishes underneath it, with no way back and the Skip for the questions', () => {
    const html = dialog({ status: 'finished', interviewing: true });
    expect(title(html)).toBe('The run has finished');
    expect(html).not.toContain('Keep running');
    expect(html).toContain('Skip the questions');
    expect(html).toMatch(/<button type="button" class="btn btn--danger" disabled="">/);
  });

  it('after its own Stop, says the run has stopped rather than asking, with no disabled Keep running', () => {
    const html = dialog({ status: 'stopped', interviewing: true, stopping: true });
    expect(title(html)).toBe('The run has stopped');
    expect(html).not.toContain('Keep running');
    expect(html).not.toContain('Stop this run?');
    expect(html).toContain('Skip the questions');
  });

  it("keeps Stop run as wide as the other dialogs' buttons: its busy word is short, the sentence says the rest (audit P2-10)", () => {
    const html = dialog({ stopping: true });
    expect(html).toContain('Stopping…');
    expect(html).not.toContain('Asking the agents a few questions…');
    expect(html).toContain('Each agent is answering a few questions');
  });
});
