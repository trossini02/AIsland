import { describe, expect, it } from 'vitest';
import { appMenu } from './menu';

describe('the packaged app’s menu (Task 8.2 review M1)', () => {
  it('is none on Windows and Linux: Chromium handles copy and paste in the boxes itself', () => {
    expect(appMenu('win32')).toBeNull();
    expect(appMenu('linux')).toBeNull();
  });

  it('on a Mac keeps the app and Edit menus, whose roles give Cmd+C, Cmd+V and Cmd+Q', () => {
    expect(appMenu('darwin')).toEqual([{ role: 'appMenu' }, { role: 'editMenu' }]);
  });
});
