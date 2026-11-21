/**
 * Must be the viewer's first import: the app's api.ts reads window.aisland once, when it is first imported, so the
 * stand-in is put there before any app module loads.
 */
import { createDemoApi } from './demoApi';

export const demo = createDemoApi(`${import.meta.env.BASE_URL}demo/`);
(globalThis as unknown as { aisland: unknown }).aisland = demo.api;
