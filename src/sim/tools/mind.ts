import type { ToolDef } from './registry';

const always = () => true;

export const MIND_TOOLS: ToolDef[] = [
  {
    name: 'write_notebook', stage: 1, kind: 'instant', category: 'writing', available: always,
    params: {
      text: { type: 'string', required: true, description: '' },
      mode: { type: 'string', enum: ['append', 'replace'], description: 'append adds a line at the end (default); replace overwrites it all.' },
    },
    description: 'It holds up to 6000 characters.',
    run: (ctx, args) => {
      const mode = args.mode === 'replace' ? 'replace' : 'append';
      const text = String(args.text);
      const r = mode === 'replace' ? ctx.notebook.replace(text) : ctx.notebook.append(text);
      if (r.ok) ctx.emit({ type: 'notebook', agentId: ctx.agent.id, mode, text, length: ctx.notebook.text.length });
      return r;
    },
  },
  {
    name: 'read_notebook', stage: 1, kind: 'instant', category: 'writing', available: always, params: {},
    description: 'Read your whole notebook.',
    run: (ctx) => ({ ok: true, message: ctx.notebook.shown() || 'Your notebook is empty.' }),   // its Thoughts page too (Task 8.0h)
  },
];
