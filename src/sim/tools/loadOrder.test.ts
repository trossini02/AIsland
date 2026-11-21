// This file's first import is tools/look.ts on purpose, and must stay first (Task 3.7, 44066ce): look → hands → craft →
// vandal → home, so home.ts's tool definitions are read while hands.ts is still loading. They once read the count param
// from hands.ts there ("Cannot access 'COUNT_PARAM' before initialization"); now they read nothing from a module still
// loading, whichever tool module an importer reaches first.
import './look';
import { describe, expect, it } from 'vitest';
import { ALL_TOOLS } from './index';

describe('the tools load in any order (Task 3.7)', () => {
  it('put_in and take_from have their count param when tools/look.ts is loaded first', () => {
    const def = (n: string) => ALL_TOOLS.find((t) => t.name === n)!;
    for (const name of ['put_in', 'take_from', 'pick_up', 'drop', 'give']) {
      expect(def(name).params.count, name).toMatchObject({ type: 'number', min: 1, max: 10 });
    }
  });
});
