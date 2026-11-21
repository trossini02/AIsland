import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ErrorBoundary, ErrorPanel } from './components/ErrorBoundary';
import { errorDetails } from './errorDetails';

describe('the error panel (final review M1, Ruling KK item 7)', () => {
  it('puts what went wrong into words the owner can copy: the error, where it came from, and the screen', () => {
    const e = new TypeError("Cannot read properties of null (reading 'map')");
    e.stack = "TypeError: Cannot read properties of null (reading 'map')\n    at AgentDots (index.js:1:2)";
    const text = errorDetails(e, '\n    at AgentDots\n    at RunRow', 'home');
    expect(text).toContain("TypeError: Cannot read properties of null (reading 'map')");
    expect(text).toContain('at AgentDots (index.js:1:2)');
    expect(text).toContain('Screen: home');
    expect(text).toContain('Component stack:\n    at AgentDots\n    at RunRow');
    expect(errorDetails('a plain string was thrown', null, 'report')).toContain('a plain string was thrown');
  });

  it('a render error turns into the panel’s state, and the panel says so in plain words with its two buttons', () => {
    expect(ErrorBoundary.getDerivedStateFromError(new Error('boom'))).toEqual({ error: new Error('boom') });
    const html = renderToStaticMarkup(createElement(ErrorPanel, { details: 'Error: boom', onBack: () => {} }));
    expect(html).toContain('Something went wrong');
    expect(html).toContain('Back to Runs');
    expect(html).toContain('Copy error details');
    expect(html).toContain('Error: boom');
  });
});
